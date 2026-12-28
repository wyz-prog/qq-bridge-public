/**
 * scripts/lib/coverage-fail-log.mjs — 覆盖率闸跌了的「全量明细」落盘器。
 *
 * 为什么单独拆出来：CI 上 verify 的备注只有 900 字符，跌了十几个文件时只剩
 * 「✗ bridge-stage-06c.js 行覆盖率跌了 6…」这半句，剩下的文件、广度、未测试清单全看不见，
 * 只能再推一版碰运气（2026-12-20 就这么连红两次、猜了两轮）。
 * .github 的「Coverage fail details」步骤本来就会 cat .task-state/coverage-fail-*.log，
 * 所以只要闸在跌的时候写这个文件，下一次红就能直接看到全量。
 *
 * 拆成纯函数是为了能被单测（不在闸里内联，避免用真跑 13 分钟的方式验证 6 行代码）。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {string} dir       落盘目录（通常 ROOT/.task-state）
 * @param {string[]} lines   要写进去的全文（每行一条）
 * @param {{now?: Date, maxFiles?: number}} [opts]
 * @returns {string|null}    写出的文件绝对路径；写不了返回 null（不许因此改变判据）
 */
export function writeCoverageFailLog(dir, lines, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const maxFiles = Number.isInteger(opts.maxFiles) ? opts.maxFiles : 20;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `coverage-fail-${stamp}.log`);
    const body = `${lines.map((l) => String(l)).join('\n')}\n`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, body, 'utf8');
    // 只留最近 maxFiles 份：这种日志是「给人看的现场」，不归档，堆起来会变成新的债。
    const olds = fs.readdirSync(dir)
      .filter((n) => /^coverage-fail-.*\.log$/.test(n))
      .sort();
    for (const n of olds.slice(0, Math.max(0, olds.length - maxFiles))) {
      try { fs.unlinkSync(path.join(dir, n)); } catch { /* 删不掉就留着 */ }
    }
    return file;
  } catch {
    return null;
  }
}
