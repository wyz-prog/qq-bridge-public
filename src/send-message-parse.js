// body.messages 归一：数组 / JSON 数组串 / JSON 字符串 / 纯文本 → 干净字符串数组。
// 为什么单独一个文件：控制台「发一条」与「连发」两个端点各有一份逐字相同的实现（jscpd 19 行克隆），
// 改了一处忘了另一处，就会出现「单发正常、连发把 JSON 串当正文发出去」这种只在一条链上坏的问题。

export function parseMessages(rawMessages) {
  let raw = rawMessages;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) raw = parsed.map(String);
      } catch { /* 不是合法 JSON：按纯文本处理 */ }
    } else if (trimmed.startsWith('"')) {
      // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') raw = parsed;
        else if (Array.isArray(parsed)) raw = parsed.map(String);
      } catch { /* 同上是纯文本 */ }
    }
  }
  return Array.isArray(raw)
    ? raw.map((m) => String(m ?? '').trim()).filter(Boolean)
    : (typeof raw === 'string' ? [String(raw).trim()].filter(Boolean) : []);
}
