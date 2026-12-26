// 整函数搬出：sendPhotoFileV2（60 行，原 src/bridge.js L4365~L4424）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-19：发送执行段（reply 段 + action/params + 串行链 + fetch + 校验）搬进
// src/bridge-onebot-outgoing.js，与 send-meme-v2 / send-generated-image-v2 共用一份。
import { buildOutgoingSegments, deliverOneBot } from './bridge-onebot-outgoing.js';

export function createSendPhotoFileV2(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const randInt = deps.randInt;
  const shouldBlockSilentReply = deps.shouldBlockSilentReply;
  const groupBudgetSendError = deps.groupBudgetSendError;
  const assertGroupSpeakable = deps.assertGroupSpeakable;
  const captureSendGuard = deps.captureSendGuard;
  const ALBUM_OUT_DIR = deps.ALBUM_OUT_DIR;
  const cfg = deps.cfg;
  const setSendChain = deps.setSendChain;
  const sleep = deps.sleep;
  const getSendChain = deps.getSendChain;

  async function sendPhotoFileV2(key, filePath, options = {}) {
    if (!/^(group|private):\d+$/.test(key)) throw new Error('key 格式应为 group:群号 或 private:QQ号');
    if (shouldBlockSilentReply(key)) throw new Error('静默模式已开启，当前不允许发送');
    const budgetDenied = groupBudgetSendError(key);
    if (budgetDenied) throw new Error(budgetDenied);
    const abs = path.resolve(String(filePath || '').trim());
    let real; let realDir;
    try { real = fs.realpathSync(abs); realDir = fs.realpathSync(ALBUM_OUT_DIR); } catch { throw new Error('相册文件不存在，先 export_photo 导出一张'); }
    if (!real.startsWith(realDir + path.sep)) throw new Error('只允许发 album-out 里导出的相册图');
    const info = fs.statSync(real);
    if (!info.isFile() || info.size < 1 || info.size > 8 * 1024 * 1024) throw new Error('相册图大小必须在 8MB 以内');
    const buffer = fs.readFileSync(real);
    const head = buffer.subarray(0, 12);
    const isPng = head[0] === 0x89 && head[1] === 0x50;
    const isJpg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    const isGif = head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46;
    const isWebp = head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57;
    if (!isPng && !isJpg && !isGif && !isWebp) throw new Error('只认 png/jpg/gif/webp 图片');
    const [kind, id] = key.split(':');
    await assertGroupSpeakable(kind, id);
    const segments = buildOutgoingSegments(options.replyToMessageId, [
      { type: 'image', data: { file: 'base64://' + buffer.toString('base64') } },
    ]);
    const data = await deliverOneBot(
      { cfg, captureSendGuard, setSendChain, getSendChain, sleep, randInt },
      { key, kind, id, segments }
    );
    return { messageId: data?.message_id ?? null, path: real };
  }

  return sendPhotoFileV2;
}
