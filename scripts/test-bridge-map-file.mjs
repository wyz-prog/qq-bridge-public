#!/usr/bin/env node
/**
 * bridge-map 的 --file / --fn 自测。
 * 结构地图原来只会看 bridge.js；扩到任意文件后必须证明三件事：
 *   1) 默认行为没变（还是 bridge.js 的 main）；
 *   2) --file 指向别的文件真的换了对象；
 *   3) 指错东西（没有该函数 / 文件没有顶层函数）要给明确结论，不能假装出数。
 */
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const run = (args) => spawnSync(process.execPath, ['scripts/bridge-map.mjs', ...args], { encoding: 'utf8' });

// 1) 默认：仍是 bridge.js + main
const def = run([]);
assert.equal(def.status, 0, `默认应 exit 0\n${def.stderr}`);
assert.match(def.stdout, /^src\/bridge\.js \d+ 行；main\(\)/, '默认应报 bridge.js 的 main()');
assert.match(def.stdout, /main 内第一层函数 \d+ 个/, '默认应统计 main 内第一层函数');

// 2) --file 换对象
// 2026-12-19 换样本：原样本 src/mcp-snowluma-safe.js 在 12-15 的拆分里搬成了「没有顶层函数声明」的形状，
// 走到「这个文件不是大函数套小函数的形状」那条分支，于是「无 main 时说明锚点来源」这句根本不会打印。
// 换成 affinity-lib.js（有顶层 function、没有 main），判据意图不变。
const other = run(['--file=src/affinity/affinity-lib.js']);
assert.equal(other.status, 0, `--file 应 exit 0\n${other.stderr}`);
assert.match(other.stdout, /src\/affinity\/affinity-lib\.js \d+ 行/, '--file 应换成目标文件名');
assert.doesNotMatch(other.stdout, /^src\/bridge\.js/m, '不该还提 bridge.js');
// 没有 main 时要在 stderr 说明锚点怎么选的（避免把默认值当事实）
assert.match(other.stderr, /没有 main\(\)，锚点取最大的顶层函数/, '无 main 时应说明锚点来源');

// 3) 文件里没有顶层函数：给结论，不假装
const flat = run(['--file=src/bridge-pure.js']);
assert.equal(flat.status, 0, '--file 指向扁平文件应 exit 0（只是没什么可拆）');
assert.match(flat.stdout, /没有顶层函数声明/, '应明说没有顶层函数声明');

// 4) --fn 指错：exit 2 并列出可选项
const bad = run(['--fn=__no_such_fn__']);
assert.equal(bad.status, 2, `--fn 不存在应 exit 2，实际 ${bad.status}`);
assert.match(bad.stderr, /没有顶层函数 __no_such_fn__/, '应点名找不到的函数');

console.log('bridge-map 自测通过：默认 / --file / 扁平文件 / --fn 指错');