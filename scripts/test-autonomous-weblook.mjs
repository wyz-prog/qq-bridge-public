// 联网只读（web_read）单测：网址闸门、HTML 转文本、笔记渲染、拒绝内网/本机。
// 全注入，不真联网——真联网验证放到运行时看 audit。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webUrlProblem, htmlToText, renderWebNote, DEFAULT_EXECUTORS } from '../src/autonomous/autonomous-exec-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'webrd-'));

test('W① 网址闸门：公网 https 放行，本机/内网/文件协议一律拒', () => {
  assert.equal(webUrlProblem('https://example.com/a?b=1'), '');
  for (const bad of ['http://example.com', 'file:///C:/Windows/win.ini', 'https://localhost:3100/x',
    'https://127.0.0.1/', 'https://192.168.1.5/', 'https://10.0.0.8/', 'https://172.20.1.1/',
    'https://169.254.1.1/', 'ftp://example.com/', 'not-a-url', 'https://intranet/']) {
    assert.notEqual(webUrlProblem(bad), '', `${bad} 应被拒`);
  }
});

test('W② HTML 转文本：去脚本样式、保留段落、按上限截断', () => {
  const html = '<html><head><title>T</title><style>p{color:red}</style></head><body><script>alert(1)</script><p>第一段</p><p>第二段 &amp; 尾巴</p></body></html>';
  const text = htmlToText(html);
  assert.ok(!/alert|color:red/.test(text), '脚本与样式必须去掉');
  assert.ok(text.includes('第一段') && text.includes('第二段 & 尾巴'));
  assert.ok(htmlToText('a'.repeat(50), 10).length <= 11, '超长要截断');
});

test('W③ 笔记渲染：带时间/地址/标题/正文摘录', () => {
  const note = renderWebNote({ url: 'https://example.com', title: '例子', text: '正文', at: 1700000000000 });
  assert.ok(note.includes('例子') && note.includes('正文') && note.includes('https://example.com'));
});

test('W④ 执行器：注入 runPs 取回 HTML，落笔记并回报字数', () => {
  const dir = tmp();
  const target = path.join(dir, 'web.md');
  const html = '<html><head><title>今天读到的</title></head><body><p>正文内容在这里</p></body></html>';
  const r = DEFAULT_EXECUTORS.web_read({
    intent: { url: 'https://example.com/x', reason: '看看' },
    target,
    at: 1700000000000,
    fsImpl: fs,
    runPs: () => html,
    maxBytes: 64 * 1024
  });
  assert.equal(r.target, target);
  assert.ok(fs.readFileSync(target, 'utf8').includes('正文内容在这里'));
  assert.equal(r.meta.title, '今天读到的');
  assert.ok(r.meta.chars > 0);
});

test('W⑤ 执行器：内网地址直接拒，不调 runPs、不落盘', () => {
  const dir = tmp();
  const target = path.join(dir, 'x.md');
  let called = 0;
  assert.throws(() => DEFAULT_EXECUTORS.web_read({
    intent: { url: 'https://192.168.0.2/admin' },
    target, at: Date.now(), fsImpl: fs, runPs: () => { called++; return ''; }, maxBytes: 1024
  }), /网址不允许/);
  assert.equal(called, 0);
  assert.equal(fs.existsSync(target), false);
});