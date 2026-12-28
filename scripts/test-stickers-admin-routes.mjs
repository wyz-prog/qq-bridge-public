// 管理端表情库四端点行为测试（2026-12-14，第四十二刀）
//
// 为什么值得测：这三条是控制台改库的唯一入口，写错全是静默的——
// ① stickerEntries / stickerSyncedAt / stickerStoreWritable 在 bridge 里都是 let，
//    按值注入后列表会永远停在上一次同步，而界面「已同步于 xx」看着依旧正常；
// ② note 的 tags 只在是数组时才转，传字符串要么报错要么把整串塞进标签；
// ③ GET 里 catch 住错误后如果忘写 500，前端会把「失败」当成功渲染。
import assert from 'node:assert/strict';
import { createStickersAdminRoutes } from '../src/console-routes/console-routes-stickers-admin.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

function mk(over = {}) {
  const calls = { send: [], notes: [], remarks: [] };
  const last = () => calls.send[calls.send.length - 1];
  let entries = over.entries ?? [{ id: 'a' }, { id: 'b' }];
  let writable = over.writable ?? true;
  let syncedAt = over.syncedAt ?? 111;
  const d = {
    getCfg: () => over.cfg ?? { socialV2: { sticker: { maxListCount: 100 } } },
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    syncStickerLibrary: async (force) => {
      if (over.syncThrows) throw new Error('网络断了');
      calls.syncForce = force;
      if (over.syncResult) return over.syncResult;
      entries = [{ id: 'c' }];
      syncedAt = 222;
      return { entries, syncedAt, fromCache: false };
    },
    formatStickerList: (list, query, count) => ({ items: list.slice(0, count).map((x) => x.id), query, count }),
    getStickerEntries: () => entries,
    getStickerSyncedAt: () => syncedAt,
    getStickerStoreWritable: () => writable,
    applyStickerNoteV2: (id, note, tags, usage) => {
      calls.notes.push({ id, note, tags, usage });
      if (over.noteMissing) return null;
      return { id, note, tags, usage };
    },
    setStickerRemarkV2: async (id, remark) => {
      calls.remarks.push({ id, remark });
      if (over.remarkThrows) throw new Error('盘只读');
      return { id, remark };
    },
  };
  const routes = createStickersAdminRoutes(d);
  const run = (k, { method, path, body } = {}) => {
    if (body !== undefined) over.body = body;
    return routes[k]({ req: { method, headers: {} }, url: new URL(`http://127.0.0.1:14789${path}`) });
  };
  return {
    calls, last, run,
    setWritable: (v) => { writable = v; },
    setEntries: (v) => { entries = v; },
    setSyncedAt: (v) => { syncedAt = v; },
  };
}

const list = (o, q = '') => o.run('GET /api/stickers', { method: 'GET', path: `/api/stickers${q}` });
const sync = (o) => o.run('POST /api/stickers/sync', { method: 'POST', path: '/api/stickers/sync' });
const note = (o, body) => o.run('POST /api/stickers/note', { method: 'POST', path: '/api/stickers/note', body });
const remark = (o, body) => o.run('POST /api/stickers/remark', { method: 'POST', path: '/api/stickers/remark', body });

await ok('接线形态：四个 handler 都是 ctx 单参（bridge 挂载只传 {req,url}）', () => {
  const o = mk();
  const routes = createStickersAdminRoutes({});
  assert.deepEqual(Object.keys(routes).sort(), [
    'GET /api/stickers', 'POST /api/stickers/note', 'POST /api/stickers/remark', 'POST /api/stickers/sync',
  ]);
  for (const k of Object.keys(routes)) assert.equal(routes[k].length, 1, `${k} 不是单参`);
  void o;
});

await ok('GET 用同步结果：syncedAt/fromCache 跟随返回值，not 用缓存的旧值', async () => {
  const o = mk();
  await list(o);
  const b = o.last().body;
  assert.equal(b.ok, true);
  assert.equal(b.syncedAt, 222);
  assert.equal(b.fromCache, false);
  assert.deepEqual(b.items, ['c']);
});

await ok('GET 不强制同步（读接口不挂写副作用）', async () => {
  const o = mk();
  await list(o);
  assert.equal(o.calls.syncForce, false);
});

await ok('GET 的 writable / entries 走 getter：状态变了立刻反映', async () => {
  const o = mk();
  await list(o);
  assert.equal(o.last().body.writable, true);
  o.setWritable(false);
  await list(o);
  assert.equal(o.last().body.writable, false, 'writable 必须是当下值，不能是搬出那一刻的快照');

  // 同步没给 entries 时要回落到 getter 里的当前数组（按值注入会拿到搬出时的空数组）
  const o2 = mk({ syncResult: {}, entries: [{ id: 'a' }, { id: 'b' }] });
  await list(o2);
  assert.deepEqual(o2.last().body.items, ['a', 'b']);
  o2.setEntries([{ id: 'n1' }]);
  await list(o2);
  assert.deepEqual(o2.last().body.items, ['n1']);
});

await ok('GET 的 count 默认 48、上限取 min(500, maxListCount)', async () => {
  const o = mk({ cfg: { socialV2: { sticker: { maxListCount: 60 } } } });
  await list(o);
  assert.equal(o.last().body.count, 48);
  await list(o, '?count=999');
  assert.equal(o.last().body.count, 60);
  await list(o, '?count=0');
  assert.equal(o.last().body.count, 48, 'count=0 应回落到默认 48');
});

await ok('GET 失败回 500 并带原因（不是 200 的假成功）', async () => {
  const o = mk({ syncThrows: true });
  await list(o);
  assert.equal(o.last().status, 500);
  assert.match(o.last().body.error, /获取表情失败/);
});

await ok('sync 走强制同步，total 取返回条目数', async () => {
  const o = mk();
  await sync(o);
  assert.equal(o.calls.syncForce, true);
  assert.equal(o.last().body.total, 1);
  assert.equal(o.last().body.syncedAt, 222);
});

await ok('sync 失败回 500', async () => {
  const o = mk({ syncThrows: true });
  await sync(o);
  assert.equal(o.last().status, 500);
  assert.match(o.last().body.error, /同步表情失败/);
});

await ok('note 缺 stickerId → 400', async () => {
  const o = mk();
  await note(o, {});
  assert.equal(o.last().status, 400);
});

await ok('note 找不到表情 → 404（不能当成功）', async () => {
  const o = mk({ noteMissing: true });
  await note(o, { stickerId: 'zzz' });
  assert.equal(o.last().status, 404);
});

await ok('note 的 tags：数组才转换，字符串一律当空数组', async () => {
  const o = mk();
  await note(o, { stickerId: 'a', tags: ['  好  ', '', '笑'] });
  assert.deepEqual(o.calls.notes[0].tags, ['好', '笑']);
  await note(o, { stickerId: 'a', tags: '好,笑' });
  assert.deepEqual(o.calls.notes[1].tags, []);
});

await ok('note 的 note/usage 截到 200 字，未传时为 undefined', async () => {
  const o = mk();
  await note(o, { stickerId: 'a', note: 'x'.repeat(260), usage: 'y'.repeat(260) });
  assert.equal(o.calls.notes[0].note.length, 200);
  assert.equal(o.calls.notes[0].usage.length, 200);
  await note(o, { stickerId: 'a' });
  assert.equal(o.calls.notes[1].note, undefined);
  assert.equal(o.calls.notes[1].usage, undefined);
});

// 「没传」与「传了空数组」是两件事：前者要透传 undefined（表示"别动这个字段"），
// 后者才是"清空"。用 || 判断是否传入会把 undefined 也当成传了，语义就反了。
await ok('note 的 tags 未传 → 透传 undefined；传 null → undefined；传 [] → 空数组', async () => {
  const o = mk();
  await note(o, { stickerId: 'a' });
  assert.equal(o.calls.notes[0].tags, undefined);
  await note(o, { stickerId: 'a', tags: null });
  assert.equal(o.calls.notes[1].tags, undefined);
  await note(o, { stickerId: 'a', tags: [] });
  assert.deepEqual(o.calls.notes[2].tags, []);
});

await ok('remark 缺 stickerId → 400；成功回 entry', async () => {
  const o = mk();
  await remark(o, {});
  assert.equal(o.last().status, 400);
  await remark(o, { stickerId: 'a', remark: '笑得真好看' });
  assert.equal(o.last().body.sticker.remark, '笑得真好看');
});

await ok('remark 抛错回 500 并带原因', async () => {
  const o = mk({ remarkThrows: true });
  await remark(o, { stickerId: 'a', remark: 'x' });
  assert.equal(o.last().status, 500);
  assert.match(o.last().body.error, /修改备注失败/);
});

console.log(`\n${pass} passed`);