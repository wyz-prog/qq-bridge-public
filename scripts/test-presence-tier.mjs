// 在场/离场动作分级判据：安静动作（写笔记，不碰窗口鼠标）在场也能做；
// 抢窗口鼠标的侵入动作（screenshot/ocr/open_app）必须真离场。
// 用户语义 2026-12-06：「不抢窗口和鼠标的话，我在场它也可以自己做事情；
// 我说的让它离场做事是指它抢窗口和鼠标之类的。」
// TDD 先红：当前 decideIntent/decideTick 一律 PRESENT/SUSPECT 拒绝，且无动作分级表。
import test from 'node:test';
import assert from 'node:assert/strict';

const policy = await import('../src/autonomous/autonomous-policy-lib.js').catch(() => ({}));
const intent = await import('../src/autonomous/autonomous-intent-lib.js').catch(() => ({}));
const sched = await import('../src/autonomous/autonomous-scheduler-lib.js').catch(() => ({}));

const { policyAllowsPresence, actionIntrusiveness } = policy;
const { decideIntent, resolveIntentConfig } = intent;
const { decideTick } = sched;
const T0 = Date.parse('2026-12-06T14:00:00+08:00');

// ① 动作分级表：安静 vs 侵入
test('P① 动作分级：write_playground/screenshot 安静，ocr/open_app 侵入', () => {
  assert.equal(actionIntrusiveness('write_playground'), 'quiet');
  assert.equal(actionIntrusiveness('screenshot'), 'quiet', '2026-12-14：截图不抢焦点，归安静档，在场也能看桌面');
  assert.equal(actionIntrusiveness('ocr'), 'intrusive');
  assert.equal(actionIntrusiveness('open_app'), 'intrusive');
  assert.equal(actionIntrusiveness('unknown_action'), 'unknown', '未知动作单列，不冒充安静');
});

// ② 策略层：安静动作在场允许；侵入动作在场拒绝；未知动作一律拒
test('P② policyAllowsPresence：在场只放安静动作', () => {
  assert.equal(policyAllowsPresence('PRESENT', 'write_playground'), true);
  assert.equal(policyAllowsPresence('SUSPECT', 'write_playground'), true);
  assert.equal(policyAllowsPresence('PRESENT', 'open_app'), false);
  assert.equal(policyAllowsPresence('PRESENT', 'screenshot'), true, '2026-12-14：在场也允许看桌面');
  assert.equal(policyAllowsPresence('SUSPECT', 'ocr'), false);
  assert.equal(policyAllowsPresence('PRESENT', 'unknown_action'), false, '未知动作 fail-closed');
});

// ③ 策略层：离场全部放行（白名单内），未知动作仍拒
test('P③ 离场放行白名单内动作，未知动作仍拒', () => {
  assert.equal(policyAllowsPresence('AWAY', 'write_playground'), true);
  assert.equal(policyAllowsPresence('AWAY', 'open_app'), true);
  assert.equal(policyAllowsPresence('AWAY', 'screenshot'), true);
  assert.equal(policyAllowsPresence('AWAY', 'unknown_action'), false);
});

// ④ decideIntent 在场：能 tick（安静档），侵入不许可，tier=light
test('P④ decideIntent 在场可 tick，只许安静动作，tier=light', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: { state: 'PRESENT', idleMs: 0 }, lastDecisionAt: null, countToday: 0, cfg, at: T0 });
  assert.equal(r.tick, true, '在场也能做不抢窗口鼠标的安静事');
  assert.equal(r.intrusiveAllowed, false, '在场不允许侵入动作');
  assert.equal(r.tier, 'light');
  assert.match(r.reason, /在场/);
});

// ⑤ decideIntent 离场：能 tick，侵入许可，tier=deep
test('P⑤ decideIntent 离场侵入许可，tier=deep', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, lastDecisionAt: null, countToday: 0, cfg, at: T0 });
  assert.equal(r.tick, true);
  assert.equal(r.intrusiveAllowed, true);
  assert.equal(r.tier, 'deep');
});

// ⑥ SUSPECT（疑似在场）只许安静动作
test('P⑥ SUSPECT 疑似在场：只许安静动作', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: { state: 'SUSPECT', idleMs: 5 * 60000 }, lastDecisionAt: null, countToday: 0, cfg, at: T0 });
  assert.equal(r.tick, true);
  assert.equal(r.intrusiveAllowed, false);
});

// ⑦ scheduler decideTick 在场也派活（安静档），reason 带在场
test('P⑦ decideTick 在场可派活，只许安静动作', () => {
  const cfg = { ...sched.SCHEDULER_DEFAULTS };
  const r = decideTick({ hops: 0, cfg, enabled: true, presence: 'PRESENT', at: T0 });
  assert.equal(r.tick, true, '在场不再一票否决——安静动作可做');
  assert.equal(r.intrusiveAllowed, false);
  assert.match(r.reason, /在场/);
});

// ⑧ scheduler decideTick 离场侵入许可
test('P⑧ decideTick 离场侵入许可', () => {
  const cfg = { ...sched.SCHEDULER_DEFAULTS };
  const r = decideTick({ hops: 0, cfg, enabled: true, presence: 'AWAY', at: T0 });
  assert.equal(r.tick, true);
  assert.equal(r.intrusiveAllowed, true);
});

// ⑪ 创作动作 draw/sing 归安静档：本地生成不抢窗口鼠标，在场也能做（2026-12-11 修）
// 回归 bug：seq340 DECIDE sing(tier=deep,AWAY) → seq341 DENY「在场不可执行侵入动作：AWAY / sing」。
// 根因：ACTION_INTRUSIVENESS 漏登记 draw/sing → actionIntrusiveness 返回 unknown → fail-closed 拒。
test('P⑪ 创作动作 draw/sing 归安静档，不再判 unknown', () => {
  assert.equal(actionIntrusiveness('draw'), 'quiet', '画画不抢窗口鼠标=安静');
  assert.equal(actionIntrusiveness('sing'), 'quiet', '唱歌(写文件/API)不抢窗口鼠标=安静');
});

// ⑫ 在场/疑似在场都放行 draw/sing（用户 2026-12-11 定：在场也能唱）
test('P⑫ 在场也放行创作动作 draw/sing', () => {
  assert.equal(policyAllowsPresence('PRESENT', 'draw'), true, '在场可画');
  assert.equal(policyAllowsPresence('PRESENT', 'sing'), true, '在场可唱');
  assert.equal(policyAllowsPresence('AWAY', 'sing'), true, '离场当然可唱');
  assert.equal(policyAllowsPresence('SUSPECT', 'draw'), true, '疑似在场也可画');
});

// ⑨ 冷却/日上限对安静动作仍生效（在场不无限刷）
test('P⑨ 在场也受冷却与每日上限约束', () => {
  const cfg = resolveIntentConfig({});
  assert.equal(decideIntent({ presence: { state: 'PRESENT', idleMs: 0 }, cfg, at: T0, countToday: 99 }).tick, false, '日上限拦住');
  assert.equal(decideIntent({ presence: { state: 'PRESENT', idleMs: 0 }, cfg, at: T0, lastDecisionAt: T0 - 60000 }).tick, false, '冷却拦住');
});

// ⑩ 总闸关/熔断/空转门禁仍在（不因分档而失效）
test('P⑩ 总闸关、熔断、空转门禁未被分档破坏', () => {
  const cfg = { ...sched.SCHEDULER_DEFAULTS, maxHops: 3, idleSilentRounds: 2 };
  assert.equal(decideTick({ hops: 0, cfg, enabled: false, presence: 'PRESENT', at: T0 }).tick, false, '总闸关');
  assert.equal(decideTick({ hops: 3, cfg, enabled: true, presence: 'PRESENT', at: T0 }).tick, false, '熔断');
  assert.equal(decideTick({ hops: 0, cfg, enabled: true, presence: 'PRESENT', idleRounds: 2, at: T0 }).tick, false, '空转门禁');
});
