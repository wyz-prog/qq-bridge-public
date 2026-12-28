/**
 * experience-scope-lib.js — 按当前会话算出经验召回的作用域（2026-12-12，N8）
 *
 * 为什么单独成文件：bridge.js 有架构棘轮（ADR-0008）盯着"不许涨"，新功能一律写新模块，
 * bridge 只留一行接线。这层逻辑本来也不该长在 4 万行的桥接里。
 *
 * 口径：
 *   · 能从会话 key 解析出群 → channel:qq#group:<id>
 *   · 解析出私聊人        → channel:qq#user:<id>
 *   · 解析不出            → channel:qq（与 N8 之前的行为完全一致）
 * 为什么未知要退回上级：宁可多看一条"整个通道都成立"的经验，也不让某群的事外溢到别群。
 */

export const EXPERIENCE_SCOPE = 'channel:qq';

export function experienceScopeNow(st) {
  const k = String((st && st.key) || '');
  const g = k.match(/^(?:group|g)[:_-]?(\d+)/i);
  if (g) return `${EXPERIENCE_SCOPE}#group:${g[1]}`;
  const p = k.match(/^(?:private|friend|user|u)[:_-]?(\d+)/i);
  if (p) return `${EXPERIENCE_SCOPE}#user:${p[1]}`;
  return EXPERIENCE_SCOPE;
}
