// test-session-create-path.mjs —— ensureSession「建会话成功路径」的确定性闸（2026-12-27）
//
// 为什么要补这一支：白盒批给 bridge-session.js 记的地板是「行 91.58% / 函数 70」，
// 而常规批全部用例都只走「已有会话复用」和「not-found 不换本子」两条路，
// 建会话主体（src/bridge-session.js:157~233，含 workspace/preset 两次尝试、state 落盘、
// bridgeSessions 登记册修剪、reset 期间丢弃、二次校验退役）一行没测 —— 覆盖率因此从
// 91.58% 掉到 80.82%、函数 70% 掉到 61.54%。这里按分支把那段补成直测。
//
// 全部离线：不碰 DSH / 不碰 QQ / 不写真实 state（STATE_DIR 指到临时目录）。
// 退出码：0 = 全过，1 = 有失败。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createSession } from '../src/bridge-session.js';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

const TMP_STATE_DIR = path.join(os.tmpdir(), 'sess-create-path-state');
fs.rmSync(TMP_STATE_DIR, { recursive: true, force: true });

// 一套最小依赖：默认让 workspace/session 创建都成功，个别用例传 overrides 改行为。
function buildHarness(opts = {}) {
  const st = {
    sessions: opts.sessions ?? {},
    sessionPolicies: {},
    bridgeSessions: opts.bridgeSessions ?? {},
    sessionBornAt: opts.sessionBornAt ?? {},
  };
  const calls = { follow: [], renamed: [], archived: [], titles: [], chatModel: [], saved: 0, retired: [] };
  let epoch = 1;
  let mode = opts.mode ?? 'reserved2';
  const deps = {
    sessionPolicy: () => 'pol',
    isSessionAllowedInCurrentMode: () => true,
    isCurrentSession: opts.isCurrentSession ?? ((key, sid) => st.sessions[key] === sid),
    retireSession: (key) => { calls.retired.push(key); delete st.sessions[key]; },
    ensureChatModel: async (sid) => { calls.chatModel.push(sid); if (opts.onEnsureChatModel) await opts.onEnsureChatModel(); return 'applied'; },
    modePreset: opts.modePreset ?? (() => 'qq-chat-v2'),
    applySessionTitle: async (sid, key) => { calls.titles.push([sid, key]); if (opts.onTitle) await opts.onTitle(); },
    archiveRetiredGroupSessions: async (key) => { calls.archived.push(key); },
    sessionCreateAttemptAt: new Map(),
    sessionPromises: new Map(),
    SESSION_CREATE_THROTTLE_MS: opts.throttleMs ?? 30_000,
    cfg: { sessionCwd: '', workspaceTitle: opts.workspaceTitle ?? 'QQ' },
    dshPresetIds: () => opts.presetIds ?? ['qq-chat-v2'],
    api: {
      workspace: {
        create: async () => {
          if (opts.onCreateWorkspace) return opts.onCreateWorkspace();
          return { result: { ok: true, value: { created: true, workspace: { workspaceId: 'ws-1' } } } };
        },
        rename: async (args) => { calls.renamed.push(args); },
        archiveSession: async (args) => { calls.archived.push(args.sessionId); },
      },
      sessions: {
        list: async () => ({ items: [] }),
        create: async (params) => {
          if (opts.onCreateSession) return opts.onCreateSession(params);
          return { result: { ok: true, value: { sessionId: opts.sessionId ?? 'sess-new' } } };
        },
      },
      events: { follow: (sid) => { calls.follow.push(sid); } },
    },
    sessionBornAtMap: new Map(),
    reverse: new Map(),
    STATE_DIR: TMP_STATE_DIR,
    withTimeout: (p) => p,
    DSH_CONTROL_TIMEOUT_MS: 1000,
    saveState: () => { calls.saved += 1; },
    getSessionEpoch: () => epoch,
    getCurrentMode: () => mode,
    getState: () => st,
    setSessionEpoch: (v) => { epoch = v; },
    setCurrentMode: (v) => { mode = v; },
    setState: () => {},
  };
  return { deps, calls, st, bumpEpoch: (v) => { epoch = v; }, setMode: (v) => { mode = v; } };
}

async function runOnce(h, key) {
  const { ensureSession } = createSession(h.deps);
  try { const sid = await ensureSession(key); return { ok: true, sid }; }
  catch (error) { return { ok: false, msg: String(error?.message ?? error) }; }
}

console.log('test-session-create-path');

// ── 1. 正常建会话（群）：workspace rename + preset 挂载 + 全量落 state ───────────
{
  const preseed = {};
  for (let i = 0; i < 405; i++) preseed[`old-${i}`] = { key: 'group:x', at: 1 };
  const h = buildHarness({ bridgeSessions: preseed });
  const r = await runOnce(h, 'group:999');
  check('正常路径返回新 sessionId', r.ok && r.sid === 'sess-new', r.ok ? r.sid : r.msg);
  check('workspace 被 rename 成 QQ 工作区标题', h.calls.renamed.length === 1 && h.calls.renamed[0].title === 'QQ');
  check('events.follow 跟了新会话', h.calls.follow.includes('sess-new'));
  check('state.sessions 落了映射', h.st.sessions['group:999'] === 'sess-new');
  check('state.sessionPolicies 落了策略', h.st.sessionPolicies['group:999'] === 'pol');
  check('bridgeSessions 登记在册', h.st.bridgeSessions['sess-new']?.key === 'group:999');
  check('登记册超 400 条会修剪到 400', Object.keys(h.st.bridgeSessions).length === 400, `实际 ${Object.keys(h.st.bridgeSessions).length}`);
  check('sessionBornAt 落盘（重启不丢会话年龄）', typeof h.st.sessionBornAt['group:999'] === 'number');
  check('saveState 被调一次', h.calls.saved === 1);
  check('标题按 QQ 名设置', h.calls.titles.length === 1 && h.calls.titles[0][0] === 'sess-new');
  check('群会话触发历史会话归档', h.calls.archived.includes('group:999'));
  check('ensureChatModel 被调', h.calls.chatModel.includes('sess-new'));
}

// ── 2. 节流：同一 key 30 秒内第二次直接拒（防抖动刷会话）─────────────────────
{
  const h = buildHarness();
  const first = await runOnce(h, 'private:7');
  // 第一次换成新会话；立刻再清掉映射模拟「换本子后被退役」，第二次会撞节流。
  delete h.st.sessions['private:7'];
  const second = await runOnce(h, 'private:7');
  check('节流命中会抛错而不是再建', !second.ok, second.msg);
  check('节流文案写明「刚尝试创建过」', /刚尝试创建过/.test(second.msg), second.msg);
  check('第一次本身是成功的', first.ok, first.msg ?? '');
}

// ── 3. 非 closed-agent 拿不到 preset → fail-closed 拒绝建会话 ─────────────────
{
  const h = buildHarness({ mode: 'reserved2', modePreset: () => null, presetIds: ['qq-chat'] });
  const r = await runOnce(h, 'group:888');
  check('缺 preset 时拒绝建会话', !r.ok, r.msg);
  check('拒绝文案点明「会把本地工具暴露给 QQ 群」', /暴露给 QQ 群/.test(r.msg), r.msg);
  check('拒绝文案带上 DSH 可用 preset 清单', /qq-chat/.test(r.msg), r.msg);
  check('拒绝时没有建 workspace', h.st.sessions['group:888'] === undefined);
}

// ── 4. closed-agent 降级：第一次带 preset 抛错 → 第二次无 preset 建成功 ────────
{
  let wsCall = 0;
  const h = buildHarness({
    mode: 'closed-agent',
    modePreset: () => 'qq-chat-v2',
    onCreateSession: (params) => {
      if (params.agentPreset) throw new Error('stub: preset 不被接受');
      return { result: { ok: true, value: { sessionId: 'sess-degraded' } } };
    },
    onCreateWorkspace: () => { wsCall += 1; return { result: { ok: true, value: { created: false, workspace: { workspaceId: 'ws-2' } } } }; },
  });
  const r = await runOnce(h, 'private:5');
  check('closed-agent 降级后仍建出会话', r.ok && r.sid === 'sess-degraded', r.ok ? r.sid : r.msg);
  check('降级路径确实试了两次 workspace', wsCall === 2, `实际 ${wsCall}`);
  check('workspace 未新建时不做 rename', h.calls.renamed.length === 0);
}

// ── 5. 两次尝试都失败 → 抛「无法创建」并拒绝退化 ─────────────────────────────
{
  const h = buildHarness({
    mode: 'closed-agent',
    modePreset: () => 'qq-chat-v2',
    onCreateSession: () => { throw new Error('stub: 宿主没有会话 API'); },
  });
  const r = await runOnce(h, 'private:6');
  check('两次都失败时抛错', !r.ok, r.msg);
  check('错误文案带底层原因', /宿主没有会话 API/.test(r.msg), r.msg);
  check('错误文案声明拒绝退化为默认 preset', /拒绝退化/.test(r.msg), r.msg);
}

// ── 6. 创建期间 reset（epoch 变）＋私聊 → 丢弃新会话、不归档 ─────────────────
{
  let h = null;
  h = buildHarness({
    onCreateSession: () => {
      h.bumpEpoch(2); // 模拟 reset 在创建期间发生
      return { result: { ok: true, value: { sessionId: 'sess-race' } } };
    },
  });
  const r = await runOnce(h, 'private:8');
  check('reset 期间建出的会话被丢弃并抛错', !r.ok && /创建期间已重置/.test(r.msg), r.msg);
  check('私聊不归档（守卫）', !h.calls.archived.includes('sess-race'));
  check('丢弃的会话没落 state', h.st.sessions['private:8'] === undefined);
}

// ── 7. 创建期间 reset（epoch 变）＋群 → 归档掉，避免孤儿 ─────────────────────
{
  let h = null;
  h = buildHarness({
    onCreateSession: () => {
      h.bumpEpoch(2);
      return { result: { ok: true, value: { sessionId: 'sess-group-race' } } };
    },
  });
  const r = await runOnce(h, 'group:777');
  check('群里 reset 期间建出的会话被丢弃', !r.ok && /创建期间已重置/.test(r.msg), r.msg);
  check('群会话走归档分支', h.calls.archived.includes('sess-group-race'));
}

// ── 8. 二次校验失败（ensureChatModel 之后 epoch 又变）→ 退役并抛错 ──────────
{
  let h = null;
  h = buildHarness({ onEnsureChatModel: async () => { h.bumpEpoch(3); } });
  const r = await runOnce(h, 'private:9');
  check('二次校验失败时抛错', !r.ok && /权限已变化|创建期间已重置/.test(r.msg), r.msg);
  check('二次校验失败会退役该会话', h.calls.retired.includes('private:9'), h.calls.retired.join(','));
}

// ── 9. 已存在会话直接复用（不重复建）────────────────────────────────────────
{
  const h = buildHarness({ isCurrentSession: () => true });
  h.st.sessions['private:10'] = 'sess-live';
  const r = await runOnce(h, 'private:10');
  check('复用已有会话不新建', r.ok && r.sid === 'sess-live', r.ok ? r.sid : r.msg);
  check('复用时不写 saveState', h.calls.saved === 0);
}

fs.rmSync(TMP_STATE_DIR, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) { console.log('失败项：' + failures.join(' | ')); process.exit(1); }
process.exit(0);
