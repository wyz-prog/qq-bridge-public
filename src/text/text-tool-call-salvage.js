// text-tool-call-salvage.js —— 把「写在正文里的工具调用」认出来并执行。
//
// 2026-12-19 现场（老大截图）：
//   <tool_call>mcp__snowluma__qq_send_message<arg_key>key</arg_key>
//   <arg_value>private:<qq-id></arg_value><arg_key>messages</arg_key>
//   <arg_value>["还卡着，念出来那股班味没散，等哪天真像我开口了再念给你听"]</arg_value>…
//   </tool_call>
// 这是 Qwen/GLM 这类档在「原生 tool calling 没走通」时的文本形态：它知道自己有发送工具、
// 参数也填对了，但 DSH 只把它当普通正文 → 桥上判定「零发送」→ 这句话就消失了。
// 她的意图和内容都是对的，错的是通道。所以这里做一次窄口径抢救：
//   只在「本轮零发送」时调用；只认发送类工具；只取 key + messages 两个参数。
// 不做通用工具执行器（读历史/改状态那些没有幂等保护，不能凭文本自动跑）。

const CALL_RE = /<tool_call>\s*([A-Za-z0-9_.:-]+)([\s\S]*?)<\/tool_call>/g;
const ARG_RE = /<arg_key>\s*([A-Za-z0-9_.-]+)\s*<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
// 2026-12-20：qfmodel（qqbridge-qoder/qfmodel）实测吐的是「函数标签」形态，
// 与上面那套 arg_key/arg_value 完全不通用，所以打捞器认不出来：模型明明会调工具，
// 却因为格式对不上被判成「只说不做」。老大问「以前用着没问题，怎么突然不能用了」，
// 根因就在这里：不是能力退化，是输出格式换了、解析器没跟上。
const FN_RE = /<function\s*=\s*([A-Za-z0-9_.:\/-]+)\s*>([\s\S]*?)<\/function>/g;
const PARAM_RE = /<parameter\s*=\s*([A-Za-z0-9_.-]+)\s*>([\s\S]*?)<\/parameter>/g;
const QUOTE = '["\'“”‘’]';
// 2026-12-20：raccoon/sn-sensenova-6-9-flash 实测吐 invoke 标签属性式（见 parseTextToolCalls ③）。
const INVOKE_RE = new RegExp('<invoke\\s+name\\s*=\\s*' + QUOTE + '([A-Za-z0-9_.:\\/-]+)' + QUOTE + '\\s*>([\\s\\S]*?)<\\/invoke>', 'g');
const TOOLCALL_ATTR_RE = new RegExp('<tool_call\\s+name\\s*=\\s*' + QUOTE + '([A-Za-z0-9_.:\\/-]+)' + QUOTE + '\\s*>([\\s\\S]*?)<\\/tool_call>', 'g');
const PARAM_ATTR_RE = new RegExp('<parameter\\s+(?:name\\s*=\\s*)?' + QUOTE + '([A-Za-z0-9_.-]+)' + QUOTE + '\\s*>([\\s\\S]*?)<\\/parameter>', 'g');
// lazy-hub 把工具折叠成 hub_call(name, arguments)，真名藏在参数里，要拆开。
const HUB_CALL_RE = /(^|__)hub_call$/i;
// 唯一一份「文本工具外壳特征」清单：触发闸/独白判定/漏捞留痕都问这里，不再各写一份。
const SHELL_FEATURE_RE = /<tool_call>|<function\s*=|<invoke\s+name=|<tool_call\s+name=|<parameter\s+/i;

// 只认这几个名字（含 MCP 前缀形态）。其余一律不执行。
// qq_say / tell_him 是现在她真正在用的发送工具（老名 qq_send_message 已下线，但保留兼容）。
const SEND_TOOL_RE = /(^|__|\/)(qq_send_message|qq_send|qq_say|qq_reply|tell_him|send_private_msg|send_group_msg|send_msg)$/i;

/** 回合工具事件层共用的发送工具判定（唯一来源，避免各模块各写一份前缀口径漂移） */
export function isSendToolName(name) {
  return SEND_TOOL_RE.test(String(name ?? ''));
}

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

// 参数值可能是 JSON 对象（hub_call 的 arguments），也可能被空格/换行包着。
// 宽松解析：标准 JSON → 单引号 JSON → 放弃（返回 null）。
function looseJson(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { /* 继续试宽松形态 */ }
  try {
    const fixed = s.replace(/'([^']*)'/g, '"$1"').replace(/([{,]\s*)([A-Za-z_][\w]*)\s*:/g, '$1"$2":');
    const v = JSON.parse(fixed);
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

/**
 * 把 hub_call 拆成它包着的真实调用（工具名 + 参数对象）。
 * 不拆的话，打捞器只会看到一个叫 hub_call 的壳，永远匹配不上发送类。
 */
function unwrapHub(name, args) {
  if (!HUB_CALL_RE.test(String(name || ''))) return { name, args };
  const realName = String(args?.name ?? args?.tool ?? '').trim();
  if (!realName) return { name, args };
  const realArgs = looseJson(args?.arguments ?? args?.args) ?? {};
  return { name: realName, args: realArgs };
}


export function parseTextToolCalls(text) {
  const src = String(text || '');
  const out = [];
  // ① 老形态：tool_call 里紧跟工具名，参数是 arg_key / arg_value 成对出现
  if (src.includes('<tool_call>')) {
    for (const m of src.matchAll(CALL_RE)) {
      const args = {};
      for (const a of m[2].matchAll(ARG_RE)) args[a[1]] = a[2].trim();
      out.push({ name: m[1], args });
    }
  }
  // ② 新形态（qfmodel 2026-12-20 实测）：function=名字，参数用 parameter 标签，值在标签之间
  for (const m of src.matchAll(FN_RE)) {
    const args = {};
    for (const p of m[2].matchAll(PARAM_RE)) args[p[1]] = decodeEntities(p[2]).trim();
    out.push({ name: m[1], args });
  }
  // ③ invoke attribute-form (raccoon/sn-sensenova 2026-12-20)
  for (const m of src.matchAll(INVOKE_RE)) {
    const args = {};
    for (const p of m[2].matchAll(PARAM_ATTR_RE)) args[p[1]] = decodeEntities(p[2]).trim();
    out.push({ name: m[1], args });
  }
  // ④ 属性式 tool_call 标签（私聊现场 2026-12-20 晚）：工具名在 name 属性，参数为 parameter 子标签
  for (const m of src.matchAll(TOOLCALL_ATTR_RE)) {
    const args = {};
    for (const p of m[2].matchAll(PARAM_ATTR_RE)) args[p[1]] = decodeEntities(p[2]).trim();
    out.push({ name: m[1], args });
  }
  return out.map((c) => {
    const un = unwrapHub(c.name, c.args);
    return { name: un.name, args: un.args, viaHub: un.name !== c.name ? c.name : undefined };
  });
}

/**
 * 从正文里捞出「要发给谁、发什么」。
 * @returns {{key: string, messages: string[]}|null} 没有可执行的发送调用就返回 null
 */
export function extractTextSend(text) {
  for (const call of parseTextToolCalls(text)) {
    if (!SEND_TOOL_RE.test(call.name)) continue;
    // qq_say 用 place/text，老工具用 key/messages：两套都认
    const key = String(call.args.key || call.args.place || call.args.user_id || call.args.group_id || '').trim();
    let raw = call.args.messages ?? call.args.message ?? call.args.text ?? '';
    if (!raw) continue;
    let list = [];
    try {
      const parsed = JSON.parse(raw);
      list = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // 模型偶尔写成 ['a','b'] 这种单引号，或者干脆一段裸文本
      const quoted = [...String(raw).matchAll(/["']([^"']{1,500})["']/g)].map((x) => x[1]);
      list = quoted.length ? quoted : [String(raw)];
    }
    list = list.map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!list.length) continue;
    // key 允许「private:<qq-id>」这种桥内键；只给了 QQ 号时按私聊处理
    const normKey = /:/.test(key) ? key : (key ? `private:${key}` : '');
    return { key: normKey, messages: list, tool: call.name };
  }
  return null;
}

/** 这段文本里是不是「除了工具调用之外什么都没有」——是的话就不该当人话发出去 */
export function isOnlyTextToolCalls(text) {
  const src = String(text || '').trim();
  if (!looksLikeTextToolCall(src)) return false;
  const stripped = src.replace(CALL_RE, '').replace(FN_RE, '').replace(INVOKE_RE, '').replace(TOOLCALL_ATTR_RE, '').replace(/<[^>]+>/g, '').trim();
  return stripped.length === 0;
}

/** 文本里有没有「像工具调用外壳」的特征（不管参数认不认得出）：触发打捞与漏捞留痕统一问这里 */
export function looksLikeTextToolCall(text) {
  return SHELL_FEATURE_RE.test(String(text || ''));
}
