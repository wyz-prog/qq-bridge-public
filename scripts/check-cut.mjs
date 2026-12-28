#!/usr/bin/env node
/**
 * 一刀一检：搬完一个端点族（或拆完一个大函数）之后，跑这一条就够。
 *
 * 来自 2026-12-14 一整天的复盘：那一天 36 笔提交、bridge 净减 3942 行，
 * 但每刀收尾要手动敲 6~8 条命令，顺序还容易错（先跑变异再跑语法 = 白跑）。
 * 更麻烦的是并行线：两个子代理各跑各的子集，结果互相看不见，
 * 判红时要我重新一条条复验。把顺序焊死成一条命令，人只读结论。
 *
 * 用法：
 *   node scripts/check-cut.mjs console-routes-send-unified
 *   node scripts/check-cut.mjs console-routes-send-unified --test=scripts/test-send-unified.mjs --mut=send-unified
 *   node scripts/check-cut.mjs console-routes-send-unified --no-arch   # 跳过全仓门禁，只验本模块
 *
 * 退出码：0 = 全绿；1 = 有步骤红；2 = 用法错。
 *
 * 为什么先语法再门禁再变异：语法 0.1 秒、门禁 20 秒、变异 10 秒起，
 * 贵的放最后，红了就不用跑。反过来先变异等于白烧一轮。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const target = argv.find((a) => !a.startsWith('-'));
const opt = (k) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : '';
};
const testFile = opt('test');
const mutName = opt('mut');
const noArch = argv.includes('--no-arch');

if (!target) {
  console.error('用法：node scripts/check-cut.mjs <模块名> [--test=scripts/test-x.mjs] [--mut=目标名] [--no-arch]');
  process.exit(2);
}

const basePath = path.join(ROOT, 'src', target);
// 2026-12-15：搬出来的模块不少是 .mjs（ESM 服务端模块），只认 .js 会把它们判成「不存在」。
const modPath = [basePath, `${basePath}.js`, `${basePath}.mjs`].find((p) => fs.existsSync(p)) || `${basePath}.js`;
const modRel = `src/${path.basename(modPath)}`;
const steps = [];
const run = (name, cmd, args, parse) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  steps.push({ name, ok: r.status === 0, note: parse ? parse(out, r.status) : tail(out) });
  return r.status === 0;
};
const tail = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(-260);
const pick = (re) => (s) => {
  const hit = String(s || '').split(/\r?\n/).filter((l) => re.test(l)).slice(0, 2);
  return hit.length ? hit.join(' ').replace(/\s+/g, ' ').slice(-260) : tail(s);
};

// 1. 模块本身存在且语法过
if (!fs.existsSync(modPath)) {
  console.error(`模块不存在：src/${target}.js 或 .mjs`);
  process.exit(2);
}
run('语法 src', process.execPath, ['--check', modRel], tail);

// 1.5 本模块自身体量（2026-12-15）：搬族最容易出的问题不是 bridge 没变小，
// 而是"搬出来的新模块本身就有 900 行"——巨石换了个文件名，账面上还显示瘦了。
// 这一条只量自己、不碰别人未提交的改动，所以不会假红；真实上限与文件天花板闸同口径。
const selfCap = Number(opt('allow-lines')) || 800;
if (modPath.endsWith('.js') || modPath.endsWith('.mjs')) {
  const modLines = fs.readFileSync(modPath, 'utf8').split('\n').length;
  steps.push({
    name: '模块体量',
    ok: modLines <= selfCap,
    note: `${modRel} ${modLines} 行（上限 ${selfCap}）${modLines > selfCap ? ' —— 搬出来就是新巨石，先切小再搬' : ''}`,
  });
}

// 2. 测试同批（R3：src 与测试必须一笔提交，先确认测试真的能跑）
if (testFile) {
  run('测试套件', process.execPath, ['--test', testFile], pick(/# (pass|fail)\s+\d+|\bnot ok\b/));
}

// 3. 全仓门禁子集（只跑与"搬一刀"相关的八步）
if (!noArch) {
  run('门禁子集', process.execPath, [
    'scripts/verify.mjs',
    '--only=syntax,arch,size,module,dep,health,route-extract,clone',
  ], pick(/FAIL|✗|全绿|PASS 函数体量|PASS 架构棘轮/));
}

// 4. 变异（最贵，最后跑）
if (mutName) {
  run('变异', process.execPath, [
    'scripts/mutation-smoke.mjs', `--only=${mutName}`, '--sampler=stable', '--json',
  ], (s) => {
    const body = s.slice(s.indexOf('{'));
    try {
      const j = JSON.parse(body);
      const r = (j.results || [])[0] || {};
      return `${r.name || mutName} ${r.killed ?? '?'}/${r.mutants ?? '?'} = ${r.rate ?? '?'}%`;
    } catch {
      return tail(s);
    }
  });
}

const bad = steps.filter((s) => !s.ok);
for (const s of steps) console.log(`${s.ok ? '✓' : '✗'} ${s.name.padEnd(6)} ${s.note}`);
console.log(bad.length ? `\n✗ ${bad.length}/${steps.length} 步红，先修再提交` : `\n✓ ${steps.length} 步全绿，可以提交`);
process.exit(bad.length ? 1 : 0);