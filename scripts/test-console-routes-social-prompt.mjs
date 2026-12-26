// src/console-routes-social-prompt.js 单测：33 个依赖全 stub。
// 2026-12-13 第二十一刀（GET /api/socialV2/prompt 165 行搬出）。
import { createPromptRoute } from '../src/console-routes/console-routes-social-prompt.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`);
}
function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}

const URL_PROMPT = { pathname: '/api/socialV2/prompt', searchParams: new Map([['key', 'group:100']]) };
const withKey = (k) => ({ pathname: '/api/socialV2/prompt', searchParams: new Map([['key', k]]) });

function mkDeps(over) {
  const sent = [];
  const calls = { sync: 0 };
  const st = { unread: [1, 2], recentMessages: [1], wakeConfig: { noActionCount: 0 } };
  const base = {
    sendJson: (o, code) => sent.push({ o, code }),
    agentTokenOk: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    getSocialV2State: () => st,
    cfg: { socialV2: { sticker: { enabled: true }, tools: {}, wit: { enabled: true, hint: '别端着' }, voice: { tts: { enabled: true } } } },
    syncStickerLibrary: async () => { calls.sync++; },
    readRoleState: () => ({ role: '小吉' }),
    stickerEnabled: () => true,
    memeEnabled: () => true,
    selfDisplayName: '樰',
    selfUserId: 10001,
    selfIdentityTextV2: () => '  我是樰  ',
    currentMode: 'reserved2',
    currentRoleHintV2: () => 'v2 提示',
    currentRoleHint: () => '旧提示',
    emotionStore: {
      snapshot: () => ({ label: '平静', modes: ['calm'], cause: '没事', emotions: { calm: 1 } }),
      get: () => ({})
    },
    emotionKeyOf: (k) => `e:${k}`,
    replyTimingV2: () => ({ gap: 3 }),
    formatMemoryV2: () => '记忆片段',
    formatParticipationV2: () => '参与片段',
    confirmedSlangListV2: () => ['yyds'],
    slangEntries: [],
    stickerEntries: [{ id: 1 }, { id: 2 }, { id: 3 }],
    tasteEnabled: () => true,
    tasteSnapshotForPrompt: () => ({ likes: ['甜'], hates: ['吵'] }),
    buildTasteLine: () => '  喜欢甜  ',
    currentMemeTaste: () => ({ memeTaste: { style: '冷' }, stats: { n: 3 } }),
    tasteCfg: () => ({ x: 1 }),
    loadMemeIndex: () => ({ total: 157, counts: { 猫: 10 } }),
    buildMemeContext: () => 'meme 摘要',
    voiceLibrary: () => [{ name: 'a' }, { name: 'b' }],
    voiceCfg: () => ({ maxSeconds: 30 })
  };
  return { deps: { ...base, ...(over || {}) }, sent, st, calls };
}

// 1 未命中
{
  const { deps, sent } = mkDeps();
  const h = createPromptRoute(deps);
  eq('POST 不处理', await h({ method: 'POST', headers: {} }, URL_PROMPT), false);
  eq('别的路径不处理', await h({ method: 'GET', headers: {} }, { pathname: '/api/socialV2/state' }), false);
  eq('未命中不写响应', sent.length, 0);
}

// 2 key 为空
{
  const { deps, sent } = mkDeps();
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, withKey('   '));
  eq('空 key 400', sent[0].code, 400);
  eq('空 key 文案', sent[0].o.error, 'key 不能为空');
}

// 3 三道带 token 的闸门
{
  const a = mkDeps({ agentTokenOk: () => false });
  await createPromptRoute(a.deps)({ method: 'GET', headers: { 'x-agent-token': 't' } }, URL_PROMPT);
  eq('token 403', a.sent[0].o.error, 'agent token 无效');

  const b = mkDeps({ v2SessionAllowed: () => false });
  await createPromptRoute(b.deps)({ method: 'GET', headers: { 'x-agent-token': 't' } }, URL_PROMPT);
  eq('会话 403', b.sent[0].o.error, '目标不在当前模式允许范围内');

  const c = mkDeps({ v2ToolEnabled: () => false });
  await createPromptRoute(c.deps)({ method: 'GET', headers: { 'x-agent-token': 't' } }, URL_PROMPT);
  eq('工具 403', c.sent[0].o.error, '工具未启用：qq_get_prompt');
}

// 4 不带 token 时不做这三道检查（只读端点）。三个闸门都挂在「有 token」上，
//   所以任一条的 && 写成 || 都会让「无 token」的请求被 403 —— 三条要各自验。
{
  let called = 0;
  const { deps, sent } = mkDeps({ agentTokenOk: () => { called++; return false; } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('无 token 不查 token', called, 0);
  eq('无 token 仍返回 ok', sent[0].o.ok, true);
}
{
  const { deps, sent } = mkDeps({ v2ToolEnabled: () => false });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('无 token 不查工具开关', sent[0].o.ok, true);
}
{
  const { deps, sent } = mkDeps({ v2SessionAllowed: () => false });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('无 token 不查会话准入', sent[0].o.ok, true);
}

// 5 正常返回的骨架
{
  const { deps, sent, calls } = mkDeps();
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const o = sent[0].o;
  eq('ok', o.ok, true);
  eq('key 回传', o.key, 'group:100');
  ok('有 time', typeof o.time === 'string' && o.time.length > 10);
  eq('self 去空格', o.self, { nickname: '樰', userId: 10001, line: '我是樰' });
  eq('role reserved2 用 v2 提示', o.role, { name: '小吉', hint: 'v2 提示' });
  eq('wit 透传', o.wit, { enabled: true, hint: '别端着' });
  eq('unreadCount', o.unreadCount, 2);
  eq('recentCount', o.recentCount, 1);
  eq('replyTiming', o.replyTiming, { gap: 3 });
  eq('memory', o.memory, '记忆片段');
  eq('participation', o.participation, '参与片段');
  eq('slang entries', o.slang, { enabled: true, entries: ['yyds'], block: '' });
  eq('sticker total', o.stickers.total, 3);
  eq('taste likes', o.taste.likes, ['甜']);
  eq('taste block 去空格', o.taste.block, '喜欢甜');
  eq('memes total', o.memes.total, 157);
  eq('voices total', o.voices.total, 2);
  eq('voices 最多 12 个名字', o.voices.names, ['a', 'b']);
  eq('同步表情库一次', calls.sync, 1);
}

// 6 非 reserved2 用旧 roleHint
{
  const { deps, sent } = mkDeps({ currentMode: 'legacy' });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('legacy 用旧提示', sent[0].o.role.hint, '旧提示');
}

// 7 wit 关闭 → enabled false + hint null
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { wit: { enabled: false, hint: '别端着' } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('wit 关闭', sent[0].o.wit, { enabled: false, hint: null });
}

// 8 recommended 可整体关掉
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { provideRecommendations: false } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('recommended null', sent[0].o.recommended, null);
}

// 9 recommended 默认四段
{
  const { deps, sent } = mkDeps();
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('recommended 四段', Object.keys(sent[0].o.recommended).sort(), ['proactive', 'send', 'wait', 'wake']);
}

// 10 emotion 关闭 → null
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { emotion: { enabled: false } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('情绪关闭返回 null', sent[0].o.emotion, null);
}

// 10b emotion 显式 includeInPrompt: true → 照常注入。
// 杀第 86 行 `includeInPrompt === false` 改 `!==`：变异版会把「显式要求注入」当成关闭。
// 关键在 get() 要返回真实记录形状：buildEmotionPrompt 首读 rec.emotions，返回 {} 会抛错被
// try/catch 吞成 null，那两版就一样了（这也是上一轮没杀掉的真因）。
{
  const { deps, sent } = mkDeps({
    cfg: { socialV2: { emotion: { enabled: true, includeInPrompt: true } } },
    emotionStore: {
      snapshot: () => ({ label: '平静', modes: ['calm'], cause: '没事', emotions: { calm: 1 } }),
      get: () => ({ emotions: {}, lastCause: null })
    }
  });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('includeInPrompt: true 时情绪照常注入', sent[0].o.emotion !== null, true);
  eq('注入内容里带情绪段', /【此刻情绪】/.test(String(sent[0].o.emotion?.line)), true);
}

// 11 emotion 取数抛错 → null（不能让 prompt 挂掉）
{
  const { deps, sent } = mkDeps({
    emotionStore: { snapshot: () => { throw new Error('store 坏了'); }, get: () => ({}) }
  });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('情绪异常返回 null', sent[0].o.emotion, null);
  eq('异常也照常 ok', sent[0].o.ok, true);
}

// 12 表情库配置关闭 → 不同步
{
  const { deps, calls } = mkDeps({ cfg: { socialV2: { sticker: { enabled: false } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('表情库关了不同步', calls.sync, 0);
}

// 13 同步抛错不阻塞
{
  const { deps, sent } = mkDeps({ syncStickerLibrary: async () => { throw new Error('QQ 掉了'); } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('同步失败仍返回 ok', sent[0].o.ok, true);
}

// 14 stickers includeInPrompt=false → context/strategy 都是空串
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { sticker: { enabled: true, includeInPrompt: false } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('不注入时 context 空', sent[0].o.stickers.context, '');
  eq('不注入时 strategy 空', sent[0].o.stickers.strategy, '');
  eq('enabled 仍如实报', sent[0].o.stickers.enabled, true);
}

// 15 memes includeInPrompt=false → context 空
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { memes: { includeInPrompt: false } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('meme 不注入', sent[0].o.memes.context, '');
}

// 16 voices 关闭 → 只剩 {enabled:false}
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { voice: { enabled: false } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('语音关闭', sent[0].o.voices, { enabled: false });
}

// 17 好恶：meme 审美抛错时只有 meme 段为空，likes/hates 照常
{
  const { deps, sent } = mkDeps({ currentMemeTaste: () => { throw new Error('无数据'); } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('taste 仍给 likes', sent[0].o.taste.likes, ['甜']);
  eq('meme 段降级为空', sent[0].o.taste.meme, { style: '', stats: null, block: '' });
}

// 18 enabledTools：默认全开，且带 tts
{
  const { deps, sent } = mkDeps();
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const t = sent[0].o.enabledTools;
  ok('含 qq_get_prompt', t.includes('qq_get_prompt'), String(t.length));
  ok('含合成语音', t.includes('qq_speak / qq_send_voice / qq_list_voices'));
  ok('含贴纸', t.includes('qq_list_stickers'));
  ok('含 meme', t.includes('qq_list_memes'));
}

// 19 enabledTools：单个旗标 false 时剔除对应工具
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { tools: { sendMessage: false }, sticker: { enabled: true }, voice: { tts: { enabled: true } } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const t = sent[0].o.enabledTools;
  ok('sendMessage 被剔除', !t.includes('qq_send_message'));
  ok('其它仍在', t.includes('qq_send_burst'));
}

// 20 enabledTools：贴纸库关闭 → 6 个贴纸工具全消失
{
  const { deps, sent } = mkDeps({ stickerEnabled: () => false, cfg: { socialV2: { sticker: { enabled: true }, voice: { tts: { enabled: true } } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const t = sent[0].o.enabledTools;
  ok('无贴纸工具', !t.some((x) => /sticker/i.test(x)), String(t.length));
}

// 21 enabledTools：meme 库关闭 → 5 个 meme 工具全消失
{
  const { deps, sent } = mkDeps({ memeEnabled: () => false, cfg: { socialV2: { voice: { tts: { enabled: true } } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const t = sent[0].o.enabledTools;
  // 只剔 MEME_TOOL_FLAGS 那 5 个；qq_meme_taste 是「查审美」不是「发表情」，原逻辑保留它
  const gone = ['qq_list_memes', 'qq_send_meme', 'qq_save_meme', 'qq_fetch_meme', 'qq_make_meme'];
  ok('无 meme 库工具', gone.every((x) => !t.includes(x)), String(t.length));
  ok('查审美仍在', t.includes('qq_meme_taste'));
}

// 22 enabledTools：tts 关闭 → sendVoice 降级成「只能发语音库」那一行
{
  const { deps, sent } = mkDeps({ cfg: { socialV2: { voice: { tts: { enabled: false } } } } });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const t = sent[0].o.enabledTools;
  ok('不给合成工具', !t.includes('qq_speak / qq_send_voice / qq_list_voices'));
  ok('给语音库工具', t.includes('qq_send_voice / qq_list_voices'));
}

// 23 cfg 缺 socialV2 也不能崩（老配置）
{
  const { deps, sent } = mkDeps({ cfg: {} });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('空 cfg 仍 ok', sent[0].o.ok, true);
  ok('enabledTools 仍有内容', sent[0].o.enabledTools.length > 20, String(sent[0].o.enabledTools.length));
}

// 24 memes 段成功路径：counts 有值必须原样透传，不能被压扁成 {}（127 行 ||→&& 存活体）
{
  const { deps, sent } = mkDeps({ loadMemeIndex: () => ({ total: 157, counts: { 猫: 10, 狗: 3 } }) });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const m = sent[0].o.memes;
  eq('memes counts 原样透传', m.counts, { 猫: 10, 狗: 3 });
  eq('memes enabled', m.enabled, true);
  eq('memes total', m.total, 157);
  eq('memes context 给摘要', m.context, 'meme 摘要');
}

// 25 memes.counts 缺省（undefined）兜成 {}，不能漏成 undefined（falsy 分支）
{
  const { deps, sent } = mkDeps({ loadMemeIndex: () => ({ total: 0 }) });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  eq('memes counts 缺省兜成空对象', sent[0].o.memes.counts, {});
  eq('memes total 缺省仍报 0', sent[0].o.memes.total, 0);
}

// 26 memes includeInPrompt=false → context 空串，但 enabled/total/counts 照常报（边界）
{
  const { deps, sent } = mkDeps({
    cfg: { socialV2: { memes: { includeInPrompt: false } } },
    loadMemeIndex: () => ({ total: 12, counts: { 鱼: 2 } }),
  });
  await createPromptRoute(deps)({ method: 'GET', headers: {} }, URL_PROMPT);
  const m = sent[0].o.memes;
  eq('meme 不注入时 context 空', m.context, '');
  eq('不注入时 enabled 仍如实报', m.enabled, true);
  eq('不注入时 total 仍报', m.total, 12);
  eq('不注入时 counts 仍透传', m.counts, { 鱼: 2 });
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) { for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }