// bridge-session.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（ensureSession）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { log } from './bridge-log.js';
import path from 'node:path';
import fs from 'node:fs';
import { unwrap } from './dsh/dsh-client.js';
import { canArchiveSession } from './bridge-pure-utils-misc.js';

const REQUIRED_DEPS = ["sessionPolicy","isSessionAllowedInCurrentMode","isCurrentSession","retireSession","ensureChatModel","modePreset","applySessionTitle","archiveRetiredGroupSessions","sessionCreateAttemptAt","sessionPromises","SESSION_CREATE_THROTTLE_MS","cfg","dshPresetIds","api","sessionBornAtMap","reverse","STATE_DIR","withTimeout","DSH_CONTROL_TIMEOUT_MS","saveState","getSessionEpoch","getCurrentMode","getState","setSessionEpoch","setCurrentMode","setState"];

export function createSession(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const sessionEpoch = { get value() { return deps.getSessionEpoch(); }, set value(v) { deps.setSessionEpoch(v); } };
  const currentMode = { get value() { return deps.getCurrentMode(); }, set value(v) { deps.setCurrentMode(v); } };
  const state = { get value() { return deps.getState(); }, set value(v) { deps.setState(v); } };
  const sessionPolicy = deps.sessionPolicy;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const isCurrentSession = deps.isCurrentSession;
  const retireSession = deps.retireSession;
  const ensureChatModel = deps.ensureChatModel;
  const modePreset = deps.modePreset;
  const applySessionTitle = deps.applySessionTitle;
  const archiveRetiredGroupSessions = deps.archiveRetiredGroupSessions;
  const sessionCreateAttemptAt = deps.sessionCreateAttemptAt;
  const sessionPromises = deps.sessionPromises;
  const SESSION_CREATE_THROTTLE_MS = deps.SESSION_CREATE_THROTTLE_MS;
  const cfg = deps.cfg;
  const getDshPresetIds = deps.dshPresetIds;
  const api = deps.api;
  const sessionBornAtMap = deps.sessionBornAtMap;
  const reverse = deps.reverse;
  const STATE_DIR = deps.STATE_DIR;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const saveState = deps.saveState;

async function ensureSession(key) {
    const epoch = sessionEpoch.value;
    const policy = sessionPolicy(key);
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    const existing = state.value.sessions[key];
    if (existing) {
      // reset/清空工作区期间旧映射可能尚未清理；发现代际不匹配必须丢弃旧会话，防止复活。
      if (!isCurrentSession(key, existing)) retireSession(key);
      else {
        const applied = await ensureChatModel(existing, key);
        // DSH 侧会话已不存在（DSH 重启、异常退出、归档竞态）：本地映射已经失效，
        // 必须退役并重建，否则每条消息都会对着一个不存在的会话重试 selectModel。
        if (applied === 'not-found') {
          log(`会话 ${key} 在 DSH 侧已不存在，退役本地映射并在本次调用中重建`);
          retireSession(key);
          // 「建好随即 not-found」是 DSH 抖动：retireSession 会为主动换本子清掉建会话节流，
          // 这里立刻补回来，否则会在几十秒内连开好几个会话（big 截图里的「任务堆积」）。
          sessionCreateAttemptAt.set(key, Date.now());
        } else {
          if (epoch !== sessionEpoch.value || !isCurrentSession(key, existing)) throw new Error('会话创建期间已重置或权限已变化');
          return existing;
        }
      }
    }
    if (sessionPromises.has(key)) return sessionPromises.get(key);
    const promise = (async () => {
      /**
       * 「唤醒过程中不创建新任务」（2026-10-31 老大要求）——**靠复用会话来保证，不靠拒绝创建**。
       *
       * 上面 `if (existing) return existing` 已经是这道闸：只要本 key 有会话，任何时候都复用，
       * 绝不会开第二个。能走到这里，说明本 key **此刻没有会话**（从没建过，或 DSH 侧会话已
       * 不存在被退役）。这时如果再拿「忙」来拒绝创建，就是**永久死锁**（2026-10-31 01:17 实测）：
       *   · 会话不存在 → 每次唤醒都走到 create → 被 busy 拒 → 永远建不出会话；
       *   · 没有会话就没有 turn/end → busy 标记永不解除（pendingWake 租约被新唤醒反复 arm）；
       *   · 消息全部留在未读 → 群里越堆越多 → 一旦解开就一次性灌爆 DSH → 排队（老大截图里的堆积）。
       * 卡了整整 8 分钟、群聊彻底失声，就是这条拒绝造成的。
       *
       * 所以这里不再拒绝，改成**节流**：同一 key 短时间内只允许建一次会话。
       * 这样既不会「一边聊一边多开任务」，也不会因为 DSH 抖动被反复建会话刷爆。
       */
      const lastTryAt = Number(sessionCreateAttemptAt.get(key)) || 0;
      if (lastTryAt && Date.now() - lastTryAt < SESSION_CREATE_THROTTLE_MS) {
        throw new Error(`${key} 会话 ${Math.round((Date.now() - lastTryAt) / 1000)}s 前刚尝试创建过，本次跳过（防抖动刷会话）；消息留在未读，稍后重试`);
      }
      sessionCreateAttemptAt.set(key, Date.now());
      const dir = cfg.sessionCwd ? String(cfg.sessionCwd) : path.join(STATE_DIR, 'agents');
      fs.mkdirSync(dir, { recursive: true });
      let sessionId;
      let lastError = null;
      const preset = modePreset(key, currentMode.value, cfg);
      // 非 closed-agent（chat / reserved / reserved2，会话可能属于 QQ 群）必须 fail-closed：
      // 拿不到 qq-chat* 就拒绝建会话，绝不让 DSH 用默认 preset（standard）顶上——那会把
      // bash/文件读写等本地工具暴露给 QQ 群里的任何人（见 RULES.md「无本地工具」）。
      // closed-agent 仅 owner 私聊、本来就用完整工具面，回退不构成提权。
      const strictPreset = currentMode.value !== 'closed-agent';
      if (strictPreset && !preset) {
        const wanted = currentMode.value === 'reserved2' ? (cfg.socialV2?.agentPreset || cfg.agentPreset) : cfg.agentPreset;
        throw new Error(`拒绝为 ${key} 创建会话：模式 ${currentMode.value} 需要 preset "${wanted}"，但它不在 DSH 可用清单中（${getDshPresetIds().join(', ') || '未知'}）。回退到 DSH 默认 preset 会把本地工具暴露给 QQ 群；请先运行 node scripts/setup-dsh.mjs 并重启 DSH。`);
      }
      // 归组：所有 QQ 会话挂到同一个 workspace（幂等创建），GUI 里不再散落「未分组」
      // 创建顺序有安全含义：
      //   1) workspace + agentPreset —— 正常路径；
      //   2) workspace 无 preset     —— 仅 closed-agent 允许的降级（那里本就是完整工具面）；
      //      群聊模式绝不走这一步：DSH 会给「无 preset 会话」套上默认 preset（standard）。
      for (const withPreset of strictPreset ? [true] : [true, false]) {
        try {
          const wsValue = unwrap(await api.workspace.create({ path: dir }), 'workspace.create');
          if (wsValue.created && cfg.workspaceTitle) {
            await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: cfg.workspaceTitle });
          }
          const params = { workspaceId: wsValue.workspace.workspaceId };
          if (withPreset && preset) params.agentPreset = preset;
          const value = unwrap(await api.sessions.create(params), 'session.create');
          sessionId = value.sessionId;
          if (withPreset && preset) {
            log(`会话 ${key} 已挂载 preset ${preset}`);
          } else if (preset) {
            log(`⚠️ 会话 ${key} 未能挂载 preset ${preset}（${lastError?.message ?? '未知原因'}），已降级为无 preset 会话；请检查 ~/.dsh/.agent-presets/${preset} 后重启 DSH`);
          }
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!sessionId) {
        throw new Error(`无法为 ${key} 创建 DSH 会话（模式 ${currentMode.value}，preset ${preset ?? '无'}）：${lastError?.message ?? '未知原因'}。已拒绝退化为 DSH 默认 preset 会话——那会把本地工具暴露给 QQ 群。`);
      }
      // 新版 DSH 事件流需要显式 follow 该会话，否则收不到 turn 事件。
      api.events.follow(sessionId);
      // reset/清空工作区期间创建完成：丢弃，防止旧会话复活
      if (epoch !== sessionEpoch.value || policy !== sessionPolicy(key) || !isSessionAllowedInCurrentMode(key)) {
        log(`会话创建期间发生 reset，丢弃 ${key} 的新会话（${sessionId}）`);
        // 归档守卫：私聊不归档。注意此处不能假设会话是空的 ——
        // 2026-10-27 的 785985fa 就是从这条路径诞生后收到了真实消息（被误归档）。
        if (canArchiveSession(key)) {
          try { await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
        } else {
          log(`跳过归档 ${key} / ${sessionId}：私聊会话不归档（守卫生效）`);
        }
        throw new Error('会话创建期间已重置，丢弃新会话');
      }
      state.value.sessions[key] = sessionId;
      state.value.sessionPolicies[key] = policy;
      sessionBornAtMap.set(key, Date.now());
      // 会话登记册（2026-11-05）：**只有桥接自己建的会话才在册**。
      // 用途有两个，都是「敢自动动它」的前提：
      //   ① 私聊被换掉后按安静时长归档（canArchiveSupersededPrivate 只认在册的）；
      //   ② 30 分钟一轮的清扫只回收在册且已无映射的会话，GUI 手开的会话永远扫不到。
      if (!state.value.bridgeSessions || typeof state.value.bridgeSessions !== 'object') state.value.bridgeSessions = {};
      state.value.bridgeSessions[sessionId] = { key, at: Date.now() };
      {
        const ids = Object.keys(state.value.bridgeSessions);
        if (ids.length > 400) for (const id of ids.slice(0, ids.length - 400)) delete state.value.bridgeSessions[id];
      }
      // 注意：**不**清掉节流记录 —— 它就是「两次创建之间的最小间隔」，成败都算。
      // 清掉的话，一旦 DSH 侧抖动（建好随即 not-found → 退役 → 又要建），
      // 就会在几十秒内连续开出好几个会话，那正是老大截图里的「任务堆积」。
      // 30 秒的代价只在异常场景里体现：消息留未读、稍后重试，不丢。
      // 出生时间同时落盘（2026-10-29）：只放内存 Map 的话，每次重启桥接都会把
      // 「会话多大了」重置成 0，2 小时的轮换上限永远到不了 —— 实测群会话上下文
      // 膨胀到每轮 compaction 两次（53s + 22s），一句话拖三分钟才发出去。
      // 注意存 state.sessionBornAt（不是 socialV2 的会话态：那边有字段白名单，未知键会被丢）。
      if (!state.value.sessionBornAt || typeof state.value.sessionBornAt !== 'object') state.value.sessionBornAt = {};
      state.value.sessionBornAt[key] = Date.now();
      reverse.set(sessionId, key);
      saveState();
      // 会话命名：标题必须等于 QQ 账号名（私聊=备注/昵称，群聊=群名）。
      // 详见 resolveSessionTitle 上方那段注释：DSH 默认标题是「【当前时间】…」，
      // 同一天建的会话完全同名，老大在列表里认不出谁是谁。
      // 失败只记日志：命名是体验优化，绝不能反过来卡住会话创建。
      await applySessionTitle(sessionId, key);
      // 新建成功即归档该群的历史会话（只 group:，私聊跳过）。不 await：归档是收尾动作，
      // 不能让一条群消息的响应干等它；失败会留在 retiredSessions 里等下次重试。
      if (String(key).startsWith('group:')) void archiveRetiredGroupSessions(key);
      await ensureChatModel(sessionId, key);
      if (epoch !== sessionEpoch.value || !isCurrentSession(key, sessionId)) {
        if (state.value.sessions[key] === sessionId) retireSession(key);
        throw new Error('会话创建期间已重置或权限已变化');
      }
      log(`新会话 ${key} -> ${sessionId}（模式 ${currentMode.value}，preset: ${modePreset(key, currentMode.value, cfg) ?? '默认'}）`);
      return sessionId;
    })();
    sessionPromises.set(key, promise);
    try {
      return await promise;
    } finally {
      // 只有仍持有该条目的 promise 才删除，避免旧 promise 误删 reset 后新建的 promise。
      if (sessionPromises.get(key) === promise) sessionPromises.delete(key);
    }
  }

  return { ensureSession };
}
