#!/usr/bin/env node
/**
 * 真相源对账每日巡逻 —— 兜底层：check-truth-source-sync.mjs 是只读对账闸，
 * 本包装把它接进每日巡逻链，结果落盘可追溯（对应 WP1.B 验收）。
 *
 * 为什么要巡逻包装：闸脚本写了不跑 = 和没写一样（2026-12-15 教训）。对账闸不进
 * check-all 硬红（避免并行线抖动天天拦提交），但每天必须有一次人/agent 能看到的读数。
 *
 * 判活口径（照 file-cap-patrol）：
 *   · exit 0 一致 → OK，追加日志，删报警文件。
 *   · exit 1 有 warns → WARN/RED，追加日志尾部明细，写 TRUTH-ALERT.md。
 *   · 闸自己跑不动（非 0/1 退出）→ 当红报，不许显示「一切正常」。
 *
 * 用法：node scripts/truth-source-patrol.mjs
 * 结果去哪看：
 *   state/truth-source-patrol.log   每次追加一行（OK/WARN/RED + warns 明细），只追加不改
 *   state/TRUTH-ALERT.md            有对账告警才写，绿了自动删除
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const LOG = path.join(STATE, 'truth-source-patrol.log');
const ALERT = path.join(STATE, 'TRUTH-ALERT.md');
const GATE = path.join(ROOT, 'scripts', 'check-truth-source-sync.mjs');

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
  + `${pad(now.getHours())}:${pad(now.getMinutes())}`;

fs.mkdirSync(STATE, { recursive: true });

const r = spawnSync(process.execPath, [GATE, '--json'], {
  cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true,
});
const out = `${r.stdout || ''}${r.stderr || ''}`.trim();

let parsed = null;
try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }

// 闸跑不动：退出码既不是 0 也不是 1，或 json 抠不出来 → 当红，不许假绿。
// 2026-12-21 修：原来只判退出码，闸 exit 0 但 stdout 不是合法 JSON 时会走 OK 分支、
// 甚至删掉 TRUTH-ALERT.md —— 与文件头"json 抠不出来也当红"的口径相反，格式变坏会被静默吞掉。
const gateBroken = (r.status !== 0 && r.status !== 1) || !parsed;
const warns = parsed && Array.isArray(parsed.warns) ? parsed.warns : [];
const tail = out.split(/\r?\n/).filter(Boolean).slice(-14).join('\n');

if (!gateBroken && r.status === 0) {
  fs.appendFileSync(LOG, `${stamp}  OK 缓存与事件流一致\n`, 'utf8');
  fs.rmSync(ALERT, { force: true });
  console.log(`[truth-patrol] ${stamp} OK —— 事件流与运行态缓存一致`);
  process.exit(0);
}

const level = gateBroken ? 'RED' : 'WARN';
const reason = gateBroken ? `对账闸跑不动（exit ${r.status}，json 解析=${parsed ? 'ok' : '失败'}）` : '事件流与缓存对账有告警';
fs.appendFileSync(LOG, `${stamp}  ${level}  exit=${r.status}\n${warns.map((w) => `  ⚠ ${w.kind}：${w.msg}`).join('\n')}\n${tail}\n`, 'utf8');

fs.writeFileSync(ALERT, [
  '# 真相源对账巡逻报警',
  '',
  `- 时间：${stamp}`,
  `- 结论：${reason}`,
  '- 含义：运行态缓存可能停更/写岔，上层会拿旧 presence/venue 做判断（误判离开、误唤醒）。',
  '- 处置：看下面告警类别；对账闸只读不改状态，缓存真落后要回到写入侧刷新。',
  '- 恢复：处理完手动跑一次 `node scripts/truth-source-patrol.mjs`，绿了这个文件会自动删掉。',
  '',
  '## 告警明细',
  '',
  ...(warns.length ? warns.map((w) => `- **${w.kind}**：${w.msg}`) : ['_闸判告警，但 json 里抠不出 warns：多半是闸输出格式变了，去修 check-truth-source-sync.mjs。_']),
  '',
  '## 原始输出（尾部 14 行）',
  '',
  '```',
  tail || '(没有任何输出)',
  '```',
  '',
].join('\n'), 'utf8');

console.error(`[truth-patrol] ${stamp} ${level} exit=${r.status} —— ${reason}`);
for (const w of warns) console.error(`  ⚠ ${w.kind}：${w.msg}`);
process.exit(1);
