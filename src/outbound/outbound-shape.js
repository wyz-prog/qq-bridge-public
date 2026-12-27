// 出站整形：照 dsh-world ecosystem/qq-native/replies.js
//   ① U+E000 私有区遮罩代码块（代码里的 [[feel:]] 之类不能当工具标记剥掉）
//   ② stripToolMarkup 剥工具标记
//   ③ 按空行拆段，空段不发，纯不可见字符段不发
// 反例集：群聊黑话（咕咕嘎嘎/我认/地球横着转）与中文正文一律不误伤。

const TOOL_MARKUP = /\[\[feel:[^\]\s]*(?:\s+[^\]]*)?\]\]/g;
const INVISIBLE = /\s|[\u200b-\u200f\ufeff]/g;

/** 用私有区字符遮罩围栏代码块，返回 {masked, restore}。 */
function shieldFences(input) {
  const text = String(input ?? '').replace(/\r\n/g, '\n');
  const blocks = [];
  let prefix = '\uE000';
  while (text.includes(prefix)) prefix += '\uE000';
  // 匹配 ``` 或 ~~~ 围栏
  const fenceRe = /^(```|~~~)[\s\S]*?^\1\s*$/gm;
  const masked = text.replace(fenceRe, (block) => {
    const token = `${prefix}${blocks.length}\uE001`;
    blocks.push(block);
    return token;
  });
  const restore = (s) => s.replace(new RegExp(`${prefix}(\\d+)\uE001`, 'g'), (_m, i) => blocks[Number(i)] ?? '');
  return { masked, restore };
}

/** 剥工具标记（不碰代码块内的，由调用方先遮罩）。 */
export function stripToolMarkup(text) {
  return String(text ?? '').replace(TOOL_MARKUP, '').replace(/ {2,}/g, ' ').trim();
}

/** 按空行拆段，过滤空/纯不可见段。 */
export function splitSegments(text) {
  return String(text ?? '')
    .split(/\n{2,}/)
    .map(s => s.trim())
    .filter(s => s.replace(INVISIBLE, '') !== '');
}

/**
 * 出站整形总入口：遮罩代码块 → 剥工具标记 → 还原代码块 → 拆段。
 * 返回数组（多段），空数组表示不该发任何消息。
 */
export function shapeOutbound(text) {
  const { masked, restore } = shieldFences(text);
  const stripped = restore(masked.replace(TOOL_MARKUP, ''));
  return splitSegments(stripped);
}
