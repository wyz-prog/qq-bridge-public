// 硬上限自愈逻辑的等价模拟测试（2026-10-28）
// 复刻 bridge.js 中 isConversationBusyV2 的两条判忙分支 + forceBreakStuckTurn 的副作用，
// 验证四个场景的判定与清理动作都正确。
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const TURN_BUSY_LEASE_MS = 3 * 60 * 1000;
const TURN_HARD_LIMIT_MS = 8 * 60 * 1000;

function makeState() {
  return {
    pendingWakeKeys: new Set(),
    pendingWakeSince: new Map(),
    v2TurnStartAt: new Map(),
    stopped: [],
    notes: []
  };
}
function addPendingWakeKey(s, key) {
  if (!s.pendingWakeKeys.has(key)) s.pendingWakeSince.set(key, Date.now());
  s.pendingWakeKeys.add(key);
}
function dropPendingWakeKey(s, key) {
  s.pendingWakeKeys.delete(key);
  s.pendingWakeSince.delete(key);
}
function forceBreakStuckTurn(s, key, sid, why) {
  if (sid) s.notes.push(why);
  dropPendingWakeKey(s, key);
  if (sid) {
    s.v2TurnStartAt.delete(sid);
    s.stopped.push(sid);
  }
}
function isConversationBusyV2(s, key, sessions, now) {
  if (s.pendingWakeKeys.has(key)) {
    const since = Number(s.pendingWakeSince.get(key)) || 0;
    if (since > 0 && now - since >= TURN_HARD_LIMIT_MS) {
      forceBreakStuckTurn(s, key, sessions[key], `pendingWake 标记 ${Math.round((now - since) / 60000)} 分钟未清`);
    } else {
      return true;
    }
  }
  const sid = sessions[key];
  if (!sid) return false;
  const startedAt = Number(s.v2TurnStartAt.get(sid));
  const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
  if (!hasTurn) return false;
  const elapsed = now - startedAt;
  if (elapsed < TURN_BUSY_LEASE_MS) return true;
  if (elapsed >= TURN_HARD_LIMIT_MS) {
    forceBreakStuckTurn(s, key, sid, `回合已持续 ${Math.round(elapsed / 60000)} 分钟`);
    return false;
  }
  return false;
}

console.log('\n【场景1】pendingWake 刚标记 1 分钟 → 应判忙（正常排队）');
{
  const s = makeState(); const sessions = { k: 'sid-1' }; const now = Date.now();
  addPendingWakeKey(s, 'k');
  s.pendingWakeSince.set('k', now - 60 * 1000);
  const busy = isConversationBusyV2(s, 'k', sessions, now);
  check('判忙', busy === true);
  check('未触发拆解', s.stopped.length === 0);
}

console.log('\n【场景2】pendingWake 卡住 9 分钟（超硬上限）→ 应拆解并放行');
{
  const s = makeState(); const sessions = { k: 'sid-2' }; const now = Date.now();
  addPendingWakeKey(s, 'k');
  s.pendingWakeSince.set('k', now - 9 * 60 * 1000);
  const busy = isConversationBusyV2(s, 'k', sessions, now);
  check('不再判忙', busy === false);
  check('pendingWake 标记已清', !s.pendingWakeKeys.has('k'));
  check('时间戳已清', !s.pendingWakeSince.has('k'));
  check('已停掉 DSH 侧挂死工作', s.stopped.includes('sid-2'), JSON.stringify(s.stopped));
  check('记了原因', s.notes.length === 1);
}

console.log('\n【场景3】回合起始 2 分钟（软租约 3 分钟内）→ 应判忙');
{
  const s = makeState(); const sessions = { k: 'sid-3' }; const now = Date.now();
  s.v2TurnStartAt.set('sid-3', now - 2 * 60 * 1000);
  const busy = isConversationBusyV2(s, 'k', sessions, now);
  check('判忙', busy === true);
  check('未触发拆解', s.stopped.length === 0);
}

console.log('\n【场景3b】回合起始 5 分钟（软租约已过、硬上限未到）→ 解除忙碌但不拆 DSH');
{
  const s = makeState(); const sessions = { k: 'sid-3b' }; const now = Date.now();
  s.v2TurnStartAt.set('sid-3b', now - 5 * 60 * 1000);
  const busy = isConversationBusyV2(s, 'k', sessions, now);
  check('不再判忙（软租约过期）', busy === false);
  check('未触发硬上限拆解', s.stopped.length === 0);
}

console.log('\n【场景4】回合起始 10 分钟（超硬上限）→ 应拆解并放行');
{
  const s = makeState(); const sessions = { k: 'sid-4' }; const now = Date.now();
  s.v2TurnStartAt.set('sid-4', now - 10 * 60 * 1000);
  const busy = isConversationBusyV2(s, 'k', sessions, now);
  check('不再判忙', busy === false);
  check('回合起始时间已清', !s.v2TurnStartAt.has('sid-4'));
  check('已停掉 DSH 侧挂死工作', s.stopped.includes('sid-4'), JSON.stringify(s.stopped));
}

console.log('\n【场景5】回归：软租约区间（3~8 分钟）仍走旧逻辑，不被硬上限误伤');
{
  const s = makeState(); const sessions = { k: 'sid-5' }; const now = Date.now();
  s.v2TurnStartAt.set('sid-5', now - 5 * 60 * 1000);
  isConversationBusyV2(s, 'k', sessions, now);
  check('未触发硬上限拆解', s.stopped.length === 0);
}

console.log('\n【场景6】回归：重复投递不刷新首次标记时间');
{
  const s = makeState(); const now = Date.now();
  addPendingWakeKey(s, 'k');
  const first = s.pendingWakeSince.get('k');
  addPendingWakeKey(s, 'k');            // 重复投递
  const second = s.pendingWakeSince.get('k');
  check('首次标记时间未被刷新', first === second);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
