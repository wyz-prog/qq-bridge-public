// 整函数搬出：sendGeneratedImageV2（57 行，原 src/bridge.js L6434~L6490）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-19：发送执行段（reply 段 + action/params + 串行链 + fetch + 校验）搬进
// src/bridge-onebot-outgoing.js，与 send-meme-v2 / send-photo-file-v2 共用一份；
// 本文件独有的 HTTP 426 提示改由 hintOn426 传入，行为不变。
import { buildOutgoingSegments, deliverOneBot } from './bridge-onebot-outgoing.js';

export function createSendGeneratedImageV2(deps) {
  const fs = deps.fs;
  const randInt = deps.randInt;
  const ensureGeneratedIndexLoaded = deps.ensureGeneratedIndexLoaded;
  const assertGroupSpeakable = deps.assertGroupSpeakable;
  const captureSendGuard = deps.captureSendGuard;
  const generatedImageStore = deps.generatedImageStore;
  const GENERATED_IMAGE_MAX_BYTES = deps.GENERATED_IMAGE_MAX_BYTES;
  const cfg = deps.cfg;
  const setSendChain = deps.setSendChain;
  const sleep = deps.sleep;
  const getSendChain = deps.getSendChain;

  async function sendGeneratedImageV2(key, imageId, options = {}) {
    ensureGeneratedIndexLoaded(); // 重启后内存是空的，先从落盘索引捞回来（2026-11-01）
    const entry = generatedImageStore.get(String(imageId));
    if (!entry) throw new Error('找不到这张生成图（可能已过期清理），请重新画一张');
    if (entry.key !== key) throw new Error('这张图不是本会话生成的，不能发送（会话不匹配）');
    let buffer;
    try { buffer = fs.readFileSync(entry.file); } catch {
      throw new Error('生成图文件已丢失，请重新画一张');
    }
    if (buffer.length > GENERATED_IMAGE_MAX_BYTES) throw new Error('生成图超过 20MB，无法发送');
    const [kind, id] = key.split(':');
    await assertGroupSpeakable(kind, id);
    const segments = buildOutgoingSegments(options.replyToMessageId, [
      { type: 'image', data: { file: 'base64://' + buffer.toString('base64') } },
    ]);
    const data = await deliverOneBot(
      { cfg, captureSendGuard, setSendChain, getSendChain, sleep, randInt },
      {
        key,
        kind,
        id,
        segments,
        hintOn426: '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口，请检查 config.json 的 snowluma.httpUrl 是否为 OneBot HTTP API 地址）',
      }
    );
    // file 一并返回：发送成功后 AI 也有本机路径可用（换头像等场景）（2026-11-01）
    return { messageId: data?.message_id ?? null, prompt: entry.prompt, file: entry.file };
  }

  return sendGeneratedImageV2;
}
