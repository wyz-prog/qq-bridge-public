// OneBot 出站公共段（2026-12-19 从三处同形代码搬出）。
//
// 这段是从 src/bridge-send-meme-v2.js、src/bridge-send-photo-file-v2.js、
// src/bridge-send-generated-image-v2.js 三个文件里搬出来的同一段逻辑：
//   reply segment 组装 → action/params 按群/私聊二选一 → 串行链上等一拍随机抖动
//   → 发送前 guard 复检 → fetch OneBot HTTP API → 校验 retcode → resolve/reject 传出去。
// 拆分工程里这三个文件各自抄了一遍（clone-gate 报 41 行 / 37 行两处重复，708 / 631 tokens），
// 现在只有这一份；改 OneBot 协议只能改这里，不会再出现"改了表情没改相册图"。
//
// 为什么用「先建 Promise 再往 setSendChain 里挂」这个别扭写法：
// 原逻辑就这样 —— 发送要排在全局串行链上（避免快连发触发风控），但调用方还要 await 结果。
// 改成直接 await 链上的 promise 会让「本函数的返回时机」跟链头耦合，重排顺序会变，所以保持原样。

const DEFAULT_HTTP_URL = 'http://127.0.0.1:3000';
const SEND_TIMEOUT_MS = 30000;
const JITTER_MIN_MS = 800;
const JITTER_MAX_MS = 2000;

/** replyToMessageId 校验 + 组装 reply 段；不合法直接抛，和原来三处的报错文案一致。 */
export function replyToSegment(replyToMessageId) {
  if (replyToMessageId === undefined || replyToMessageId === null || String(replyToMessageId).trim() === '') return null;
  const rid = String(replyToMessageId).trim();
  if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
  return { type: 'reply', data: { id: rid } };
}

/** 组装待发 segments：reply 段必须在最前，其余按传入顺序跟在后面。 */
export function buildOutgoingSegments(replyToMessageId, bodySegments = []) {
  const reply = replyToSegment(replyToMessageId);
  return reply ? [reply, ...bodySegments] : [...bodySegments];
}

export function oneBotAction(kind) {
  return kind === 'private' ? 'send_private_msg' : 'send_group_msg';
}

export function oneBotParams(kind, id, segments) {
  return kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
}

/**
 * 把一个已经组装好的 segments 发出去，返回 OneBot 的 body.data。
 * deps 是各发送器从 bridge 闭包里注入进来的那几个函数/状态，语义与原来逐字一致。
 */
export async function deliverOneBot(deps, { key, kind, id, segments, hintOn426 = '' }) {
  const {
    cfg, captureSendGuard, setSendChain, getSendChain, sleep, randInt,
  } = deps;
  const action = oneBotAction(kind);
  const params = oneBotParams(kind, id, segments);
  const httpUrl = String(cfg.snowluma?.httpUrl || DEFAULT_HTTP_URL).replace(/\/+$/, '');
  const assertSendAllowed = captureSendGuard(key);
  let sendResolve;
  let sendReject;
  const sendResult = new Promise((resolve, reject) => { sendResolve = resolve; sendReject = reject; });
  setSendChain(getSendChain().then(async () => {
    try {
      await sleep(randInt(JITTER_MIN_MS, JITTER_MAX_MS));
      assertSendAllowed();
      const res = await fetch(`${httpUrl}/${action}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}),
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
        throw new Error(`OneBot ${action} 失败: ${body.wording || body.retcode || res.status}${res.status === 426 ? hintOn426 : ''}`);
      }
      sendResolve(body.data);
    } catch (error) {
      sendReject(error);
    }
  }));
  return sendResult;
}