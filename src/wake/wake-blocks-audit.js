// 唤醒提示词的「注入审计」段（2026-12-28 从 src/bridge-wake-prompt.js 拆出）
//
// 为什么拆：bridge-wake-prompt.js 已到 798 行、离 src 的 800 行上限只剩 2 行（file-cap-gate 口径），
// 而这段是自足的：只吃 base 字符串 + 几个字段，写一行 jsonl，失败也不影响唤醒。
//
// 为什么这么量（原注释已随搬迁保留）：社区结论是"不要 token 级压缩提示词"（CAVEWOMAN：压缩 prompt
// 四个模型里三个净成本反升、每个档位准确率都降），该做的是 Anthropic 那套"最小充分"——先量清楚哪块
// 在烧注意力，再决定删/合并/挪位，每一步都要有实测依据，不靠手起刀落。
import fs from 'node:fs';
import path from 'node:path';

/**
 * 把 base 按【小节】切开量一遍，追加一行到 state/wake-blocks.jsonl。
 * 任何异常都吞掉——审计失败不许影响唤醒。
 * @returns {Array<{label:string,chars:number,head:string}>|null} 量出来的小节（失败为 null）
 */
export function auditWakeBlocks({ stateDir, key, reason, base }) {
  try {
    const text = String(base || '');
    const parts = text.split(/(?=【)/).filter(Boolean);
    const sections = parts.map((chunk) => {
      const m = /^【([^】]{1,12})】/.exec(chunk);
      return { label: m ? m[1] : '(无标题)', chars: chunk.length, head: chunk.replace(/\s+/g, ' ').slice(0, 30) };
    }).sort((a, b) => b.chars - a.chars).slice(0, 14);
    fs.appendFileSync(
      path.join(stateDir, 'wake-blocks.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), key, reason, baseLen: text.length, sections })}\n`,
      'utf8'
    );
    return sections;
  } catch {
    return null; // 审计失败不影响唤醒
  }
}
