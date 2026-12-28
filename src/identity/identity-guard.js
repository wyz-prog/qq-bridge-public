// 身份来源结构化校验 —— 照 dsh-world ecosystem/shared/identity.js
// 纪律：只认适配器给的结构化字段；消息文本永远不作为身份源。
// speakerId 强制 `${channel}:` 命名空间，杜绝把正文里的字符串当真人身份。
// 零依赖、纯函数，可独立判据；失败一律 throw（fail-closed，身份不能将错就错）。

const CTRL = /[\u0000-\u001f\u007f]/;
const CHANNEL_RE = /^[a-z][a-z0-9-]*$/;
const REQUIRED = ['channel', 'accountId', 'conversationId', 'speakerId'];

function strField(input, key) {
  const v = input[key];
  if (typeof v !== 'string' || !v.trim() || v.length > 256 || CTRL.test(v))
    throw new TypeError(`invalid ${key}`);
  return v;
}

/**
 * 校验并规范化一段适配器身份。任何一个字段不合规都抛 TypeError。
 * 只做校验与白名单字段透传，不做任何推断、不从文本提取身份。
 */
export function parseIdentity(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('invalid identity');
  const input = value;
  const fields = {};
  for (const key of REQUIRED) fields[key] = strField(input, key);

  const { channel, speakerId } = fields;
  if (!CHANNEL_RE.test(channel))
    throw new TypeError('invalid channel');
  if (!speakerId.startsWith(`${channel}:`) || speakerId.length === channel.length + 1)
    throw new TypeError('invalid speakerId namespace');

  const out = { ...fields };

  // 可选字段：白名单透传，同样做类型/长度/控制字符校验。
  for (const key of ['speakerName', 'conversationName', 'platformMessageId'])
    if (input[key] !== undefined)
      out[key] = strField(input, key);

  if (input.conversationType !== undefined) {
    if (input.conversationType !== 'private' && input.conversationType !== 'group')
      throw new TypeError('invalid conversationType');
    out.conversationType = input.conversationType;
  }

  if (input.mentionIds !== undefined) {
    if (!Array.isArray(input.mentionIds) || input.mentionIds.length > 64)
      throw new TypeError('invalid mentionIds');
    out.mentionIds = input.mentionIds.map(id => {
      if (typeof id !== 'string' || !id.startsWith(`${channel}:`) || id.length <= channel.length + 1 || id.length > 256 || CTRL.test(id))
        throw new TypeError('invalid mentionIds');
      return id;
    });
  }

  return out;
}

/** 会话 key 只由结构化字段拼，与发言人、称呼、正文都无关。 */
export function conversationKey(identity) {
  return JSON.stringify([
    identity.channel, identity.accountId, identity.conversationType ?? 'private', identity.conversationId,
  ]);
}
