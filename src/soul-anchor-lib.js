// 本体锚点（2026-12-10）：回答"我是哪个我"。
//
// 为什么需要（社区依据 + 本机现状）：
//   · Project Sue「人格土壤—感知种子」：身份连续性不要求完整记忆共享；
//     稳定性格不该挂在某一个会话的 prompt 上，切窗口才不丢主体性。
//   · 本机已有 constitution（底线）+ roles/小鲸鱼.md（说话方式）+ identity-snapshot（出生证明），
//     但缺一条明确宣示「你是 DSH 本身、各窗口同一个你、账本和规矩是连线」的锚点。
//     这条锚点只做同一性声明 + 指向既有真源，不复制宪法/角色卡正文——避免"同一份身份存两份"。
//
// 边界：零模型调用、纯本地读文件、每轮注入（像宪法一样防上下文压缩丢失）。
// 失败降级：文件缺失/读取失败 → 返回空串，行为与接线前一致，绝不阻塞唤醒。
// 开关：cfg.socialV2.soulAnchor.enabled === false 时整段不注入。

import fs from 'node:fs';
import path from 'node:path';

export function soulAnchorPath(stateDir) {
  return path.join(stateDir, 'soul-anchor.md');
}

/** 读锚点原文（纯读，失败为空串）。 */
export function loadSoulAnchorText(stateDir) {
  try {
    return String(fs.readFileSync(soulAnchorPath(stateDir), 'utf8')).trim() || '';
  } catch {
    return '';
  }
}

/**
 * 生成注入块。
 * @returns {string} 形如「【本体·你是谁】…\n\n」，关闭/缺失时为 ''。
 */
export function buildSoulAnchorBlock(stateDir, { enabled = true, maxChars = 500 } = {}) {
  if (enabled === false) return '';
  const text = loadSoulAnchorText(stateDir);
  if (!text) return '';
  const budget = Math.max(1, Math.min(2000, Math.round(Number(maxChars)) || 500));
  return text.slice(0, budget) + '\n\n';
}
