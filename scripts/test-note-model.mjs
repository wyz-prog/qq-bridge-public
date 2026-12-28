// 便签去模板化判据（2026-12-07）：模型写正文、模板兜底、污染过滤、长度与出处。
// 铁律：模型失败不能阻塞自主循环；便签是生活记录，不是助手工作笔记。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NOTE_DEFAULTS, resolveNoteConfig, sanitizeNoteText, generateNoteContent
} from '../src/autonomous/autonomous-note-lib.js';
import { renderNoteBody } from '../src/autonomous/autonomous-interest-lib.js';
import { A2Runner } from '../src/autonomous/autonomous-a2-exec-lib.js';

const T0 = new Date(2026, 11, 7, 14, 30).getTime();

// N① 默认配置与解析
test('N① resolveNoteConfig 默认开、模型 qwen-flash、边界可覆盖', () => {
  const d = resolveNoteConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.model, 'qwen-flash');
  assert.equal(d.maxChars, NOTE_DEFAULTS.maxChars);
  const c = resolveNoteConfig({ autonomous: { noteModel: { model: 'qwen-turbo', maxChars: 9999 } } });
  assert.equal(c.model, 'qwen-turbo');
  assert.equal(c.maxChars, 600, 'maxChars 有上限，防止越写越长');
  const off = resolveNoteConfig({ autonomous: { noteModel: false } });
  assert.equal(off.enabled, false);
});

// N② 清洗：去围栏/标题/列表，保留正文
test('N② sanitizeNoteText 去掉 Markdown 壳，留下正文', () => {
  const r = sanitizeNoteText('```md\n# 今天\n- 我把窗边的光记了下来，像谁把橘子皮摊在桌上晾着。\n```');
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('#'));
  assert.ok(!r.text.includes('```'));
  assert.ok(r.text.includes('橘子皮'));
});

// N③ 污染过滤：路径 / 日志 / 门禁词一律判污染
test('N③ sanitizeNoteText 拦住工作笔记污染', () => {
  assert.equal(sanitizeNoteText('今天翻到 /srv/\qq-bridge\\state\\audit.jsonl 里的一段话，觉得很有意思。').ok, false);
  assert.equal(sanitizeNoteText('这条唯一真源的门禁判据又绿了，我盯着看了一会儿。').ok, false);
  assert.equal(sanitizeNoteText('打开 https://example.com 看了半天，窗外在下雨。').ok, false);
});

// N④ 太短 / 太长
test('N④ 过短拒绝，过长截断并加省略号', () => {
  assert.equal(sanitizeNoteText('嗯。').ok, false);
  const long = '窗外的光慢慢挪到桌角。'.repeat(40);
  const r = sanitizeNoteText(long, { maxChars: 60, minChars: 12 });
  assert.equal(r.ok, true);
  assert.ok(r.text.length <= 61, '截断到 maxChars 附近');
  assert.ok(r.text.endsWith('…'));
});

// N⑤ 提示词带真实素材（主题/在场），注入 chat 可复算
test('N⑤ generateNoteContent 把主题与在场状态写进提示词', async () => {
  let seen = null;
  const chat = async (args) => { seen = args; return { text: '下午的光落在键盘上，我想把刚才没想通的那句话再写一遍。', model: 'fake' }; };
  const r = await generateNoteContent({
    at: T0,
    decision: { intrusiveAllowed: true },
    theme: { text: '琢磨没想通的事', hits: 5 },
    context: { presenceText: '主人不在电脑前，机器空着', recentThemes: ['青花瓷', '锅巴'] },
    cfg: { autonomous: { noteModel: { enabled: true } } },
    chat
  });
  assert.equal(r.ok, true);
  assert.equal(r.model, 'fake');
  assert.ok(seen.prompt.includes('琢磨没想通的事'), '提示词带真实主题');
  assert.ok(seen.prompt.includes('主人不在电脑前'), '提示词带真实在场状态');
  assert.ok(seen.temperature > 0, '便签需要一点温度，不用 0');
});

// N⑥ 模型报错 / 空返回 / 污染 → 全部 ok=false，交给模板兜底
test('N⑥ 模型异常与污染不抛错，只返回原因', async () => {
  const boom = await generateNoteContent({ at: T0, cfg: {}, chat: async () => { throw new Error('timeout'); } });
  assert.equal(boom.ok, false);
  assert.match(boom.reason, /chat-error/);

  const empty = await generateNoteContent({ at: T0, cfg: {}, chat: async () => ({ text: '   ' }) });
  assert.equal(empty.ok, false);

  const dirty = await generateNoteContent({ at: T0, cfg: {}, chat: async () => ({ text: '今天我看了 C:\\Users\\x 下的日志，觉得门禁很有趣。' }) });
  assert.equal(dirty.ok, false);
  assert.equal(dirty.reason, 'polluted');
});

// N⑦ 关闭开关后一次模型都不调
test('N⑦ noteModel.enabled=false 直接返回 disabled', async () => {
  let called = 0;
  const r = await generateNoteContent({
    at: T0, cfg: { autonomous: { noteModel: { enabled: false } } },
    chat: async () => { called++; return { text: '不该被调用' }; }
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'disabled');
  assert.equal(called, 0);
});

// N⑧ renderNoteBody：正文接在出处之后，旧模板输出保持不变
test('N⑧ renderNoteBody 保留时间/兴趣/原因出处，正文附加在后', () => {
  const withBody = renderNoteBody({ at: T0, reason: '在场空闲', theme: { text: '锅巴', hits: 2, source: 'seeds.json' }, body: '键盘有点凉，我把手缩进袖子里。' });
  assert.ok(withBody.includes('- 时间：'));
  assert.ok(withBody.includes('- 兴趣：锅巴'));
  assert.ok(withBody.includes('- 原因：在场空闲'));
  assert.ok(withBody.includes('键盘有点凉'));
  const plain = renderNoteBody({ at: T0, reason: '在场空闲', theme: null });
  assert.ok(!/\n\n\n/.test(plain), '无正文时不额外留空段');
});

// N⑨ 执行器：noteContent 真的进了便签正文
test('N⑨ A2Runner.planAction 使用预生成正文，空则回退模板', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-note-'));
  fs.mkdirSync(path.join(root, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  const runner = new A2Runner({ root, cfg: { autonomous: { sandbox: { mode: 'dedicated-account' } } } });
  const withBody = runner.planAction({ action: 'write_playground', at: T0, decision: { reason: '在场空闲' }, theme: null, noteContent: '我把今天的光记成一句话。' });
  assert.equal(withBody.action, 'write_playground');
  assert.ok(withBody.content.includes('我把今天的光记成一句话。'));
  const fallback = runner.planAction({ action: 'write_playground', at: T0, decision: { reason: '在场空闲' }, theme: null, noteContent: null });
  assert.ok(fallback.content.includes('- 原因：在场空闲'));
  assert.ok(!fallback.content.includes('我把今天的光'), '空正文不残留上一份内容');
  fs.rmSync(root, { recursive: true, force: true });
});
