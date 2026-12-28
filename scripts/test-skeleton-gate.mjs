#!/usr/bin/env node
/**
 * skeleton-gate 的回归测试（2026-12-28）。
 *
 * 为什么要有：这道闸的判据全靠静态解析，最容易出的错是「误报把真问题淹了」
 * 和「净化过头把自己弄瞎了」。下面每条用一件具体的错法钉住：
 *   - 注释里的示例 import 不许算引用（oss-export.mjs 的 `from './x'` 就这么误报过）
 *   - 写成字符串的假 import 不许算引用（test-live-check-modules.mjs 是夹具生成器）
 *   - 孤儿里的坏 import 必须报（可达图扫描会漏，2026-12-28 实测漏过一次）
 *
 * self-fixtures：本文件里的 './a.js' '../b.mjs' 这类全是临时目录造出来的夹具，
 * 不对应仓里的真实文件，所以按本仓惯例标记为自测夹具，让 impl-dirty 闸跳过。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// self-fixtures: 下面出现的 './a.js' 'b.mjs' 等全是 mkdtemp 造出来的临时夹具，不对应仓内真实文件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  parseImports, stripBlockComments, stripLineComment, resolveSpec, check,
} from './skeleton-gate.mjs';
import { init as initSkeletonGate } from './skeleton-gate-init.mjs';

test('parseImports：正常 import / export from / require / 动态 import 都认', () => {
  const src = [
    "import a from './a.js';",
    "export { b } from '../b.mjs';",
    "const c = require('./c.cjs');",
    "const d = await import('./d.js');",
  ].join('\n');
  assert.deepEqual(parseImports(src).sort(), ['./a.js', '../b.mjs', './c.cjs', './d.js'].sort());
});

test('parseImports：行注释与块注释里的示例不算引用', () => {
  const src = [
    "// 早期写法：import x from './old.js'",
    '/*',
    "import y from './also-old.js';",
    '*/',
    "import z from './real.js';",
  ].join('\n');
  assert.deepEqual(parseImports(src), ['./real.js']);
});

test('parseImports：字符串里的假 import 不算引用（测试夹具场景）', () => {
  const src = [
    "write('src/bridge.js', \"const a = require('./tool.js');\\n\");",
    'const hint = `node -e "require(\'./state/x.json\')"`;',
    "import ok from './ok.js';",
  ].join('\n');
  assert.deepEqual(parseImports(src), ['./ok.js']);
});

test('parseImports：模板占位与通配不算悬空', () => {
  assert.deepEqual(parseImports("const m = await import(`../${name}.js`);"), []);
  assert.deepEqual(parseImports("import('./x/*.js');"), []);
});

test('stripLineComment：字符串里的 // 不当注释切掉（URL 场景）', () => {
  const line = "const u = 'https://example.com/x'; // 注释";
  assert.equal(stripLineComment(line), "const u = 'https://example.com/x'; ");
});

test('stripBlockComments：跨行块注释整段去掉，代码保留', () => {
  const out = stripBlockComments("a();\n/* x\ny */\nb();");
  assert.match(out, /a\(\);/);
  assert.match(out, /b\(\);/);
  assert.doesNotMatch(out, /x\ny/);
});

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skeleton-test-'));
  for (const [name, body] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body, 'utf8');
  }
  return dir;
}

const PKG_E2E = JSON.stringify({ main: 'src/index.js', scripts: { 'test:e2e': 'node e2e.mjs' } });

test('check：全接上的小项目应全绿', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
  });
  const r = check(dir);
  assert.deepEqual(r.reds, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check：没接线的模块必须报孤儿', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'src/never-wired.js': 'export const b = 2;\n',
  });
  const r = check(dir);
  assert.ok(r.reds.some((x) => x.startsWith('C 孤儿模块') && x.includes('never-wired.js')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check：孤儿里的坏 import 也要报悬空（可达图扫不到它）', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'src/orphan-with-bad-ref.js': "import './gone.js';\n",
  });
  const r = check(dir);
  assert.ok(r.reds.some((x) => x.startsWith('B 悬空引用') && x.includes('gone.js')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check：没有 e2e 证据要报，@legacy-ok 可豁免孤儿', () => {
  const dir = fixture({
    'package.json': JSON.stringify({ main: 'src/index.js' }),
    'src/index.js': 'export const x = 1;\n',
    'src/old.js': '// @legacy-ok 旧路径保留到 2027-01-31\n',
  });
  const r = check(dir);
  assert.ok(r.reds.some((x) => x.startsWith('D 端到端')));
  assert.ok(!r.reds.some((x) => x.includes('src/old.js')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stripBlockComments：行注释里的 /* 不许吞掉后面的代码', () => {
  // 2026-12-28 实测：src/reply/reply-quality.js 第 16 行注释写了 `/api/send/*（qq_reply 等）`，
  // 那个 /* 被当成块注释开头，一路吞到文件后面某个 */，中间的 import 全消失，
  // 结果被 import 的 reply-quality-fold-repeated.js 被判成孤儿。
  const src = [
    '// 端点：/api/send/*（qq_reply 等）与 /send-message',
    "import a from './a.js';",
    '/* 真的块注释 */',
    "import b from './b.js';",
  ].join('\n');
  assert.deepEqual(parseImports(src), ['./a.js', './b.js']);
});

test('resolveSpec：省略扩展名与目录 index 都能解析', () => {
  const dir = fixture({
    'a.js': '',
    'lib/index.js': '',
  });
  assert.ok(resolveSpec(path.join(dir, 'entry.js'), './a'));
  assert.ok(resolveSpec(path.join(dir, 'entry.js'), './lib'));
  assert.equal(resolveSpec(path.join(dir, 'entry.js'), './nope.js'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 入口登记表（2026-12-28）----
// 这三条钉住「登记表不是白名单」：外部入口能带活、过期要红、转正要红（棘轮只许减）。

test('check：entry-registry 的 entries 能把外部拉起的主文件带活，不再报孤儿', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    // MCP server 主文件：代码图里没人 import 它，由外部配置 spawn
    'src/mcp/server.js': "import './tools.js';\n",
    'src/mcp/tools.js': 'export const t = 1;\n',
    'scripts/entry-registry.json': JSON.stringify({ entries: [{ path: 'src/mcp/server.js', kind: 'mcp', why: 'setup 注册' }], knownOrphans: [] }),
  });
  const r = check(dir);
  assert.equal(r.registryFound, true);
  assert.deepEqual(r.reds, [], '登记成入口后，它和它 import 的工具都应可达');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check：knownOrphans 到期未删必须报红（deleteBy 就是删除截止日）', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'src/zombie.js': 'export const z = 1;\n',
    'scripts/entry-registry.json': JSON.stringify({
      entries: [],
      knownOrphans: [{ path: 'src/zombie.js', verdict: 'dead', evidence: '没人引用', deleteBy: '2000-01-01' }],
    }),
  });
  const r = check(dir);
  assert.ok(r.reds.some((x) => x.startsWith('C 退役到期') && x.includes('zombie.js')));
  assert.ok(!r.reds.some((x) => x.startsWith('C 孤儿模块') && x.includes('zombie.js')), '已定性的不该同时算新增孤儿');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check：登记表残留（文件已删但行还在）要报，且不能误报成「转正」', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'scripts/entry-registry.json': JSON.stringify({
      entries: [],
      knownOrphans: [{ path: 'src/already-deleted.js', verdict: 'dead', evidence: '删过了', deleteBy: '2000-01-01' }],
    }),
  });
  const r = check(dir);
  assert.ok(r.reds.some((x) => x.startsWith('C 登记表残留') && x.includes('already-deleted.js')));
  assert.ok(!r.reds.some((x) => x.startsWith('C 登记表转正')), '文件都不在了，不该说它已能到达');
  assert.ok(!r.reds.some((x) => x.startsWith('C 退役到期')), '文件都不在了，不该说它到期未删');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('check：登记了但其实已经能到达，必须提醒转正（棘轮只许减）', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'scripts/entry-registry.json': JSON.stringify({
      entries: [],
      knownOrphans: [{ path: 'src/a.js', verdict: 'dead', evidence: '过期结论', deleteBy: '2999-01-01' }],
    }),
  });
  const r = check(dir);
  assert.ok(r.reds.some((x) => x.startsWith('C 登记表转正') && x.includes('a.js')));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 以下 3 条钉住 2026-12-28 的三个真实误判（都是"文本净化器认错上下文"） ──

test('parseImports：模板字符串里的 import 是「要写进别人的代码」，不算本仓依赖', () => {
  // 实证来源：scripts/patch-dsh-world-sleep-tools.mjs:89 起那段 TOOLS_SOURCE 模板
  const src = [
    "import fs from 'node:fs';",
    'const TOOLS_SOURCE = `',
    "import { writeSleeping } from './sleepBridge.js';",
    'export function sleepTools() {}',
    '`;',
    "import './real-after-template.js';",
  ].join('\n');
  assert.deepEqual(parseImports(src), ['./real-after-template.js']);
});

test('parseImports：正则字面量里的反引号不许让后面的 import 消失', () => {
  // 实证来源：src/reply/reply-quality.js:148 的 if (/```/.test(spoken))
  const src = [
    'if (/```/.test(spoken)) return 1;',
    "import './after-regex.js';",
  ].join('\n');
  assert.deepEqual(parseImports(src), ['./after-regex.js']);
});

test('parseImports：落单引号只毁它那一行，不许吞掉后面的真 import', () => {
  // 实证来源：src/reply/reply-quality.js:386 一个落单双引号曾把 386→586 整段吞成"字符串"
  const src = [
    'const a = "落单的引号',
    'const b = 1;',
    "import './kept.js';",
  ].join('\n');
  assert.deepEqual(parseImports(src), ['./kept.js']);
});

test('check：git 未跟踪的文件不算交付骨架（别人写一半的脚本不该把闸判红）', () => {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });
  if (git('--version').status !== 0) return; // 没 git 就跳过（判据本身应降级为"不过滤"，另有测试覆盖）
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'scripts/half-done.mjs': "import './not-written-yet.js';\n",
  });
  assert.equal(git('init', '-q', dir).status, 0);
  assert.equal(git('-C', dir, 'add', 'package.json', 'src/index.js', 'src/a.js').status, 0);

  const untracked = check(dir);
  assert.deepEqual(untracked.reds, [], '未跟踪的半成品不该判红');
  assert.ok(untracked.untrackedSkipped.includes('scripts/half-done.mjs'), '跳过谁要说明白');
  assert.equal(untracked.trackedScope, true);

  // add 之后立刻要被扫到：不能因为"过滤"就永远看不见
  assert.equal(git('-C', dir, 'add', 'scripts/half-done.mjs').status, 0);
  const tracked = check(dir);
  assert.ok(tracked.reds.some((x) => x.startsWith('B 悬空引用') && x.includes('half-done.mjs')), 'git add 之后必须报悬空');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('skeleton-gate-init：装进空项目后这一行命令就能跑出结果', () => {
  const dir = fixture({
    'package.json': PKG_E2E,
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
  });
  const r = initSkeletonGate(dir);
  assert.equal(r.copied, true);
  assert.equal(r.registry, true);
  assert.equal(r.pkgScript, true);
  assert.ok(fs.existsSync(path.join(dir, 'scripts', 'skeleton-gate.mjs')));
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.readiness, 'node scripts/skeleton-gate.mjs');
  // 装完之后目标项目自己就是全绿的（闸没把复制过去的自己算成孤儿/悬空）
  assert.deepEqual(check(dir).reds, []);
  // 幂等：再装一次不覆盖
  const again = initSkeletonGate(dir);
  assert.equal(again.copied, false);
  assert.equal(again.pkgScript, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--root 指向不存在的目录必须直接报红，不能伪装成空项目', () => {
  const missing = path.join(os.tmpdir(), `skeleton-not-there-${process.pid}-${Date.now()}`);
  const r = check(missing);
  assert.equal(r.fatal, true);
  assert.equal(r.entries.length, 0);
  assert.equal(r.reds.length, 1);
  assert.match(r.reds[0], /根目录/);
  assert.ok(r.reds[0].includes(missing), '红项要带上那个路径，人才知道是哪个 --root 打错了');
});
