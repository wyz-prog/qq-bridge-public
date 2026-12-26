// 人格卡（roles/<名称>.md）的解析与「按仿真模式取用」。
//
// 为什么要分模式：
//   一代仿真（reserved）用空格分条、用 [SILENT] 表示沉默；
//   二代仿真（reserved2）必须用工具发言（qq_send_message 的数组分条），没有 [SILENT]。
//   同一张人格卡被两种模式共用时，一代专属指令会与二代工具协议冲突。
//   以前靠 currentRoleHintV2() 对正文做「逐行猜测 + 正则过滤」，既容易误伤又说不清边界。
//
// 现在改为显式标记：在标题里写模式，桥接只取当前模式适用的小节。
//   ## 表情包体系 〔二代〕      → 只在 reserved2 注入
//   ## 分条方式 〔一代〕        → 只在 reserved/chat 注入
//   ## 你是谁                   → 两种模式都注入
// 标记会在注入前从标题里去掉，模型看到的始终是干净的小节标题。
export const ROLE_INJECT_MODES = ['v1', 'v2'];

// 行尾统一：人格卡是在 Windows 上手写的，绝大多数是 CRLF。
// 标题正则 `(.*)$` 里的 `.` **不匹配 \r**，CRLF 会让所有标题行匹配失败 →
// 整张卡退化成 1 个「开头部分」小节（2026-11-28 实测：11 节 → 1 节），
// 于是模式标记、按需标记、控制台小节预览全部静默失效。
// 所有对外函数都先过这一层，不允许任何调用方自己去处理 \r。
function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

// 模式标记：`〔二代〕` / `[v2]` / `（reserved2）` 等写法都认。
const MODE_TAGS = [
  { mode: 'v2', re: /[\[〔（(]\s*(?:二代|2\s*代|v2|reserved2)\s*[\]〕）)]/gi },
  { mode: 'v1', re: /[\[〔（(]\s*(?:一代|1\s*代|v1|reserved)\s*[\]〕）)]/gi },
];

// 按需标记：`〔按需〕` / `〔按需：忙什么|在干嘛〕`。
// 命中该标记的小节不进「常驻骨架」，只在首轮建立基线时注入一次；
// 之后要她重新读到，靠 qq_get_prompt 主动拉全文，或消息命中触发词时补注入。
// 目的：把「不是每轮都需要」的长段（状态描写、备用样例）从每轮预算里挪出去。
const ON_DEMAND_RE = /[\[〔（(]\s*按需\s*(?:[:：]\s*([^\]〕）)]*))?\s*[\]〕）)]/i;

function detectMode(heading) {
  for (const tag of MODE_TAGS) {
    tag.re.lastIndex = 0;
    if (tag.re.test(heading)) return tag.mode;
  }
  return 'all';
}

function detectOnDemand(heading) {
  const m = ON_DEMAND_RE.exec(String(heading ?? ''));
  if (!m) return { onDemand: false, triggers: [] };
  const raw = String(m[1] ?? '').trim();
  const triggers = raw
    ? raw.split(/[|｜,，、/\s]+/).map((t) => t.trim()).filter(Boolean)
    : [];
  return { onDemand: true, triggers };
}

function stripModeTags(heading) {
  let out = String(heading);
  for (const tag of MODE_TAGS) {
    tag.re.lastIndex = 0;
    out = out.replace(tag.re, '');
  }
  return out.replace(/[ \t]+$/, '').replace(/[ \t]{2,}/g, ' ').trim();
}

function stripOnDemandTag(heading) {
  return String(heading)
    .replace(ON_DEMAND_RE, '')
    .replace(/[ \t]+$/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * 按标题把人格卡拆成小节。
 * @returns {{mode: 'all'|'v1'|'v2', heading: string|null, lines: string[], onDemand: boolean, triggers: string[]}[]}
 */
export function parseRoleSections(text) {
  const sections = [];
  let current = null;
  for (const line of normalizeNewlines(text).split('\n')) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!heading) {
      if (!current) {
        current = { mode: 'all', heading: null, lines: [], onDemand: false, triggers: [] };
        sections.push(current);
      }
      current.lines.push(line);
      continue;
    }
    const { onDemand, triggers } = detectOnDemand(heading[2]);
    const title = stripOnDemandTag(stripModeTags(heading[2]));
    current = {
      mode: detectMode(heading[2]),
      heading: title,
      lines: [`${heading[1]} ${title}`],
      onDemand,
      triggers,
    };
    sections.push(current);
  }
  return sections;
}

/**
 * 取出某次仿真真正要注入的人格文本（已去掉模式标记与按需标记）。
 *
 * @param {'v1'|'v2'} mode
 * @param {{includeOnDemand?: boolean, message?: string}} [options]
 *   includeOnDemand 省略或 true → 与旧行为完全一致（全文注入，向后兼容）；
 *   显式 false → 跳过〔按需〕小节，除非 message 命中该节声明的触发词。
 * @param {string} [options.message] 本轮用户消息，用于按需小节的触发词匹配。
 */
export function selectRoleText(text, mode, options = {}) {
  const want = mode === 'v1' ? 'v1' : 'v2';
  const includeOnDemand = options?.includeOnDemand !== false;
  const message = String(options?.message ?? '');
  return parseRoleSections(text)
    .filter((section) => section.mode === 'all' || section.mode === want)
    .filter((section) => {
      if (!section.onDemand) return true;
      if (includeOnDemand) return true;
      if (!section.triggers.length) return false;
      return section.triggers.some((trigger) => trigger && message.includes(trigger));
    })
    .map((section) => section.lines.join('\n'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 报告每个小节在当前模式下是否会被注入，供控制台预览。
 * @param {'v1'|'v2'} mode
 */
export function roleSectionReport(text, mode) {
  const want = mode === 'v1' ? 'v1' : 'v2';
  return parseRoleSections(text).map((section) => ({
    heading: section.heading ?? '(开头部分)',
    mode: section.mode,
    injected: section.mode === 'all' || section.mode === want,
    chars: section.lines.join('\n').trim().length,
    onDemand: section.onDemand,
    triggers: section.triggers,
  }));
}

/** 统计各模式的字符数，用于控制台提示「去掉另一模式的专属小节后还剩多少」。 */
export function roleCharStats(text) {
  const source = normalizeNewlines(text);
  const sections = parseRoleSections(source);
  const sum = (list) => list.reduce((total, section) => total + section.lines.join('\n').trim().length, 0);
  const inMode = sections.filter((section) => section.mode === 'all' || section.mode === 'v2');
  return {
    total: source.length,
    common: sum(sections.filter((section) => section.mode === 'all')),
    v1Only: sum(sections.filter((section) => section.mode === 'v1')),
    v2Only: sum(sections.filter((section) => section.mode === 'v2')),
    v1: selectRoleText(source, 'v1').length,
    v2: selectRoleText(source, 'v2').length,
    // 按需小节从骨架里挪出去之后，每次全量轮实际要发的量。
    v2Skeleton: selectRoleText(source, 'v2', { includeOnDemand: false }).length,
    v1Skeleton: selectRoleText(source, 'v1', { includeOnDemand: false }).length,
    onDemand: sum(inMode.filter((section) => section.onDemand)),
  };
}

// 一代仿真遗留指令：未加模式标记时，这些行在二代下会被兜底过滤。
// 正确做法是给所在小节加上 〔一代〕 标记。
export const GEN1_ROLE_LINE_RE = /\[SILENT\]|空格分隔|按空格|用空格|空格分句|空格代表|自动转发|回复会自动|输出\s*\[SILENT\]/i;
