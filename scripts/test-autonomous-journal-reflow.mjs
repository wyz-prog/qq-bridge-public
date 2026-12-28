#!/usr/bin/env node
// 自主生活经历回流共享日记：判据（TDD）。
//
// 目标：让小吉「记得」自己在电脑里做过的事 —— 把 A2 审计链里的 EXECUTE 事件
// 压成一句人话，作为第 4 个来源汇进 shared-journal，跟家/QQ/微信一起进人格。
//
// 隐私/真实性红线（来自本项目已验证事故，判据必须锁死）：
//  - 只取 actor=autonomous-agent 的 EXECUTE 事件（DECIDE 是意图不是事实，HOMECOMING 是归位）；
//  - 路径 target、内部理由 reason、hash 一律不进正文 —— 正文由 action 白名单映射成固定人话；
//  - 未知 action fail-closed 跳过，不把没见过的内部标识喂给人格；
//  - 每条 ≤80 字、有界、可去重、坏行降级不崩。
//
// 跑法：node scripts/test-autonomous-journal-reflow.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sj from './shared-journal.mjs';

const T = Date.parse('2026-12-05T21:00:00+08:00');
let pass = 0;
let fail = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`PASS  ${name}`); }
  catch (e) { fail += 1; console.log(`FAIL  ${name}: ${e.message}`); }
};

const evt = (over = {}) => ({
  actor: 'autonomous-agent',
  event: 'EXECUTE',
  ts: new Date(T).toISOString(),
  detail: {
    action: 'write_playground',
    reason: '空闲且过冷却，做一件白名单内的小事',
    target: '/srv/\qq-bridge\\playground\\note-1796472673489.md',
    tier: 'deep', ...(over.detail || {}),
  },
  ...over,
});

// A1 三个新导出就位
t('A1 collectAutonomous / parseAutonomousRows / AUTONOMOUS_ACTION_TEXT 导出', () => {
  assert.equal(typeof sj.collectAutonomous, 'function');
  assert.equal(typeof sj.parseAutonomousRows, 'function');
  assert.ok(sj.AUTONOMOUS_ACTION_TEXT && typeof sj.AUTONOMOUS_ACTION_TEXT === 'object');
});

// A2 只取 EXECUTE：DECIDE / HOMECOMING 不进日记（意图/归位不是"做过的事"）
t('A2 只取 EXECUTE，DECIDE/HOMECOMING 跳过', () => {
  const rows = [evt({ event: 'DECIDE' }), evt(), evt({ event: 'HOMECOMING' })];
  const got = sj.parseAutonomousRows(rows, { now: T });
  assert.equal(got.length, 1);
  assert.equal(got[0].source, 'autonomous');
  assert.equal(got[0].who, 'self');
});

// A3 actor 必须是 autonomous-agent
t('A3 非 autonomous-agent 的 EXECUTE 一律跳过', () => {
  const rows = [evt({ actor: 'some-other-agent' }), evt()];
  const got = sj.parseAutonomousRows(rows, { now: T });
  assert.equal(got.length, 1);
  assert.equal(got[0].who, 'self');
});

// A4 路径不进正文（Windows 路径 + playground 文件名都不许出现）
t('A4 target 路径不进日记正文', () => {
  const got = sj.parseAutonomousRows([evt()], { now: T });
  assert.equal(got.length, 1);
  assert.ok(!/[A-Za-z]:[\\/]/.test(got[0].text), `正文漏路径: ${got[0].text}`);
  assert.ok(!got[0].text.includes('note-'), `正文漏文件名: ${got[0].text}`);
});

// A5 内部理由机器腔不进正文
t('A5 reason 内部理由不进日记正文', () => {
  const got = sj.parseAutonomousRows([evt()], { now: T });
  assert.ok(!got[0].text.includes('冷却'), `正文漏内部理由: ${got[0].text}`);
  assert.ok(!got[0].text.includes('白名单'), `正文漏内部理由: ${got[0].text}`);
});

// A6 action 白名单映射成人话
t('A6 write_playground 映射成人话', () => {
  const got = sj.parseAutonomousRows([evt()], { now: T });
  assert.equal(got[0].text, '在游乐场写了一张便签');
});

// A7 未知 action fail-closed
t('A7 未知 action 跳过，不把内部标识喂给人格', () => {
  const rows = [evt({ detail: { action: 'run_powershell' } }), evt()];
  const got = sj.parseAutonomousRows(rows, { now: T });
  assert.equal(got.length, 1);
  assert.equal(got[0].text, '在游乐场写了一张便签');
});

// A8 每条 ≤80 字
t('A8 每条正文 ≤80 字', () => {
  const got = sj.parseAutonomousRows([evt(), evt({ detail: { action: 'screenshot' } })], { now: T });
  assert.ok(got.every((e) => e.text.length <= 80));
});

// A9 渲染进日记，标注 [独处·我方]
t('A9 renderJournalSection 渲染 autonomous 为 [独处·我方]', () => {
  const e = sj.parseAutonomousRows([evt()], { now: T })[0];
  const s = sj.renderJournalSection([e], T);
  assert.ok(s.includes('[独处·我方]'), `来源标签不对: ${s}`);
  assert.ok(s.includes('在游乐场写了一张便签'), `正文没渲染: ${s}`);
});

// A10 去重：同一件事（同 action+同时间窗）只记一次
t('A10 dedupKey 对 autonomous 生效', () => {
  const a = sj.parseAutonomousRows([evt()], { now: T })[0];
  const b = sj.parseAutonomousRows([evt({ ts: new Date(T + 1000).toISOString() })], { now: T })[0];
  assert.equal(sj.dedupKey(a), sj.dedupKey(b));
});

// A11 时间戳取审计 ts，不是采集时间
t('A11 ts 取审计事件时间', () => {
  const got = sj.parseAutonomousRows([evt()], { now: T });
  assert.equal(got[0].ts, T);
});

// A12 坏行/空输入降级不崩
t('A12 坏 JSON 行与空输入降级', () => {
  assert.deepEqual(sj.parseAutonomousRows([], { now: T }), []);
  const mixed = sj.parseAutonomousRows(['{bad json', JSON.stringify(evt()), null, evt()], { now: T });
  // 两条有效（一条字符串序列化、一条对象），坏行 '{bad json' 与 null 被跳过。
  assert.equal(mixed.length, 2);
  assert.ok(mixed.every((e) => e.text === '在游乐场写了一张便签'));
});

// A13 有界：超过上限只保留最近 N 条
t('A13 collectAutonomous 有界（最多上限条）', () => {
  const rows = Array.from({ length: 30 }, (_, i) =>
    evt({ ts: new Date(T + i * 600000).toISOString(), detail: { action: 'write_playground', target: `/srv/\p\\n${i}.md` } }));
  const got = sj.collectAutonomous({ rowsOverride: rows, now: T + 30 * 600000 });
  assert.ok(got.length <= 10, `没界住: ${got.length}`);
});

// A14 记忆段落标题必须承认独处来源，否则「三个窗口」底下出现「独处」会自相矛盾
t('A14 渲染标题包含独处，不再只说三个窗口', () => {
  const s = sj.renderJournalSection([sj.parseAutonomousRows([evt()], { now: T })[0]], T);
  assert.ok(s.includes('独处'), `标题没体现独处: ${s.slice(0, 60)}`);
  assert.ok(!s.includes('三个窗口汇过来的'), `旧的三窗口标题还在: ${s.slice(0, 60)}`);
});

// ── 遗留1：审计轮转归档（audit.jsonl.<stamp>）里的独处经历也要回流 ──
// audit.jsonl 超 8MB 会 rename 成 audit.jsonl.<ISO时间戳>，主文件从 GENESIS 重启。
// 只读主文件的实现会在轮转后把老经历全丢——判据锁死这一点。

// A15 collectAutonomous 能读归档文件（stateDir 注入沙箱，不碰真实）
t('A15 归档 audit.jsonl.<stamp> 里的 EXECUTE 也回流', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-rotate-'));
  const good = evt({ ts: new Date(T).toISOString() });
  fs.writeFileSync(path.join(dir, 'audit.jsonl.2026-12-05T10-00-00-000Z'), JSON.stringify(good) + '\n', 'utf8');
  const got = sj.collectAutonomous({ stateDir: dir, now: T });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(got.length, 1);
  assert.equal(got[0].text, '在游乐场写了一张便签');
});

// A16 归档与主文件去重（同一件事不记两遍）
t('A16 归档 + 主文件同事件只记一次', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-dedup-'));
  const good = evt();
  fs.writeFileSync(path.join(dir, 'audit.jsonl.2026-12-05T10-00-00-000Z'), JSON.stringify(good) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify(good) + '\n', 'utf8');
  const got = sj.collectAutonomous({ stateDir: dir, now: T });
  fs.rmSync(dir, { recursive: true, force: true });
  const keys = new Set(got.map(sj.dedupKey));
  assert.equal(keys.size, got.length, `跨文件重复: ${got.length} 条但只有 ${keys.size} 个不同 key`);
});

// A17 归档文件名必须是 audit.jsonl.<stamp> 格式，别的后缀不读（防误读 .bak/临时文件）
t('A17 只认 audit.jsonl.<stamp> 归档命名', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-pattern-'));
  const good = evt();
  fs.writeFileSync(path.join(dir, 'audit.jsonl.bak'), JSON.stringify(good) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'audit.jsonl.tmp-123'), JSON.stringify(good) + '\n', 'utf8');
  const got = sj.collectAutonomous({ stateDir: dir, now: T });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(got.length, 0);
});

// ── 遗留2：其余三种 action 映射（当前真实审计只跑过 write_playground，
// 截图/OCR/开应用是受控夹具验证映射文本，不冒充真实执行）──
t('A18 screenshot/ocr/open_app 映射文本正确（受控夹具，非真实执行）', () => {
  const texts = sj.parseAutonomousRows([
    evt({ detail: { action: 'screenshot' } }),
    evt({ detail: { action: 'ocr' } }),
    evt({ detail: { action: 'open_app' } }),
  ], { now: T }).map((e) => e.text);
  assert.deepEqual(texts, ['截了一张屏', '认了一张图上的字', '打开了一个应用']);
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
