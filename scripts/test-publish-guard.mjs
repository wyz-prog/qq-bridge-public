// 发布前硬闸直测：干净包放行 / 四类私料必拦 / 入口缺文件必拦 / 没 files 白名单必拦。
// 为什么要有这个测试：publish-guard 是"发布动作唯一还会看一眼"的那道闸，
// 它一旦静默变绿（规则写错、npm 输出格式变了），私料就会直接进 registry，事后只能 unpublish。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const GUARD = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'publish-guard.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-guard-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 没有 npm 的环境（CI 精简镜像）跳过：闸本身依赖 npm pack 拿真实清单，不做假绿。
const hasNpm = spawnSync('npm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).status === 0;
if (!hasNpm) {
  console.log('  SKIP 没有 npm，无法验证 pack 清单');
  process.exit(0);
}

const mkPkg = (name, { files = ['src'], pkg = {}, srcFiles = {} } = {}) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const manifest = { name, version: '1.0.0', ...pkg };
  if (files !== null) manifest.files = files;
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8');
  for (const [rel, text] of Object.entries({ 'src/a.mjs': 'export const a = 1;\n', ...srcFiles })) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
  }
  return dir;
};

const run = (dir) => {
  const r = spawnSync(process.execPath, [GUARD, `--pkg=${dir}`], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};

// ── 1. 干净包必须放行 ───────────────────────────────────────────
{
  // 2026-12-25（存量红，本轮修）：夹具里的 bin 原来是 `export const a = 1;` —— 敲 --help 一个字
  // 都不打、未知参数也照跑，于是 publish-guard 的 ⑥（bin 必须打得开用法）和 ⑦（认不出的参数必须
  // 非 0 退出）两道检查一上线，这条「干净包应放行」就永久红了。闸加了检查、夹具没跟上，
  // 跟那种「闸报过 ✘ 却没人去读」是同一个病。夹具改成真会打 --help、真会拒未知参数的入口。
  const CLEAN_BIN = [
    'const a = process.argv.slice(2);',
    "if (a.includes('--help')) { console.log('clean-pkg --help'); console.log('  用法：clean-pkg <目录>'); process.exit(0); }",
    "const unknown = a.filter((x) => x.startsWith('-'));",
    "if (unknown.length) { console.error('不认识的参数：' + unknown.join(' ')); process.exit(2); }",
    "process.stdout.write('clean-pkg ok\\n');",
  ].join('\n');
  const dir = mkPkg('clean-pkg', { pkg: { bin: { 'clean-pkg': 'src/a.mjs' } }, srcFiles: { 'src/a.mjs': CLEAN_BIN } });
  const { code, out } = run(dir);
  assert.equal(code, 0, `干净包应 exit 0，实际 ${code}：\n${out}`);
  assert.match(out, /全部通过/);
  ok('干净包放行（exit 0）');
}

// ── 2. 四类私料必须拦 ───────────────────────────────────────────
{
  const user = os.userInfo().username;
  const dir = mkPkg('dirty-pkg', {
    srcFiles: {
      'src/a.mjs': [
        'export const a = 1;',
        `// /home/user\\secret.txt`,
        '// group:<group-id>',
        '// sk-abcdefghijklmnop1234',
        '// 192.168.1.5',
        '',
      ].join('\n'),
    },
  });
  const { code, out } = run(dir);
  assert.equal(code, 1, `带私料应 exit 1，实际 ${code}：\n${out}`);
  assert.match(out, /本机用户名/);
  assert.match(out, /带上下文的 QQ\/群号/);
  assert.match(out, /密钥前缀/);
  assert.match(out, /内网地址/);
  ok('本机用户名 / 群号 / 密钥前缀 / 私网内网地址四类内容私料全拦');
}

// ── 2b. 回环示例不是私料，干净包应放行 ──────────────────────────
{
  const dir = mkPkg('loopback-pkg', {
    srcFiles: {
      'src/a.mjs': [
        'export const a = 1;',
        '// 本地调试示例：localhost:3000 与 127.0.0.1（回环地址，不是私料）',
        '',
      ].join('\n'),
    },
  });
  const { code, out } = run(dir);
  assert.equal(code, 0, `回环地址不应误拦，实际 ${code}：\n${out}`);
  assert.match(out, /全部通过/);
  ok('回环 127.0.0.1/localhost 示例放行，不误拦');
}

// ── 3. 入口指向没被打进包的文件必须拦 ───────────────────────────
{
  const dir = mkPkg('broken-entry', { pkg: { bin: { 'broken-entry': 'src/nope.mjs' } } });
  const { code, out } = run(dir);
  assert.equal(code, 1, `入口缺文件应 exit 1，实际 ${code}：\n${out}`);
  assert.match(out, /入口指向的文件没被打进包/);
  ok('入口文件不在包里 → 拦（这是"装上 require 不到"的发布事故）');
}

// ── 4. 没有 files 白名单必须拦 ─────────────────────────────────
{
  const dir = mkPkg('no-files', { files: null });
  const { code, out } = run(dir);
  assert.equal(code, 1, `没有 files 应 exit 1，实际 ${code}：\n${out}`);
  assert.match(out, /没有 files 白名单/);
  ok('没有 files 白名单 → 拦');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\npublish-guard：${n} 项全过`);
