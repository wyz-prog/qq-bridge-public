// 表情库四端点（sticker-note / sticker-remark / sticker-list GET / sticker-list POST）行为测试。
// 重点在四处静默错：
//   ① 四道闸（体系开关 / 会话绑定 / 模式准入 / 工具开关）漏一道 → 她能改别的会话的表情
//   ② GET 上放开了 refresh → 写操作挂 GET，绕开 CSRF 防护
//   ③ tryReserveForceSync 被换成「传时间戳」→ 10 秒限流钉成快照，等于没有
//   ④ getCfg 被换成 cfg 快照 → 改配置后 maxListCount 不生效
import assert from 'node:assert/strict';
import { createSocialStickerRoutes } from '../src/console-routes/console-routes-social-stickers.js';

let pass = 0;
async function okAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

function mk(over = {}) {
  const calls = { send: [], sync: [], reserve: 0, note: [], remark: [], logs: [], cfg: 0 };
  const d = {
    sendJson: (body, status) => calls.send.push({ body, status: status ?? 200 }),
    readBody: async () => over.body ?? {},
    stickerEnabled: () => (over.enabled === false ? false : true),
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => (over.sessionAllowed === false ? false : true),
    v2ToolEnabled: (name) => (over.tools && over.tools[name] === false ? false : true),
    applyStickerNoteV2: (id, note, tags, usage) => {
      calls.note.push([id, note, tags, usage]);
      // 注意：这里不能用 ??，因为「找不到表情」要的就是 null，?? 会把 null 吃掉变成默认对象
      return Object.hasOwn(over, 'noteEntry') ? over.noteEntry : { id, desc: 'd' };
    },
    setStickerRemarkV2: async (id, remark) => {
      calls.remark.push([id, remark]);
      if (over.remarkThrows) throw new Error('onebot down');
      return { id, desc: remark };
    },
    syncStickerLibrary: async (force) => {
      calls.sync.push(force);
      if (over.syncThrows) throw new Error('boom');
      return over.synced ?? { entries: [{ id: 's1' }], syncedAt: 111, fromCache: false };
    },
    formatStickerList: (entries, query, count) => ({ items: entries, query, count }),
    stickerEntries: [{ id: 'fallback' }],
    stickerSyncedAt: 222,
    getCfg: () => {
      calls.cfg += 1;
      return { socialV2: { sticker: { maxListCount: over.maxListCount ?? 100 } } };
    },
    log: (...a) => calls.logs.push(a.join(' ')),
    tryReserveForceSync: () => {
      calls.reserve += 1;
      return over.reserve ?? true;
    },
  };
  return { routes: createSocialStickerRoutes(d), calls };
}

function req(method, path, headers = {}) {
  return { req: { method, headers }, url: new URL(`http://localhost${path}`) };
}

const TOKEN = { 'x-agent-token': 'good' };

console.log('通用闸门');

await okAsync('表情体系关闭：403，且不读 body、不动库', async () => {
  const { routes, calls } = mk({ enabled: false });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(calls.send[0].status, 403);
  assert.equal(calls.send[0].body.error, '表情包体系已关闭');
  assert.equal(calls.note.length, 0);
});

await okAsync('带 token 但 key 为空：400，不动库', async () => {
  const { routes, calls } = mk({ body: {} });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.note.length, 0);
});

await okAsync('只有 stickerId 空、key 有：仍要 400（两个字段各缺一次都要拦住）', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.note.length, 0);
});

await okAsync('只有 key 空、stickerId 有：仍要 400', async () => {
  const { routes, calls } = mk({ body: { stickerId: 's1' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.note.length, 0);
});

await okAsync('GET 带 token 但 listStickers 工具关闭：403（不带 token 不受此限）', async () => {
  const a = mk({ tools: { listStickers: false } });
  await a.routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k', TOKEN));
  assert.equal(a.calls.send[0].status, 403);
  assert.equal(a.calls.send[0].body.error, '工具未启用：qq_list_stickers');
  assert.equal(a.calls.sync.length, 0);
  const b = mk({ tools: { listStickers: false } });
  await b.routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k'));
  assert.equal(b.calls.send[0].status, 200);
});

await okAsync('agent token 不对：403', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', { 'x-agent-token': 'bad' }));
  assert.equal(calls.send[0].status, 403);
  assert.equal(calls.send[0].body.error, 'agent token 无效');
  assert.equal(calls.note.length, 0);
});

await okAsync('会话不在当前模式允许范围：403', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1' }, sessionAllowed: false });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(calls.send[0].body.error, '目标不在当前模式允许范围内');
  assert.equal(calls.note.length, 0);
});

await okAsync('工具未启用：403 且报工具名', async () => {
  const a = mk({ body: { key: 'group:1', stickerId: 's1' }, tools: { stickerNote: false } });
  await a.routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(a.calls.send[0].body.error, '工具未启用：qq_sticker_note');
  const b = mk({ body: { key: 'group:1', stickerId: 's1' }, tools: { setStickerRemark: false } });
  await b.routes['POST /api/socialV2/sticker-remark'](req('POST', '/api/socialV2/sticker-remark', TOKEN));
  assert.equal(b.calls.send[0].body.error, '工具未启用：qq_set_sticker_remark');
});

await okAsync('不带 agent token（操作者通道）：跳过四道闸直接成功', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1', note: 'hi' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', {}));
  assert.equal(calls.send[0].status, 200);
  assert.equal(calls.note.length, 1);
});

console.log('sticker-note');

await okAsync('找不到表情：404，且写日志的只有失败路径', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 'nope' }, noteEntry: null });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.equal(calls.send[0].status, 404);
  assert.match(calls.send[0].body.error, /nope/);
  assert.equal(calls.logs.length, 0);
});

await okAsync('note 截 200 字、usage 截 200 字、tags 去空并截 20 个', async () => {
  const longNote = '啊'.repeat(500);
  const tags = Array.from({ length: 30 }, (_, i) => ` t${i} `);
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1', note: longNote, usage: 'u'.repeat(300), tags } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  const [id, note, gotTags, usage] = calls.note[0];
  assert.equal(id, 's1');
  assert.equal(note.length, 200);
  assert.equal(gotTags.length, 20);
  assert.equal(gotTags[0], 't0');
  assert.equal(usage.length, 200);
});

await okAsync('note/tags/usage 全缺：传 undefined，不传空串（空串会被当成「清空」）', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  const [, note, gotTags, usage] = calls.note[0];
  assert.equal(note, undefined);
  assert.equal(gotTags, undefined);
  assert.equal(usage, undefined);
});

await okAsync('tags 传字符串（不是数组）：当空数组处理，不当字符逐字切', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1', tags: 'abc' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.deepEqual(calls.note[0][2], []);
});

await okAsync('成功时返回 key 与最新表情，并写一条日志', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1', note: 'n' } });
  await routes['POST /api/socialV2/sticker-note'](req('POST', '/api/socialV2/sticker-note', TOKEN));
  assert.deepEqual(calls.send[0].body, { ok: true, key: 'group:1', sticker: { id: 's1', desc: 'd' } });
  assert.equal(calls.logs.length, 1);
});

console.log('sticker-remark');

await okAsync('写备注成功：回显 entry', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1', remark: '哈哈' } });
  await routes['POST /api/socialV2/sticker-remark'](req('POST', '/api/socialV2/sticker-remark', TOKEN));
  assert.deepEqual(calls.send[0].body, { ok: true, key: 'group:1', sticker: { id: 's1', desc: '哈哈' } });
  assert.equal(calls.remark[0][1], '哈哈');
});

await okAsync('写备注抛错：500 且带原因，不是 200', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', stickerId: 's1', remark: 'x' }, remarkThrows: true });
  await routes['POST /api/socialV2/sticker-remark'](req('POST', '/api/socialV2/sticker-remark', TOKEN));
  assert.equal(calls.send[0].status, 500);
  assert.match(calls.send[0].body.error, /onebot down/);
});

console.log('sticker-list GET');

await okAsync('GET 永不 force：即便 URL 上带 refresh=1', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=group:1&refresh=1'));
  assert.deepEqual(calls.sync, [false]);
});

await okAsync('GET 缺 key：400，不碰表情库', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list'));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.sync.length, 0);
});

await okAsync('count 被夹在 [1,500] 且不超过 maxListCount', async () => {
  const a = mk({ maxListCount: 100 });
  await a.routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k&count=9999'));
  assert.equal(a.calls.send[0].body.count, 100);
  const b = mk({ maxListCount: 9999 });
  await b.routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k&count=9999'));
  assert.equal(b.calls.send[0].body.count, 500);
  const c = mk();
  await c.routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k&count=0'));
  assert.equal(c.calls.send[0].body.count, 48);
});

await okAsync('每次请求重新取 cfg：maxListCount 改了立刻生效', async () => {
  let max = 50;
  const send = [];
  const routes = createSocialStickerRoutes({
    sendJson: (b, s) => send.push({ body: b, status: s ?? 200 }),
    readBody: async () => ({}),
    stickerEnabled: () => true,
    agentTokenOk: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    syncStickerLibrary: async () => ({ entries: [], syncedAt: 1, fromCache: false }),
    formatStickerList: (e, q, c) => ({ count: c }),
    stickerEntries: [],
    stickerSyncedAt: 0,
    getCfg: () => ({ socialV2: { sticker: { maxListCount: max } } }),
    log: () => {},
  });
  await routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k&count=999'));
  assert.equal(send[0].body.count, 50);
  max = 200;
  await routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k&count=999'));
  assert.equal(send[1].body.count, 200);
});

await okAsync('同步失败回落到 stickerEntries / stickerSyncedAt', async () => {
  const { routes, calls } = mk({ synced: {} });
  await routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k'));
  assert.deepEqual(calls.send[0].body.items, [{ id: 'fallback' }]);
  assert.equal(calls.send[0].body.syncedAt, 222);
  assert.equal(calls.send[0].body.fromCache, false);
});

await okAsync('同步抛错：500 且错误原因带出来', async () => {
  const { routes, calls } = mk({ syncThrows: true });
  await routes['GET /api/socialV2/sticker-list'](req('GET', '/api/socialV2/sticker-list?key=k'));
  const last = calls.send.pop();
  assert.equal(last.status, 500);
  assert.match(last.body.error, /boom/);
});

console.log('sticker-list POST');

await okAsync('无 token + refresh=true：不占限流额度，直接同步', async () => {
  const { routes, calls } = mk({ body: { key: 'k', refresh: true } });
  await routes['POST /api/socialV2/sticker-list'](req('POST', '/api/socialV2/sticker-list', {}));
  assert.equal(calls.reserve, 0);
  assert.deepEqual(calls.sync, [true]);
});

await okAsync('有 token + refresh=true：先占限流额度', async () => {
  const { routes, calls } = mk({ body: { key: 'k', refresh: true } });
  await routes['POST /api/socialV2/sticker-list'](req('POST', '/api/socialV2/sticker-list', TOKEN));
  assert.equal(calls.reserve, 1);
  assert.deepEqual(calls.sync, [true]);
});

await okAsync('有 token + 额度用完：降级成非强制同步（还返回列表，不报错）', async () => {
  const { routes, calls } = mk({ body: { key: 'k', refresh: true }, reserve: false });
  await routes['POST /api/socialV2/sticker-list'](req('POST', '/api/socialV2/sticker-list', TOKEN));
  assert.equal(calls.reserve, 1);
  assert.deepEqual(calls.sync, [false]);
  assert.equal(calls.send[0].status, 200);
});

await okAsync('refresh 不是 true：不占额度', async () => {
  const { routes, calls } = mk({ body: { key: 'k', refresh: 'yes' } });
  await routes['POST /api/socialV2/sticker-list'](req('POST', '/api/socialV2/sticker-list', TOKEN));
  assert.equal(calls.reserve, 0);
  assert.deepEqual(calls.sync, [false]);
});

await okAsync('四条路由都注册了，且 METHOD 与路径严格对应', async () => {
  const { routes } = mk();
  const keys = Object.keys(routes).sort();
  assert.deepEqual(keys, [
    'GET /api/socialV2/sticker-list',
    'POST /api/socialV2/sticker-list',
    'POST /api/socialV2/sticker-note',
    'POST /api/socialV2/sticker-remark',
  ]);
});

console.log(`\n${pass} 条通过`);