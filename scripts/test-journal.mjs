// 「她的一天」判据（2026-12-08）：每个安静动作都留一句她自己的话。
// 铁律：模型失败用事实句兜底；只写 playground；失败/拒绝不写；不碰审计与经历账。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fallbackObservation, appendJournal, generateObservation, actionLabel
} from '../src/autonomous/autonomous-journal-lib.js';
import { A2Runner } from '../src/autonomous/autonomous-a2-exec-lib.js';

const T0 = new Date(2026, 11, 8, 0, 20).getTime();

test('J① 兜底句只陈述事实，窗口数量用真实 meta', () => {
  assert.equal(fallbackObservation({ action: 'list_windows', meta: { windows: 16 } }), '刚才数了数，屏幕上开着 16 个窗口。');
  assert.ok(fallbackObservation({ action: 'screenshot' }).includes('屏幕'));
  assert.ok(fallbackObservation({ action: 'read_file' }).includes('纸条'));
  assert.ok(actionLabel('list_windows').length > 0);
});

test('J② 追加「她的一天」：首条带日期头，第二条只追加', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-day-'));
  const one = appendJournal({ playground: dir, at: T0, action: 'list_windows', text: '屏幕上开着好多窗口，像一排没关的抽屉。' });
  assert.equal(one.ok, true);
  const file = path.join(dir, 'her-day-2026-12-08.md');
  assert.ok(fs.existsSync(file), '按本地日期建文件');
  const a = fs.readFileSync(file, 'utf8');
  assert.ok(a.startsWith('# 她的一天 · 2026-12-08'));
  assert.ok(a.includes('屏幕上开着好多窗口'));
  appendJournal({ playground: dir, at: T0 + 60000, action: 'read_file', text: '翻到一张旧纸条，字有点歪。' });
  const b = fs.readFileSync(file, 'utf8');
  assert.equal((b.match(/^# /gm) || []).length, 1, '只有一个标题，不重复');
  assert.equal((b.match(/^- /gm) || []).length, 2, '两条记录');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('J③ 空正文 / 无 playground 不写盘、不抛错', () => {
  assert.equal(appendJournal({ playground: '', at: T0, action: 'read_file', text: 'x' }).ok, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-day2-'));
  assert.equal(appendJournal({ playground: dir, at: T0, action: 'read_file', text: '   ' }).ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('J④ generateObservation 用真实动作与主题写提示词，异常返回原因', async () => {
  let seen = null;
  const ok = await generateObservation({
    action: 'list_windows', at: T0, theme: { text: '锅巴' },
    context: { presenceText: '主人在电脑前' },
    cfg: { autonomous: { noteModel: { enabled: true } } },
    chat: async (args) => { seen = args; return { text: '刚刚数了数窗口，有一扇一直没关，像留着等我回去。', model: 'fake' }; }
  });
  assert.equal(ok.ok, true);
  assert.ok(seen.prompt.includes('数了数屏幕上的窗口'));
  assert.ok(seen.prompt.includes('锅巴'));
  const bad = await generateObservation({ action: 'list_windows', at: T0, cfg: {}, chat: async () => { throw new Error('timeout'); } });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /chat-error/);
  const off = await generateObservation({ action: 'list_windows', at: T0, cfg: { autonomous: { noteModel: { enabled: false } } }, chat: async () => ({ text: '不该调用' }) });
  assert.equal(off.reason, 'disabled');
});

test('J⑤ A2Runner.recordJournal：成功才写，空观察用事实兜底', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-jr-'));
  const playground = path.join(root, 'playground');
  fs.mkdirSync(playground, { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  const runner = new A2Runner({ root, cfg: { autonomous: { sandbox: { mode: 'dedicated-account' } } } });
  const r1 = runner.recordJournal({ execution: { outcome: 'ok', action: 'list_windows', meta: { windows: 3 } }, at: T0, observation: '' });
  assert.equal(r1.ok, true);
  const text = fs.readFileSync(r1.file, 'utf8');
  assert.ok(text.includes('3 个窗口'), '空观察走事实兜底');
  const r2 = runner.recordJournal({ execution: { outcome: 'denied', action: 'list_windows' }, at: T0, observation: '不该写' });
  assert.equal(r2.ok, false, '拒绝不写');
  assert.equal((fs.readFileSync(r1.file, 'utf8').match(/^- /gm) || []).length, 1, '仍只有一条');
  assert.ok(runner.listReadable().some((f) => f.includes('her-day-')), '她能读到自己的一天');
  fs.rmSync(root, { recursive: true, force: true });
});
