#!/usr/bin/env node
/**
 * 被冷落系统 · 端到端会话回放（2026-11-10 深水区）
 *
 * 为什么要这个脚本，而不是多加几条纯函数单测：
 *   上一轮已经把 outreachBackoffMs / buildOutreachNote / noteOutreachIdle 都测绿了，
 *   但「函数对」不等于「接线对」——真实链路是 bridge.js 把三个模块粘起来，
 *   只要粘的地方断一处（例如 tick 只写旧账本），单测照样全绿、线上照样没效果。
 *
 * 做法（不复制逻辑，跑真实源码）：
 *   · 从 src/bridge.js 精确切取 outreachNoteFor / evaluateOutreachGate 两个函数体，
 *     放进 vm 里执行；注入的是**真实** emotionStore（临时 JSON）与真实
 *     peopleEmotion（临时 SQLite），不是 stub。锚点漂移会当场 fail，不会静默空跑。
 *   · 同样切取 POST /api/socialV2/config 的真实合并片段，验证配置写回不再净化新字段。
 *   · 按时间轴回放一个完整私聊：主动发起 → 沉默 → 注记出现 → 退避拦下 →
 *     时间驱动 tick 进提示词 → 对方回复 → 立刻回暖。
 *
 * 纪律：只读 bridge.js 源码；不连 QQ、不碰生产 config/state、不重启、不建定时任务。
 * 用法：node scripts/test-outreach-e2e.mjs   （失败退出码 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  createEmotionStore,
  resolveEmotionConfig,
  buildOutreachNote,
  outreachBackoffMs
} from '../src/emotion/emotion-lib.js';
import { createPeopleEmotion } from '../src/emotion/emotion-people.js';
import { createEmotionDb } from '../src/emotion/emotion-db.js';
// 2026-12-15：配置写回片段搬进 console-routes-social-config.js，片段内会调 normalizeEmotion。
import { normalizeEmotion } from '../src/console-routes/console-routes-social-config.js';
import { createOutreachNoteFor } from '../src/bridge-outreach-note-for.js';
import { createEvaluateOutreachGate } from '../src/bridge-evaluate-outreach-gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 2026-12-15：POST /api/socialV2/config 的合并片段已搬 src/console-routes-social-config.js，
// 只读 bridge.js 会切不到（start=0）。改成拼全 src，锚点唯一性仍由 sliceOnce 保证。
import { readAllSrc } from './_src-all.mjs';
const bridgeSrc = readAllSrc().replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
const logs = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; logs.push(`  ✓ ${name}`); }
  else { fail++; logs.push(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
function section(title) { logs.push(`\n【${title}】`); }

// ─────────────────────────────────────────────────────────────────────────────
// 抽取工具：取真实源码，锚点不唯一就报错（防止测试悄悄退化成空跑）
// ─────────────────────────────────────────────────────────────────────────────
function sliceOnce(startMark, endMark, label) {
  const starts = bridgeSrc.split(startMark).length - 1;
  const ends = bridgeSrc.split(endMark).length - 1;
  if (starts !== 1 || ends !== 1) {
    console.log(`抽取失败 ${label}: start=${starts} end=${ends}`);
    process.exit(1);
  }
  const si = bridgeSrc.indexOf(startMark);
  const ei = bridgeSrc.indexOf(endMark, si);
  if (ei <= si) { console.log(`抽取失败 ${label}: 顺序异常`); process.exit(1); }
  return bridgeSrc.slice(si, ei);
}

// 2026-12-19：两个编排函数各自搬进了独立模块（bridge-outreach-note-for.js /
// bridge-evaluate-outreach-gate.js），再按老的「从 bridge.js 切一段」必然 start=0。
// 这里改成把两份真实现拼起来（判据不变：两个函数体与接线都必须在真实源码里见到）。
const orchestratorSrc = [
  fs.readFileSync(path.join(ROOT, 'src', 'bridge-outreach-note-for.js'), 'utf8'),
  fs.readFileSync(path.join(ROOT, 'src', 'bridge-evaluate-outreach-gate.js'), 'utf8'),
].join('\n').replace(/\r\n/g, '\n');
const configMergeSrc = sliceOnce(
  // 2026-12-15：缩进从 10 空格变 4 空格（搬进 console-routes-social-config.js），
  // 锚点不再带前导空白，唯一性仍由 sliceOnce 校验。
  'const merged = { ...current, ...body };',
  'if (merged.autoReplyCheckMs !== undefined)',
  '配置写回合并片段'
);

// ─────────────────────────────────────────────────────────────────────────────
// 【A】配置写回净化：修根因（浅合并），不是另起一段绕开
// ─────────────────────────────────────────────────────────────────────────────
section('A · 配置写回：真实合并片段');
{
  // 2026-12-15：修复已从「handler 内联块」抽成顶层 normalizeEmotion（12-14 重构）。
  // 所以「含修复」要两处同时成立：片段里真的调了它，且它真身里是浅合并而不是整体覆盖。
  check('切到的确实是含修复的真实源码',
    configMergeSrc.includes('normalizeEmotion(merged, current, body)')
    && /merged\.emotion = \{ \.\.\.curE, \.\.\.bodyE \}/.test(normalizeEmotion.toString()));
  const current = {
    enabled: true,
    emotion: {
      enabled: true,
      includeInPrompt: true,
      promptThreshold: 30,
      outreach: { enabled: true, maxIgnored: 3, recoverMs: 21600000 }
    },
    tools: { reply: true }
  };
  const body = { emotion: { enabled: true, includeInPrompt: true, promptThreshold: 42 } };

  // 对照：旧写法会静默吞掉未知子段（这正是之前 outreach 消失的根因）
  const oldMerged = { ...current, ...body };
  check('旧写法确实会净化 outreach（对照成立）', oldMerged.emotion.outreach === undefined);

  // 2026-12-15：合并片段搬进 console-routes-social-config.js 后，片段里会调同文件的
  // normalizeEmotion；vm 里必须注入，否则跑真实片段直接 ReferenceError。
  const ctx = vm.createContext({ current, body, normalizeEmotion });
  vm.runInContext(configMergeSrc + '\nglobalThis.__merged = merged;', ctx);
  const m = ctx.__merged;
  check('真实片段保留了 outreach 子段', m.emotion?.outreach?.maxIgnored === 3, JSON.stringify(m.emotion));
  check('本次提交的字段照常生效', m.emotion.promptThreshold === 42);
  check('未被提交的其他顶层段不受影响', m.tools.reply === true);

  // body.emotion = null 的畸形提交：不能把现有情绪配置清空
  const ctx2 = vm.createContext({ current, body: { emotion: null }, normalizeEmotion });
  vm.runInContext(configMergeSrc + '\nglobalThis.__merged = merged;', ctx2);
  check('畸形提交不清空现有 emotion', ctx2.__merged.emotion?.outreach?.maxIgnored === 3);
}

// ─────────────────────────────────────────────────────────────────────────────
// 【B/C】真实编排函数 + 真实两套账本，回放完整私聊
// ─────────────────────────────────────────────────────────────────────────────
section('B/C · 真实编排函数与会话回放');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'outreach-e2e-'));
let people = null;
try {
  check('切到的确实是真实的注记与闸门函数',
    orchestratorSrc.includes('function evaluateOutreachGate(') &&
    orchestratorSrc.includes('peopleEmotion.applyMoodDeltas'));

  const emotionFile = path.join(tmp, 'emotion.json');
  const dbFile = path.join(tmp, 'emotion.sqlite');
  // 直接吃生产配置，避免测试里手写一份副本、参数悄悄漂移还全绿。
  // 2026-12-23（审查挑出）：config.json 不入库，干净检出/CI 上读不到 → 本段整体 SKIP，
  // 别让「环境缺失」记成产品缺陷（catch 里认 SKIP: 前缀）。
  const cfgPath = path.join(ROOT, 'config.json');
  if (!fs.existsSync(cfgPath)) throw new Error('SKIP:没有 config.json（不入库，干净检出/CI 常态），B/C 回放段跳过');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  check('生产配置 emotion.outreach 12 项就位',
    Object.keys(cfg.socialV2?.emotion?.outreach || {}).length === 12);
  const ecfg = resolveEmotionConfig(cfg);
  const oc = ecfg.outreach;
  const baselineLonely = Number(ecfg.baseline.lonely);

  const store = createEmotionStore(emotionFile);
  people = createPeopleEmotion({ dbPath: dbFile, getConfig: () => cfg, log: () => {} });
  check('情绪主账本 SQLite 可用（否则端到端无意义）', people.available === true);

  // 2026-12-19：两个编排函数已各自成为工厂（createOutreachNoteFor / createEvaluateOutreachGate），
  // 直接吃真工厂，比在 vm 里 eval 源码更接近线上（vm 那套还要剥 export、猜闭包变量）。
  // 亲密度三件套只在「确实要退避」的分支用到，这里给同形状的最小实现，非退避路径完全不走它们。
  // 2026-12-27：socialV2 状态改成可变量——新增的 hasPendingInbound 判据要读 st.unread，
  // 断言得能在同一次运行里切换「有未读 / 没未读」。默认 {} 与旧行为一致（等于没有未读）。
  let socialState = {};
  const api = {
    outreachNoteFor: createOutreachNoteFor({
      log: () => {}, buildOutreachNote, emotionStore: store, peopleEmotion: people,
    }),
    evaluateOutreachGate: createEvaluateOutreachGate({
      outreachBackoffMs,
      intimacyCurrentOfV2: (tone, score) => Number(score) || 0,
      backoffRatioFor: () => 1,
      resolveIntimacyEmotionConfig: () => ({ intimacy: {} }),
      getSocialV2State: () => socialState,
      intimacyDetailOfV2: () => ({ score: 0 }),
      isOwnerPrivateKey: (k) => String(k) === 'private:0',
      emotionStore: store,
      cfg,
    }),
  };

  const key = 'private:20001';
  const other = 'private:20002';
  const t0 = Date.now();
  const T = (ms) => t0 + ms;
  const MIN = 60 * 1000;
  const noteAt = (at) => api.outreachNoteFor(key, ecfg, at);
  const gateAt = (at, messages = ['在吗'], replyTo = null, k = key) =>
    api.evaluateOutreachGate(k, messages, replyTo, oc, at);

  // 1) 首次主动发起：放行，并记一次发起（sendMessagesV2 的真实动作）
  const g0 = gateAt(T(0));
  check('首次主动发起放行', g0.hold === false && g0.reason === 'initiative', JSON.stringify(g0));
  store.markOutreachInitiation(key, T(0));

  // 2) 零误伤：刚发完 / 对方正在打字，不出现被冷落文本
  check('刚发完 1 分钟不出现被冷落', noteAt(T(1 * MIN)) === '');
  check('回复消息永不拦', gateAt(T(1 * MIN), ['我在'], 'msg-123').hold === false);

  // 3) 第一次没回，过了合理回复时间：感受出现（纯文本，不拦任何消息）
  const t4 = T(4 * MIN);
  const note1 = noteAt(t4);
  check('4 分钟后出现「讪讪」', note1.includes('讪讪'), note1);
  check('注记是纯提示词、不带任何发送拦截', gateAt(t4, ['在吗'], 'msg-9').hold === false);

  // 4) 行为那一半：第一次没回就指数退避拦下，且冷却窗口内不累加计数
  const gBack = gateAt(t4, ['还在吗']);
  check('第一次没回后退避拦下', gBack.hold === true && gBack.reason === 'backoff', JSON.stringify(gBack));
  check('退避时长等于 base', gBack.wait === oc.baseBackoffMs);
  store.markOutreachHeld(key, cfg, t4); // sendMessagesV2 真实动作
  check('冷却内被拦不累加 coldStreak', store.getOutreach(key, t4).coldStreak === 1);

  // 4b) 2026-12-27 架构修：判据改认「有没有还没被回的消息」，不再依赖 recordInboundAt 记账。
  //     现场是 12:36 那条走 staleUnread 兜底入站、没落账，导致 lastInboundAt 停在昨天，
  //     她的每一次回复都被判成「凭空主动找话」按住。
  {
    const k2 = 'private:20003';   // 新 peer：lastInboundAt=0，必然满足 isInitiative 的时间条件
    store.markOutreachInitiation(k2, T(0));   // 造出 coldStreak=1（有退避时长）
    socialState = { unread: [{ seq: 1, text: '吃你这个能顶饱嘛' }] };
    const gUnread = gateAt(T(60 * MIN), ['我在'], null, k2);
    check('有未读时不算主动发起（has-pending-inbound）',
      gUnread.hold === false && gUnread.reason === 'has-pending-inbound', JSON.stringify(gUnread));
    socialState = { unread: [] };
    // 拍一拍不是「一句要回的话」：它进 unread 只为唤醒她看一眼。不过滤的话，
    // 只戳不说话的人每戳一次就重开一个可发送回合（审查 2026-12-27 指出）。
    socialState = { unread: [{ seq: 1, kind: 'poke', text: '[拍一拍] 某人 拍了拍 我' }] };
    const gPoke = gateAt(T(1 * MIN), ['在吗'], null, k2);
    check('只有拍一拍不算有人在等我回（退避照常生效）',
      gPoke.hold === true && gPoke.reason === 'backoff', JSON.stringify(gPoke));
    socialState = { unread: [] };
    // 时间要落在退避窗口内（k2 刚在 T(0) 记过发起，lastOutboundAt=T(0)）；
    // 拿 T(60*MIN) 会跑出窗口，elapsed >= wait 本来就不该 hold —— 那是判据是对的，不是漏网。
    const gNoUnread = gateAt(T(1 * MIN), ['在吗'], null, k2);
    check('未读清空后退避恢复生效',
      gNoUnread.hold === true && gNoUnread.reason === 'backoff', JSON.stringify(gNoUnread));
    socialState = {};
    const gNoState = gateAt(T(1 * MIN), ['在吗'], null, k2);
    check('状态里没有 unread 字段时退回原判据（不误拦也不误放）',
      gNoState.hold === true && gNoState.reason === 'backoff', JSON.stringify(gNoState));
  }

  // 4c) 真实生产方形状核对（审查 ecf9ab5e 指出：夹具手写 kind:'poke' 只能证明闸认这个形状，
  //     证明不了真实入队会产出它）。这里直接对着写拍一拍条目的那个函数读源码核对。
  {
    const pokeSrc = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'bridge-append-social-v2-poke.js'),
      'utf8');
    const objStart = pokeSrc.indexOf('const msg = {');
    const objEnd = objStart >= 0 ? pokeSrc.indexOf('};', objStart) : -1;
    const literal = objStart >= 0 && objEnd > objStart ? pokeSrc.slice(objStart, objEnd) : '';
    check('真实 poke 条目带 kind 字段且值就是 poker 字符串', /kind:\s*'poke'/.test(literal));
    check('同一份源码确实把它 push 进 unread', /st\.unread\.push\(msg\)/.test(pokeSrc));
  }

  // 5) ★ 核心：tick 必须真的进提示词读取的主账本，而不只是旧 JSON 账本
  const db = createEmotionDb(dbFile, { readOnly: true, log: () => {} });
  const mood1 = db.loadMoodRecord();
  check('tick 已同步进 SQLite 整体心情账本', !!mood1 && Number(mood1.emotions.lonely) > baselineLonely,
    `lonely=${mood1?.emotions?.lonely} baseline=${baselineLonely}`);

  // 6) 歇过一个冷却周期，第二次 tick：数值应在提示词里真的看得见
  const t34 = T(34 * MIN);
  const note2 = noteAt(t34);
  check('连着没回会落寞', note2.includes('落寞') || note2.includes('讪讪'), note2);
  const mood2 = db.loadMoodRecord();
  const delta = Number(mood2.emotions.lonely) - baselineLonely;
  check('两次 tick 后孤独达到整体心情注记阈值', delta >= 10, `delta=${delta}`);
  const line = people.emotionLine({ qq: '20001', at: t34 });
  check('★ 真实情绪行出现「有点孤单」（数值→提示词链路打通）', line.includes('有点孤单'), line.slice(0, 180));

  // 7) 群聊不拦、按会话隔离
  check('群聊不拦', gateAt(t34, ['大家早'], null, 'group:777').hold === false);
  check('按会话隔离：另一个人不受影响', store.getOutreach(other, t34).coldStreak === 0);

  // 8) 对方回一条：注记立刻消失、闸门不再拦、idle 心跳停止
  const tReply = T(36 * MIN);
  store.recordInboundAt(key, tReply);
  check('对方回复后注记立刻消失', noteAt(tReply + 1000) === '');
  check('对方回复后闸门不再 hold', gateAt(tReply + 1000).hold === false);
  check('对方回复后 coldStreak 清零', store.getOutreach(key, tReply + 1000).coldStreak === 0);
  const mood3 = db.loadMoodRecord();
  check('回复后 idle 心跳不再抬孤独', Number(mood3.emotions.lonely) <= Number(mood2.emotions.lonely) + 0.001,
    `${mood2.emotions.lonely} -> ${mood3.emotions.lonely}`);

  // 9) 软恢复：重新冷落一次，歇够 recoverMs 后愿意再主动找一次。
  //    注意第 8 步的「对方回复」已把 heldAt 清零，若直接复用它，
  //    tryRecoverOutreach 压根不会被走到 —— 那等于没测到软恢复。
  store.markOutreachInitiation(key, tReply + MIN);
  store.markOutreachHeld(key, cfg, tReply + 2 * MIN);
  const heldAt = store.getOutreach(key, tReply + 2 * MIN).heldAt;
  check('重新冷落后确实进入长歇', heldAt > 0);
  const tRecover = heldAt + oc.recoverMs + MIN;
  const gRecover = gateAt(tRecover);
  check('歇够后真能软恢复并重新主动', gRecover.hold === false, JSON.stringify(gRecover));
  check('恢复后 backoff 归零', outreachBackoffMs(store.getOutreach(key, tRecover).coldStreak, oc) === 0);

  db.close();
} catch (err) {
  if (String(err && err.message || '').startsWith('SKIP:')) {
    logs.push(`  SKIP ${String(err.message).slice(5)}`);
  } else {
    fail++;
    logs.push(`  ✗ 回放过程抛异常 — ${err && err.stack ? err.stack : err}`);
  }
} finally {
  try { people?.close?.(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(logs.join('\n'));
console.log(`\n端到端回放：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
