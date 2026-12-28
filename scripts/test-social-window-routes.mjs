// socialV2 窗口族（constitution 只读 · notify-window 跨窗带信）行为测试（2026-12-14，第四十刀）
//
// 为什么值得测：带信是「AI 之间私下传话」的唯一通道，写错方向的后果是静默的——
// 前缀写成【带信】而调用方要的是【提醒】，对方醒来会当成闲聊而不是待办；
// 目标窗口不存在时若不回 500 而回 ok:true，发起方会以为信送到了。
// constitution 是管理员写的规则文件，404 与 403 分不清会让排障从"没写"查成"没权限"。
import assert from 'node:assert/strict';
import { createSocialWindowRoutes } from '../src/console-routes/console-routes-social-window.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

function mk(over = {}) {
  const calls = { send: [], log: [], appended: [], saved: 0, resolved: [] };
  const last = () => calls.send[calls.send.length - 1];
  const d = {
    ROOT: '/repo',
    cfg: over.cfg ?? { constitution: { file: 'x.md' } },
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    log: (...a) => calls.log.push(a.map(String).join(' ')),
    agentTokenOk: (key, tok) => (over.tokenOk === false ? false : `${key}:${tok}` === (over.goodToken ?? 'private:1:t1')),
    v2SessionAllowed: () => over.modeAllowed !== false,
    loadConstitution: (root, conf) => {
      calls.resolved.push({ root, conf });
      return over.constitution === undefined ? '宪法正文' : over.constitution;
    },
    resolveConstitutionConfig: (cfg) => cfg.constitution,
    getSocialV2State: (key) => (over.states && key in over.states ? over.states[key] : (over.noState ? null : { topics: [] })),
    appendMemoryV2: (st, kind, text) => calls.appended.push({ st, kind, text }),
    saveSocialV2State: () => { calls.saved += 1; },
  };
  const routes = createSocialWindowRoutes(d);
  const run = (k, { method, path, headers = {}, body } = {}) => {
    if (body !== undefined) over.body = body;
    return routes[k]({ req: { method, headers }, url: new URL(`http://127.0.0.1:14789${path}`) });
  };
  return { d, calls, routes, last, run };
}

const postNotify = (o, body, headers = {}) => o.run('POST /api/socialV2/notify-window', {
  method: 'POST', path: '/api/socialV2/notify-window', headers, body,
});

// ── 接线形态（2026-12-14 的双参事故就死在这里）──
await ok('接线形态：每个 handler 都是 ctx 单参（不是 (d, ctx) 双参）', () => {
  for (const [k, h] of Object.entries(mk().routes)) assert.equal(h.length, 1, `${k} 形参 ${h.length} 个`);
});

// ── constitution ──
await ok('无 key 直接返回正文，200 + readonly', async () => {
  const o = mk();
  await o.run('GET /api/socialV2/constitution', { method: 'GET', path: '/api/socialV2/constitution' });
  assert.equal(o.last().status, 200);
  assert.equal(o.last().body.text, '宪法正文');
  assert.equal(o.last().body.readonly, true);
  assert.equal(o.last().body.chars, 4);
});

await ok('带 key + 正确 token → 200', async () => {
  const o = mk();
  await o.run('GET /api/socialV2/constitution', {
    method: 'GET', path: '/api/socialV2/constitution?key=private:1', headers: { 'x-agent-token': 't1' },
  });
  assert.equal(o.last().status, 200);
});

await ok('带 key + 错 token → 403，且不去读文件', async () => {
  const o = mk();
  await o.run('GET /api/socialV2/constitution', {
    method: 'GET', path: '/api/socialV2/constitution?key=private:1', headers: { 'x-agent-token': 'bad' },
  });
  assert.equal(o.last().status, 403);
  assert.equal(o.calls.resolved.length, 0);
});

await ok('key 为空但带 token → 不校验，仍 200（老调用方兼容）', async () => {
  const o = mk();
  await o.run('GET /api/socialV2/constitution', { method: 'GET', path: '/api/socialV2/constitution', headers: { 'x-agent-token': 'whatever' } });
  assert.equal(o.last().status, 200);
});

await ok('宪法文件不存在 → 404，且文案指明"管理员还没写"', async () => {
  const o = mk({ constitution: '' });
  await o.run('GET /api/socialV2/constitution', { method: 'GET', path: '/api/socialV2/constitution' });
  assert.equal(o.last().status, 404);
  assert.match(o.last().body.error, /管理员还没写/);
});

await ok('读文件用的是注入的 ROOT 与 cfg 解析结果（不是进程 cwd）', async () => {
  const o = mk({ cfg: { constitution: { file: 'custom.md' } } });
  await o.run('GET /api/socialV2/constitution', { method: 'GET', path: '/api/socialV2/constitution' });
  assert.deepEqual(o.calls.resolved[0], { root: '/repo', conf: { file: 'custom.md' } });
});

// ── notify-window ──
await ok('缺任意字段 → 400', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2' });
  assert.equal(o.last().status, 400);
});

// 下面两条是为变异 `!fromKey || !toKey` 改 `&&` 补的：只缺一个字段时，
// 短路与（&&）会放行，只有逐项判缺失才能挡住。缺 content 那条恰好两边都 400，
// 单靠它杀不死这个变异（2026-12-14 变异实测存活，补测后 8/8）。
await ok('只缺 fromKey → 400（缺字段要逐项判，不能靠全空才拦）', async () => {
  const o = mk();
  await postNotify(o, { toKey: 'private:2', content: 'hi' });
  assert.equal(o.last().status, 400);
});

await ok('只缺 toKey → 400', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', content: 'hi' });
  assert.equal(o.last().status, 400);
});

await ok('toKey 格式非法 → 400', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'user:2', content: 'hi' });
  assert.equal(o.last().status, 400);
  assert.match(o.last().body.error, /toKey 格式/);
});

await ok('自己给自己传话 → 400', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:1', content: 'hi' });
  assert.equal(o.last().status, 400);
  assert.match(o.last().body.error, /不能给自己传话/);
});

await ok('带 token 但校验失败 → 403', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2', content: 'hi' }, { 'x-agent-token': 'bad' });
  assert.equal(o.last().status, 403);
  assert.equal(o.calls.appended.length, 0);
});

await ok('来源不在当前模式允许范围 → 403', async () => {
  const o = mk({ modeAllowed: false });
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2', content: 'hi' }, { 'x-agent-token': 't1' });
  assert.equal(o.last().status, 403);
  assert.match(o.last().body.error, /允许范围/);
});

await ok('目标窗口不存在 → 500（不是 ok:true 假装送到）', async () => {
  const o = mk({ noState: true });
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:9', content: 'hi' });
  assert.equal(o.last().status, 500);
  assert.equal(o.calls.saved, 0);
});

await ok('成功：写 activeTopic，前缀【带信】', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2', content: '晚上聊' });
  assert.equal(o.last().status, 200);
  assert.equal(o.calls.appended[0].kind, 'activeTopic');
  assert.equal(o.calls.appended[0].text, '【带信】来自private:1：晚上聊');
  assert.equal(o.calls.saved, 1);
});

await ok('asReminder=true → 前缀【提醒】', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'group:2', toKey: 'group:3', content: '九点开会', asReminder: true });
  assert.equal(o.calls.appended[0].text, '【提醒】来自group:2：九点开会');
});

await ok('asReminder 只认严格 true（字符串 "true" 不算）', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2', content: 'x', asReminder: 'true' });
  assert.equal(o.calls.appended[0].text, '【带信】来自private:1：x');
});

await ok('成功时日志含方向与截断正文，返回体回显三要素', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2', content: 'a'.repeat(80) });
  assert.match(o.calls.log[0], /private:1 → private:2/);
  assert.equal(o.calls.log[0].length < 90, true, '日志正文要截断到 40 字');
  assert.deepEqual(o.last().body, { ok: true, fromKey: 'private:1', toKey: 'private:2', content: 'a'.repeat(80) });
});

await ok('带 token 且校验通过 → 200（fromKey 参与 token 校验）', async () => {
  const o = mk();
  await postNotify(o, { fromKey: 'private:1', toKey: 'private:2', content: 'hi' }, { 'x-agent-token': 't1' });
  assert.equal(o.last().status, 200);
});

console.log(`\n${pass} passed`);