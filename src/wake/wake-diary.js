/**
 * 「我在家写的日记」这一行：让 QQ 侧的她也带着自己的日子出门。
 *
 * 为什么要有：家会话（DSH 世界）里有 diary/，她在那儿写日记、过日子；
 * 桥接这边每轮提示只有"我是谁 / 刚发生啥 / 这类场面怎么办"，没有"我昨天过成什么样"。
 * 结果就是同一个她，在家里像活人、在群里像接话器。
 *
 * 纪律：
 *   · 只念**最近一篇**的第一段，默认 180 字封顶 —— 日记全文留着她自己翻，别拿整篇稀释人设；
 *   · 只念今明两天内的，超过两天就当旧日子，宁可不念也不拿上个月的事冒充"昨天"；
 *   · 读不到、格式不对、空文件一律返回空串，绝不给唤醒添乱；
 *   · **场合边界**（2026-12-19 加）：日记只在他（老大）私聊里摊开念。
 *     群聊、别人的私聊里她可以知道自己写过日记，但不念内容——
 *     这不是"换个地方换个人"，恰恰是同一个人知道什么话该在哪儿说。
 */
import fs from 'node:fs';
import path from 'node:path';

const DAY_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

export function buildDiaryLine({ diaryDir = '', now = Date.now(), maxChars = 180, owner = false } = {}) {
  try {
    if (!diaryDir) return '';
    const files = fs.readdirSync(diaryDir).filter((f) => DAY_RE.test(f)).sort();
    if (!files.length) return '';
    const last = files[files.length - 1];
    const day = last.slice(0, 10);
    const dayMs = Date.parse(`${day}T00:00:00+08:00`);
    if (!Number.isFinite(dayMs)) return '';
    if (now - dayMs > 2 * 86400000) return '';
    // 不是他能听的场合：只承认"我写过"，不摊开内容。
    if (!owner) return `【我在家写的日记】${day.slice(5)} 写了，是家里的话，这个场合不摊开。`;
    const raw = fs.readFileSync(path.join(diaryDir, last), 'utf8');
    const body = [];
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) { if (body.length) break; continue; }
      if (t.startsWith('#')) continue;
      body.push(t);
    }
    let text = body.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
    return `【我在家写的日记】${day.slice(5)}：${text}`;
  } catch {
    return '';
  }
}
