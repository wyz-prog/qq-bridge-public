// test-json-gate-nonrepo — 防止 json-gate 在「没有 git 仓」时假装通过。
//
// 为什么要有这条：2026-12-24 把 git-guards 装到干净目录实测，发现 json-gate
// 在非 git 目录会抛 execFileSync 原始错误——用户看到整屏 git 用法说明 + Node 堆栈，
// 而更要命的是**退出码不是 2**，分不清「JSON 坏了」和「根本没有 git」。
// 安全类工具最不能有的行为就是「检查了但没检查」。
//
// 三条用例，对应三种真实处境：
//   ① 不在 git 仓 → 必须 exit 2 且说人话（不许吐 git 用法、不许 exit 0）
//   ② 在 git 仓但暂存里没有 JSON → exit 0（正常的「跳过」，不能误报）
//   ③ --root 全仓模式 → 必须真抓到坏 JSON，exit 1

import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GATE = path.join(import.meta.dirname, 'json-gate.mjs');

// GIT_CEILING_DIRECTORIES：os.tmpdir() 万一落在某个仓里（比如把临时目录设进工作区），
// git 会一路往上找到父仓的 .git，于是「非 git 目录」用例 ① 悄悄变成「在仓里」，假绿。
// 用例 ② 里的 git init 也会因此在父仓边上建出嵌套仓。统一用天花板把向上查找钉死在临时目录。
const run = (args, cwd) => spawnSync(process.execPath, [GATE, ...args], {
  cwd, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(cwd) },
});

const mkTemp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('非 git 目录：exit 2 且说人话，不吐 git 用法', () => {
  const dir = mkTemp('jg-nonrepo-');
  try {
    fs.writeFileSync(path.join(dir, 'a.json'), '{"ok":1}\n');
    const r = run([], dir);
    assert.strictEqual(r.status, 2, `应当 exit 2（没法检查），实际 ${r.status}`);
    assert.match(r.stderr, /不在 git 仓库里/, '应当明确说「不在 git 仓库里」');
    // 这两条是防回归的核心：不许把 git 自己的用法说明整屏刷给用户
    assert.doesNotMatch(r.stderr, /usage: git diff/, '不许吐 git 的 usage');
    assert.doesNotMatch(r.stderr, /at execFileSync/, '不许吐 Node 堆栈');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('git 不在 PATH：报真因，不许冒充「不在 git 仓库里」', () => {
  // 审查发现：rev-parse 预检曾把「git 调不起来」也归成「不在仓」，
  // 用户会去 cd 或改 --root，而真正该修的是 git/PATH。用空 PATH 最稳地复现 ENOENT。
  const dir = mkTemp('jg-nogit-');
  const emptyPath = mkTemp('jg-empty-path-');
  try {
    fs.writeFileSync(path.join(dir, 'a.json'), '{"ok":1}\n');
    const r = spawnSync(process.execPath, [GATE], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, PATH: emptyPath, GIT_CEILING_DIRECTORIES: path.dirname(dir) },
    });
    assert.strictEqual(r.status, 2, `应当 exit 2，实际 ${r.status}`);
    assert.match(r.stderr, /无法判断/, 'git 不可用要说「无法判断」，不能冒充「不在仓」');
    assert.doesNotMatch(r.stderr, /当前目录不在 git 仓库里/, 'git 坏了不许说成「目录不在仓」');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(emptyPath, { recursive: true, force: true });
  }
});

test('git 仓但暂存无 JSON：exit 0（这是跳过，不是失败）', () => {
  const dir = mkTemp('jg-empty-');
  try {
    const g = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    g(['init', '-q']);
    g(['config', 'user.email', 't@example.com']);
    g(['config', 'user.name', 't']);
    fs.writeFileSync(path.join(dir, 'readme.md'), 'x\n');
    g(['add', 'readme.md']);
    const r = run([], dir);
    assert.strictEqual(r.status, 0, `暂存里没 JSON 应当 exit 0，实际 ${r.status}`);
    assert.match(r.stdout + r.stderr, /没有 JSON 文件/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--root 全仓模式：抓到坏 JSON 就 exit 1', () => {
  const dir = mkTemp('jg-root-');
  try {
    fs.writeFileSync(path.join(dir, 'good.json'), '{"a":1}\n');
    fs.writeFileSync(path.join(dir, 'bad.json'), '{"b":}\n');
    const r = run([`--root=${dir}`], dir);
    assert.strictEqual(r.status, 1, `坏 JSON 应当 exit 1，实际 ${r.status}`);
    assert.match(r.stdout + r.stderr, /bad\.json/, '必须点名是哪个文件坏了');
    assert.doesNotMatch(r.stdout + r.stderr, /good\.json/, '好的文件不该被点名');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JSON 内容为 null：拦成可读坏 JSON，不在 null 上取属性崩 TypeError', () => {
  const dir = mkTemp('jg-null-');
  try {
    fs.writeFileSync(path.join(dir, 'null.json'), 'null\n');
    const r = run([`--root=${dir}`], dir);
    assert.strictEqual(r.status, 1, `null JSON 应当 exit 1，实际 ${r.status}`);
    assert.match(r.stdout + r.stderr, /null\.json/, '必须点名 null.json');
    assert.doesNotMatch(r.stdout + r.stderr, /TypeError|Cannot read properties of null/, '不许在 null 上取属性抛堆栈');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('未知参数：exit 2 并点名，不能静默退回「只查暂存」', () => {
  // 2026-12-26 加：发布 json-parse-gate@0.1.5 时 publish-guard 抓到它。
  // 原来 --roots=./ 这种敲错字母的写法被静默忽略，脚本照默认逻辑只查暂存，
  // 用户以为全仓扫过了——检查了但没检查，是这类工具最不能有的行为。
  const dir = mkTemp('jg-unknown-');
  try {
    fs.writeFileSync(path.join(dir, 'bad.json'), '{"b":}\n');
    const r = run(['--roots=.'], dir);
    assert.strictEqual(r.status, 2, `未知参数应当 exit 2，实际 ${r.status}`);
    assert.match(r.stderr, /不认识的参数/, '要说清是参数不认识');
    assert.match(r.stderr, /--roots=\./, '要点名是哪个参数');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('manifest 为数组：按「必须是对象」拦，不在数组上读 version/files 误判', () => {
  const dir = mkTemp('jg-arr-');
  try {
    fs.mkdirSync(path.join(dir, 'plugins', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugins', 'demo', 'manifest.json'), '[]\n');
    const r = run([`--root=${dir}`], dir);
    assert.strictEqual(r.status, 1, `数组 manifest 应当 exit 1，实际 ${r.status}`);
    assert.match(r.stdout + r.stderr, /manifest\.json/, '必须点名 manifest.json');
    assert.match(r.stdout + r.stderr, /对象/, '要说清 manifest 必须是对象');
    assert.doesNotMatch(r.stdout + r.stderr, /TypeError|Cannot read properties/, '不许抛取值堆栈');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
