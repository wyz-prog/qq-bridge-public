// test-session-notfound-keep.mjs —— 「DSH 重启后 not-found 不换本子」的确定性闸。
//
// 测什么（全部纯离线，不碰 DSH / 不碰 QQ / 不碰真实 state）：
//   1. 宿主清单说有这个 session（present）→ 不 retire，抛可重试错误；
//   2. 宿主清单里没有（absent）→ retire，正常换本子；
//   3. 清单调用抛错（unknown）→ 保守按 present，不 retire；
//   4. 同一 sessionId 连挂 5 次（阈值 MISSING_MAX）→ 第 5 次才放行 retire（防永久卡死）；
//   5. 中间成功一次（forget）→ 计数清零，下一次又从头算；
//   6. 换了 sessionId → 计数重新算，不吃旧账。
//
// 退出码：0 = 全过，1 = 有失败。

import { createSession } from '../src/bridge-session.js';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

// 造一套最小依赖：只让 ensureSession 走到 not-found 分支，其它路径全用桩。
function buildHarness({ listImpl, chatModel = 'not-found', sessionId = 'session-aaa' }) {
  const st = {
    sessions: { 'private:1': sessionId },
    sessionPolicies: { 'private:1': 'pol' },
    retiredSessions: {},
    sessionBornAt: {},
  };
  const retired = [];
  const deps = {
    sessionPolicy: () => 'pol',
    isSessionAllowedInCurrentMode: () => true,
    isCurrentSession: () => true,
    retireSession: (key) => { retired.push(key); delete st.sessions[key]; },
    ensureChatModel: async () => chatModel,
    modePreset: () => 'qq-chat-v2',
    applySessionTitle: async () => {},
    archiveRetiredGroupSessions: async () => {},
    sessionCreateAttemptAt: new Map(),
    sessionPromises: new Map(),
    SESSION_CREATE_THROTTLE_MS: 30_000,
    cfg: { sessionCwd: '' },
    dshPresetIds: () => ['qq-chat-v2'],
    api: {
      sessions: { list: async () => listImpl() },
      workspace: { create: async () => { throw new Error('stub: 建会话被调用'); } },
      session: { selectModel: async () => { throw new Error('stub: selectModel 被调用'); } },
    },
    sessionBornAtMap: new Map(),
    reverse: (k) => k,
    STATE_DIR: 'state',
    withTimeout: (p) => p,
    DSH_CONTROL_TIMEOUT_MS: 1000,
    saveState: () => {},
    getSessionEpoch: () => 1,
    getCurrentMode: () => 'reserved2',
    getState: () => st,
    setSessionEpoch: () => {},
    setCurrentMode: () => {},
    setState: () => {},
  };
  return { deps, retired, st };
}

async function runOnce(harness, key = 'private:1') {
  const { ensureSession } = createSession(harness.deps);
  try {
    await ensureSession(key);
    return { threw: false, msg: '' };
  } catch (error) {
    return { threw: true, msg: String(error?.message ?? error) };
  }
}

console.log('test-session-notfound-keep');

// ── 1. present：不换本子 ───────────────────────────────────────────
{
  const h = buildHarness({ listImpl: () => ({ items: [{ sessionId: 'session-aaa' }] }) });
  const r = await runOnce(h);
  check('present → 抛错不返回', r.threw, r.msg);
  check('present → 错误文案写明保留旧会话', /保留旧会话等重挂/.test(r.msg), r.msg);
  check('present → 没有 retireSession', h.retired.length === 0, `retired=${h.retired.join(',')}`);
  check('present → 旧映射还在', h.st.sessions['private:1'] === 'session-aaa');
}

// ── 2. absent：换本子 ──────────────────────────────────────────────
{
  const h = buildHarness({ listImpl: () => ({ items: [{ sessionId: 'session-other' }] }) });
  const r = await runOnce(h);
  check('absent → 允许 retire', h.retired.length === 1, `retired=${h.retired.join(',')}`);
  // retire 后 ensureSession 会继续走建会话，这里建会话桩固定抛「stub: 建会话被调用」；
  // 断言要钉住这条具体错误，而不是「只要不是保留旧会话就算过」——否则会掩盖真实异常。
  check('absent → 走到了建会话（错误是桩那条）', /stub: 建会话被调用/.test(r.msg), r.msg);
}

// ── 3. unknown：保守不换 ───────────────────────────────────────────
{
  const h = buildHarness({ listImpl: () => { throw new Error('gateway/service-unavailable'); } });
  const r = await runOnce(h);
  check('unknown → 抛错不返回', r.threw, r.msg);
  check('unknown → 按 present 保留旧会话', /保留旧会话等重挂/.test(r.msg), r.msg);
  check('unknown → 没有 retireSession', h.retired.length === 0);
}

// ── 4. present 连挂 5 次 → 第 5 次才放行 ──────────────────────────
{
  const h = buildHarness({ listImpl: () => ({ items: [{ sessionId: 'session-aaa' }] }) });
  const { ensureSession } = createSession(h.deps);
  const seq = [];
  for (let i = 1; i <= 5; i++) {
    try { await ensureSession('private:1'); seq.push('ok'); }
    catch (error) {
      const m = String(error?.message ?? error);
      seq.push(/保留旧会话等重挂/.test(m) ? 'hold' : 'retire-or-other');
    }
  }
  check('前 4 次 hold', seq.slice(0, 4).every((s) => s === 'hold'), seq.join(','));
  check('第 5 次放行（不再 hold）', seq[4] !== 'hold', seq.join(','));
  check('第 5 次确实 retire 了一次', h.retired.length === 1, `retired=${h.retired.join(',')}`);
}

// ── 5. 中途成功一次 → 计数清零 ────────────────────────────────────
// 注意：createSession 在工厂期就把 deps 里的函数抓走了（const ensureChatModel = deps.ensureChatModel），
// 改 deps 不会影响已建好的实例。所以这里每轮重新建实例，模拟「这一轮宿主恢复、下一轮又挂」。
{
  const h = buildHarness({ listImpl: () => ({ items: [{ sessionId: 'session-aaa' }] }) });
  const holdWith = async (model) => {
    h.deps.ensureChatModel = async () => model;
    const { ensureSession } = createSession(h.deps);
    try { await ensureSession('private:1'); return 'ok'; }
    catch (error) { return /保留旧会话等重挂/.test(String(error?.message ?? error)) ? 'hold' : 'other'; }
  };
  const a = await holdWith('not-found'); const b = await holdWith('not-found'); const c = await holdWith('not-found');
  check('连挂 3 次都在 hold', [a, b, c].every((s) => s === 'hold'), [a, b, c].join(','));
  const d = await holdWith('applied');
  check('成功一次后返回 existing（不抛）', d === 'ok', d);
  // 再切回 not-found，计数应该从头开始：还需要 4 次 hold 才到第 5 次
  const seq = [];
  for (let i = 0; i < 4; i++) seq.push(await holdWith('not-found'));
  check('计数已清零：后续 4 次仍 hold', seq.every((s) => s === 'hold'), seq.join(','));
  check('全程没有 retire', h.retired.length === 0, `retired=${h.retired.join(',')}`);
}

// ── 6. 换 sessionId 重新计数 ──────────────────────────────────────
// 清单里两个都在（present），才能区分「是计数在起作用」而不是「会话真没了」。
{
  const h = buildHarness({ listImpl: () => ({ items: [{ sessionId: 'session-aaa' }, { sessionId: 'session-bbb' }] }) });
  const hold = async (sid) => {
    h.st.sessions['private:1'] = sid;
    const { ensureSession } = createSession(h.deps);
    try { await ensureSession('private:1'); return 'ok'; }
    catch (error) { return /保留旧会话等重挂/.test(String(error?.message ?? error)) ? 'hold' : 'other'; }
  };
  // 用 session-aaa 连挂 4 次（未到 5）
  for (let i = 0; i < 4; i++) await hold('session-aaa');
  // 换成 bbb 再挂一次：如果吃旧账就会立刻放行 retire，正确行为是重新 hold
  const r = await hold('session-bbb');
  check('换 sessionId 后计数重算（仍 hold）', r === 'hold', r);
  check('换 sessionId 后没有 retire', h.retired.length === 0, `retired=${h.retired.join(',')}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) { console.log('失败项：' + failures.join(' | ')); process.exit(1); }
process.exit(0);
