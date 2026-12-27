// 语音库列表 + QQ 表情检索（console-routes-social-voice-face.js）行为测试。
// 盯五处静默错：
//   ① voices 在 AI 通道下把绝对路径漏出去（dir 抑制了、hint 里又插值一次）
//   ② probe=0 被当成「返回空列表」而不是「跳过探测」
//   ③ probe 默认值反了（变成默认不探测，控制台看不到时长）
//   ④ face-search 的 total 与 count 混用（模型以为库只有几条）
//   ⑤ 工具闸 / 会话闸被「补齐」到控制台通道（面板直接 403）
import assert from 'node:assert/strict';
import path from 'node:path';
import { createSocialVoiceFaceRoutes } from '../src/console-routes/console-routes-social-voice-face.js';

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

const DIR = process.platform === 'win32' ? 'C:\\voice-lib' : '/voice-lib';

function mk(over = {}) {
  const calls = { send: [], probed: [], searched: [] };
  const fileCount = over.fileCount ?? 2;
  const files = Array.from({ length: fileCount }, (_, i) => path.join(DIR, `v${i}.mp3`));
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    voiceCfg: () => ({
      enabled: over.voiceEnabled !== false,
      dir: DIR,
      maxSeconds: 60,
      maxBytes: 2 * 1024 * 1024,
      maxPerMinute: 3,
      maxPerHour: 20,
    }),
    listAudioFiles: () => {
      if (over.listThrows) throw new Error('EACCES：没有读权限');
      return files;
    },
    inspectAudio: async (f) => {
      calls.probed.push(f);
      if (over.probeFails && f.endsWith('v1.mp3')) return { ok: false, error: '超过 60 秒', size: 999, duration: null };
      return { ok: true, size: 1000, duration: 12.5 };
    },
    describeAudio: (info) => `12.5s / ${info.size}B`,
    searchFaces: (table, query, count) => {
      calls.searched.push([query, count]);
      const all = (table && table.faces) || [];
      if (over.noMatch) return [];
      return all.filter((f) => f.name.includes(query)).slice(0, count);
    },
    getFaceTable: () => ({ faces: over.faces ?? [
      { id: 1, name: '哭', pack: 1, secret: 'x' },
      { id: 2, name: '笑哭', pack: 1, secret: 'y' },
      { id: 3, name: '赞', pack: 2, secret: 'z' },
    ] }),
  };
  const routes = createSocialVoiceFaceRoutes(d);
  const call = async (method, p, { headers = {}, query = '' } = {}) => {
    const fn = routes[`${method} ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    const url = new URL(`http://x${p}${query ? `?${query}` : ''}`);
    await fn({ req: { method, headers }, url });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call };
}

const TOK = { 'x-agent-token': 'good' };

await okAsync('控制台通道（无 token）不需要 key 也能列语音库', async () => {
  const { call } = mk();
  const r = await call('GET', '/api/socialV2/voices');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.count, 2);
  // 无 key 时必须是 null，不能是空串（'' && null 会漏出空串，前端判 != null 就会当成有 key）
  assert.equal(r.body.key, null);
});

await okAsync('控制台通道能看到 dir（调试面板要定位文件放哪）', async () => {
  const { call } = mk();
  const r = await call('GET', '/api/socialV2/voices');
  assert.equal(r.body.dir, DIR);
});

await okAsync('AI 通道不带 key → 400 且文案是「key 不能为空」', async () => {
  const { call } = mk();
  const r = await call('GET', '/api/socialV2/voices', { headers: TOK });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'key 不能为空');
});

await okAsync('AI 通道 voice 关闭 → 403（控制台仍可用）', async () => {
  const { call } = mk({ voiceEnabled: false });
  const ai = await call('GET', '/api/socialV2/voices', { headers: TOK, query: 'key=111' });
  assert.equal(ai.status, 403);
  assert.equal(ai.body.error, '语音功能已关闭');
  const console_ = await call('GET', '/api/socialV2/voices');
  assert.equal(console_.status, 200);
});

await okAsync('AI 通道 token 错 → 403', async () => {
  const { call } = mk();
  const r = await call('GET', '/api/socialV2/voices', { headers: { 'x-agent-token': 'bad' }, query: 'key=111' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'agent token 无效');
});

await okAsync('AI 通道会话不在白名单 → 403', async () => {
  const { call } = mk({ sessionAllowed: false });
  const r = await call('GET', '/api/socialV2/voices', { headers: TOK, query: 'key=111' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '目标不在当前模式允许范围内');
});

await okAsync('sendVoice 工具被关 → 403 且点名 qq_send_voice', async () => {
  const { call } = mk({ tools: { sendVoice: false } });
  const r = await call('GET', '/api/socialV2/voices', { headers: TOK, query: 'key=111' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '工具未启用：qq_send_voice');
});

await okAsync('AI 通道返回体不含 dir，hint 也不含绝对路径', async () => {
  const { call } = mk({ fileCount: 0 });
  const r = await call('GET', '/api/socialV2/voices', { headers: TOK, query: 'key=111' });
  assert.equal(r.status, 200);
  assert.equal(Object.hasOwn(r.body, 'dir'), false, 'dir 字段必须整个消失，不能是 undefined 键');
  assert.equal(r.body.hint.includes(DIR), false, `hint 泄露了绝对路径：${r.body.hint}`);
  assert.equal(r.body.hint, '语音库为空：请让管理员先把音频放进语音库');
});

await okAsync('控制台空库 hint 才带 dir，且文案区分', async () => {
  const { call } = mk({ fileCount: 0 });
  const r = await call('GET', '/api/socialV2/voices');
  assert.equal(r.body.hint, `语音库为空：把音频文件放进 ${DIR} 后重试`);
});

await okAsync('默认 probe 开：每项带 ok/bytes/detail/seconds', async () => {
  const { call, calls } = mk();
  const r = await call('GET', '/api/socialV2/voices');
  assert.equal(calls.probed.length, 2);
  const e = r.body.voices[0];
  assert.equal(e.ok, true);
  assert.equal(e.bytes, 1000);
  assert.equal(e.detail, '12.5s / 1000B');
  assert.equal(e.seconds, 12.5);
});

await okAsync('probe=0 跳过探测，但列表照常出来（不是空列表）', async () => {
  const { call, calls } = mk();
  const r = await call('GET', '/api/socialV2/voices', { query: 'probe=0' });
  assert.equal(calls.probed.length, 0);
  assert.equal(r.body.count, 2);
  assert.equal(Object.hasOwn(r.body.voices[0], 'ok'), false);
  assert.equal(Object.hasOwn(r.body.voices[0], 'bytes'), false);
  assert.equal(r.body.voices[0].name, 'v0.mp3', '文件名要正斜杠、且不带目录');
});

await okAsync('探测失败的那一项带 error，不影响其他项', async () => {
  const { call } = mk({ probeFails: true });
  const r = await call('GET', '/api/socialV2/voices');
  const bad = r.body.voices.find((x) => x.name === 'v1.mp3');
  const good = r.body.voices.find((x) => x.name === 'v0.mp3');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, '超过 60 秒');
  assert.equal(bad.detail, null);
  assert.equal(good.ok, true);
});

await okAsync('最多列 100 条（101 个文件只回 100）', async () => {
  const { call } = mk({ fileCount: 101 });
  const r = await call('GET', '/api/socialV2/voices', { query: 'probe=0' });
  assert.equal(r.body.count, 100);
  assert.equal(r.body.voices.length, 100);
});

await okAsync('读库抛错 → 500 且把原因带出去', async () => {
  const { call } = mk({ listThrows: true });
  const r = await call('GET', '/api/socialV2/voices', { query: 'probe=0' });
  assert.equal(r.status, 500);
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /EACCES/);
});

await okAsync('/api/voice/list 与 /api/socialV2/voices 是同一实现', async () => {
  const { call, routes } = mk();
  assert.equal(routes['GET /api/voice/list'], routes['GET /api/socialV2/voices']);
  const r = await call('GET', '/api/voice/list');
  assert.equal(r.body.ok, true);
  assert.equal(r.body.count, 2);
});

await okAsync('limits 四个字段都在（缺一个前端就少一列）', async () => {
  const { call } = mk();
  const r = await call('GET', '/api/socialV2/voices');
  assert.deepEqual(r.body.limits, { maxSeconds: 60, maxBytes: 2 * 1024 * 1024, maxPerMinute: 3, maxPerHour: 20 });
});

// ── face-search ─────────────────────────────────────────────
await okAsync('控制台/无 token 直接可查，不需要 key', async () => {
  const { call } = mk();
  const r = await call('POST', '/api/socialV2/face-search', { });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

await okAsync('带 token 且 key 错 → 403', async () => {
  const { call } = mk({ body: { key: '111' } });
  const r = await call('POST', '/api/socialV2/face-search', { headers: { 'x-agent-token': 'bad' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'agent token 无效');
});

await okAsync('带 token 但 key 为空 → 不校验 token，照常返回（控制台预填场景）', async () => {
  const { call } = mk({ body: {} });
  const r = await call('POST', '/api/socialV2/face-search', { headers: { 'x-agent-token': 'bad' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

await okAsync('total 是全表 3、count 是命中 1（不能混用）', async () => {
  const { call } = mk({ body: { query: '赞' } });
  const r = await call('POST', '/api/socialV2/face-search');
  assert.equal(r.body.total, 3);
  assert.equal(r.body.count, 1);
  assert.equal(r.body.faces[0].name, '赞');
});

await okAsync('faces 只暴露 id/name/pack，库里其他字段不外泄', async () => {
  const { call } = mk({ body: { query: '赞' } });
  const r = await call('POST', '/api/socialV2/face-search');
  assert.deepEqual(Object.keys(r.body.faces[0]).sort(), ['id', 'name', 'pack']);
});

await okAsync('count 默认 24、上限 60、下限 1', async () => {
  const { call, calls } = mk({ body: {} });
  await call('POST', '/api/socialV2/face-search');
  assert.equal(calls.searched[0][1], 24);
  await call('POST', '/api/socialV2/face-search', {});
  const { calls: c2, call: call2 } = mk({ body: { count: 999 } });
  await call2('POST', '/api/socialV2/face-search');
  assert.equal(c2.searched[0][1], 60);
  const { calls: c3, call: call3 } = mk({ body: { count: -5 } });
  await call3('POST', '/api/socialV2/face-search');
  assert.equal(c3.searched[0][1], 1);
  // 0 是 falsy，等于没传 → 回落 24，不是「返回 0 条」
  const { calls: c4, call: call4 } = mk({ body: { count: 0 } });
  await call4('POST', '/api/socialV2/face-search');
  assert.equal(c4.searched[0][1], 24);
});

await okAsync('query 截断到 40 字符', async () => {
  const { call, calls } = mk({ body: { query: 'x'.repeat(80) } });
  await call('POST', '/api/socialV2/face-search');
  assert.equal(calls.searched[0][0].length, 40);
});

await okAsync('命中时 hint 给出首条名字，未命中时 hint 是「没找到」', async () => {
  const hit = await mk({ body: { query: '赞' } }).call('POST', '/api/socialV2/face-search');
  assert.match(hit.body.hint, /\[\[face:赞\]\]/);
  const miss = await mk({ body: { query: '不存在' }, noMatch: true }).call('POST', '/api/socialV2/face-search');
  assert.match(miss.body.hint, /没找到/);
});

console.log(`\n共 ${pass} 条通过`);