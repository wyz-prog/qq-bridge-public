#!/usr/bin/env node
// 网关用途 key 的行为断言（2026-12-12）
//
// 这几条不是"跑通就好"，是钉住三条**不可逆**的规则：
//   1. 文件不存在 → 首次生成三把 key 并落盘；
//   2. 文件存在且合法 → 原样返回，一个字节都不改（改了就 rotate，调用方全 401）；
//   3. 文件存在但坏 → 返回空 keys，**且绝不重写文件**（这条最值钱：允许它重建等于允许一次全量 401）。
//
// 全部用临时目录，不碰真实 state/gateway-keys.json。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureGatewayKeys } from '../src/gateway/gateway-keys.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwkeys-'));
const stateDir = path.join(dir, 'state');
const keysFile = path.join(stateDir, 'gateway-keys.json');
const logs = [];
const log = (m) => logs.push(m);

console.log('【gateway-keys】');

// 1. 首次生成
const a = ensureGatewayKeys({ keysFile, stateDir, log });
const names = Object.values(a.keys).map((k) => k.name).sort();
ok('首次生成三把：group/private/scripts', JSON.stringify(names) === '["group","private","scripts"]', JSON.stringify(names));
ok('首次生成落盘了', fs.existsSync(keysFile));
ok('落盘的 version=1', JSON.parse(fs.readFileSync(keysFile, 'utf8')).version === 1);
ok('scripts 那把的 aliases 兼容 private', Object.values(a.keys).some((k) => k.name === 'scripts' && k.aliases.includes('private')));
ok('key 是 48 位十六进制（24 字节）', Object.keys(a.keys).every((k) => /^[0-9a-f]{48}$/.test(k)));

// 2. 合法文件原样返回，不重写（用 mtime + 内容双证）
const before = fs.readFileSync(keysFile, 'utf8');
const mtimeBefore = fs.statSync(keysFile).mtimeMs;
const b = ensureGatewayKeys({ keysFile, stateDir, log });
ok('第二次读到的 key 与第一次一致', JSON.stringify(b) === JSON.stringify(a));
ok('没有重写文件', fs.readFileSync(keysFile, 'utf8') === before && fs.statSync(keysFile).mtimeMs === mtimeBefore);

// 2b. BOM 也能读（Windows 记事本手改过的文件）
fs.writeFileSync(keysFile, `\uFEFF${before}`, 'utf8');
const c = ensureGatewayKeys({ keysFile, stateDir, log });
ok('带 BOM 也能解析', JSON.stringify(c) === JSON.stringify(a));

// 3. 坏文件：返回空 keys，且绝不重写
const corrupt = '{ this is not json';
fs.writeFileSync(keysFile, corrupt, 'utf8');
logs.length = 0;
const d = ensureGatewayKeys({ keysFile, stateDir, log });
ok('坏文件返回空 keys', d.keys && Object.keys(d.keys).length === 0);
ok('坏文件没被重写（内容不变）', fs.readFileSync(keysFile, 'utf8') === corrupt);
ok('坏文件留下了"拒绝自动重建"的日志', logs.some((m) => /拒绝自动重建/.test(m)), JSON.stringify(logs));

// 3b. 结构合法但没有 keys 字段：同样不重建
fs.writeFileSync(keysFile, JSON.stringify({ version: 1 }), 'utf8');
const e = ensureGatewayKeys({ keysFile, stateDir, log });
ok('缺 keys 字段也不重建', fs.readFileSync(keysFile, 'utf8') === JSON.stringify({ version: 1 }));
ok('缺 keys 字段返回空 keys', Object.keys(e.keys || {}).length === 0);

// 4. 落盘失败不抛（state 目录是个文件，mkdir 必失败）
const blocked = path.join(dir, 'blocked');
fs.writeFileSync(blocked, 'x', 'utf8');
logs.length = 0;
const f = ensureGatewayKeys({ keysFile: path.join(blocked, 'gateway-keys.json'), stateDir: path.join(blocked, 'state'), log });
ok('落盘失败不抛异常', !!f && Object.keys(f.keys).length === 3);
ok('落盘失败留下日志', logs.some((m) => /落盘失败/.test(m)));

fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);