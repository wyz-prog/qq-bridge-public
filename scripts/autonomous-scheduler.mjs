// 自主调度器 CLI：presence 驱动的常驻循环，默认 dry-run（只读推演，零写盘）。
//   node scripts/autonomous-scheduler.mjs                  # dry-run：推演一次心跳，不写
//   node scripts/autonomous-scheduler.mjs --dry            # 显式 dry-run（默认即 dry，零写盘）
//   node scripts/autonomous-scheduler.mjs --once           # 真实跑一次心跳（执行走 A2Runner）
//   node scripts/autonomous-scheduler.mjs --loop           # 常驻循环（heartbeat 周期）
//   node scripts/autonomous-scheduler.mjs --once --away    # 强制 AWAY（测试用）
// 机制：TTL 跳数熔断 / 原子领取+409 / 过期接管 / 空转静默门禁。执行仍走 A2Runner，审计仍走 audit-lib。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEDULER_DEFAULTS, resolveSchedulerConfig, decideTick, tryClaim, reclaimExpired,
  rolloverHops, createLoopLogger, refillCredit, nextIdleState
} from '../src/autonomous/autonomous-scheduler-lib.js';
import { A2Runner, resolveA2Config } from '../src/autonomous/autonomous-a2-exec-lib.js';
import { readAudit, verifyAudit, appendAudit } from '../src/autonomous/autonomous-audit-lib.js';
import { resolveResourceConfig } from '../src/autonomous/autonomous-resource-lib.js';
import { resolveIntentConfig } from '../src/autonomous/autonomous-intent-lib.js';
import { pickTheme, readEpisodes } from '../src/autonomous/autonomous-interest-lib.js';
import { generateNoteContent } from '../src/autonomous/autonomous-note-lib.js';
import { generateObservation } from '../src/autonomous/autonomous-journal-lib.js';
// 2026-12-08 活人感拓展：真情绪驱动休息倾向 / 轻量检索记忆 / 生活弧线 / 对外社交。
import { resolveMood } from '../src/autonomous/autonomous-mood-lib.js';
import { resolveRecallConfig, retrieveMemories } from '../src/autonomous/autonomous-recall-lib.js';
import { deriveArcs, readArcs, activeArc } from '../src/autonomous/autonomous-arc-lib.js';
import { maybeSocialPost } from '../src/autonomous/autonomous-social-lib.js';
import { settleWhere, privateTurn } from '../src/autonomous/autonomous-where-lib.js';
// 2026-12-10 本体化 P1/P2：主动社交 outbox（事件→队列→按节奏发）+ 创作回路（画画/唱歌）。
// 两者默认关（配置里没写就是 disabled），接线只加事件留痕与可用执行器，不改既有行为。
import { enqueue as enqueueOutbox, pickDue as pickOutboxDue, markSent as markOutboxSent } from '../src/autonomous/autonomous-outbox-lib.js';
import { creativeTheme, planCreative, creativeGate } from '../src/autonomous/autonomous-creative-lib.js';
// S1（2026-12-14）：便签正文前注入「她会的几件小事」——从能力记忆里挑眼下相关的 2~3 条
// （带限制与上次结果），不再塞全量清单。模块坏掉/关掉时返回空串，提示词与旧版一致。
import { buildCapabilityBlock } from '../src/autonomous/autonomous-capability-lib.js';
// 2026-12-08 意愿层：不问「能不能」，问她「想不想」。她说不想动，就真的不动。
import { askWill, recordWill, lastActivityFrom } from '../src/autonomous/autonomous-will-lib.js';
// 2026-12-08 需求账 + 骰子（shadow）：照 wake-score 的老路先攒样本，再决定是否让骰子说话。
import { tickNeeds, readNeeds, rollDesire, recordDesireShadow, satisfyNeed, needSummary } from '../src/autonomous/autonomous-needs-lib.js';
// 2026-12-08 什么时候醒：事件驱动 + Hawkes 自激重尾采样，不再固定 30 分钟一跳。
import { sampleGap, waitForWake, latestEventAt, currentIntensity } from '../src/autonomous/autonomous-clock-lib.js';
// 2026-12-09 注意力第 1 处：她开始做一件事 → 写 focus；做完 → 清掉。
import { beginFocus, endFocus, sweepStaleFocus } from '../src/autonomous/autonomous-attention-lib.js';
// ② 每日反思回写（2026-12-08）：影子期只落盘不注入。
import { runDailyReflection } from '../src/autonomous/autonomous-reflect-lib.js';
import { execFileSync } from 'node:child_process';
import { presenceForHeartbeat } from '../src/autonomous/autonomous-presence-input-lib.js';
// C8 自发时段（影子）：用这里的真实 presence / 空闲时长记账，不用桥接里猜的。
import { shadowTick } from '../src/self/self-spontaneous-lib.js';
import { readUsage } from '../src/experience/experience-feedback.js';
// 阶段 1（2026-12-05）：独处是「她去了电脑里」，不是另一个克隆。
// scheduler 真跑时把场所 / presence / EXECUTE 三信号写成运行态事件。
import {
  noteVenue as noteRuntimeVenue,
  notePresence as noteRuntimePresence,
  noteActivity as noteRuntimeActivity,
  auditActionToText
} from '../src/runtime/runtime-event-bridge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 2026-12-18：旧桥移植内部插件期间，bridge-parked.off 在位则退出，不跑自主心跳。
if (fs.existsSync(path.join(ROOT, 'state', 'bridge-parked.off'))) { console.log('[scheduler] bridge parked, exit'); process.exit(0); }
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const dry = has('dry') || (!has('once') && !has('loop'));
const once = has('once');
const loop = has('loop');
const forceAway = has('away');
// 常驻分支会把它换成「打屏 + 自己落盘」的 logger（见 main），单次运行仍只打屏。
let line = (s = '') => process.stdout.write(`${s}\n`);

function readCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); }
  catch { return {}; }
}

const cfg = readCfg();
const sc = resolveSchedulerConfig(cfg);
const stateDir = path.join(ROOT, 'state');
const claimFile = path.join(stateDir, 'scheduler-claims.json');
const hopsFile = path.join(stateDir, 'scheduler-hops.json');
const presenceFile = path.join(stateDir, 'presence.json');

function readHops(at = Date.now()) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(hopsFile, 'utf8')); }
  catch { raw = { hops: 0, idleRounds: 0, restStreak: 0 }; }
  // autoloop TTL 按天归零：旧状态无 day 或跨天 → 重新计数，避免撞 8 后永久熔断停摆。
  // 节律预算：顺带按经过时间补 credit（白天快、夜间慢，最多攒 burst 点）。
  return refillCredit({ state: rolloverHops(raw, at), at, cfg: sc });
}
function writeHops(v) {
  fs.mkdirSync(stateDir, { recursive: true });
  // day 必须落盘保留，否则 readHops 每次都当「无 day = 新的一天」归零，
  // hops 永远停在 1、连歇永远清 0，熔断/防躺平语义全失效。
  const day = v.day ?? new Date().toISOString().slice(0, 10);
  fs.writeFileSync(hopsFile, JSON.stringify({ ...v, day }), 'utf8');
}
async function heartbeat(at = Date.now()) {
  // 2026-12-14：先把"账没结"的 focus 结掉。动作超点 10 分钟（attention 失效线）还没收尾的，
  // 补一个 endedAt —— 不结的话，同一件事会在影子账本里被记成几百次"她还在忙"。
  // dry 不写状态文件，跳过。
  if (!dry) {
    try {
      const sw = sweepStaleFocus({ root: ROOT, cfg, at });
      if (sw.settled) line(`focus 自动结账：「${sw.title || ''}」（原定 ${new Date(sw.expectedEnd).toISOString()} 就到点，一直没收尾）`);
    } catch { /* 结账失败不影响心跳 */ }
  }
  // 真实输入判定：Windows GetLastInputInfo + 锁屏 + 桥接回合在途，不再写死 AWAY。
  // --away 保留强制口（测试/彩排用）；dry 不写 presence 状态文件。
  const pv = await presenceForHeartbeat({ cfg, deps: {}, at, stateFile: presenceFile, dry, forceAway });
  const presence = pv.state;
  const hv = readHops(at);
  const moodState = resolveMood({ root: ROOT, cfg, at });
  const mood = moodState.mood;
  // 2026-12-08：mood / credit 只作为「给她看的素材」，不再当配额拦她——
  // 能不能动由她自己说（askWill），这里只保留安全阀：总闸 / hops 熔断 / 空转门禁 / presence。
  const d = decideTick({ hops: hv.hops, presence, enabled: sc.enabled, cfg: sc, at, idleRounds: hv.idleRounds, restStreak: hv.restStreak ?? 0 });
  line(`心跳 ${new Date(at).toISOString()} ｜ 总闸 ${sc.enabled ? '开' : '关'} ｜ presence=${presence} ｜ hops=${hv.hops}/${sc.maxHops} ｜ 节律点=${Number(hv.credit).toFixed(2)} ｜ 空转轮=${hv.idleRounds} ｜ 连歇=${hv.restStreak ?? 0} ｜ mood=${mood.toFixed(2)}(${moodState.source === 'emotion' ? '真情绪' : '哈希回退'})`);
  line(`  判定: ${pv.why} ｜ 信号源 [${pv.sources.join(',') || '无'}]${pv.forced ? ' ｜ 强制' : ''}${pv.idleMs ? ` ｜ 空闲 ${Math.round(pv.idleMs / 60000)}min` : ''}`);
  line(`决策: ${d.tick ? 'TICK' : 'SKIP'} ｜ ${d.reason}`);

  // C8 自发时段（影子）：只记「这会儿会不会触发、会派哪件事」，一个动作都不执行。
  // 必须用这一跳的真实 presence / 空闲时长——桥接里没有 presence 采集，硬写 AWAY 会让
  // 影子数据系统性偏乐观（2026-12-06 收尾时发现的偏差）。dry / --away 是假信号，不记。
  if (!dry && !pv.forced) {
    try {
      shadowTick(stateDir, {
        at, presence, idleMs: pv.idleMs,
        hasBadExperience: readUsage(stateDir).bad > 0, cfg
      });
    } catch (e) { line(`[自发影子] 记录失败（忽略）：${String(e?.message ?? e)}`); }
  }

  // ② 每日反思回写（2026-12-08）：每天至多一次，影子期只写 reflections.jsonl 不进 self.md。
  // 放在 tick 判定之前：她今天不动手，也可以在心里回看这几天。
  try {
    const a2c = resolveA2Config(cfg);
    const playground = a2c.playground
      ? (path.isAbsolute(a2c.playground) ? a2c.playground : path.resolve(ROOT, a2c.playground))
      : path.join(ROOT, 'playground');
    const rf = await runDailyReflection({
      root: ROOT, stateDir, playground, cfg, at, dry, log: (s) => line(s)
    });
    if (rf.ran) line(`[反思] ${rf.shadow ? '影子（只落盘不注入）' : '已回写 self'}：${(rf.items || []).join(' / ')}`);
    else if (!['disabled', 'dry', 'already-today', 'too-early', 'interval', 'no-source'].includes(String(rf.reason))) {
      line(`[反思] 跳过：${rf.reason}`);
    }
  } catch (e) { line(`[反思] 失败（忽略）：${String(e?.message ?? e).slice(0, 120)}`); }

  // 2026-12-08 生活弧线：每跳从真实经历账派生一次（只读 episodic，写 arcs.json）。
  // 只从非空 theme 且跨 ≥2 天、≥2 次的组才成弧，绝不现场编「人生故事」。dry 不写盘。
  let arcs = [];
  try {
    // 用 dry === true 而非裸 dry：后文「--away 强制口必须先于 dry 判断」的判据
    // 按字面量定位 dry 分支，这里提前出现同形写法会把那条红线判成失守。
    if (dry === true) {
      arcs = readArcs({ root: ROOT, cfg }).arcs || [];
    } else {
      const dr = deriveArcs({ root: ROOT, cfg, at });
      arcs = dr.arcs || [];
      if (dr.written && dr.written.ok === false) line(`[弧线] 写盘失败：${dr.written.reason}`);
    }
  } catch (e) { line(`[弧线] 派生失败（忽略）：${String(e?.message ?? e).slice(0, 100)}`); }
  const topArc = activeArc(arcs, at);
  if (topArc) line(`弧线: ${topArc.title}（${topArc.count} 次 / ${topArc.days} 天，最近 ${new Date(topArc.lastAt).toISOString().slice(0, 10)}）`);

  if (!d.tick) {
    // 空转轮累加（供空转门禁）；熔断/总闸关/在场不计入空转。
    // 自主选择「想歇」→ 连歇数 +1；静默只静默一轮，下轮重新评估（nextIdleState）。
    const s = nextIdleState({ idleRounds: hv.idleRounds, decision: d, restStreak: hv.restStreak ?? 0 });
    // 2026-12-08 修：任何 SKIP 都要落盘，不只 silent/rest。原先「节律预算不足」的 SKIP
    // 不写盘 → day/lastRefillAt 停在昨天 → 下次心跳又判跨天、把补点起点拨到此刻，
    // credit 永远补不上（实测 12-08 00:00 起全天 0 动作）。写一次即翻篇，之后正常攒点。
    writeHops({ ...hv, ...s, lastRefillAt: at });
    return { tick: false, rest: !!d.rest, reason: d.reason };
  }
  // 强制 --away 只用于彩排/测试信号，绝不借它绕过真实判定去真写审计。
  if (pv.forced) {
    line('--away 强制推演：信号是假的，不写盘。真跑去掉 --away（真实在场判定会自动拦）。');
    return { tick: true, dry: true, forced: true };
  }
  if (dry) {
    line('dry-run：推演到底，不写盘。要真跑加 --once。');
    return { tick: true, dry: true };
  }

  // 阶段 1：真开跑 → 她去电脑里了（场所 + presence），写一份共享运行态。
  // cfg.socialV2.runtimeStateFile 可注入（测试/沙箱）；不配走默认路径。
  const runtimeFile = cfg?.socialV2?.runtimeStateFile;
  try {
    noteRuntimeVenue(runtimeFile, 'playground', { at, source: 'scheduler' });
    noteRuntimePresence(runtimeFile, presence, pv.why, { at, source: 'scheduler' });
  } catch (e) { line(`[运行态] 事件写入失败（忽略）：${String(e?.message ?? e)}`); }

  // 原子领取：同一 task 只允许一个 owner；过期自动接管。
  const task = 'autonomous-heartbeat';
  const claim = tryClaim({ file: claimFile, task, owner: `scheduler-${process.pid}`, at, ttlMs: sc.claimTtlMs });
  if (!claim.ok) {
    line(`领取: 跳过 ｜ ${claim.reason}`);
    return { tick: false, reason: claim.reason, code: claim.code };
  }
  line(`领取: ${claim.code} ｜ ${claim.reason}`);

  // T8 资源降频：执行前先采样，把电池 / CPU 写进 state/resource.json。
  // 采样失败不阻断心跳，但执行前的 resourceGate 会因快照缺失/过期而 fail-closed。
  const rc = resolveResourceConfig(cfg);
  if (rc.enabled) {
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'autonomous-resource.mjs'), '--write'], {
        cwd: ROOT, timeout: 30000, windowsHide: true, encoding: 'utf8'
      });
    } catch (e) {
      line(`资源采样失败（执行前闸门将 fail-closed）：${String(e?.message ?? e)}`);
    }
  }

  // 执行走 A2Runner（不自己造执行逻辑）。
  // presence 必须原样透传心跳判定结果：在场(PRESENT/SUSPECT)只许安静动作，
  // 真离场(AWAY)才许可侵入动作。绝不写死 AWAY 绕过门控。
  const runner = new A2Runner({ root: ROOT, cfg });
  // P0 便签去模板化（2026-12-07）：只在「这一跳真要写便签」时调一次小模型。
  // 失败 / 超时 / 污染 → 回退模板，绝不阻塞自主循环，也不改审计与经历账。
  // 素材先备好：主题与旧记忆既给她做「想不想」的判断，也复用给正文。
  // P2：创作回路开时，创作主题优先做本轮素材（默认关 → creativeTheme 返回 null → 行为不变）。
  const theme = creativeTheme({ root: ROOT, cfg, at }) || pickTheme(ROOT, cfg);
  const recentThemes = readEpisodes(ROOT, cfg).slice(-3).map((e) => e.theme).filter(Boolean);
  const recallCfg = resolveRecallConfig(cfg);
  let recallMemories = [];
  if (recallCfg.enabled) {
    const query = [theme?.text, recentThemes.join(' ')].filter(Boolean).join(' ');
    try { recallMemories = retrieveMemories({ root: ROOT, cfg, query, at, topK: recallCfg.topK }); } catch { recallMemories = []; }
  }
  if (recallMemories.length) line(`检索: 命中 ${recallMemories.length} 条旧记忆（${recallMemories.map((m) => m.source).join('/')}）`);

  // 需求账先算：她的「困」来自真实 fatigue + 夜间作息（她自己的作息系统），
  // 只作为素材喂给意愿——不是我们按钟点替她禁言。
  const nt = tickNeeds({
    root: ROOT, cfg, at, emotions: moodState.emotions,
    // 合成口径：主观困倦 vs 客观负荷取高——只看主观值会被聊天压低，她会「明明很累却不想歇」。
    effectiveFatigue: Math.max(Number(moodState.emotions?.fatigue) || 0, Number(moodState.fatigueLoad) || 0)
  });
  const needsText = needSummary(nt.needs);

  // 2026-12-08 意愿层：这一跳做不做、做什么、在哪儿做，由她自己说。
  // 不再用 credit / mood / 计划队列替她决定——那是「我们限制她」，看起来就像按频率打卡。
  const groupIdCfg = String(cfg?.autonomous?.social?.groupId ?? '').trim();
  const will = await askWill({
    at, cfg, emotions: moodState.emotions, theme, arc: topArc, memories: recallMemories,
    lastActivityAt: lastActivityFrom({ root: ROOT, cfg }),
    group: groupIdCfg ? { id: groupIdCfg, name: '', quiet: true } : null,
    needsText,
    log: (s) => line(`[意愿] ${s}`)
  });
  recordWill({ root: ROOT, cfg, at, will });
  line(`意愿: ${will.want}${will.what ? ` ｜ ${will.what}` : ''}${will.why ? ` ｜ ${will.why}` : ''}（${will.source}）`);

  // 需求账 + 骰子（shadow）：这一轮只记账，不改变行为。
  // 成熟做法来自本库 20261122-worth-block-followup：骰子说了算，评分器只给否决权。
  // 先攒样本，拿数据再决定切不切 live（shadow:true 时行为完全不变）。
  try {
    const desire = rollDesire({ at, needs: nt.needs, emotions: moodState.emotions, lastTalkAt: 0, cfg });
    line(`需求: ${needsText} ｜ 骰子 ${desire.roll.toFixed(2)}/${desire.chance.toFixed(2)} → 本该 ${desire.would}${desire.veto.length ? `（被拦：${desire.veto.join('/')}）` : ''}`);
    recordDesireShadow({ root: ROOT, cfg, at, needs: nt.needs, desire, actual: will.want });
  } catch (e) { line(`需求账失败（忽略）：${String(e?.message ?? e).slice(0, 80)}`); }

  // 她说不想动 → 这一轮真的不动。这是她的决定，不是被闸门拦下。
  if (will.want === 'rest') {
    appendAudit(stateDir, {
      module: 'intent', event: 'REST',
      detail: { reason: `她选择待着${will.why ? `：${will.why}` : ''}`, will: 'rest', source: will.source }
    }, { at });
    writeHops({ ...hv, lastRefillAt: at });
    try { satisfyNeed({ root: ROOT, cfg, at, need: 'rest' }); } catch { /* 账本失败不影响主流程 */ }
    line('自主: 她这轮不想动（不是被拦，是她自己选的）');
    return { tick: true, will, byWill: true };
  }

  // 群聊是她的活动地点之一：她说想去就去，不再走另一套审批。
  // 深夜也不例外——她困了自然会想歇（rest 由真实 fatigue + 作息抬起来），
  // 我们不再按钟点替她静音，那样等于又把她管成工具人。
  if (will.want === 'talk') {
    // P1：本轮"想说的事"先入 outbox 留痕（事件源之一）。总闸没开时 enqueue 仍写队列，
    // 但发送完全由 socialGate + outbox drainGate 决定——只攒不发，绝不默认外发。
    const socialTarget = `group:${String(cfg?.autonomous?.social?.groupId ?? '').trim()}`;
    try {
      enqueueOutbox({
        root: ROOT, cfg, at,
        event: { kind: 'experience', reason: String(theme?.text ?? '心跳'), text: String(will.what ?? ''), target: socialTarget },
        log: (s) => line(`[outbox] ${s}`)
      });
    } catch { /* outbox 失败不影响主流程 */ }

    // 她在哪儿（2026-12-14）：不是禁言，是一个人只有一个身体——被叫走就先去、走前说一句。
    const turn = privateTurn({ root: ROOT, now: at });
    const settled = settleWhere({ root: ROOT, cfg, now: at, privateBusyAt: turn });
    if (settled.moved) line(`[所在] 挪到 ${settled.where}`);
    if (settled.line) {
      const bye = await maybeSocialPost({
        root: ROOT, cfg, at, runner, text: settled.line, emotions: moodState.emotions, skipWhere: true,
        context: { presenceText: presence === 'AWAY' ? '主人不在电脑前' : '主人在电脑前' },
        log: (s) => line(`[转场] ${s}`)
      });
      if (bye.posted) line(`[转场] 群里说了：${settled.line}`);
    }
    let sp = await maybeSocialPost({
      root: ROOT, cfg, at, runner, text: will.what, emotions: moodState.emotions,
      context: { presenceText: presence === 'AWAY' ? '主人不在电脑前' : '主人在电脑前' },
      log: (s) => line(`[社交] ${s}`)
    });
    // 她这轮没想好说什么 → 看 outbox 有没有攒着、且闸门放行的旧事可说。
    if (!sp.posted && !String(will.what ?? '').trim()) {
      try {
        const due = pickOutboxDue({ root: ROOT, cfg, at });
        if (due.ok && due.item.text) {
          const retry = await maybeSocialPost({
            root: ROOT, cfg, at, runner, text: due.item.text, emotions: moodState.emotions,
            context: { presenceText: presence === 'AWAY' ? '主人不在电脑前' : '主人在电脑前' },
            log: (s) => line(`[社交·outbox] ${s}`)
          });
          if (retry.posted) {
            markOutboxSent({ root: ROOT, cfg, ids: [due.item.id], outcome: 'ok', at });
            sp = retry;
          }
        }
      } catch { /* outbox 降级失败不影响主流程 */ }
    }
    if (sp.posted) {
      line(`社交: 她在群里说了一句（${sp.text}）`);
      writeHops({ ...hv, lastRefillAt: at });
      try { satisfyNeed({ root: ROOT, cfg, at, need: 'social' }); } catch { /* 账本失败不影响主流程 */ }
      return { tick: true, will, social: sp };
    }
    line(`社交: 没发成（${sp.reason}），这轮改成自己做点小事`);
    will.what = '';
  }

  // 她说想做点小事（或群聊没发成）→ 交给 A2 动作池，正文用她自己的话打底。
  let noteContent = null;
  let observation = null;
  let previewAction = null;
  if (d.tick) {
    try {
      const intentCfg = resolveIntentConfig(cfg);
      previewAction = runner.pickAction({
        decision: { intrusiveAllowed: d.intrusiveAllowed && Number(pv.idleMs ?? 0) >= intentCfg.idleMs },
        at
      });
      const presenceText = presence === 'AWAY' ? '主人不在电脑前，机器空着' : '主人在电脑前，你只做不抢窗口的小事';
      // S1：能力条目按「这一跳的动作 + 当前主题」挑相关几条；挑不出来给空串，不硬塞清单。
      let capabilities = '';
      try { capabilities = buildCapabilityBlock({ root: ROOT, cfg, action: previewAction, theme, at }); } catch { capabilities = ''; }
      const context = { presenceText, recentThemes, recall: recallMemories, arc: topArc || null, will: will.what || '', capabilities };
      if (previewAction === 'write_playground') {
        const note = await generateNoteContent({ at, theme, cfg, context, log: (s) => line(`[便签] ${s}`) });
        if (note.ok) { noteContent = note.text; observation = note.text; }
        else line(`便签正文: 回退模板（${note.reason}）`);
      } else {
        const obs = await generateObservation({ action: previewAction, at, theme, cfg, context, log: (s) => line(`[观察] ${s}`) });
        if (obs.ok) observation = obs.text;
        else line(`观察: 回退事实句（${obs.reason}）`);
      }
    } catch (e) {
      line(`正文生成异常，回退模板/事实句（${String(e?.message ?? e).slice(0, 80)}）`);
    }
  }
  // 2026-12-09 注意力第 1 处（A2 动作执行处）：
  // 她真开始做一件事时写下 focus，做完就清掉。投入度只认她自己说的（will.invest）——
  // 她没给就记 null，代码不替她填；没有投入度的 focus 只能让裁决回 ask，不能假装知道。
  let focusOn = null;
  try {
    focusOn = beginFocus({
      root: ROOT,
      cfg,
      activity: previewAction || 'autonomous-action',
      title: will.what || '',
      cost: (will.invest === null || will.invest === undefined) ? null
        : (Number.isFinite(Number(will.invest)) ? Number(will.invest) : null),
      at
    });
  } catch { focusOn = null; }
  let r;
  let didIt = false;
  try {
    r = runner.runOnce({ presence: { state: presence, idleMs: pv.idleMs }, at, noteContent, observation, recall: recallMemories });
    didIt = r?.execution?.outcome === 'ok';
  } finally {
    // 2026-12-10 修：原来不管成没成都立刻清 focus，于是 focus 只活几秒钟，
    // 消息来的时候永远读到「她手头没事」，注意力一处等于没接。
    // 现在：她真做成了 → focus 留到下一次心跳覆盖或自然到期（默认 15 分钟），
    // 这期间来消息才有得问「要不要放下」；没做成/异常 → 立刻清，别让她「在忙」没发生的事。
    if (focusOn && !didIt) {
      try { endFocus({ root: ROOT, cfg, at: Date.now() }); } catch { /* 清 focus 失败不影响主循环 */ }
    }
  }
  // 她真动手了 → 好奇需求回落；没做成不回落（没满足就是没满足，不虚报）。
  if (will.want === 'do' && r?.execution?.outcome === 'ok') {
    try { satisfyNeed({ root: ROOT, cfg, at, need: 'curiosity' }); } catch { /* 账本失败不影响主流程 */ }
  }
  const auditFile = path.join(stateDir, 'audit.jsonl');
  let lines = 0;
  try { lines = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).length; } catch { /* 0 */ }
  // TTL 跳数（2026-12-07 改）：只统计「真派了活且执行成功」的次数，不再按心跳次数累加。
  // 原来每 30min 心跳都 +1，等于 8 次心跳（约 4h）就把一天额度烧完 → 下午起永久停摆。
  const didWork = r.decision.tick === true && r.execution?.outcome === 'ok';
  const nextHops = didWork ? hv.hops + 1 : hv.hops;
  // 节律点：真尝试了动作才扣 1 点（ok/denied/failed）；资源暂停、冻结、纯休息不扣。
  const attempted = r.decision.tick === true && r.decision.rest !== true
    && ['ok', 'denied', 'failed'].includes(String(r.execution?.outcome));
  const nextCredit = attempted ? Math.max(0, Math.round((Number(hv.credit ?? 0) - 1) * 1000) / 1000) : hv.credit;
  const idleNext = nextIdleState({
    idleRounds: hv.idleRounds,
    decision: { rest: r.decision?.rest === true },
    didWork,
    outcome: String(r.execution?.outcome ?? '')
  });
  writeHops({ hops: nextHops, credit: nextCredit, lastRefillAt: at, ...idleNext });
  // 阶段 1：独处 EXECUTE → activity。审计已有，只读它、白名单翻人话，
  // 路径 / target / reason / hash 一律不进正文（和共享日记同口径）。
  try {
    const rows = readAudit(stateDir);
    const exec = [...rows].reverse().find((x) => x?.event === 'EXECUTE' && x?.actor === 'autonomous-agent');
    const text = exec ? auditActionToText(exec.detail?.action) : '';
    if (text) noteRuntimeActivity(runtimeFile, text, { at, source: 'audit' });
  } catch (e) { line(`[运行态] activity 写入失败（忽略）：${String(e?.message ?? e)}`); }
  line(`执行: ${r.decision.tick ? 'TICK' : 'SKIP'} ｜ ${r.execution.outcome} ｜ ${r.events.join(' → ')}`);
  line(`审计: ${lines} 行 ｜ verifyAudit ${verifyAudit(stateDir).ok ? 'ok' : 'BROKEN'}`);
  line(`跳数: ${hv.hops}→${nextHops}（≥${sc.maxHops} 熔断）｜ 节律点: ${Number(hv.credit).toFixed(2)}→${Number(nextCredit).toFixed(2)} / 上限 ${sc.rhythm?.burst ?? '-'}`);
  if (r.execution?.action === 'write_playground') {
    line(`便签: ${noteContent ? `模型生成 ${noteContent.length} 字` : '模板（未生成）'}`);
  } else if (r.execution?.action) {
    line(`观察: ${observation ? `模型生成 ${observation.length} 字` : '事实兜底'} ｜ 一天记: ${r.execution?.journal?.ok ? '已写' : '未写'}`);
  }
  return { tick: true, result: r };
}

async function main() {
  const at = Date.now();
  if (loop) {
    // 日志自己落盘：换启动方式（手起/后台任务/守护）都留痕，排障不再靠猜。
    const logger = createLoopLogger({ file: path.join(ROOT, 'logs', 'autonomous-scheduler-loop.log') });
    if (logger.ok) line = logger.line;
    // PID 文件（2026-12-07）：给 autonomous-watchdog.mjs 判断「是否已在跑」，避免守护重复拉起。
    const pidFile = path.join(stateDir, 'scheduler-loop.pid');
    try { fs.writeFileSync(pidFile, String(process.pid), 'utf8'); } catch { /* 写不了就降级为无 PID 文件 */ }
    process.on('exit', () => {
      try { if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.unlinkSync(pidFile); } catch { /* 忽略 */ }
    });
    line(`常驻模式：按 heartbeat 周期唤醒，SIGINT/SIGTERM 退出。PID ${process.pid}`);
    const stop = () => { line('收到退出信号，停止循环。'); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const tick = async () => {
      const at = Date.now();
      try { await heartbeat(at); }
      catch (e) { process.stdout.write(`心跳异常：${String(e?.message ?? e)}\n`); }
      // 2026-12-08：不再固定节拍。间隔从 Hawkes 强度采样（重尾：可能几分钟、也可能几小时），
      // 期间只要 events.jsonl 来了新事件就提前醒（事件驱动）。6 小时兜底在 clock-lib 里。
      const lastAt = Math.max(lastActivityFrom({ root: ROOT, cfg }), latestEventAt({ root: ROOT, cfg }));
      // 2026-12-10（对齐 animat-agent）：驱力只调频，不设阈值。
      // 想做事/想说话的劲头减去「想歇着」的拖拽，决定这次念头来得早还是晚；
      // 做不做仍然是她自己在心跳里说了算。
      const nNow = readNeeds({ root: ROOT, cfg }).needs;
      const drive = Math.max(0, Math.min(1, Math.max(Number(nNow.social) || 0, Number(nNow.curiosity) || 0) - 0.5 * (Number(nNow.rest) || 0)));
      const gap = sampleGap({ at: Date.now(), cfg, lastAt, drive });
      line(`下次醒来: ${Math.round(gap / 60000)}min 内（事件率 ${(currentIntensity({ at: Date.now(), cfg, lastAt }) * 3600000).toFixed(2)}/h，有事件会提前醒）`);
      const w = await waitForWake({
        delayMs: gap,
        eventsFile: path.join(stateDir, 'autonomous', 'events.jsonl'),
        sinceAt: Date.now(),
        pollMs: 15000,
        // 2026-12-11 意图过滤：cfg 传进去，让 clock.intentFilter=false 能回退旧行为。
        cfg
      });
      if (w.reason === 'event') line(`被事件唤醒：${w.event?.kind || 'event'}（${w.event?.n || 1} 条）`);
      tick();
    };
    tick();
    return;
  }
  reclaimExpired({ file: claimFile, at });
  const r = await heartbeat(at);
  process.exitCode = r.dry || r.tick || r.code === 'CONFLICT' || r.code === 'ALREADY_HELD' ? 0 : 1;
}

main().catch((e) => { process.stdout.write(`启动异常：${String(e?.message ?? e)}\n`); process.exitCode = 1; });
