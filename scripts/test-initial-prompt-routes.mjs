// 会话初始提示词族（GET 列表/单条 · POST 写入/删除）行为测试（2026-12-14，第四十一刀）
//
// 为什么值得测：这块管的是「AI 第一次被叫醒时看到什么」。写错是静默的——
// 缺 text 当成清空，一次漏字段的调用就把操作者写好的开场白删了（代码里的注释就是
// 为这个事故留的）；writable 读成常量，磁盘只读时控制台还显示「可写」，人写完才发现没存上。
import assert from 'node:assert/strict';
import { createInitialPromptRoutes } from '../src/console-routes/console-routes-initial-prompt.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

function mk(over = {}) {
  const calls = { send: [], log: [] };
  const last = () => calls.send[calls.send.length - 1];
  const initialPrompts = over.entries ?? new Map([
    ['group:2', { text: '老二你好  这是开场', createdAt: 100, updatedAt: 300 }],
    ['private:1', { text: '老大', createdAt: 50, updatedAt: 200 }],
  ]);
  const d = {
    initialPrompts,
    initialPromptMaxChars: () => over.maxChars ?? 500,
    getInitialPromptWritable: () => over.writable !== false,
    canonicalV2Key: (k) => (/^(group|private):\d+$/.test(k) ? k : null),
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    log: (...a) => calls.log.push(a.map(String).join(' ')),
    setInitialPrompt: (k, text) => {
      if (over.setResult) return over.setResult;
      if (!k) return { ok: false, error: 'key 不能为空', statusCode: 400 };
      calls.set = { k, text };
      const deleted = text === '';
      return { ok: true, key: k, deleted, chars: text.length, entry: deleted ? null : { updatedAt: 999 } };
    },
  };
  const routes = createInitialPromptRoutes(d);
  const run = (k, { method, path, body } = {}) => {
    if (body !== undefined) over.body = body;
    return routes[k]({ req: { method, headers: {} }, url: new URL(`http://127.0.0.1:14789${path}`) });
  };
  return { calls, last, run };
}

const get = (o, q = '') => o.run('GET /api/socialV2/initial-prompt', { method: 'GET', path: `/api/socialV2/initial-prompt${q}` });
const post = (o, body) => o.run('POST /api/socialV2/initial-prompt', { method: 'POST', path: '/api/socialV2/initial-prompt', body });

await ok('接线形态：两个 handler 都是 ctx 单参', () => {
  const o = mk();
  const routes = createInitialPromptRoutes({});
  for (const [k, h] of Object.entries(routes)) assert.equal(h.length, 1, `${k} 形参 ${h.length} 个`);
  assert.equal(Object.keys(routes).length, 2);
  void o;
});

// ── GET 列表 ──
await ok('无 key → 列出全部条目，按 updatedAt 降序', async () => {
  const o = mk();
  await get(o);
  const b = o.last().body;
  assert.equal(b.ok, true);
  assert.equal(b.entries.length, 2);
  assert.deepEqual(b.entries.map((e) => e.key), ['group:2', 'private:1']);
});

await ok('列表 preview 压空白并截到 80 字，带 chars/时间戳', async () => {
  const o = mk({ entries: new Map([['group:9', { text: `${'x'.repeat(100)}\n\n  尾巴`, createdAt: 1, updatedAt: 2 }]]) });
  await get(o);
  const e = o.last().body.entries[0];
  assert.equal(e.preview.length, 80);
  assert.equal(e.preview.includes('\n'), false);
  assert.equal(e.chars, 106);
  assert.equal(e.createdAt, 1);
  assert.equal(e.updatedAt, 2);
});

// 插入序故意与 updatedAt 顺序相反：只断「顺序」会被「两者都变成 0」的变异骗过
// （0-0 恒等于 0，排序退化成保持插入序）。同时断时间戳本身。
await ok('乱序插入 → 仍按 updatedAt 降序，且时间戳原样透出', async () => {
  const o = mk({
    entries: new Map([
      ['group:1', { text: 'a', createdAt: 1, updatedAt: 10 }],
      ['group:2', { text: 'b', createdAt: 2, updatedAt: 30 }],
      ['group:3', { text: 'c', createdAt: 3, updatedAt: 20 }],
    ]),
  });
  await get(o);
  const list = o.last().body.entries;
  assert.deepEqual(list.map((e) => e.key), ['group:2', 'group:3', 'group:1']);
  assert.deepEqual(list.map((e) => e.updatedAt), [30, 20, 10]);
  assert.deepEqual(list.map((e) => e.createdAt), [2, 3, 1]);
});

await ok('列表带 maxChars 与当前 writable', async () => {
  const o = mk({ maxChars: 800, writable: false });
  await get(o);
  assert.equal(o.last().body.maxChars, 800);
  assert.equal(o.last().body.writable, false);
});

// ── GET 单条 ──
await ok('key 格式非法 → 400', async () => {
  const o = mk();
  await get(o, '?key=user:1');
  assert.equal(o.last().status, 400);
});

await ok('key 合法且存在 → exists true + 正文 + 时间戳', async () => {
  const o = mk();
  await get(o, '?key=private:1');
  const b = o.last().body;
  assert.equal(b.exists, true);
  assert.equal(b.text, '老大');
  assert.equal(b.createdAt, 50);
  assert.equal(b.updatedAt, 200);
});

await ok('key 合法但不存在 → exists false、text 空串（不是 404）', async () => {
  const o = mk();
  await get(o, '?key=group:77');
  assert.equal(o.last().status, 200);
  assert.equal(o.last().body.exists, false);
  assert.equal(o.last().body.text, '');
});

// ── POST ──
await ok('缺 text 且非 delete → 400，且绝不当作清空', async () => {
  const o = mk();
  await post(o, { key: 'private:1' });
  assert.equal(o.last().status, 400);
  assert.equal(o.calls.set, undefined, '不调 setInitialPrompt 才安全');
});

await ok('text 为空串 → 允许，按删除处理', async () => {
  const o = mk();
  await post(o, { key: 'private:1', text: '' });
  assert.equal(o.last().body.deleted, true);
  assert.deepEqual(o.calls.set, { k: 'private:1', text: '' });
});

await ok('delete:true → 删除，日志写「已删除」', async () => {
  const o = mk();
  await post(o, { key: 'private:1', delete: true });
  assert.equal(o.last().body.deleted, true);
  assert.match(o.calls.log[0], /已删除会话初始提示词 private:1/);
});

await ok('正常写入 → 200，日志带字符数与「仅首次唤醒注入」', async () => {
  const o = mk();
  await post(o, { key: 'group:5', text: '你好呀' });
  assert.equal(o.last().status, 200);
  assert.equal(o.last().body.chars, 3);
  assert.match(o.calls.log[0], /已保存会话初始提示词 group:5（3 字符，仅首次唤醒注入）/);
});

await ok('setInitialPrompt 报错 → 透传 statusCode 与错误文案', async () => {
  const o = mk({ setResult: { ok: false, error: '磁盘只读', statusCode: 503 } });
  await post(o, { key: 'group:5', text: 'x' });
  assert.equal(o.last().status, 503);
  assert.equal(o.last().body.error, '磁盘只读');
});

await ok('setInitialPrompt 不带 statusCode → 默认 400', async () => {
  const o = mk({ setResult: { ok: false, error: '没有 key' } });
  await post(o, { key: '', text: 'x' });
  assert.equal(o.last().status, 400);
});

await ok('写入成功后回包带 updatedAt 与 maxChars', async () => {
  const o = mk({ maxChars: 640 });
  await post(o, { key: 'group:5', text: 'x' });
  assert.equal(o.last().body.updatedAt, 999);
  assert.equal(o.last().body.maxChars, 640);
});

console.log(`\n${pass} passed`);