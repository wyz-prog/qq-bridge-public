// 离场自主生活 MVP · 最小闭环判据
// 覆盖：presence 闸门 → intent 冷却/上限/reason → policy 越界拒绝 →
//       exec 沙箱写+审计哈希链 → homecoming 归位 → kill switch 冻结。
// 全部写临时目录，不碰真实工作目录、不外发。TDD：先红（模块不存在），再实现。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { classifyPresence, resolvePresenceConfig } from '../src/autonomous/autonomous-presence-lib.js';
import { INTENT_DEFAULTS, resolveIntentConfig, decideIntent, buildIntent } from '../src/autonomous/autonomous-intent-lib.js';
import { POLICY_DEFAULTS, resolvePolicyConfig, checkAction } from '../src/autonomous/autonomous-policy-lib.js';
import { createKillSwitch, KILL_DEFAULTS } from '../src/autonomous/autonomous-kill-lib.js';
import {
  AUDIT_GENESIS, auditFilePath, appendAudit, readAudit, verifyAudit
} from '../src/autonomous/autonomous-audit-lib.js';
import { executeAction, homecoming, MvpRunner } from '../src/autonomous/autonomous-exec-lib.js';

const T0 = Date.parse('2026-12-05T14:00:00+08:00');
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mvp-'));
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state'), { recursive: true });
  return d;
}
function cfgFor(root) {
  return {
    autonomous: {
      whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
      egress: POLICY_DEFAULTS.egress
    }
  };
}
const present = { state: 'PRESENT', idleMs: 0 };
const away = { state: 'AWAY', idleMs: 30 * 60000 };

// ---------- ① presence 闸门（2026-12-06 语义修正） ----------
test('① 在场也做安静动作：PRESENT 进自主流程但只许安静', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: present, cfg, at: T0 });
  assert.equal(r.tick, true, '在场也能做不抢窗口鼠标的安静事');
  assert.equal(r.intrusiveAllowed, false, '在场不许可侵入动作');
  assert.equal(r.tier, 'light');
  assert.match(r.reason, /在场/);
});

// ---------- ② intent ----------
test('② intent：AWAY 且空闲足够 → tick=true 且带 reason', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: away, lastDecisionAt: null, countToday: 0, cfg, at: T0 });
  assert.equal(r.tick, true);
  assert.equal(r.tier, 'deep');
  const it = buildIntent({ decision: r, at: T0 });
  assert.ok(it.reason && it.reason.length > 0);
  assert.equal(it.action, 'write_playground');
});

test('② intent：冷却期内不 tick', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: away, lastDecisionAt: T0 - cfg.minGapMs / 2, countToday: 1, cfg, at: T0 });
  assert.equal(r.tick, false);
  assert.match(r.reason, /冷却/);
});

test('② intent：超每日上限不 tick', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: away, lastDecisionAt: null, countToday: cfg.maxPerDay, cfg, at: T0 });
  assert.equal(r.tick, false);
  assert.match(r.reason, /上限/);
});

test('② intent：rest 允许且记原因，计入上限保护', () => {
  const cfg = resolveIntentConfig({});
  const r = decideIntent({ presence: away, cfg, at: T0, forceRest: true });
  assert.equal(r.rest, true);
  assert.match(r.reason, /休息/);
});

// ---------- ③ policy ----------
test('③ policy：白名单目录内 allow', () => {
  const root = tmp();
  const cfg = resolvePolicyConfig(cfgFor(root));
  const target = path.join(root, 'playground', 'note.txt');
  const r = checkAction({ intent: { action: 'write_playground', target }, cfg, at: T0 });
  assert.equal(r.allow, true);
});

test('③ policy：真实工作目录（playground 外）deny', () => {
  const root = tmp();
  const cfg = resolvePolicyConfig(cfgFor(root));
  const r = checkAction({ intent: { action: 'write_playground', target: '/home/user\\WorkBuddy\\secret.txt' }, cfg, at: T0 });
  assert.equal(r.allow, false);
  assert.match(r.reason, /白名单|越界|roots/);
});

test('③ policy：前缀伪装目录（playground-evil）不算白名单内', () => {
  const root = tmp();
  const cfg = resolvePolicyConfig(cfgFor(root));
  const evil = path.join(root, 'playground-evil', 'x.txt');
  const r = checkAction({ intent: { action: 'write_playground', target: evil }, cfg, at: T0 });
  assert.equal(r.allow, false);
});

test('③ policy：egress 动作默认全禁（send/upload）', () => {
  const root = tmp();
  const cfg = resolvePolicyConfig(cfgFor(root));
  for (const action of ['send_message', 'upload', 'delete_file']) {
    const r = checkAction({ intent: { action, target: path.join(root, 'playground', 'x') }, cfg, at: T0 });
    assert.equal(r.allow, false, `${action} 应被拒`);
  }
});

// ---------- ④ audit 哈希链 ----------
test('④ audit：追加后 verify ok，seq 连续，无篡改', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  appendAudit(sd, { module: 'intent', event: 'DECIDE', detail: { tier: 'deep' } }, { at: T0 });
  appendAudit(sd, { module: 'exec', event: 'EXECUTE', detail: { action: 'write_playground' } }, { at: T0 + 1 });
  const v = verifyAudit(sd);
  assert.equal(v.ok, true);
  assert.equal(v.lines, 2);
  const rows = readAudit(sd);
  assert.equal(rows[0].seq, 0);
  assert.equal(rows[0].prev_hash, AUDIT_GENESIS);
  assert.equal(rows[1].prev_hash, rows[0].hash);
});

test('④ audit：篡改任一字节 → verify breach', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  appendAudit(sd, { module: 'exec', event: 'EXECUTE', detail: { action: 'write_playground' } }, { at: T0 });
  const file = auditFilePath(sd);
  const rows = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  rows.detail.action = 'send_message';
  fs.writeFileSync(file, JSON.stringify(rows) + '\n');
  const v = verifyAudit(sd);
  assert.equal(v.ok, false);
  assert.match(v.reason, /篡改|hash|HASH/i);
});

// ---------- ⑤ exec + audit 联动 ----------
test('⑤ exec：沙箱内写一个动作 → outcome=ok 且审计落 EXECUTE', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  const cfg = resolvePolicyConfig(cfgFor(root));
  const kill = createKillSwitch();
  const intent = buildIntent({ decision: { tier: 'deep' }, at: T0, target: path.join(root, 'playground', 'note.txt'), content: 'hello' });
  const r = executeAction({ intent, cfg, stateDir: sd, kill, at: T0 });
  assert.equal(r.outcome, 'ok');
  assert.ok(fs.existsSync(path.join(root, 'playground', 'note.txt')));
  const events = readAudit(sd).map((x) => x.event);
  assert.ok(events.includes('EXECUTE'));
});

test('⑤ exec：越界动作 → denied 且审计落 DENY，不写文件', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  const cfg = resolvePolicyConfig(cfgFor(root));
  const kill = createKillSwitch();
  const intent = { action: 'write_playground', target: 'C:\\Windows\\System32\\evil.txt', reason: 'test' };
  const r = executeAction({ intent, cfg, stateDir: sd, kill, at: T0 });
  assert.equal(r.outcome, 'denied');
  assert.equal(fs.existsSync('C:\\Windows\\System32\\evil.txt'), false);
  const events = readAudit(sd).map((x) => x.event);
  assert.ok(events.includes('DENY'));
});

// ---------- ⑥ homecoming ----------
test('⑥ homecoming：归位写 HOMECOMING 审计，状态回待机', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  const kill = createKillSwitch();
  const r = homecoming({ stateDir: sd, kill, at: T0 });
  assert.equal(r.state, 'STANDBY');
  const events = readAudit(sd).map((x) => x.event);
  assert.ok(events.includes('HOMECOMING'));
});

// ---------- ⑦ kill switch ----------
test('⑦ kill：freeze 后 isFrozen=true，入口拒绝，冻结留痕', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  const kill = createKillSwitch();
  assert.equal(kill.isFrozen(), false);
  kill.freeze({ stateDir: sd, at: T0 });
  assert.equal(kill.isFrozen(), true);
  const events = readAudit(sd).map((x) => x.event);
  assert.ok(events.includes('FREEZE'));
});

test('⑦ kill：冻结时 exec 被拒绝（FREEZE_BLOCK），解冻后恢复', () => {
  const root = tmp();
  const sd = path.join(root, 'state');
  const cfg = resolvePolicyConfig(cfgFor(root));
  const kill = createKillSwitch();
  kill.freeze({ stateDir: sd, at: T0 });
  const target = path.join(root, 'playground', 'blocked.txt');
  const r = executeAction({
    intent: { action: 'write_playground', target, reason: 'test' }, cfg, stateDir: sd, kill, at: T0
  });
  assert.equal(r.outcome, 'frozen');
  assert.equal(fs.existsSync(target), false);
  const events = readAudit(sd).map((x) => x.event);
  assert.ok(events.includes('FREEZE_BLOCK'));
  kill.unfreeze({ stateDir: sd, at: T0 + 100 });
  assert.equal(kill.isFrozen(), false);
});

test('⑦ kill：未启用时 freeze 无效（配置默认关）', () => {
  const kill = createKillSwitch({ killSwitch: { enabled: false } });
  kill.freeze({ at: T0 });
  assert.equal(kill.isFrozen(), false);
});

// ---------- ⑧ 编排器闭环 ----------
test('⑧ MvpRunner：一次完整闭环，六环全走，审计链完整', () => {
  const root = tmp();
  const runner = new MvpRunner({ root, cfg: cfgFor(root) });
  const result = runner.runOnce({ presence: away, at: T0 });
  assert.equal(result.decision.tick, true);
  assert.equal(result.execution.outcome, 'ok');
  assert.equal(result.homecoming.state, 'STANDBY');
  const v = verifyAudit(path.join(root, 'state'));
  assert.equal(v.ok, true);
  const events = readAudit(path.join(root, 'state')).map((x) => x.event);
  for (const e of ['DECIDE', 'EXECUTE', 'HOMECOMING']) {
    assert.ok(events.includes(e), `审计缺 ${e}`);
  }
});
