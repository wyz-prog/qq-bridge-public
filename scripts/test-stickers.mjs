// 表情包体系自检：
// 1) sticker-lib 纯函数（合并/查找/格式化/笔记/使用统计）
// 2) 配置项与 MCP 工具描述存在性
// 3) 可选 live 模式：QQ_BRIDGE_TEST_LIVE=1 时调用 SnowLuma 拉取收藏表情并验证 safeFetchBuffer 可抓图
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';
import { listSrcFiles } from './lib/src-files.mjs';
import {
  normalizeStickerEntry,
  mergeStickerLibrary,
  findSticker,
  formatStickerList,
  buildStickerContext,
  buildStickerStrategyHint,
  applyStickerNote,
  markStickerUsed
} from '../src/sticker-lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 2026-12-15：MCP 工具定义已按族拆到 src/mcp-snowluma-tools-*.mjs（safe 里只剩开关/懒挂载外壳）。
// 只读 mcp-snowluma-safe.js 会让「工具描述 / schema 存在性」这类断言集体假红——实测 56 通过 / 4 失败，
// 而四条全是因为代码搬走了、测试还锚在旧路径上，不是契约变了。
// 这里改成「mcp 相关文件合并文本」：断言关心的是「这个契约还在不在」，不该关心它在哪个文件里。
const MCP_SRC = [
  path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js'),
  ...listSrcFiles(path.join(ROOT, 'src'))
    .filter((p) => /mcp-snowluma-tools-.*\.mjs$/.test(path.basename(p)))
    .sort(),
].map((f) => fs.readFileSync(f, 'utf8')).join('\n');

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail += 1; console.error(`  ❌ ${name}`); }
}

console.log('## sticker-lib 纯函数');
{
  const raw = normalizeStickerEntry({ emoji_id: 'a', resId: 'a', url: 'https://x/a', md5: 'abc', desc: '笑死', localNote: '嘲讽', tags: ['怼人'] });
  ok(raw && raw.id === 'a' && raw.desc === '笑死' && raw.localNote === '嘲讽', 'normalizeStickerEntry 基本字段');
  ok(normalizeStickerEntry({}) === null, '空记录返回 null');
}

{
  const base = mergeStickerLibrary([], [
    { emoji_id: 'a', resId: 'a', url: 'https://x/a', md5: 'ABC', desc: '笑死' },
    { emoji_id: 'b', resId: 'b', url: 'https://x/b', md5: 'DEF', desc: '' }
  ]);
  ok(base.length === 2, 'merge 新增两条');
  const merged = mergeStickerLibrary(base, [
    { emoji_id: 'a', resId: 'a', url: 'https://x/a2', md5: 'ABC', desc: '笑哭' }
  ]);
  ok(merged.length === 1, 'merge 会移除 QQ 端已删除的表情');
  ok(merged[0].id === 'a' && merged[0].url === 'https://x/a2' && merged[0].desc === '笑哭', 'merge 更新 QQ 字段');
}

{
  const list = mergeStickerLibrary([], [
    { emoji_id: 'a', resId: 'a', url: 'https://x/a', md5: 'ABC', desc: '笑死' },
    { emoji_id: 'b', resId: 'b', url: 'https://x/b', md5: 'DEF', desc: '生气' }
  ]);
  ok(findSticker(list, 'a')?.id === 'a', '按 emoji_id 查找');
  ok(findSticker(list, 'abc')?.id === 'a', '按 md5 大小写不敏感查找');
  ok(findSticker(list, 'https://x/b')?.id === 'b', '按 URL 查找');
  ok(findSticker(list, '不存在') === null, '找不到返回 null');
}

{
  const list = [
    normalizeStickerEntry({ emoji_id: 'a', resId: 'a', url: 'https://x/a', md5: 'ABC', desc: '笑死' }),
    normalizeStickerEntry({ emoji_id: 'b', resId: 'b', url: 'https://x/b', md5: 'DEF', desc: '生气' }),
    normalizeStickerEntry({ emoji_id: 'c', resId: 'c', url: 'https://x/c', md5: 'GHI', desc: '', localNote: '无语' })
  ];
  const all = formatStickerList(list, '', 10);
  ok(all.total === 3 && all.stickers.length === 3, 'formatStickerList 总数');
  const q = formatStickerList(list, '生气', 10);
  ok(q.matched === 1 && q.stickers[0].id === 'b', 'formatStickerList 按备注搜索');
  const q2 = formatStickerList(list, '无语', 10);
  ok(q2.matched === 1 && q2.stickers[0].id === 'c', 'formatStickerList 按本地笔记搜索');
  const ctx = buildStickerContext(list, 8);
  ok(ctx.includes('笑死') && ctx.includes('生气'), 'buildStickerContext 包含备注');
  ok(buildStickerStrategyHint().includes('qq_send_sticker'), '策略提示包含发送工具');
}

{
  const list = mergeStickerLibrary([], [
    { emoji_id: 'a', resId: 'a', url: 'https://x/a', md5: 'ABC', desc: '笑死' }
  ]);
  const noted = applyStickerNote(list, 'a', { note: '嘲讽用', tags: ['怼人'], usage: '别人犯蠢时' });
  ok(noted.entry.localNote === '嘲讽用' && noted.entry.tags.includes('怼人'), 'applyStickerNote 写入本地认知');
  const used = markStickerUsed(noted.entries, 'a', '接梗');
  ok(used.entry.useCount === 1 && used.entry.lastContext === '接梗', 'markStickerUsed 记录使用');
}

// config.json 是个人配置（含 token），按入库边界不进镜像仓库，CI 的 checkout 里只有示例配置。
// 有真配置就用真的，没有就退到 config.example.json：两边结构一致，判据不变，也不会把"文件不存在"当判据。
const CFG_FILE = fs.existsSync(path.join(ROOT, 'config.json')) ? 'config.json' : 'config.example.json';
console.log('## 配置文件');
{
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, CFG_FILE), 'utf8'));
  const tools = cfg.socialV2?.tools ?? {};
  ok(tools.listStickers === true, 'config listStickers=true');
  ok(tools.getStickerImage === true, 'config getStickerImage=true');
  ok(tools.sendSticker === true, 'config sendSticker=true');
  ok(tools.stickerNote === true, 'config stickerNote=true');
  ok(tools.setStickerRemark === false, 'config setStickerRemark=false（默认禁用）');
  ok(cfg.socialV2?.sticker?.enabled === true, 'config sticker.enabled=true');
  ok(!('sendCaptionMaxChars' in (cfg.socialV2?.sticker ?? {})), 'config sticker 不再包含 sendCaptionMaxChars');
}

console.log('## 表情单气泡约束');
{
  const mcp = MCP_SRC;
  // 工具名在多处数组里出现过；早先按 indexOf 切块会切到数组那两行，断言永远红。
  // 只锚 server.tool('qq_send_sticker', '描述', {schema}) 这一处定义。
  const sendStickerBlock = mcp.match(/server\.tool\(\s*'qq_send_sticker',[\s\S]*?\n\s*\);/)?.[0] || '';
  ok(!sendStickerBlock.includes('message: z.string()'), 'qq_send_sticker MCP 不再接受 message 参数');
  ok(sendStickerBlock.includes('不能在同一气泡里附带文字'), 'qq_send_sticker 描述强调单气泡');
  const hint = buildStickerStrategyHint();
  // 2026-10-25（A）：表情与文字「合并成一次调用」在 qq_send_meme 上放开，
  // 单气泡约束只剩收藏表情（qq_send_sticker）这一条。断言随之改成新契约。
  ok(hint.includes('qq_send_sticker'), '策略提示仍点明收藏表情用 qq_send_sticker');
  ok(hint.includes('qq_send_meme') && hint.includes('text='), '策略提示引导 qq_send_meme 用 text 一次发完');
  ok(!hint.includes('先发一句话再发一张'), '策略提示不再引导“先发一句话再发一张”');
}

console.log('## 文字+表情一次调用（A，2026-10-25）');
{
  // 2026-12-14：send-meme 整族搬进 src/console-routes-media-send.js（第三十六刀）。
  // 这三条原来读 bridge.js，搬走后必然假红——改成「搬到哪儿就查哪儿」，
  // 否则测试会把实现钉死在 bridge.js 里，挡住本来就该走的拆分。
  const mediaSend = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-media-send.js'), 'utf8');
  // 2026-11-18：源码里这行是 `let textFirst`（后面会被 cleanOutbound 重写），
  // 断言写死 `const` 属于快照过期。改成「const 或 let 都算解析到」。
  ok(/(?:const|let) textFirst = String\(body\.text \?\?/.test(mediaSend), 'send-meme 接口解析 text 参数');
  ok(/sendBurstToQQ\(key, \[textFirst\], sendCfgMeme\)/.test(mediaSend), 'text 先入队，表情随后走同一条 sendChain');
  const textIdx = mediaSend.search(/(?:const|let) textFirst = String\(body\.text \?\?/);
  const memeIdx = mediaSend.indexOf('!key || !memeId', textIdx);
  ok(textIdx > 0 && memeIdx > textIdx, 'text 校验在 memeId 校验之前（避免只发出半截）');
  const mcp = MCP_SRC;
  ok(mcp.includes("text: z.string().optional()"), 'qq_send_meme 的 MCP schema 增加 text');
  ok(mcp.includes('...(text ? { text } : {})'), 'text 透传到桥接');
}

console.log('## 每轮临场提示（D，2026-10-25 22:21）');
{
  // 背景：stickerLine/memeLine 都挂在 ruleBlock 里，只在 bootstrap 注入一次。
  // 改文案后正在跑的会话压根没看到（82 轮消息 1 张表情）。修法是把一段短提示
  // 挪进每轮都发的基础段。这里锁住「它必须每轮都在」这个不变量。
  const bridge = bridgeSource();
  ok(bridge.includes('function buildMemeNudge(key)'), '存在 buildMemeNudge(key)');
  ok(bridge.includes("const stickerNudgeLine = reason === 'bootstrap' ? '' : buildMemeNudge(key);"),
    '临场提示在每轮基础段注入，且 bootstrap 轮不重复叠加');
  // 锚点别写死成 'roleLine + ruleBlock'：2026-10-27 人格动态层在两者之间插了 personaLine，
  // 旧锚点 .find() 直接返回 undefined，于是这条断言长期假红（底层不变量其实一直成立）。
  // 改成「以 const base = roleLine 开头」的前缀匹配，以后中间再插新段也不会误报。
  // 2026-11-18：base 的段序改过（现在是 constitutionLine 打头，roleLine 在第二段），
  // 写死 `const base = roleLine` 必然假红。改成「找到那条 base 赋值」——
  // 不管前面挂了几段，判据是「base 这一行里既有 roleLine 也有 stickerNudgeLine」。
  const baseLine = bridge.split('\n').find((l) => /^\s*const base = /.test(l) && /\broleLine\b/.test(l));
  ok(!!baseLine && baseLine.includes('stickerNudgeLine'), 'stickerNudgeLine 已进入 base 拼接链');
  ok(/getMemeNudgeCursor\s*\(\s*\)\s*\*\s*limit/.test(bridge), '轮换按 limit 步进（相邻两轮不重叠）');
  ok(bridge.includes("Number(cfg.socialV2?.memes?.nudgeSampleCount ?? fallback)"), '取样数可由 nudgeSampleCount 调整');
  // 2026-12-28：原文锚的是 `const isGroup = String(key || '').startsWith('group:')`，但该判断已改成
  // venueOf(key).isGroup（src/bridge-build-meme-nudge.js:29），旧锚点长期假红。判据仍是「群聊取样更省」。
  ok(bridge.includes('const isGroup = venueOf(key).isGroup;'), '群聊取样数低于私聊（省群预算）');
  // 给分类、不给文件名：实测「Raid 1」「六七(呆)」这类作者的命名她判断不出场合，
  // 列出来等于六张看不懂的牌。分类自带中文用途，且传 category 会自动随机挑一张。
  ok(bridge.includes('idx.categories?.[c]'), '临场提示用分类的中文用途而非文件名');
  ok(bridge.includes('category="分类"'), '提示她直接传 category（服务端自动随机挑）');
  // ruleBlock 里的完整版必须保留：bootstrap 时仍要一次性给全量规则
  // 断言锚定「bootstrap 分支 + 关键段」，别写死整行拼接串：
  // 每加一个段落（face/taste/reply/preSleep）都会让整串断言假红（2026-10-29 就是这样红的）。
  // 2026-11-18：ruleBlock 的段序改过（前面插了 identityLine / socialSenseLine 等），
  // 「antiAiLine + proactiveLine」这种相邻写死必然假红。改成按**段名**逐个查存在：
  // 段序可以变，但「全量规则段一个都不能少」这个不变量必须保住。
  const rbStart = bridge.indexOf('const ruleBlock = reason');
  const rbEnd = bridge.indexOf('const base =', rbStart); // 从 ruleBlock 往后找，别撞上前面的同名变量
  const ruleBlockSrc = bridge.slice(rbStart, rbEnd);
  ok(bridge.includes("const ruleBlock = reason === 'bootstrap'") &&
    ['identityLine', 'antiAiLine', 'socialSenseLine', 'rosterLine', 'memoryGuideLine',
      'outboundDisciplineLine', 'proactiveLine', 'stickerLine', 'memeLine', 'faceLine',
      'tasteLine', 'replyLine', 'preSleepLine'].every((n) => ruleBlockSrc.includes(n)),
    'ruleBlock 仍保留完整表情规则（bootstrap 用）');
  ok(bridge.includes("promptText.includes('顺手补张表情')"),
    '唤醒日志记录表情段是否命中（排查「改了文案她不照做」的最快一条线）');
}

console.log('## MCP 工具描述存在性');
{
  const mcp = MCP_SRC;
  for (const name of ['qq_list_stickers', 'qq_get_sticker_image', 'qq_send_sticker', 'qq_sticker_note', 'qq_set_sticker_remark']) {
    ok(mcp.includes(`'${name}'`) || mcp.includes(`"${name}"`), `MCP 工具 ${name} 已注册`);
  }
}

console.log('## bridge 路由/函数存在性');
{
  const bridge = bridgeSource();
  // 2026-12-14：sticker-list / sticker-note / sticker-remark 已整族搬进
  // src/console-routes-social-stickers.js（第二十六刀）。这三条改成「搬到哪儿就查哪儿」，
  // 并额外验桥接里还有挂载点——否则这条布局断言会把代码钉死在 bridge.js 里，
  // 变成「测试绑住架构」而不是「架构受测试保护」。
  const stickersMod = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-social-stickers.js'), 'utf8');
  const mediaMod = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-social-media.js'), 'utf8');
  // 2026-12-14（第三十六刀）：send-sticker / send-meme 已搬进 console-routes-media-send.js。
  const mediaSendMod = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-media-send.js'), 'utf8');
  const inBridge = ['/api/stickers', 'syncStickerLibrary', 'sendStickerV2'];
  const movedToStickers = ['/api/socialV2/sticker-list', '/api/socialV2/sticker-note', '/api/socialV2/sticker-remark'];
  // sticker-image 落在 console-routes-social-media.js（它和 self-image 同族：返回体要带 image.data）
  const movedToMedia = ['/api/socialV2/sticker-image'];
  const movedToMediaSend = ['/api/socialV2/send-sticker', '/api/socialV2/send-meme'];
  for (const s of inBridge) ok(bridge.includes(s), `bridge 包含 ${s}`);
  for (const s of movedToStickers) ok(stickersMod.includes(s), `贴纸路由模块包含 ${s}`);
  for (const s of movedToMedia) ok(mediaMod.includes(s), `媒体路由模块包含 ${s}`);
  for (const s of movedToMediaSend) ok(mediaSendMod.includes(s), `媒体外发模块包含 ${s}`);
  ok(bridge.includes('createSocialStickerRoutes'), 'bridge 仍挂载 createSocialStickerRoutes（防止模块搬了却没人调）');
  ok(bridge.includes('createSocialMediaRoutes'), 'bridge 仍挂载 createSocialMediaRoutes');
  ok(bridge.includes('createMediaSendRoutes'), 'bridge 仍挂载 createMediaSendRoutes');
}

if (process.env.QQ_BRIDGE_TEST_LIVE === '1') {
  console.log('## live：SnowLuma 收藏表情链路');
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, CFG_FILE), 'utf8'));
    const base = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const headers = { 'content-type': 'application/json', ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}) };
    const res = await fetch(`${base}/fetch_custom_face_detail`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ count: 5 }),
      signal: AbortSignal.timeout(15000)
    });
    const body = await res.json();
    ok(res.ok && body.status === 'ok' && body.retcode === 0, 'fetch_custom_face_detail 调用成功');
    const items = Array.isArray(body.data) ? body.data : [];
    ok(items.length > 0, `返回 ${items.length} 个收藏表情`);
    if (items.length > 0) {
      const { safeFetchBuffer } = await import('../src/safe-fetch.js');
      try {
        const img = await safeFetchBuffer(items[0].url, 4 * 1024 * 1024);
        ok(img.buffer.length > 0, `可抓取表情图片字节（${img.buffer.length} bytes）`);
      } catch (e) {
        ok(false, `safeFetchBuffer 抓取表情失败: ${e.message}`);
      }
    }
  } catch (e) {
    ok(false, `live 链路异常: ${e.message}`);
  }
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
