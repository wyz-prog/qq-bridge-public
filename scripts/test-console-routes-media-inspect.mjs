// 媒体检查路由搬出后的功能校验（2026-12-15 第六刀）。
//
// 这两个端点的价值全在「闸」上：mode/token/工具开关任何一条顺序错位，
// 表现就是该 403 的回了 400、或者本该拒绝的放行了。所以断言逐条压：
// 每条分支的状态码 + 文案关键词，顺序敏感的地方单独测。
//
// 不测真实的取图/抽帧：那要连 QQ 媒体地址或跑 ffmpeg。fetchMediaData 用假实现，
// 只验证「取到之后怎么回」这部分结构。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaInspectRoutes } from '../src/console-routes/console-routes-media-inspect.js';

const make = (over = {}) => {
  const sent = [];
  const state = { mode: 'reserved2', cfg: { x: 1 }, tool: { getImages: true, getVideoFrames: true } };
  const deps = {
    sendJson: (d, c) => sent.push({ d, c }),
    log: () => {},
    v2ToolEnabled: (k) => state.tool[k] !== false,
    agentTokenOk: (key, tk) => tk === 'good',
    modeAllowed: () => state.allowed !== false,
    getCfg: () => state.cfg,
    getCurrentMode: () => state.mode,
    findMessageMedia: () => [],
    fetchMediaData: async () => [],
    autoRememberViewed: () => {},
    pickBestVideoMedia: () => null,
    videoMediaToImageParts: async () => [],
    cacheModelMedia: () => null,
    ...over,
  };
  return { deps, sent, state };
};

const req = (tk) => ({ method: 'GET', headers: tk ? { 'x-agent-token': tk } : {} });

test('未命中路径返回 false', async () => {
  const { deps } = make();
  const routes = createMediaInspectRoutes(deps);
  assert.equal(await routes({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/status', searchParams: new URLSearchParams() } }), false);
  assert.equal(await routes({ req: { method: 'POST', headers: {} }, url: { pathname: '/api/images/message', searchParams: new URLSearchParams() } }), false);
});

test('key 格式错 → 400', async () => {
  const { deps, sent } = make();
  const routes = createMediaInspectRoutes(deps);
  await routes({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'bad', messageId: '1' }) } });
  assert.equal(sent[0].c, 400);
  assert.match(sent[0].d.error, /key 格式/);
});

test('messageId 空 → 400（在模式判断之前）', async () => {
  const { deps, sent, state } = make();
  state.mode = 'chat';
  const routes = createMediaInspectRoutes(deps);
  await routes({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1' }) } });
  assert.equal(sent[0].c, 400);
  assert.match(sent[0].d.error, /messageId/);
});

test('chat 模式 → 403，图片与视频文案各自不同', async () => {
  const a = make(); a.state.mode = 'chat';
  await createMediaInspectRoutes(a.deps)({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(a.sent[0].c, 403);
  assert.match(a.sent[0].d.error, /图片已自动内联/);

  const b = make(); b.state.mode = 'reserved';
  await createMediaInspectRoutes(b.deps)({ req: req('good'), url: { pathname: '/api/video/frames', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(b.sent[0].c, 403);
  assert.match(b.sent[0].d.error, /不支持按需视频工具/);
});

test('reserved2 不带 token → 403', async () => {
  const { deps, sent } = make();
  await createMediaInspectRoutes(deps)({ req: req(''), url: { pathname: '/api/video/frames', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(sent[0].c, 403);
  assert.match(sent[0].d.error, /必须携带 agent token/);
});

test('token 无效 → 403', async () => {
  const { deps, sent } = make();
  await createMediaInspectRoutes(deps)({ req: req('bad'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(sent[0].c, 403);
  assert.match(sent[0].d.error, /token 无效/);
});

test('模式不允许读该会话 → 403', async () => {
  const { deps, sent, state } = make();
  state.allowed = false;
  await createMediaInspectRoutes(deps)({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(sent[0].c, 403);
  assert.match(sent[0].d.error, /不允许读取该会话/);
});

test('工具未启用 → 403，图片与视频各报自己的工具名', async () => {
  const a = make(); a.state.tool.getImages = false;
  await createMediaInspectRoutes(a.deps)({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.match(a.sent[0].d.error, /qq_get_message_images/);

  const b = make(); b.state.tool.getVideoFrames = false;
  await createMediaInspectRoutes(b.deps)({ req: req('good'), url: { pathname: '/api/video/frames', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.match(b.sent[0].d.error, /qq_get_message_video_frames/);
});

test('没有媒体 → 200 + 空数组 + note', async () => {
  const { deps, sent } = make();
  await createMediaInspectRoutes(deps)({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(sent[0].c, undefined);
  assert.equal(sent[0].d.ok, true);
  assert.deepEqual(sent[0].d.images, []);
  assert.match(sent[0].d.note, /没有可读取的图片/);
});

test('没有视频 → 200 + 空 frames', async () => {
  const { deps, sent } = make();
  await createMediaInspectRoutes(deps)({ req: req('good'), url: { pathname: '/api/video/frames', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(sent[0].d.ok, true);
  assert.deepEqual(sent[0].d.frames, []);
  assert.match(sent[0].d.note, /没有可读取的视频/);
});

// ── 2026-12-19 补：变异冒烟实测这个目标 12 个变异只杀 4 个（33.3%）。
// 缺口很具体：上面所有正向用例都带着有效 token，于是「无 token 且不是 closed-agent 时该放行」
// 「id<=0 该拦」「取到视频但没有 data 该 500」「帧和转写怎么分」这些取值级判断从没被区分过 ——
// 把 `||` 改成 `&&`、`===` 改成 `!==` 照样全绿。
const call = async (over, pathname, params, tk = 'good') => {
  const m = make(over);
  await createMediaInspectRoutes(m.deps)({ req: req(tk), url: { pathname, searchParams: new URLSearchParams(params) } });
  return m;
};

test('无 token 且模式不是 closed-agent 时，工具开关不该变成拦截条件（图片）', async () => {
  const m = make();
  m.state.mode = 'open';
  m.state.tool.getImages = false;
  await createMediaInspectRoutes(m.deps)({ req: req(''), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(m.sent[0].c, undefined, '开放模式下匿名请求不该被工具开关拦');
  assert.equal(m.sent[0].d.ok, true);
});

test('同上，视频端点也只在 closed-agent 才看工具开关', async () => {
  const m = make();
  m.state.mode = 'open';
  m.state.tool.getVideoFrames = false;
  await createMediaInspectRoutes(m.deps)({ req: req(''), url: { pathname: '/api/video/frames', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(m.sent[0].c, undefined);
  assert.equal(m.sent[0].d.ok, true);
});

test('群号 0 的 key 直接 403，不再去问 modeAllowed（图片与视频同一条链）', async () => {
  let asked = 0;
  const m = await call({ modeAllowed: () => { asked += 1; return true; } }, '/api/images/message', { key: 'group:0', messageId: '2' });
  assert.equal(m.sent[0].c, 403);
  assert.match(m.sent[0].d.error, /不允许读取该会话/);
  assert.equal(asked, 0, 'id 本身就不合法，不该再进模式判定');

  const v = await call({ modeAllowed: () => { asked += 1; return true; } }, '/api/video/frames', { key: 'private:0', messageId: '2' });
  assert.equal(v.sent[0].c, 403);
  assert.equal(asked, 0, '视频侧同样该短路，一次都不问');
});

test('视频取到字节但没有 data → 500，并说清是「无数据」', async () => {
  const m = await call({ pickBestVideoMedia: () => ({ data: 'x' }), fetchMediaData: async () => [{}] }, '/api/video/frames', { key: 'group:1', messageId: '2' });
  assert.equal(m.sent[0].c, 500);
  assert.match(m.sent[0].d.error, /视频字节获取失败：无数据/);
});

test('帧、转写文本、没 kind 的残片三路分开：帧进 frames，转写进 notes，残片两边都不要', async () => {
  const m = await call({
    pickBestVideoMedia: () => ({ data: 'x' }),
    fetchMediaData: async () => [{ data: 'aGk=' }],
    videoMediaToImageParts: async () => [
      { kind: 'video-frame', data: 'aGk=', mimeType: 'image/jpeg' },
      { kind: 'asr', name: '转写', text: 'hi' },
      { kind: 'tts', text: 'voice' },
      { text: 'no-kind' },
      { kind: 'video-frame', text: '' },
    ],
    cacheModelMedia: () => '/tmp/x.png',
  }, '/api/video/frames', { key: 'group:1', messageId: '2' });
  const body = m.sent[0].d;
  // 没 kind 的残片按源码语义算「帧」（`p?.kind || 'video-frame'`），这条断言就是钉这个缺省值
  assert.equal(body.frames.length, 3, '显式帧 2 条 + 缺 kind 缺省算帧 1 条');
  assert.equal(body.notes.length, 2, '只有带 kind 且不是帧、且有 text 的才进 notes');
  assert.equal(body.notes[0].kind, 'asr');
  assert.equal(body.notes[0].name, '转写');
  assert.equal(body.notes[1].name, '', '没有 name 的证据项要给空串，别把 undefined 漏进 MCP 侧');
  assert.equal(body.frames[0].localPath, '/tmp/x.png', '有 data 的帧要落盘给 vision_describe 兜底');
  assert.equal(body.frames[1].localPath, undefined, '没 data 的帧不硬造路径');
  assert.equal(body.frames[1].text, 'no-kind', '缺 kind 的残片也留在 frames 里，别丢证据');
  assert.equal(body.frames[2].text, '', '显式帧即使 text 是空串也照原样留着');
});

test('有图 → 调 fetchMediaData 并回 images；失败 → 500', async () => {
  const ok = make({ findMessageMedia: () => [{ data: 'x' }], fetchMediaData: async () => [{ data: 'aGk=', mimeType: 'image/png' }] });
  await createMediaInspectRoutes(ok.deps)({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(ok.sent[0].d.ok, true);
  assert.equal(ok.sent[0].d.images.length, 1);

  const bad = make({ findMessageMedia: () => [{ data: 'x' }], fetchMediaData: async () => { throw new Error('boom'); } });
  await createMediaInspectRoutes(bad.deps)({ req: req('good'), url: { pathname: '/api/images/message', searchParams: new URLSearchParams({ key: 'group:1', messageId: '2' }) } });
  assert.equal(bad.sent[0].c, 500);
  assert.match(bad.sent[0].d.error, /图片查询失败/);
});