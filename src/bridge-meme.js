// bridge-meme.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（createMemeV2）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import fs from 'node:fs';
import { buildMemeCreatePromptSuffix } from './taste/taste-lib.js';
import { log } from './bridge-log.js';

const REQUIRED_DEPS = ["memeEnabled","tasteCfg","loadMemeIndex","resolveMemeFile","resolveRefImageFromMessage","currentMemeTaste","generateImageViaAgnes","persistMemeBuffer","MEME_CREATE_STATE_FILE","imageGenTimes","generatedImageStore","readJsonSafe","appendActivity"];

export function createMeme(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const memeEnabled = deps.memeEnabled;
  const tasteCfg = deps.tasteCfg;
  const loadMemeIndex = deps.loadMemeIndex;
  const resolveMemeFile = deps.resolveMemeFile;
  const resolveRefImageFromMessage = deps.resolveRefImageFromMessage;
  const currentMemeTaste = deps.currentMemeTaste;
  const generateImageViaAgnes = deps.generateImageViaAgnes;
  const persistMemeBuffer = deps.persistMemeBuffer;
  const MEME_CREATE_STATE_FILE = deps.MEME_CREATE_STATE_FILE;
  const imageGenTimes = deps.imageGenTimes;
  const generatedImageStore = deps.generatedImageStore;
  const readJsonSafe = deps.readJsonSafe;
  const appendActivity = deps.appendActivity;

async function createMemeV2(key, options = {}) {
    if (!memeEnabled()) throw new Error('本地表情库已关闭（socialV2.memes.enabled = false）');
    const tcfg = tasteCfg();
    const ccfg = tcfg.create ?? {};
    if (ccfg.enabled === false) throw new Error('自己造表情已关闭（socialV2.taste.create.enabled = false）');

    const rawPrompt = String(options.prompt ?? '').trim();
    if (!rawPrompt) throw new Error('prompt 不能为空：说清你想要什么画面');
    if (rawPrompt.length > 600) throw new Error('prompt 最长 600 字，说重点就行');

    // 单日上限：造出来的是"新表情"，比收藏更需要克制，否则库里会堆满同一种 AI 脸。
    const maxPerDay = Math.max(0, Number(ccfg.maxPerDay) || 0);
    const day = new Date().toISOString().slice(0, 10);
    let createState = readJsonSafe(MEME_CREATE_STATE_FILE, {}) || {};
    if (createState.day !== day) createState = { day, count: 0 };
    const usedToday = Number(createState.count) || 0;
    if (maxPerDay > 0 && usedToday >= maxPerDay) {
      throw new Error(`今天已经自己造了 ${usedToday} 张表情，到上限 ${maxPerDay} 张了，明天再画`);
    }

    // 参考图：优先用库里的表情（"照这张的风格来"），其次用聊天里别人发的那张。
    let refImage = null;
    const refMemeId = String(options.refMemeId ?? '').trim();
    const refMessageId = String(options.refMessageId ?? '').trim();
    if (refMemeId) {
      const idx = loadMemeIndex();
      const meme = (Array.isArray(idx.memes) ? idx.memes : []).find((m) => m && (m.id === refMemeId || m.rel === refMemeId));
      if (!meme) throw new Error(`找不到参考表情 ${refMemeId}，先用 qq_list_memes 确认 id`);
      const abs = resolveMemeFile(meme.rel);
      if (!abs) throw new Error('参考表情文件不可用（已删除或不在表情目录内）');
      const buffer = fs.readFileSync(abs);
      refImage = { buffer, mimeType: /\.gif$/i.test(abs) ? 'image/gif' : (/\.jpe?g$/i.test(abs) ? 'image/jpeg' : 'image/png') };
    } else if (refMessageId) {
      refImage = await resolveRefImageFromMessage(key, refMessageId);
    }

    const { memeTaste, stats } = currentMemeTaste();
    // 注意：这里**不把字交给画图模型**（实测「累了」会被画成「菜子」）。
    // 画面归模型、文字归本地 Canvas，见 meme-caption.js 开头那段说明。
    const styleSuffix = buildMemeCreatePromptSuffix(stats, memeTaste, { animated: options.animated === true });
    // 顺序很重要：具体画面在前、风格词在后。反过来模型会为了贴合风格而丢掉画面内容。
    const fullPrompt = `${rawPrompt}. Style: ${styleSuffix}`;
    const caption = String(options.caption ?? '').trim().slice(0, 12);

    const size = ['1K', '2K', '3K', '4K'].includes(options.size) ? options.size : '1K';
    const ratio = ['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9'].includes(options.ratio)
      ? options.ratio
      : (options.ratio === null ? null : '1:1');

    // 与 qq_generate_image 共用限频表：造表情本来就是画图的一种，分开计数等于开了个后门。
    const nowGen = Date.now();
    const times = imageGenTimes.get(key) || [];
    const recentMinute = times.filter((t) => nowGen - t < 60000).length;
    const recentTenMin = times.filter((t) => nowGen - t < 600000).length;
    if (recentMinute + 1 > 3 || recentTenMin + 1 > 8) {
      throw new Error('画图太频繁了（每分钟最多 3 张、每 10 分钟最多 8 张），过一会儿再画');
    }
    times.push(nowGen);
    imageGenTimes.set(key, times.filter((t) => nowGen - t < 600000));

    const generated = await generateImageViaAgnes({ key, prompt: fullPrompt, size, ratio, refImage });
    const entry = generatedImageStore.get(generated.imageId);
    if (!entry) throw new Error('生成结果已失效，请重试');

    let saved = null;
    let captionApplied = false;
    if (ccfg.autoSave !== false) {
      let buffer = fs.readFileSync(entry.file);
      // 叠字：失败（缺 canvas / 字体）就退回纯图片，绝不让它挡住"造表情"这件事。
      if (caption) {
        try {
          const { overlayCaption } = await import('./meme-caption.js');
          const out = await overlayCaption(buffer, caption, { position: options.captionPosition });
          if (out) { buffer = out; captionApplied = true; }
          else log('[meme] 叠字不可用（canvas/字体缺失），本次只出图不带字');
        } catch (error) {
          log(`[meme] 叠字失败（不影响出图）：${error?.message ?? error}`);
        }
      }
      saved = await persistMemeBuffer(key, {
        buffer,
        mimeType: 'image/png',
        category: options.category || 'created',
        label: options.label || '',
        // 默认备注只写中文名，**不塞英文 prompt**：这条 note 会成为整个分类的说明
        // （touchCollectedManifest），一段英文 prompt 留在分类说明里会污染以后所有提示词。
        note: options.note || `自己画的：${options.label || '表情'}`,
        source: 'ai-created',
        sourceUrl: '',
        skipDailyQuota: true
      });
    }

    try {
      createState.count = usedToday + 1;
      const tmp = `${MEME_CREATE_STATE_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(createState, null, 2), 'utf8');
      fs.renameSync(tmp, MEME_CREATE_STATE_FILE);
    } catch (error) {
      log(`[meme] 写造表情计数失败：${error?.message ?? error}`);
    }

    log(`[meme] 自己造表情 ${key}: ${saved?.meme ? `${saved.meme.category}/${saved.meme.label}` : generated.imageId}（${rawPrompt.slice(0, 40)}）`);
    appendActivity(`${key} [meme] 自己造表情：${saved?.meme?.label || generated.imageId}`);

    return {
      imageId: generated.imageId,
      prompt: fullPrompt,
      caption: caption || null,
      captionApplied,
      saved: saved?.meme || null,
      duplicated: Boolean(saved?.duplicated),
      remainingToday: maxPerDay > 0 ? Math.max(0, maxPerDay - (usedToday + 1)) : null
    };
  }

  return { createMemeV2 };
}
