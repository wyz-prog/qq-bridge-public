// M4 真实账户执行器：把已验证的 MVP 闭环接到 A2 账户 + 真实游乐场。
// 复用 executeAction/kill/audit（冻结双检、策略闸门、白名单、maxBytes、哈希链），
// 只新增：A2 配置解析、专用账户 fail-closed、总闸、Runner 编排。
// 默认 enabled=false；真实写盘需显式打开总闸并由调用方确认。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
// P2 真跑能力：draw 走本机 Agnes 账号池（与 QQ 生图同源，2026-12-10 从 pollinations 切回）；
// sing 走 RVC 专用解释器 D:/python.exe。两个能力只在 creative.enabled=true 且 dryRun=false 时才被 executor 调用。
const CREATIVE_PY = 'D:/python.exe';
// Agnes 的 POST/下载要拿 body/headers 与自定义超时，包一层带 options 的 fetch。
async function realFetch(url, options = {}) {
  const ctl = new AbortController();
  const ms = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60000;
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers: options.headers || undefined,
      body: options.body || undefined,
      signal: ctl.signal
    });
    return { ok: res.ok, status: res.status, json: () => res.json(), arrayBuffer: () => res.arrayBuffer() };
  } finally { clearTimeout(timer); }
}
async function realRunCmd(script, args) {
  const { stdout } = await execFileAsync(CREATIVE_PY, [script, ...(args || [])], {
    // 2026-12-14：唱歌脚本原来限核（BelowNormal + 8 核）会拖长耗时，
    // 300 秒容易卡到超时；放宽到 600 秒，唱一首 60 秒歌留足余量。
    cwd: path.dirname(script), windowsHide: true, timeout: 600000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
  });
  return stdout;
}
import { checkAction as _checkAction, resolvePolicyConfig, actionIntrusiveness } from './autonomous-policy-lib.js';
import { decideIntent, buildIntent, resolveIntentConfig, chooseAction, hashIndex } from './autonomous-intent-lib.js';
import { createKillSwitch } from './autonomous-kill-lib.js';
import { executeAction, homecoming, DEFAULT_EXECUTORS, notePreview } from './autonomous-exec-lib.js'
// 2026-12-14「不添堵」：重动作走单车道，占不到就排队等下一跳，不取消。
import { acquireHeavyLane, releaseHeavyLane, isHeavyAction } from './autonomous-lane-lib.js';
// 2026-12-09 注意力第 1 处：她开始做一件事时记 focus（投入度由她自己给）。
import { createEgressExecutors, isEgressAction } from './autonomous-egress-exec-lib.js';
// 2026-12-10 本体化 P2：创作回路（draw/sing）执行器。默认 creative.enabled=false，
// 执行器并入表但不进动作池——只有显式派到 draw/sing 且策略白名单放行时才跑。
import { createCreativeExecutors, planCreative, recordCreative, patchCreativeTarget, creativeTheme as _creativeTheme } from './autonomous-creative-lib.js';
// 2026-12-10：draw 真跑通道改走本机 Agnes 账号池（pollinations 免费额度耗尽）。
import { generateAgnesImage } from './autonomous-agnes-image-lib.js';
// 2026-12-10：第 2 条实装路线——魔搭 ModelScope（复用 ms-pool 三账号，异步任务制）。
import { generateMSImage } from './autonomous-modelscope-image-lib.js';
import { readPool } from '../ms-pool.js';
// 2026-12-10：第 3 条实装路线——智谱 CogView（复用桥接 ZHIPU_API_KEY，同步协议）。
import { generateZhipuImage } from './autonomous-zhipu-image-lib.js';
// 2026-12-24：第 4、5 档——阿里百炼通义万相两档（快/精），计费路线，免费额度全挂时保底。
import { generateBailianImage } from './autonomous-bailian-image-lib.js';
import { planRoute } from './autonomous-image-providers-lib.js';
import { appendAudit, readAudit, verifyAudit } from './autonomous-audit-lib.js';
// A2 OS 级隔离：动作交给独立账户跑，不用当前用户权限。
import { runIsolatedAction, resolveA2IsolationConfig } from './autonomous-a2-isolation-lib.js';
// T8 资源降频：执行前检查电池 / CPU / 信号缺失，缺失时 fail-closed。
import { resourceGate } from './autonomous-resource-lib.js';
// M8：生产链路接经历账 + 真实主题源（此前只有测试用 MvpRunner 接了，生产空转）。
import { recordInterestDelta, recordAttempt, pickTheme, renderNoteBody, resolveInterestConfig } from './autonomous-interest-lib.js';
// C5：autonomous 摸过 playground 之后，把主题写进 self.md 第二段（她自己的长期自述）。
import { noteInterestTouch } from '../self/self-lib.js';
// 2026-12-08：每次安静动作都留一句她自己的话，汇总成「她的一天」。
import { appendJournal, fallbackObservation, actionLabel } from './autonomous-journal-lib.js';
// 2026-12-08 计划层：行为从确定性轮转改为执行一个小计划，失败也留痕。
import { resolvePlanConfig, advancePlan, recordPlanStep, stepAction } from './autonomous-plan-lib.js';
// 2026-12-08 生活弧线：经历挂到持续的生活线上（只从真实 theme 派生）。
import { readArcs, activeArc as _activeArc, attachArc } from './autonomous-arc-lib.js';
// S1（2026-12-14）：能力认知进记忆——每次动作成功/失败回写一条能力条目，
// 挑动作时按「刚失败过的先换一件、没试过的往前排」过一道。能力记忆坏掉不挡主流程。
import { recordCapabilityResult, orderActionsByCapability } from './autonomous-capability-lib.js';

export const A2_DEFAULTS = Object.freeze({
  account: 'DSH-Away',
  mode: 'dedicated-account',
  playground: '/home/user\\DSH-Playground',
  workdirDenied: '/srv/\qq-bridge',
  enabled: false
});

export function resolveA2Config(cfg = {}) {
  const a = cfg?.autonomous ?? {};
  const s = a?.sandbox ?? {};
  const mode = s.mode ?? A2_DEFAULTS.mode;
  const blocked = mode !== 'dedicated-account';
  return {
    account: blocked ? String(s.account ?? A2_DEFAULTS.account) : String(s.account ?? A2_DEFAULTS.account),
    mode: blocked ? 'blocked' : 'dedicated-account',
    // 未显式配置返回 null → A2Runner 走 root/playground（兼容旧行为）；显式配置才生效。
    playground: (typeof s.playground === 'string' && s.playground.trim()) ? s.playground : null,
    workdirDenied: s.workdirDenied ?? A2_DEFAULTS.workdirDenied,
    // OS 级隔离：显式 sandbox.osIsolation=true 才把执行交给独立账户；默认关，保持旧行为。
    osIsolation: s.osIsolation === true,
    credentialFile: typeof s.credentialFile === 'string' && s.credentialFile.trim() ? s.credentialFile : null,
    enabled: a.enabled === true
  };
}

export function buildA2Intent({
  decision = {}, at = Date.now(), target = '[TARGET]', content = '', action = 'write_playground', app = null,
  to = null, tid = null, ugcRight = null, targetUin = null, fileName = null
} = {}) {
  return buildIntent({ decision, at, target, content, action, app, to, tid, ugcRight, targetUin, fileName });
}

export class A2Runner {
  constructor({ root, cfg = {}, kill = null, executors = null, mutateNoRelease = false } = {}) {
    this.root = root;
    // 变异自检开关（2026-12-25 审查提的第 382 行问题的处置）：只在测试构造时显式传 true，
    // 目的是让「车道不让出」这个 bug 在测试里可复现，证明 M4⑬/⑭ 抓得到它。
    // 教训：一开始它读的是环境变量做开关，值任何非空字符串都算开（'0' 也算），变量一旦被
    // 启动脚本继承就是常驻后门（审查 302d5fb 提的就是这条）——所以改成构造参数，默认 false。
    this.mutateNoRelease = mutateNoRelease === true;
    this.cfg = cfg;
    this.a2 = resolveA2Config(cfg);
    this.stateDir = path.join(root, 'state');
    // sandbox.playground 真参与判定：显式配置时生效；未配置回退 root/playground（兼容旧行为）。
    this.playground = this.a2.playground
      ? (path.isAbsolute(this.a2.playground) ? this.a2.playground : path.resolve(root, this.a2.playground))
      : path.join(root, 'playground');
    // 截屏由主会话的桥接进程拍，而 DSH-Playground 对主账号只有 RX（ACL 不给写），
    // 所以截图落在桥接自己的 playground；控制台白名单同样能打开这个目录。
    this.shotDir = path.join(root, 'playground');
    this.kill = kill ?? createKillSwitch(cfg, { stateDir: this.stateDir });
    // OS 级隔离：osIsolation=true 时执行器整体换成"以 DSH-Away 账户跑"，
    // 不再使用当前用户权限；注入 executors 时以调用方为准（测试/自定义）。
    this.iso = resolveA2IsolationConfig(cfg);
    // 外发执行器（2026-12-06）：异步网络 I/O，runEgressOnce 用；不塞进同步 beat 池。
    this.egressExecutors = createEgressExecutors({ cfg, stateDir: this.stateDir });
    const baseExecutors = this.iso.enabled ? this.buildIsolatedExecutors() : DEFAULT_EXECUTORS;
    // 2026-12-07：截屏必须留在主会话。DSH-Away 是独立登录会话、没有交互桌面，
    // CopyFromScreen 只能截到它自己的空白桌面（实测 1280x800 整张纯色 #0160AA）；
    // 截屏只读像素、不写盘，交给桥接进程（会话 1）执行；写盘/开应用仍走 DSH-Away。
    // 2026-12-14：联网只读（web_read）同截图，留主会话跑——DSH-Away 是独立登录会话，
    // 拿不到桥接这边的网络出口与她的 playground 路径；取页面只需 1~3 秒，不抢焦点。
    const mainSessionExecutors = this.iso.enabled
      ? { screenshot: DEFAULT_EXECUTORS.screenshot, web_read: DEFAULT_EXECUTORS.web_read }
      : {};
    // 调用方注入的执行器可以覆盖，但外发执行器默认始终在表里，避免 runEgressOnce 找不到实现。
    // P2 创作执行器：默认 dryRun + 不进动作池；显式开启 creative 后 draw/sing 可走审计链执行。
    // 真跑出图走 provider 路由：agnes 失败自动降级 modelscope；注入 imageGenImpl 后不再走 GET 拼 prompt 旧路径。
    const imageFailures = {}; // 进程内冷却账：provider → { until }
    const generators = {
      agnes: (prompt) => generateAgnesImage({ prompt, cfg, fetchImpl: realFetch }),
      modelscope: (prompt) => generateMSImage({ prompt, cfg, fetchImpl: realFetch, poolReader: () => readPool() }),
      zhipu: (prompt) => generateZhipuImage({ prompt, cfg, fetchImpl: realFetch }),
      'bailian-turbo': (prompt) => generateBailianImage({ prompt, tier: 'bailian-turbo', cfg, fetchImpl: realFetch }),
      'bailian-plus': (prompt) => generateBailianImage({ prompt, tier: 'bailian-plus', cfg, fetchImpl: realFetch })
    };
    const routedGen = async (prompt) => {
      const routing = planRoute(cfg, { failures: imageFailures });
      const chain = routing.ok ? routing.chain : ['agnes']; // 全部冷却时仍试一次主路线，避免永久停摆
      let lastErr = null;
      for (const id of chain) {
        const gen = generators[id];
        if (!gen) continue;
        try {
          const made = await gen(prompt);
          delete imageFailures[id]; // 成功即清冷却
          return made;
        } catch (e) {
          lastErr = e;
          imageFailures[id] = { until: Date.now() + (cfg?.autonomous?.creative?.draw?.imageRouting?.cooldownMs || 900000) };
          try { console.log(`[creative] 生图 provider=${id} 失败，降级：${String(e?.message ?? e).slice(0, 120)}`); } catch { /* ignore */ }
        }
      }
      throw lastErr || new Error('所有生图 provider 不可用');
    };
    this.imageGen = routedGen;
    // 2026-12-14：playground 的 ACL 只给 DSH-Away 写权限，主进程 writeFileSync 一律 EPERM。
    // 隔离模式下把创作落盘交给 helper（它按字节写），否则她画的图、唱的歌永远落不了地。
    const isoWriteBytes = this.iso.enabled
      ? (target, buf) => runIsolatedAction({
        action: 'write_playground',
        target,
        contentBuffer: buf,
        playground: this.playground,
        account: this.a2.account,
        credentialFile: this.iso.credentialFile,
        helperScript: this.iso.helperScript,
        timeoutMs: this.iso.timeoutMs
      })
      : null;
    this.creativeExecutors = createCreativeExecutors({
      cfg, root, playground: this.playground, fetchImpl: realFetch, runCmd: realRunCmd,
      imageGenImpl: routedGen, writeBytes: isoWriteBytes,
      log: (s) => { try { console.log('[creative] ' + s); } catch { /* ignore */ } }
    });
    this.executors = { ...baseExecutors, ...mainSessionExecutors, ...this.egressExecutors, ...this.creativeExecutors, ...(executors || {}) };
    this.openedPids = [];
  }

  // 以 A2 账户执行的白名单动作表。返回形状与 DEFAULT_EXECUTORS 对齐，
  // 由 executeAction 统一做冻结/策略/两次复检，隔离层只负责"换账户"。
  buildIsolatedExecutors() {
    const iso = this.iso;
    const call = (action, extra = {}) => runIsolatedAction({
      action,
      playground: this.playground,
      account: this.a2.account,
      credentialFile: iso.credentialFile,
      helperScript: iso.helperScript,
      timeoutMs: iso.timeoutMs,
      ...extra
    });
    return {
      write_playground({ intent, target, at, maxBytes }) {
        const body = intent.content
          ? String(intent.content)
          : `# 自主探索笔记\n\n- 时间：${new Date(at).toISOString()}\n- 原因：${intent.reason ?? '自主探索'}\n`;
        if (Buffer.byteLength(body, 'utf8') > maxBytes) {
          const err = new Error(`内容大小超过上限 maxBytes=${maxBytes}`);
          err.code = 'MAXBYTES';
          throw err;
        }
        const r = call('write_playground', { target, content: body });
        // 2026-12-14：正文首段一起落审计，控制台时间线才能显示「她写了啥」，
        // 不用再点开原文才知道内容（原来只有 bytes）。
        return { target: r.target ?? target, meta: { bytes: r.bytes, preview: notePreview(body) } };
      },
      read_file({ target, maxBytes }) {
        const r = call('read_file', { target });
        if (Number(r.bytes) > maxBytes) throw new Error(`文件超过读取上限 maxBytes=${maxBytes}`);
        const body = Buffer.from(String(r.bodyB64 || ''), 'base64').toString('utf8');
        return { target: r.target ?? target, body, meta: { bytes: r.bytes } };
      },
      list_windows({ target, at }) {
        const r = call('list_windows', { target });
        return { target: r.target ?? target, meta: { windows: r.windows ?? 0, at } };
      },
      screenshot({ target }) {
        const r = call('screenshot', { target });
        return { target: r.target ?? target, meta: { bytes: r.bytes, screen: r.screen } };
      },
      open_app({ intent, target }) {
        const app = String(intent.app ?? '');
        if (!app) throw new Error('缺少要打开的应用（intent.app）');
        const r = call('open_app', { target, app });
        return { target: r.target ?? target, meta: {} };
      }
    };
  }

  runOnce({ presence, at = Date.now(), forceRest = false, lastDecisionAt = null, targetOverride = null, noteContent = null, observation = null, recall = null } = {}) {
    fs.mkdirSync(this.playground, { recursive: true });
    fs.mkdirSync(this.stateDir, { recursive: true });
    const kill = this.kill;

    // 总闸：显式 enabled=true 才进入自主流程。
    if (!this.a2.enabled) {
      return {
        decision: { tick: false, reason: '自主总闸未开启（autonomous.enabled）' },
        execution: { outcome: 'skipped', reason: '总闸关闭' },
        homecoming: null,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    // 沙箱模式非专用账户 → fail-closed，零执行。
    if (this.a2.mode === 'blocked') {
      appendAudit(this.stateDir, { module: 'a2', event: 'SANDBOX_BLOCKED', detail: { mode: this.a2.mode, account: this.a2.account } }, { at });
      return {
        decision: { tick: false, reason: '沙箱非专用账户，fail-closed' },
        execution: { outcome: 'blocked', reason: 'sandbox mode blocked' },
        homecoming: null,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    // OS 级隔离前置检查：凭据文件缺失 → fail-closed，绝不回退到当前用户执行。
    if (this.iso.enabled && !fs.existsSync(this.iso.credentialFile)) {
      appendAudit(this.stateDir, { module: 'a2', event: 'ISOLATION_BLOCKED', detail: { reason: 'A2 隔离凭据文件缺失', account: this.a2.account } }, { at });
      return {
        decision: { tick: false, reason: 'A2 隔离凭据缺失，fail-closed' },
        execution: { outcome: 'blocked', reason: `隔离凭据缺失：${this.iso.credentialFile}` },
        homecoming: null,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    // 用户回来 → 无条件归位。
    if (presence && presence.state === 'RETURNED') {
      const homecomingResult = homecoming({ stateDir: this.stateDir, kill, at, openedPids: this.openedPids });
      this.openedPids = [];
      return {
        decision: { tick: false, reason: '用户已回来，归位' },
        execution: { outcome: 'skipped', reason: '用户已回来' },
        homecoming: homecomingResult,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    // 冻结期不生成意图。
    if (kill.isFrozen()) {
      appendAudit(this.stateDir, { module: 'intent', event: 'FREEZE_BLOCK', detail: { reason: '冻结期不生成意图' } }, { at });
      return {
        decision: { tick: false, reason: '已冻结' },
        execution: { outcome: 'frozen' },
        homecoming: null,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    // T8 资源降频：执行前检查。电池供电 / 高负载 / 信号缺失或快照过期 → 一律不执行。
    // 信号缺失按高负载处理（fail-closed）：不知道资源状态时，宁可她这轮不做事。
    const resource = resourceGate({ stateDir: this.stateDir, cfg: this.cfg, at });
    if (!resource.allow) {
      appendAudit(this.stateDir, {
        module: 'a2', event: 'RESOURCE_PAUSE',
        detail: { state: resource.state, reason: resource.reason }
      }, { at });
      return {
        decision: { tick: false, reason: `资源降频（${resource.state}）` },
        execution: { outcome: 'paused', reason: resource.reason, resourceState: resource.state },
        homecoming: null,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    const decision = decideIntent({ presence, cfg: resolveIntentConfig(this.cfg), at, forceRest, lastDecisionAt });
    let execution = { outcome: 'skipped', reason: decision.reason };
    let homecomingResult = null;

    if (decision.tick) {
      // 权重→行为：先按累积权重挑主题（含半衰期衰减 + 真探索），再把同一主题传给笔记正文和经历账（δ 只强化它）。
      const theme = pickTheme(this.root, this.cfg, fs, { at });
      // 2026-12-06：动作不再是标签——按在场/离场挑真做得到的动作（配置决定池）。
      const baseAction = this.pickAction({ decision, at, theme });
      // 计划层（2026-12-08）：有 open 计划就按计划的下一步做，没有才回到底层动作池。
      // 计划只决定「选哪个动作」，冻结 / 策略 / 在场闸门仍由 executeAction 统一把关。
      const planCfg = resolvePlanConfig(this.cfg);
      let planState = null;
      if (planCfg.enabled) {
        try { planState = advancePlan({ root: this.root, cfg: this.cfg, at, recall }); } catch { planState = null; }
      }
      const plannedAction = planState?.step ? stepAction(planState.step) : null;
      // 计划要求的动作此刻做不到（例如要读却没纸条）→ 回到底层动作池，不让计划空转撞 DENY。
      const action = (plannedAction && plannedAction !== baseAction && plannedAction === 'read_file' && !this.listReadable().length)
        ? baseAction
        : (plannedAction ?? baseAction);
      const plan = this.planAction({ action, decision, at, theme, targetOverride, noteContent });
      // 生活弧线：把这次经历挂到持续的生活线上（只按真实 theme 匹配，不编故事）。
      const arcs = (() => { try { return readArcs({ root: this.root, cfg: this.cfg }).arcs; } catch { return []; } })();
      const arc = attachArc({ theme: theme?.text ?? '' }, arcs).arc;
      const intent = buildA2Intent({
        decision, at, action: plan.action, target: plan.target, content: plan.content ?? '', app: plan.app ?? null
      });
      // P2：创作动作把曲目/提示词语义带上，执行器按此产出（默认关时不走这条）。
      if (plan.action === 'sing') intent.song = plan.song ?? null;
      if (plan.action === 'draw') intent.prompt = plan.prompt ?? null;
      const target = intent.target;
      // 主题随审计落账：时间线按 theme 分组展示，不再是一水儿同一句 reason。
      appendAudit(this.stateDir, {
        module: 'intent', event: 'DECIDE',
        detail: {
          tier: decision.tier, reason: decision.reason, action: intent.action, target,
          account: this.a2.account, theme: theme?.text || null, explored: theme?.explored === true,
          // 计划层留痕：这一跳是不是计划里的一步、哪一步、挂在哪条生活线上。
          plan: planState?.plan?.id ?? null, planStep: planState?.step?.kind ?? null,
          planStarted: planState?.started === true, arc
        }
      }, { at });
      if (!decision.rest) {
        const capT0 = Date.now();
        // 2026-12-14 单车道：同一时刻只开一个重动作（draw/sing/screenshot/web_read/open_app）。
        // 占不到 → deferred（排队等下一个空档），不 block、不取消；轻动作完全不受影响。
        const heavy = isHeavyAction(intent.action);
        const lane = heavy ? acquireHeavyLane({ stateDir: this.stateDir, action: intent.action, now: at }) : null;
        // 2026-12-25：重活车道必须在活真干完才让出。同步执行器拿到结果时就已经干完了，
        // 立刻让；异步执行器（draw/sing）拿到的是 Promise，那时图上没画、歌没唱完，
        // 让早了下一个 tick 会再起一个重动作、两条重活并行。异步的改由 settle() 落定时让。
        // 定义放在 if/else 之外，settle() 也在这个作用域里，两边都能用；releaseLane 自带幂等。
        let laneReleased = false;
        const releaseLane = () => {
          // mutateNoRelease 只在测试构造时传 true（见构造函数注释），生产路径永远 false
          if (heavy && !laneReleased && !this.mutateNoRelease) { laneReleased = true; releaseHeavyLane({ stateDir: this.stateDir }); }
        };
        if (heavy && !lane?.acquired) {
          execution = {
            outcome: 'deferred',
            reason: `重动作让位：车道正被 ${lane?.lane?.action ?? '别的重动作'} 占着（不取消，等下一个空档）`
          };
          appendAudit(this.stateDir, {
            module: 'exec', event: 'LANE_DEFERRED',
            detail: { action: intent.action, holder: lane?.lane?.action ?? null, owner: lane?.lane?.owner ?? null }
          }, { at });
        } else {
        try {
        execution = executeAction({
          intent,
          cfg: resolvePolicyConfig(this.cfg),
          stateDir: this.stateDir,
          kill,
          at,
          executors: this.executors,
          // 侵入动作闸门：在场时策略层挡下 screenshot/ocr/open_app，只放安静动作。
          presence
        });
        } finally {
          if (!(execution && typeof execution.then === 'function')) releaseLane();
        }
        }
        // 2026-12-25 修：draw/sing 的执行器是 async（生图要等、找音源要跑分钟级），
        // executeAction 对这类执行器原样返回 Promise（exec-lib L300 写明「返回 Promise 的执行器交给调用方 await」），
        // 而 runOnce 是同步 beat 没法 await —— 于是能力账拿到 undefined outcome 直接 bad-outcome，
        // 计划步被记 failed，经历账走「试了没成」：她明明画出来了，账上却写着「我不会画画」。
        // 这里把三条记账收进 settle()，异步执行器等 Promise 落了再补记。
        const settle = (ex) => {
        // 重活车道：真正落定才让出（同步的已在上面让过，releaseLane 自带幂等）。放在最前面，
        // 记账哪怕抛错也不会把车道扣死到 TTL。
        releaseLane();
        // S1（2026-12-14）：这次真做成了还是砸了，写回能力记忆——记的是「我会不会做这件事」，
        // 不是「我想不想做」。ok/failed/denied 三种才入账，冻结/资源暂停这类不算她的能力结论。
        try {
          const capRes = recordCapabilityResult({
            root: this.root, cfg: this.cfg, action: intent.action,
            outcome: ex.outcome, ms: Date.now() - capT0, at,
            error: String(ex.reason ?? '')
          });
          // 2026-12-18 好奇心闭环（对照 Voyager 的「发现新事物」与 Sophia 的 Mastery 驱力）：
          // 一门手艺第一次真做成，是「发现」，不是「又干了一次」——单独记一笔，让她自己的
          // 日账里留下这句，明天翻本子时能想起来自己会这件事。
          if (capRes && capRes.firstOk) {
            try {
              const label = actionLabel(intent.action);
              appendJournal({
                playground: path.join(this.root, 'playground'),
                at,
                action: intent.action,
                text: `第一次自己把「${label}」做成了。原来我会这个。`,
                fsImpl: fs
              });
              ex.firstOk = label;
            } catch { /* 记发现失败不影响执行闭环 */ }
          }
        } catch { /* 记能力账失败不影响执行闭环 */ }
        // 计划步：任何真实尝试都留痕（ok / denied / failed），失败不静默。
        if (planState?.step) {
          const outcome = ex.outcome === 'ok' ? 'ok'
            : (ex.outcome === 'denied' ? 'denied' : 'failed');
          try {
            ex.plan = recordPlanStep({
              root: this.root, cfg: this.cfg, at, outcome,
              detail: { action: intent.action, target, reason: String(ex.reason ?? intent.reason ?? '') }
            });
          } catch { ex.plan = { ok: false, reason: 'plan-record-failed' }; }
        }
        // M8：生产链路落经历账（独立文件，不碰审计链）。失败/冻结/在场一律不入账。
        if (ex.outcome === 'ok') {
          // 扩展名按真实字节修正后，把账本里的计划路径同步为实际落盘路径（审计已记真实 target）。
          if (plan.action === 'draw' && ex.target && ex.target !== plan.target) {
            try { ex.ledgerPatch = patchCreativeTarget({ root: this.root, cfg: this.cfg, target: ex.target, at }); } catch { /* 修订失败不阻断 */ }
          }
          // 2026-12-10：focus 的写入统一由调度循环负责（那里有她自己说的「想做什么/多投入」），
          // 这里不再重复写一次，免得把她给的投入度覆盖成 null。
          ex.interest = this.recordExperience({ intent, execution: ex, at, theme, arc });
          // C5：摸过的主题写进 self.md 第二段。只认真的写了 playground 便签的那一次，
          // 措辞是"最近在琢磨"（短期好奇），不冒充"我最喜欢"（长期喜好）。
          ex.selfInterest = this.recordSelfInterest({ execution: ex, at, theme });
          // 2026-12-08：观察写进「她的一天」；模型失败时用事实兜底，不编造。
          ex.journal = this.recordJournal({ execution: ex, at, observation: observation ?? noteContent });
        } else {
          // 2026-12-25：失败/被拒也进经历账（δ 恒空）。让她自己记得"试过但没成"，
          // 而不是经历账里只有成功、记忆系统性偏乐观。
          try { ex.attempt = this.recordExperience({ intent, execution: ex, at, theme, arc }); }
          catch { /* 记尝试失败不影响主闭环 */ }
        }
        };
        if (execution && typeof execution.then === 'function') {
          // 异步创作：同步 beat 先把控制权还回去（这一轮对她算「正在画」），结果落了再补记三账。
          const pending = execution;
          // 2026-12-25 审查建议（收低，采纳）：把补记完成的 Promise 挂回 execution，
          // 调用方和测试都能确定性地 await 到「三账写完」，不必靠猜 setImmediate 次数。
          const settleDone = pending.then(settle, (e) => settle({ outcome: 'failed', reason: String(e?.message ?? e), target }))
            // 2026-12-25 审查发现（收中，实测成立）：不能用 .then(settle).catch(→settle(failed))。
            // settle 的 ok 分支里 recordExperience/recordSelfInterest/recordJournal 都没包 try/catch，
            // 它们一抛就会落进 catch，把一次成功的创作再记一遍 failed —— 正是本笔要修的错账换了个入口。
            // 改成 then 的第二参只接执行器 reject，settle 自身抛错就地吞掉，不二次记账。
            .catch(() => { /* 补记自身出错不影响执行闭环 */ });
          execution = { outcome: 'running', async: true, target, pending: settleDone, reason: '异步创作执行中，结果落定后补记账本' };
        } else {
          settle(execution);
        }
      } else {
        appendAudit(this.stateDir, { module: 'intent', event: 'REST', detail: { reason: decision.reason } }, { at });
        execution = { outcome: 'rest', reason: decision.reason };
      }
      homecomingResult = homecoming({ stateDir: this.stateDir, kill, at: at + 1, openedPids: this.openedPids });
      this.openedPids = [];
    }

    return {
      decision,
      execution,
      homecoming: homecomingResult,
      audit: verifyAudit(this.stateDir),
      events: readAudit(this.stateDir).map((r) => r.event)
    };
  }

  /**
   * 外发动作的异步入口（2026-12-06）：publish / comment / dm / upload。
   * 与 runOnce 共用 executeAction 的冻结、策略、二次复检和审计链；
   * 区别只有一处：网络 I/O 需要 await，所以单独开一个异步入口，不混进同步 beat。
   *
   * 注意：外发动作默认不放进 beat 动作池，避免她每 15 分钟自发往 QQ 空间/私聊外发；
   * 需要她自主做时，由明确意图调用本方法（或以后单独排期）。
   * resourceGate 针对本机写盘/截图，网络外发不依赖 CPU/电池快照，这里不重复拦。
   */
  async runEgressOnce({
    intent = null, action = 'dm', to = null, tid = null, content = '',
    ugcRight = null, targetUin = null, fileName = null, target = null,
    presence = null, at = Date.now()
  } = {}) {
    const done = (execution) => ({
      execution,
      audit: verifyAudit(this.stateDir),
      events: readAudit(this.stateDir).map((r) => r.event)
    });
    const actionName = String(intent?.action ?? action);
    if (!this.a2.enabled) return done({ outcome: 'skipped', reason: '总闸关闭' });
    if (this.a2.mode === 'blocked') {
      appendAudit(this.stateDir, { module: 'a2', event: 'SANDBOX_BLOCKED', detail: { mode: this.a2.mode, account: this.a2.account } }, { at });
      return done({ outcome: 'blocked', reason: 'sandbox mode blocked' });
    }
    if (this.kill.isFrozen()) {
      appendAudit(this.stateDir, { module: 'exec', event: 'FREEZE_BLOCK', detail: { action: actionName, reason: '冻结期不执行外发动作' } }, { at });
      return done({ outcome: 'frozen', reason: 'kill switch 已冻结' });
    }
    if (actionName === 'upload' && !(target ?? intent?.target)) {
      throw new Error('upload 必须传 target=文件绝对路径');
    }
    const finalIntent = intent ?? buildA2Intent({
      decision: { tier: 'light', reason: '主动外发' },
      at,
      action,
      target: target ?? (action === 'publish' ? 'qzone' : (action === 'comment' ? tid : to)),
      content,
      to, tid, ugcRight, targetUin, fileName
    });
    const execution = await executeAction({
      intent: finalIntent,
      cfg: resolvePolicyConfig(this.cfg),
      stateDir: this.stateDir,
      kill: this.kill,
      at,
      executors: this.executors,
      presence
    });
    return done(execution);
  }

  /**
   * 计划预览（2026-12-08）：调度器在生成正文前先问「这一跳计划让她做什么」，
   * 好把计划目标喂进便签/观察的 context。与 runOnce 里用的是同一份 plan 状态，
   * 重复调用幂等（open 计划不会被重开）。
   */
  planPeek({ at = Date.now(), recall = null } = {}) {
    const c = resolvePlanConfig(this.cfg);
    if (!c.enabled) return null;
    try {
      const pv = advancePlan({ root: this.root, cfg: this.cfg, at, recall });
      if (!pv?.step) return null;
      return { plan: pv.plan, step: pv.step, action: stepAction(pv.step), started: pv.started === true };
    } catch {
      return null;
    }
  }

  // 在场/离场决定动作池：quiet 池在场可用；deep 池只在真离场（intrusiveAllowed）才启用。
  // 池里只留「此刻真做得到」的动作：read_file 要有可读笔记，open_app 要有白名单应用。
  pickAction({ decision = {}, at = Date.now(), theme = null } = {}) {
    const c = resolveIntentConfig(this.cfg);
    const pol = resolvePolicyConfig(this.cfg);
    const pool = decision.intrusiveAllowed ? c.deepActions : c.quietActions;
    const allowed = new Set(pol.allowedActions);
    const readable = this.listReadable();
    const list = pool.filter((a) => allowed.has(a)
      // 外发动作是异步网络 I/O，走 runEgressOnce；不混进同步 beat，避免 Promise 被当成执行结果。
      && !isEgressAction(a)
      // 在场时即使配置误把侵入动作塞进 quiet 池，也不派（避免每轮撞 DENY）。
      && (decision.intrusiveAllowed ? true : actionIntrusiveness(a) === 'quiet')
      && (a !== 'read_file' || readable.length > 0)
      && (a !== 'open_app' || pol.apps.length > 0));
    // S1（2026-12-14）：能力记忆过一道——刚失败过的动作先放下、从没试过的往前排，
    // 这样她的「失败后换一招」是记忆驱动的，不是散列碰巧。关掉能力记忆时行为与旧版一致。
    let ordered = list;
    try {
      const cap = orderActionsByCapability({ root: this.root, cfg: this.cfg, actions: list, at });
      if (cap && Array.isArray(cap.actions) && cap.actions.length) ordered = cap.actions;
      // 只有「真的把某个动作挪出了这一跳的池子」才留痕；全被冷却挡下时仍回原池，不算换招。
      const applied = (cap?.dropped ?? []).filter((d) => !ordered.includes(d.action));
      if (applied.length) {
        appendAudit(this.stateDir, {
          module: 'intent', event: 'CAPABILITY_SWITCH',
          detail: { dropped: applied.map((d) => `${d.action}:${d.reason}`) }
        }, { at });
      }
    } catch { /* 能力记忆坏了照旧按原池挑，绝不挡主流程 */ }
    return chooseAction({ actions: ordered, at, theme });
  }

  listReadable() {
    const out = [];
    try {
      out.push(...fs.readdirSync(this.playground)
        .filter((f) => /^(note|windows|her-day)-.*\.md$/i.test(f))
        .sort()
        .map((f) => path.join(this.playground, f)));
    } catch { /* playground 不在就只看自己的本子 */ }
    // 2026-12-18 世界扩张：她自己的本子（日记 / 能力清单 / 技能卡）也算「可以翻的旧东西」。
    // 我们每加一个新功能就往这里多一个文件，她好奇时翻得到——不靠对话里念给她听。
    try {
      const her = String(process.env.HER_DIR || 'D:/agent-data/her');
      const add = (dir) => {
        try {
          for (const f of fs.readdirSync(dir).filter((x) => /\.md$/i.test(x)).sort()) {
            const abs = path.join(dir, f);
            try { if (fs.statSync(abs).size <= 64 * 1024) out.push(abs); } catch { /* 单个文件读不到就跳过 */ }
          }
        } catch { /* 目录不在就跳过 */ }
      };
      add(her);
      add(path.join(her, 'journal'));
      add(path.join(her, 'skills'));
    } catch { /* 本子不在就当没有 */ }
    return out;
  }

  // 「她的一天」：成功动作后追加一句自己的话；失败/拒绝不写。
  // 2026-12-14：playground 的 ACL 只给 DSH-Away 写权限，主进程 appendFileSync 一律 EPERM，
  // 结果 her-day-*.md 一个都没有，reflect 只能拿 themes 编套话（journalLines 恒为 0）。
  // 隔离模式下改为：主进程只读旧文（RX 允许）→ 拼新行 → 交给 DSH-Away helper 整写回。
  recordJournal({ execution = {}, at = Date.now(), observation = null } = {}) {
    if (execution?.outcome !== 'ok') return { ok: false, reason: 'not-ok' };
    try {
      const text = String(observation ?? '').trim()
        || fallbackObservation({ action: execution.action, meta: execution.meta });
      const fsImpl = this.iso.enabled ? {
        existsSync: (f) => fs.existsSync(f),
        mkdirSync: () => {},
        appendFileSync: (file, data) => {
          const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
          const r = runIsolatedAction({
            action: 'write_playground',
            target: file,
            content: old + data,
            playground: this.playground,
            account: this.a2.account,
            credentialFile: this.iso.credentialFile,
            helperScript: this.iso.helperScript,
            timeoutMs: this.iso.timeoutMs
          });
          if (!r || r.ok !== true) throw new Error('iso-append-failed');
        }
      } : fs;
      return appendJournal({ playground: this.playground, at, action: execution.action, text, fsImpl });
    } catch (e) {
      return { ok: false, reason: 'journal-failed:' + String(e?.message ?? e).slice(0, 60) };
    }
  }

  // 动作 → 目标路径与正文：每个动作落在自己命名的产物上，不再共用 note-<ts>.md 冒充。
  // noteContent（2026-12-07）：调度器预生成的小模型正文；空则回退模板。
  planAction({ action = 'write_playground', decision = {}, at = Date.now(), theme = null, targetOverride = null, noteContent = null } = {}) {
    const note = () => ({ action: 'write_playground', target: path.join(this.playground, `note-${at}.md`), content: this.buildNoteContent({ decision, at, theme, body: noteContent }) });
    // 显式注入目标（边界探针/测试）沿用旧语义：按写便签处理，交给策略层判越界。
    if (targetOverride) return { ...note(), target: targetOverride };
    if (action === 'screenshot') return { action, target: path.join(this.shotDir, `shot-${at}.png`) };
    if (action === 'list_windows') return { action, target: path.join(this.playground, `windows-${at}.md`) };
    if (action === 'read_file') {
      const readable = this.listReadable();
      if (!readable.length) return note();
      return { action, target: readable[hashIndex(readable.length, at)] };
    }
    if (action === 'open_app') {
      const apps = resolvePolicyConfig(this.cfg).apps;
      if (!apps.length) return note();
      return { action, target: path.join(this.playground, `open-app-${at}.md`), app: apps[hashIndex(apps.length, at)] };
    }
    // 2026-12-14 自主生活：出门看一眼。网址来自 config.autonomous.web.lookAt（她"想去看看"的地方），
    // 按时刻确定性地挑一个；没配就退回写便签，不空转。
    if (action === 'web_read') {
      const raw = this.cfg?.autonomous?.web?.lookAt;
      const list = (Array.isArray(raw) ? raw : [])
        .map((s) => String(s ?? '').trim())
        .filter((s) => s.startsWith('https://'));
      if (!list.length) return note();
      const url = list[hashIndex(list.length, at)];
      // 2026-12-25 修：web_read 的执行器是主会话（见本文件 mainSessionExecutors），
      // 而 DSH-Playground 对主账号只有 RX（ACL 实测 ReadAndExecute）→ 以前每次写都 EPERM、账上 0 次成功。
      // 截图与 list_windows 早已落在桥接自己的 playground（this.shotDir，L122），这里对齐同一个落点。
      return { action, target: path.join(this.shotDir, `web-${at}.md`), url, content: url };
    }
    // P2 创作回路：draw/sing 走创作计划，产出目标落 playground；主题来自真实源。
    if (action === 'draw' || action === 'sing') {
      const plan = planCreative({ action, theme, at, cfg: this.cfg, root: this.root, playground: this.playground });
      if (plan.ok) {
        try { recordCreative({ root: this.root, cfg: this.cfg, plan, at }); } catch { /* 记账失败不阻断执行 */ }
        return {
          action, target: plan.target,
          content: plan.action === 'draw' ? plan.prompt : (plan.song || ''),
          song: plan.song ?? null, prompt: plan.prompt ?? null, dryRun: plan.dryRun
        };
      }
      // 2026-12-14：以前这里静默回退成便签，审计里只剩一条 write_playground，
      // 事后根本看不出「她本来想画/想唱，被计划层挡回来了」。留一条痕迹再退。
      try {
        appendAudit(this.stateDir, {
          module: 'intent', event: 'CREATIVE_FALLBACK',
          detail: {
            wanted: action,
            reason: String(plan?.reason ?? 'plan-not-ok').slice(0, 160),
            theme: theme?.text || null
          }
        }, { at });
      } catch { /* 审计失败不阻断执行 */ }
      return note(); // creative 关/计划失败 → 回退便签，绝不空跑
    }
    return note();
  }

  // M8：EXECUTE 成功后落经历账（独立于 audit.jsonl，分层契约）。
  // 默认 interest.enabled=false 不写；只写成功执行、δ 来自注入的真实权重源（无源留空不编造）。
  recordExperience({ intent, execution, at = Date.now(), theme = null, arc = null } = {}) {
    const interestCfg = resolveInterestConfig(this.cfg);
    if (!interestCfg.enabled) {
      return { recorded: false, reason: 'interest-disabled' };
    }
    if (execution?.outcome !== 'ok') {
      // 2026-12-25：失败/被拒也留一条痕迹（δ 恒空），让她记得自己试过什么。
      try {
        return recordAttempt(this.root, { intent, execution, at, cfg: this.cfg, theme, arc });
      } catch {
        return { recorded: false, reason: 'record-failed' };
      }
    }
    try {
      const rec = recordInterestDelta(this.root, { intent, execution, at, cfg: this.cfg, theme, arc });
      return rec;
    } catch {
      return { recorded: false, reason: 'record-failed' };
    }
  }

  // C5：EXECUTE 真的写了 playground 便签，且主题来自真实兴趣源，才写 self.md。
  // 只写第二段「喜欢和不喜欢」；self 层关掉时 noteInterestTouch 自己返回 self-off。
  recordSelfInterest({ execution = {}, at = Date.now(), theme = null } = {}) {
    if (execution?.action !== 'write_playground' || !theme?.text) {
      return { ok: false, reason: 'not-a-touch' };
    }
    try {
      return noteInterestTouch(this.stateDir, {
        theme: theme.text,
        hits: theme.hits,
        evidence: execution.target,
        at
      }, { cfg: this.cfg });
    } catch {
      return { ok: false, reason: 'failed' };
    }
  }

  // M8：给自主笔记写真实主题内容——从 interest-seeds.json 的 hits 排序挑，非编造。
  // 无源时 renderNoteBody 诚实标注"无兴趣源"，绝不现场造主题。
  // body（2026-12-07）：调度器用模型生成的生活正文；失败/为空时内容与旧模板完全一致。
  buildNoteContent({ decision, at = Date.now(), theme = null, body = '' } = {}) {
    const chosen = theme ?? pickTheme(this.root, this.cfg, fs, { at });
    return renderNoteBody({ at, reason: decision?.reason ?? '', theme: chosen, body });
  }
}
