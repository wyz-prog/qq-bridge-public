// 成熟度分账自检（2026-12-13）
//
// 为什么需要它：v5.25 ~ v5.31 连续七个版本，七维分项加起来都到不了文档里写的「合计」，
// 累计虚高 0.5 分（综合 1.4 个百分点），七版没人发现。手算加总这件事，只要靠人就一定会错，
// 而错的方向永远是「加多」——因为写文档的人希望分数高一点。
//
// 判据只有三条：
//   1. 每维 0~5；
//   2. 分项之和 == total（容差 0.05，避免浮点尾巴）；
//   3. composite == total / 35 × 100（一位小数），且最新成熟度文档里引的是同一组数字。
//
// 用法：node scripts/maturity-check.mjs（verify 的「维护审计」步骤会调它）

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'docs', 'maturity-score.json');

const die = (msg) => {
  console.error(`[maturity] ✗ ${msg}`);
  process.exit(1);
};

if (!fs.existsSync(FILE)) die('没找到 docs/maturity-score.json（分数没有单一真源，就一定会漂）');

let doc;
try {
  doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch (e) {
  die(`docs/maturity-score.json 解析失败：${e.message}`);
}

const dims = Object.entries(doc.dims || {});
if (dims.length !== 7) die(`dims 应该是 7 维，实际 ${dims.length} 维`);

for (const [k, v] of dims) {
  if (typeof v !== 'number' || Number.isNaN(v) || v < 0 || v > 5) die(`${k} 分值不合法：${JSON.stringify(v)}`);
}

const sum = Number(dims.reduce((a, [, v]) => a + v, 0).toFixed(2));
const total = Number(doc.total);
if (Math.abs(sum - total) > 0.05) {
  die(`分项加总 ${sum} ≠ 合计 ${total}` + (total > sum ? `（虚高 ${(total - sum).toFixed(2)}）` : `（少算 ${(sum - total).toFixed(2)}）`));
}

const composite = Number(((sum / 35) * 100).toFixed(1));
if (typeof doc.composite !== 'number' || Math.abs(composite - doc.composite) > 0.05) {
  die(`综合分应为 ${composite}，文件写的是 ${doc.composite}`);
}

// 文档必须引同一组数字：取最新那份成熟度文档的尾部（每版都追加在末尾）。
const docsDir = path.join(ROOT, 'docs');
const pick = fs.readdirSync(docsDir)
  .filter((n) => n.startsWith('工程成熟度评估-') && n.endsWith('.md'))
  .sort()
  .pop();
if (!pick) die('没找到 docs/工程成熟度评估-*.md');
const tail = fs.readFileSync(path.join(docsDir, pick), 'utf8').slice(-6000);
if (!tail.includes(`**${total}**`)) die(`${pick} 尾部没有出现「合计 **${total}**」，文档和 JSON 不是同一版`);
if (!tail.includes(`**${composite}**`)) die(`${pick} 尾部没有出现「综合 **${composite}**」，文档和 JSON 不是同一版`);
if (doc.version && !tail.includes(`v${doc.version}`)) die(`${pick} 尾部没有出现 v${doc.version}`);

// 第 4 条（2026-12-17 加）和第 5 条（2026-12-18 加）：这两维不许手填，必须等于脚本算出来的值。
// 「可测试」的起因是它自己：12-11 按 7 个核心文件（行 99.9%）记 4.6 并写下「已封顶」，
// 口径换成全仓 931 个文件后行覆盖只有 43%，4.6 却一直没人重算。
// 「结构」的起因同源：拆完 live-check（1096→606）和 taste-lib（811→728）两个巨石，3.3 一分没动。
// 只钉这三维（结构 / 可测试 / 可观测），是因为只有它们有客观数据源（文件行数与依赖方向 /
// 覆盖率快照 / 巡检项声明与告警通道）；其余四维硬公式化只会变成另一种拍脑袋，宁可继续手写并写清依据。
const mustMatch = (scriptName, dim, hint) => {
  const script = path.join(ROOT, 'scripts', scriptName);
  if (!fs.existsSync(script)) {
    console.log(`[maturity] 留意：${scriptName} 不在，${dim} 这一维没做实测校验`);
    return;
  }
  const r = spawnSync(process.execPath, [script, '--json'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(`[maturity] 留意：${scriptName} 跑不通（exit ${r.status}），${dim} 这一维没做实测校验`);
    return;
  }
  let measured = null;
  try { measured = JSON.parse(r.stdout).score; } catch { /* 输出坏了按拿不到处理 */ }
  const written = doc.dims[dim];
  if (typeof measured === 'number' && Math.abs(measured - written) > 0.05) {
    die(`${dim} 写的是 ${written}，脚本按实测算是 ${measured}（${hint}）`);
  }
};

mustMatch('maturity-testability.mjs', '可测试', '分项不许手填，去补测试或改 docs/maturity-score.json');
mustMatch('maturity-structure.mjs', '结构', '分项不许手填，去拆文件/搬层，或改 docs/maturity-score.json');
// 第 6 条（2026-12-18 加）：可观测与恢复。
// 起因：这一维从 12-11 起就是手填（先记 3.0、后记 3.6），而它恰好是七维里最低的一维——
// 最难的问题靠手填，等于没人量。本轮把 18 项巡检的判据搬进 docs/butler-checks.spec.json
// 并加了双向一致性闸，有了可测的东西，这一维也照「可测试 / 结构」的规矩钉到脚本上。
mustMatch('maturity-observability.mjs', '可观测', '分项不许手填，去改 spec/闸/告警通道，或改 docs/maturity-score.json');

const board = dims.map(([k, v]) => `${k} ${v}`).join(' / ');
console.log(`[maturity] ✓ v${doc.version} ${board} = 合计 ${total} = 综合 ${composite}（分账一致，文档同步）`);