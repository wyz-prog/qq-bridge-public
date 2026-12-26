// 整函数搬出：sendMemeV2（58 行，原 src/bridge.js L4308~L4365）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-19：发送执行段（reply 段 + action/params + 串行链 + fetch + 校验）搬进
// src/bridge-onebot-outgoing.js，与 send-photo-file-v2 / send-generated-image-v2 共用一份。
import { buildOutgoingSegments, deliverOneBot } from './bridge-onebot-outgoing.js';

export function createSendMemeV2(deps) {
  const fs = deps.fs;
  const randInt = deps.randInt;
  const memeEnabled = deps.memeEnabled;
  const loadMemeIndex = deps.loadMemeIndex;
  const resolveMemeFile = deps.resolveMemeFile;
  const assertGroupSpeakable = deps.assertGroupSpeakable;
  const captureSendGuard = deps.captureSendGuard;
  const rememberMemeUsed = deps.rememberMemeUsed;
  const memePublicView = deps.memePublicView;
  const cfg = deps.cfg;
  const setSendChain = deps.setSendChain;
  const sleep = deps.sleep;
  const getSendChain = deps.getSendChain;

  async function sendMemeV2(key, memeId, options = {}) {
    if (!memeEnabled()) throw new Error('本地表情库已关闭（socialV2.memes.enabled = false）');
    const idx = loadMemeIndex();
    const wanted = String(memeId || '').trim();
    if (!wanted) throw new Error('memeId 不能为空');
    const meme = idx.memes.find((m) => m.id === wanted || m.rel === wanted);
    if (!meme) throw new Error(`找不到表情 ${wanted}，请先用 qq_list_memes 查看可用表情`);
    const abs = resolveMemeFile(meme.rel);
    if (!abs) throw new Error('该表情文件不可用（已被删除或不在表情目录内），请换一张');
    let buffer;
    try { buffer = fs.readFileSync(abs); } catch { throw new Error('表情文件读取失败，请换一张'); }
    const maxBytes = Number(cfg.socialV2?.memes?.maxBytes) || 8388608;
    if (buffer.length > maxBytes) {
      throw new Error(`这张表情 ${(buffer.length / 1048576).toFixed(1)}MB，超过 ${(maxBytes / 1048576).toFixed(0)}MB 上限，发不出去；请用 qq_list_memes 换一张小的`);
    }
    const [kind, id] = key.split(':');
    await assertGroupSpeakable(kind, id);
    const segments = buildOutgoingSegments(options.replyToMessageId, [
      { type: 'image', data: { file: 'base64://' + buffer.toString('base64') } },
    ]);
    const data = await deliverOneBot(
      { cfg, captureSendGuard, setSendChain, getSendChain, sleep, randInt },
      { key, kind, id, segments }
    );
    rememberMemeUsed(meme.id);
    return { messageId: data?.message_id ?? null, meme: memePublicView(meme, true) };
  }

  return sendMemeV2;
}
