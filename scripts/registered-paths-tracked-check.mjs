#!/usr/bin/env node
/**
 * 「登记了但没入库」类级闸（2026-12-20，第 24 道）。
 *
 * 一天里同一个坑踩了两次，都是同一种形态：
 *   1) src/dsh/probe-failure-classify.mjs 本地在、CI 没有 → 干净检出直接断链，核心测试整批早挂；
 *   2) scripts/test-cov-audit-harness.mjs 本地在、被写进 coverage-gate 的 TEST_FILES，
 *      但从来没 git add → CI 上那批测试根本不存在，audit-bridge-harness / bridge-model-applier /
 *      bridge-stage-06c 的覆盖率凭空掉了 5 个点，看起来像「代码退步」，实际是「尺子少了一段」。
 *
 * 共同点：文件在磁盘上，不在 HEAD 里；而某个配置还在点它的名字。
 * 所以判据就是一句话：**被配置点名的路径，必须存在且被 git 跟踪**。
 *
 * 查谁点名的（REGISTRY）：coverage-gate 的 TEST_FILES/WHITEBOX_FILES、package.json 的脚本、
 * 提交钩子里的 node scripts/xxx。新增配置入口时把它们加进 REGISTRY 即可，判据本身不用改。
 *
 * 豁免必须写理由（EXEMPT 里空理由=僵尸豁免，红）。
 *   node scripts/registered-paths-tracked-check.mjs          # 0=干净 / 1=有问题 / 2=工具错
 *   node scripts/registered-paths-tracked-check.mjs --json
 */
import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const JSON_OUT = process.argv.includes('--json');

// 配置入口：谁点名了脚本路径，就把谁列在这里。
const REGISTRY = [
  { file: 'scripts/coverage-gate.mjs', why: '覆盖率闸的 TEST_FILES / WHITEBOX_FILES' },
  { file: 'package.json', why: 'npm 脚本链' },
  { file: '.githooks/pre-commit', why: '提交钩子' },
];

// 允许「登记了但故意不入库」的地方，必须写清为什么；空理由算僵尸豁免。
const EXEMPT = {
  // 例：'scripts/foo.mjs': '本机专用的编排脚本，CI 不需要（理由写清楚，空着算僵尸豁免）',
};

const PATH_RE = /['"`](scripts\/[\w./-]+\.m?js)['"`]/g;
const NODE_ARG_RE = /\bnode\s+(scripts\/[\w./-]+\.m?js)/g;

const cited = new Map(); // path -> 点名人集合
const add = (p, by) => {
  const key = p.replace(/^\.\//, '');
  if (!cited.has(key)) cited.set(key, new Set());
  cited.get(key).add(by);
};

// 2026-12-21：登记入口一律读「暂存树」（git show :<file>），读不到才退回工作树。
// 现场：另一个会话正在改 package.json 但还没提交，工作树里点名了一个尚未入库的测试，
// 于是别人提交任何东西都被判「点名的文件不在库里」——红的不是他的改动，是别人的半成品。
// 判据只该看「这一笔实际会提交成什么样」，所以暂存区有就用暂存区版本。
const readRegistry = (rel) => {
  const abs = path.join(ROOT, rel);
  const r = spawnSync(GIT_BIN, ['show', `:${rel}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (r.status === 0 && r.stdout) return r.stdout;
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
};

for (const reg of REGISTRY) {
  const src = readRegistry(reg.file);
  if (src === null) { cited.set(`__missing_registry__:${reg.file}`, new Set(['registry'])); continue; }
  const re = reg.file === 'package.json' ? NODE_ARG_RE : PATH_RE;
  for (const m of src.matchAll(re)) add(m[1], reg.file);
}

// 2026-12-26：原来每个路径 spawn 一次 `git ls-files --error-unmatch`。
// 实测暂存树里被点名的脚本已达数百个，Windows 上每次 spawn git.exe 约 70ms，
// 单这一道闸就跑到 59 秒（占整次 pre-commit 的一半以上），提交被拖到 p50 54 秒。
// 改成一次 `git ls-files -z` 取全量已跟踪路径，在内存里查：
// 语义等价 —— --error-unmatch 判的就是「这个 pathspec 在索引里」，而 p 是具体文件路径。
// git 读不出来时退回逐条判（宁可慢，不改判据）。
let trackedSetCache = null;
const trackedBySpawn = (p) => spawnSync(GIT_BIN, ['ls-files', '--error-unmatch', '--', p], {
  cwd: ROOT, encoding: 'utf8',
}).status === 0;
const trackedSet = () => {
  if (trackedSetCache) return trackedSetCache;
  const r = spawnSync(GIT_BIN, ['ls-files', '-z'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  if (r.status !== 0 || !r.stdout) throw new Error(`git ls-files exit=${r.status}`);
  trackedSetCache = new Set(String(r.stdout).split('\0').filter(Boolean));
  return trackedSetCache;
};
const tracked = (p) => {
  try { return trackedSet().has(p); } catch { return trackedBySpawn(p); }
};

const problems = [];
const missing = [...cited.keys()].filter((p) => p.startsWith('__missing_registry__'));
for (const key of missing) problems.push(`${key.replace('__missing_registry__:', '')} 这个登记入口本身不见了（检查 REGISTRY 是否写错）`);

for (const [p, by] of [...cited.entries()].sort()) {
  if (p.startsWith('__missing_registry__')) continue;
  if (Object.prototype.hasOwnProperty.call(EXEMPT, p)) {
    const reason = String(EXEMPT[p] || '').trim();
    if (!reason) problems.push(`${p} 的豁免没写理由（僵尸豁免，删掉或补理由）`);
    continue;
  }
  const onDisk = fs.existsSync(path.join(ROOT, p));
  if (!onDisk) {
    problems.push(`${p} 被 ${[...by].join('、')} 点名，但磁盘上没有这个文件`);
    continue;
  }
  if (!tracked(p)) {
    problems.push(`${p} 被 ${[...by].join('、')} 点名，但没入库（git add 之前本地全绿、CI 一定红）`);
  }
}

if (JSON_OUT) {
  console.log(JSON.stringify({ pass: problems.length === 0, checked: [...cited.keys()].filter((p) => !p.startsWith('__missing_registry__')).length, problems }, null, 2));
} else {
  const n = [...cited.keys()].filter((p) => !p.startsWith('__missing_registry__')).length;
  if (problems.length) {
    console.error(`[registered-tracked] ✗ 有 ${problems.length} 处「点名的文件不在库里」：`);
    problems.forEach((p) => console.error(`  - ${p}`));
  } else {
    console.log(`[registered-tracked] ✓ 配置点名的 ${n} 个脚本都在库里且都存在`);
  }
}
process.exit(problems.length ? 1 : 0);
