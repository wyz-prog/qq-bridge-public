// 策略经验的写入点必须显式传 source（2026-12-12）
//
// 为什么要测：内核的 SOURCE_KINDS / SOURCE_TRUST_DEFAULT 齐了、normalizeSource 的注释也写着
// "先做 provenance 标注与信任分级，再谈召回质量"，但生产写入点一处没传，196 条全落 unknown/0.5，
// 「trust < 0.4 不进 strategy/candidate」那道闸从建成起就没生效过。
// 这类漏传不会报错、不会少一条、审计里也只显示"来源 unknown"——只能靠静态断言守住。
//
// 判据：src/ 下每一处 addExperience( 调用，参数对象里都要有 source。
// 新增写入点忘了传 → 这条测试红。
import fs from 'node:fs';
import path from 'node:path';
import { listSourceFiles } from './lib/bridge-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const _SRC = path.join(ROOT, 'src');

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass += 1; console.log(`  ✓ ${msg}`); } else { fail += 1; console.error(`  ✗ ${msg}`); }
};

const files = listSourceFiles().filter((p) => p.endsWith('.js'));
const sites = [];
for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8');
  for (const m of raw.matchAll(/addExperience\s*\(/g)) {
    // 定义行不算调用点（experience-lib.js 里那句 export function addExperience）
    if (/function\s+$/.test(raw.slice(Math.max(0, m.index - 20), m.index))) continue;
    const tail = raw.slice(m.index, m.index + 4000);
    // 只取到这次调用的近似结尾：遇到第一个 "}, {" 之外的下一处 addExperience 就截断
    const end = tail.indexOf('addExperience(', 20);
    sites.push({ file: path.basename(f), body: end > 0 ? tail.slice(0, end) : tail, line: raw.slice(0, m.index).split('\n').length });
  }
}

ok(sites.length > 0, `src/ 下找到 ${sites.length} 处 addExperience 写入点`);
for (const s of sites) {
  const hasSource = /source\s*:\s*\{/.test(s.body);
  ok(hasSource, `${s.file}:${s.line} 传了 source`);
  // 2026-12-14 深夜：来源会话（origin）只做计量、不收紧 scope，但漏传就永远统计不出
  // "群里写了几条、私聊写了几条"。允许传原始 key（哈希在 normalizeOrigin 里做）。
  const hasOrigin = /origin\s*:\s*(?:String\()?[\w.'"`]/.test(s.body);
  ok(hasOrigin, `${s.file}:${s.line} 传了 origin（来源会话）`);
}

// learn 端点单独再钉一次：它是 qq_learn 的入口，写的是 strategy 层，最容易被后人重构时丢掉。
// 2026-12-14：实现已从 bridge.js 搬到 console-routes-self-ledger.js（bridge 只留注册），
// 所以这里扫 src 全部文件，而不是钉死某一个文件。
let learnRaw = '';
let learnFile = '';
let learnIdx = -1;
for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8');
  const i = raw.indexOf("routes['POST /api/socialV2/learn']");
  if (i > 0) { learnRaw = raw; learnFile = f; learnIdx = i; break; }
}
ok(learnIdx > 0, `learn 端点路由在 ${learnFile || '（没找到）'}`);
if (learnIdx > 0) {
  const seg = learnRaw.slice(learnIdx, learnIdx + 3000);
  ok(/source\s*:\s*\{\s*kind\s*:\s*'self'/.test(seg), 'learn 写入带 source.kind=self');
  ok(/ref\s*:\s*'qq_learn'/.test(seg), 'learn 写入的 source.ref 标明是 qq_learn');
  ok(/origin\s*:\s*\w/.test(seg), 'learn 写入带 origin');
}

console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);