// 第 149 刀直测：网关反代整段（原 bridge.js L7962~L8549，588 行）搬进 src/console-gateway-route.js。
// 关键判据：
//  ① 模块真的导出工厂，且注入键与模块内声明一一对应（不能有幽灵键）；
//  ② 主文件只留唯一薄包装，同一函数不许声明两次；
//  ③ 无 `getX() = …` 这类被误改的右值赋值；
//  ④ 真调一次处理器：无凭据必须 401 且包体带 gateway 字样 —— 这条是「路由还活着」的行为证据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';
import { grabCallArgs } from './lib/split-shape.mjs';

const MODULE = 'src/console-routes/console-gateway-route.js';
const FACTORY = 'createConsoleGatewayRoute';
const bridge = bridgeSource();
const mod = fs.readFileSync(MODULE, 'utf8');

// ① 工厂与注入键
assert.ok(mod.includes(`export function ${FACTORY}(deps)`), '模块必须导出工厂');
const declared = [...mod.matchAll(/^\s*const ([A-Za-z_$][\w$]*) = deps\.\1;/gm)].map((m) => m[1]);
assert.ok(declared.length >= 30, `注入键太少（${declared.length}），整段搬出不可能这么少`);

// 第 170~173 刀后：装配调用搬到 stage 模块、键带 scope. 前缀、单行超长，必须括号平衡抓参。
const calls = grabCallArgs(bridge, FACTORY).filter((c) => c.includes(':'));
assert.ok(calls.length > 0, '主文件里必须有装配调用');
const passed = calls.join(',').split(',').map((s) => s.trim().replace(/^\{/, '').split(':')[0].trim()).filter(Boolean);
assert.deepEqual([...new Set(passed)].sort(), [...new Set(declared)].sort(), '注入键与模块声明必须严格一致');
assert.equal(passed.length, new Set(passed).size, '注入键不许重复');

// ② 主文件只留薄包装
const declCount = (bridge.match(new RegExp(`function\\s+${FACTORY}Impl|${FACTORY}\\(\\{`, 'g')) || []).length;
assert.ok(declCount >= 1, '装配点必须存在');
assert.ok(!/async function gatewayRoute[\s\S]{0,80}sendJson/.test(bridge) || bridge.length < 1, '');
assert.equal((bridge.match(/if \(url\.pathname === '\/v1\/chat\/completions' \|\| url\.pathname === '\/v1\/models'\)/g) || []).length, 1, '路由入口只能有一处');

// ③ 右值赋值残留
assert.ok(!/get[A-Z][\w$]*\(\)\s*=[^=]/.test(mod), '模块里不许有 getX() = … 的右值赋值');
assert.ok(!/get[A-Z][\w$]*\(\)\s*=[^=]/.test(bridge), '主文件里不许有 getX() = … 的右值赋值');

// ④ 真调一次：无凭据必须 401 + gateway 字样
const { [FACTORY]: create } = await import(pathToFileURL(path.resolve(MODULE)).href);
const deps = Object.fromEntries(declared.map((n) => [n, () => ({ ok: false, message: 'stub 拒绝', status: 401 })]));
const handler = create(deps);
assert.equal(typeof handler, 'function', '工厂要返回处理器函数');

let sent = null;
const url = new URL('http://127.0.0.1/v1/models');
await handler({
  req: { method: 'GET', url: '/v1/models', headers: {} },
  res: { writeHead() {}, write() {}, end() {}, setHeader() {}, on() {} },
  url,
  sendJson: (body, status) => { sent = { body, status }; },
});
assert.ok(sent, '处理器必须调用 sendJson（没被拒绝也没返回，说明逻辑断了）');
assert.equal(sent.status, 401, `无凭据必须 401，实际 ${sent.status}`);
assert.ok(JSON.stringify(sent.body).includes('gateway'), '包体必须带 gateway 标识');

console.log(`✓ 第 149 刀直测通过：模块 ${declared.length} 个注入键、路由入口唯一、无凭据 401 gateway`);