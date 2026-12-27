// C8 自发时段的闸门测试：静音窗 / 独处判定 / 日预算 / 间隔 / 退避 / 绝不开口 / 影子不留分母。
// 跑法：node scripts/test-self-spontaneous.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import {
  resolveSpontaneousConfig, shouldRun, pickTask, shadowTick, noteRun,
  readLedger, weeklyStats, markLaterUsed
} from '../src/self/self-spontaneous-lib.js';

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
}
function checkTruthy(name, v) {
  if (v) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}（假值：${JSON.stringify(v)}）`); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-spont-'));
const STATE = path.join(root, 'state');
fs.mkdirSync(STATE, { recursive: true });

// 固定一个"白天 15:00"和"夜里 02:00"的时间点（本地时区）
const atDay = (() => { const d = new Date(); d.setHours(15, 0, 0, 0); return d.getTime(); })();
const atNight = (() => { const d = new Date(); d.setHours(2, 0, 0, 0); return d.getTime(); })();
const H = 3600 * 1000;

console.log('\n[1] 开关与恒定不开口');
{
  const c = resolveSpontaneousConfig({ self: { spontaneous: { enabled: true, allowSpeak: true } } });
  check('allowSpeak 恒为 false（配置也改不动）', c.allowSpeak, false);
  check('默认影子模式', resolveSpontaneousConfig({}).shadow, true);
  const off = shouldRun({ at: atDay, presence: 'AWAY', idleMs: 60 * 60 * 1000, cfg: { self: { spontaneous: { enabled: false, shadow: false } } }, ledger: [] });
  check('双关=off', off.reason, 'off');
}

console.log('\n[2] 静音窗 / 在场 / 刚走开');
{
  const cfg = { self: { spontaneous: { enabled: false, shadow: true } } };
  check('凌晨静音', shouldRun({ at: atNight, presence: 'AWAY', idleMs: 2 * H, cfg, ledger: [] }).reason, 'quiet');
  check('人在场不算独处', shouldRun({ at: atDay, presence: 'PRESENT', idleMs: 2 * H, cfg, ledger: [] }).reason, 'present');
  check('刚走开 5 分钟不算', shouldRun({ at: atDay, presence: 'AWAY', idleMs: 5 * 60 * 1000, cfg, ledger: [] }).reason, 'not-idle');
  const ok = shouldRun({ at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg, ledger: [] });
  check('白天+离场+久未动=可跑', [ok.run, ok.reason], [true, 'ok']);
  check('此时是影子', ok.shadow, true);
}

console.log('\n[3] 日预算 / 间隔 / 退避');
{
  const cfg = { self: { spontaneous: { enabled: true, shadow: false } } };
  const runRow = (at, laterUsed = false) => ({ at, delivery: 'silent', later_used: laterUsed, reason: 'ok' });
  const today = new Date(atDay).toISOString().slice(0, 10);
  const d = new Date(atDay);
  const t0 = new Date(d); t0.setHours(9, 0, 0, 0);
  const t1 = new Date(d); t1.setHours(13, 30, 0, 0);
  check('今天已跑 2 次=budget', shouldRun({
    at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg,
    ledger: [runRow(t0.getTime()), runRow(t1.getTime())]
  }).reason, 'budget');
  check('离上次太近=gap', shouldRun({
    at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg,
    ledger: [runRow(atDay - 1 * H)]
  }).reason, 'gap');
  // 连续 3 次无产出 → 退避（间隔被拉到 4h×2）。账本按时间升序，最后一条才是"上次"。
  const noOut = [runRow(atDay - 14 * H), runRow(atDay - 9 * H), runRow(atDay - 4.1 * H)];
  const back = shouldRun({ at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg, ledger: noOut });
  checkTruthy(`退避生效（${back.reason}）`, /^backoff-x/.test(back.reason));
  checkTruthy('影子记录不占预算', (() => {
    const shadowOnly = [{ at: atDay - 10 * 60 * 1000, delivery: 'shadow', decision: 'WOULD_RUN' },
      { at: atDay - 20 * 60 * 1000, delivery: 'shadow', decision: 'WOULD_RUN' }];
    return shouldRun({ at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg, ledger: shadowOnly }).run === true;
  })());
  void today;
}

console.log('\n[4] 做什么：具体清单，不给"自由发挥"');
{
  const t = pickTask({ at: atDay, hasBadExperience: false });
  checkTruthy('没有坏经验时不派"重写经验"', t.kind !== 'experience-rewrite');
  const t2 = pickTask({ at: atDay, hasBadExperience: true });
  checkTruthy('任务带具体说明', typeof t2.detail === 'string' && t2.detail.length > 4);
  const kinds = new Set();
  for (let i = 0; i < 4; i++) kinds.add(pickTask({ at: atDay + i * 86400000, hasBadExperience: false }).kind);
  checkTruthy('按天轮换，不是永远同一件', kinds.size > 1);
}

console.log('\n[5] 影子跑只记账、不动数据');
{
  const cfg = { self: { spontaneous: { enabled: false, shadow: true } } };
  const before = fs.existsSync(path.join(STATE, 'self')) ? fs.readdirSync(path.join(STATE, 'self')).join(',') : '';
  const r = shadowTick(STATE, { at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg });
  check('记的是 WOULD_RUN', r.decision.decision, 'WOULD_RUN');
  check('delivery=shadow', r.decision.delivery, 'shadow');
  const after = fs.readdirSync(path.join(STATE, 'self')).join(',');
  checkTruthy('除了账本没多出别的东西', after.replace('spontaneous.jsonl', '') === before.replace(/^,|,$/g, '') || before === '');
  const rows = readLedger(STATE, { limit: 10 });
  checkTruthy('账本落盘', rows.length >= 1);
}

console.log('\n[6] 真跑必须不开口，且能反算值不值');
{
  const cfg = { self: { spontaneous: { enabled: true, shadow: false } } };
  const r = noteRun(STATE, { at: atDay, task: 'interest-note', detail: '最近迷上旧磁带', artifact: '旧磁带' }, { cfg });
  check('真跑 delivery=silent', r.row.delivery, 'silent');
  checkTruthy('账本带 undo 指针字段', 'undo_ptr' in r.row);
  const st0 = weeklyStats(STATE, { at: atDay, cfg });
  check('分母只算真跑的', st0.delivered, 1);
  const used = markLaterUsed(STATE, { at: atDay, text: '今天又翻了旧磁带' }, { cfg });
  check('回填命中', used.changed, 1);
  const st1 = weeklyStats(STATE, { at: atDay, cfg });
  check('命中率=1', st1.hitRate, 1);
  checkTruthy('影子决策数单独统计', typeof st1.shadowWouldRun === 'number');
}

console.log('\n[7] 生产接线：影子用真实 presence，回填有人调');
{
  const { fileURLToPath } = await import('node:url');
  const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const bridgeSrc = bridgeSource();
  const schedSrc = fs.readFileSync(path.join(REPO, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');
  checkTruthy('桥接不再把 presence 写死 AWAY', !/presence:\s*'AWAY'/.test(bridgeSrc));
  checkTruthy('桥接调用 markLaterUsed 回填', /markLaterUsed\(STATE_DIR/.test(bridgeSrc));
  checkTruthy('调度器用本跳真实 presence 记影子', /shadowTick\(stateDir,\s*\{[\s\S]{0,120}?presence,/.test(schedSrc));
  checkTruthy('dry / --away 不记影子', /!dry && !pv\.forced/.test(schedSrc));
  checkTruthy('周报脚本存在', fs.existsSync(path.join(REPO, 'scripts', 'self-spontaneous-report.mjs')));
}

console.log('\n[8] 假输入的行不进任何分母');
{
  const cfg = { self: { spontaneous: { enabled: true, shadow: false } } };
  const invalidRun = { at: atDay - 1 * H, delivery: 'silent', later_used: false, reason: 'ok', invalid: true };
  checkTruthy('invalid 真跑行不占预算/间隔', shouldRun({
    at: atDay, presence: 'AWAY', idleMs: 2 * H, cfg, ledger: [invalidRun]
  }).run === true);
  const before = weeklyStats(STATE, { at: atDay, cfg });
  fs.appendFileSync(path.join(STATE, 'self', 'spontaneous.jsonl'),
    `${JSON.stringify({ at: atDay, decision: 'WOULD_RUN', reason: 'ok', delivery: 'shadow', later_used: false, invalid: true })}\n`);
  const after = weeklyStats(STATE, { at: atDay, cfg });
  check('invalid 影子行不进统计', [after.shadowWouldRun, after.delivered], [before.shadowWouldRun, before.delivered]);
}

console.log('\n[9] self 配置真的进得了 loadConfig（2026-12-06 接线）');
{
  const BRIDGE = bridgeSource();
  checkTruthy('loadConfig 透传 self 整块',
    /self:\s*\{\s*\.\.\.\(file\.self\s*\?\?\s*\{\}\)\s*\}/.test(BRIDGE));
  const cfg = { self: { spontaneous: { enabled: true, shadow: true } } };
  const r = resolveSpontaneousConfig(cfg);
  check('self.spontaneous.enabled 生效', r.enabled, true);
  check('shadow 保持 true（C8 不许真跑）', r.shadow, true);
}

console.log(`\n${fail === 0 ? '全绿' : '有失败'}：${pass} 通过 / ${fail} 失败\n`);
try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 临时目录删不掉不影响结论 */ }
process.exit(fail === 0 ? 0 : 1);
