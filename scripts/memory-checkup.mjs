// 记忆体检 CLI（2026-11-17）：薄壳，逻辑在 src/memory-checkup-core.js（控制台端点共用同一份）。
//
// 用法：
//   node scripts/memory-checkup.mjs                  # 打印报告
//   node scripts/memory-checkup.mjs --json           # 结构化输出
//   node scripts/memory-checkup.mjs --out=state/memory-checkup-YYYY-MM-DD.md

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheckup } from '../src/memory/memory-checkup-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const outArg = (args.find((a) => a.startsWith('--out=')) || '').split('=')[1] || '';

const r = runCheckup({ stateFile: path.join(ROOT, 'state', 'social-v2.json') });

const cross = r.exactDup.filter((g) => g.kind === 'cross');
const same = r.exactDup.filter((g) => g.kind !== 'cross');

const report = [
  `# 记忆体检（${new Date(r.at).toLocaleString('zh-CN')}）`,
  '',
  `来源：persona ${r.sources.persona} 行 / 我们的记忆 ${r.sources.ours} 行 / 每日摘要 ${r.sources.digest} 行 / memory 条目 ${r.sources.memory} 条，合计 ${r.total} 行`,
  '',
  `## 跨来源重复（${cross.length} 组，注入时已跳过，不用手工清）`,
  ...cross.slice(0, 8).map((g) => `- 【${g.tags.join(' + ')}】${g.text}`),
  '',
  `## 同来源重复（${same.length} 组，需手工清理）`,
  ...same.slice(0, 8).map((g) => `- 【${g.tags.join(' + ')}】${g.text}`),
  '',
  `## 高度相似（≥0.85，${r.nearDup.length} 组）`,
  ...r.nearDup.slice(0, 10).map((p) => `- ${p.score}｜${p.a} ／ ${p.b}`),
  '',
  `## 疑似矛盾（同实体正负评价，${r.conflicts.length} 组，需人工判断）`,
  ...r.conflicts.slice(0, 10).map((c) => `- 对象「${c.entity}」：${c.a} ／ ${c.b}`),
  '',
  '> 本报告只读不改；确认后再手工改文件，改前留备份。',
].join('\n');

if (asJson) console.log(JSON.stringify(r, null, 1));
else console.log(report);

if (outArg) {
  const file = path.isAbsolute(outArg) ? outArg : path.join(ROOT, outArg);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${report}\n`, 'utf8');
  console.log(`\n报告已写入 ${file}`);
}
