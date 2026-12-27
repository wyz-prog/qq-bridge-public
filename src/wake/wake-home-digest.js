/**
 * 「家里今天」这一行：她在家过的那半天，带一句到 QQ 这边来（2026-12-19）。
 *
 * 和日记的分工：
 *   · 日记 = 她自己写下的感受（第一段，180 字）；
 *   · 这一行 = 家里那场对话的**事实摘要**（memory-digest 的当天条目：聊了什么、定了什么）。
 * 两样都要：只有感受，她在 QQ 上是"心里有事但不知道家里发生了什么"；
 * 只有摘要，就成了汇报。合起来才是"她从家里走过来"。
 *
 * 纪律：
 *   · 只念最近一条当天摘要，取前几条要点，默认 220 字封顶；
 *   · 只认今明两天的（turnId 里的日期），旧的不冒充今天；
 *   · 只在老大私聊里念内容——家里的话不在群里摊开，和日记同一条边界；
 *   · 读不到、格式不对、空行一律返回空串。
 */
import fs from 'node:fs';

const DAY_RE = /^day:(\d{4}-\d{2}-\d{2})$/;

function stripBullets(text, maxBullets = 3) {
  const parts = String(text || '')
    .split('\n')
    .map((s) => s.replace(/^[·•\-\s]+/, '').trim())
    .filter(Boolean);
  return parts.slice(0, maxBullets).join('；');
}

export function buildHomeDigestLine({ digestFile = '', now = Date.now(), maxChars = 220, owner = false } = {}) {
  try {
    if (!digestFile || !owner) return '';
    const raw = fs.readFileSync(digestFile, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    // 从最后往前找，第一条落在今明两天的当天摘要就是它
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 40; i--) {
      let obj = null;
      try { obj = JSON.parse(lines[i]); } catch { continue; }
      const m = DAY_RE.exec(String(obj?.turnId || ''));
      if (!m) continue;
      const day = m[1];
      const dayMs = Date.parse(`${day}T00:00:00+08:00`);
      if (!Number.isFinite(dayMs)) continue;
      if (now - dayMs > 2 * 86400000) return ''; // 太旧的宁可不念
      let text = stripBullets(obj.text, 3).replace(/\s+/g, ' ').trim();
      if (!text) return '';
      if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
      return `【家里今天】${day.slice(5)}：${text}`;
    }
    return '';
  } catch {
    return '';
  }
}
