// 第 153 刀：startConsoleServer 里「二代仿真模式（reserved2）内部 Agent API」整段（244 行）
// 搬进 src/console-routes-social-v2-agent.js。协议：命中已处理 return true，未命中落到底 return false。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = process.cwd();
const main = bridgeSource();
const mod = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-social-v2-agent.js'), 'utf8');
const mLines = main.split('\n');
const modLines = mod.split('\n');

console.log('\n── 形状 ──');
assert.ok(mod.includes('export function createConsoleRoutesSocialV2Agent(deps)'), '模块工厂缺失');
assert.ok(mod.includes('return async function consoleRoutesSocialV2Agent({'), '执行函数缺失');
assert.ok(modLines.length < 800, `模块 ${modLines.length} 行超 800`);
console.log(`✓ 模块 ${modLines.length} 行，工厂与执行函数齐全`);

console.log('\n── return 协议（这是本刀唯一能悄悄改行为的地方）──');
assert.ok(!/\breturn;\s*$/m.test(mod), '模块里还有裸 return;，会变成「未处理」继续往下走');
assert.ok(/^\s*return false;\s*$/m.test(mod), '模块末尾必须有 return false;');
// 2026-12-16：这行调用已随路由链整段搬进 src/console-route-table.js（第 159 刀），两处都要认。
const tablePath = path.join(ROOT, 'src', 'console-routes/console-route-table.js');
const callPool = [...mLines, ...(fs.existsSync(tablePath) ? fs.readFileSync(tablePath, 'utf8').split('\n') : [])];
const callIdx = callPool.findIndex((l) => l.includes('await ') && l.includes('createConsoleRoutesSocialV2AgentImpl('));
assert.ok(callIdx >= 0, '找不到调用行（主文件与路由表都没有）');
const callLine = callPool[callIdx];
assert.ok(/\{ req, url, readBody, sendJson \}/.test(callLine), '调用行必须每次传 req/url/readBody/sendJson');
assert.ok(/\)\) return( true)?;/.test(callLine), '调用行必须按返回值短路');
console.log('✓ 命中 true / 未命中 false，调用行按返回值短路');

console.log('\n── 每请求闭包不许做成工厂依赖（否则复用第一个请求的 res）──');
const depNames = [...mod.matchAll(/^ {2}const (\w+) = deps\.\1;$/gm)].map((m) => m[1]);
const srv = mLines.findIndex((l) => l.includes('http.createServer('));
// 请求处理器本体 = createServer 之后到 404 兜底那行为止；路由链已搬到模块，用这条尾巴兜住剩余范围。
const tailIdx = mLines.findIndex((l) => l.includes("error: 'not found'"));
const handlerEnd = tailIdx > srv ? tailIdx : mLines.length;
const bad = [];
for (const d of depNames) {
  const re = new RegExp(`^\\s*(?:const|let|var)\\s+${d}\\s*=`);
  for (let i = srv; i < handlerEnd; i += 1) {
    if (re.test(mLines[i])) { bad.push(d); break; }
  }
}
assert.deepStrictEqual(bad, [], `这些依赖是请求处理器里声明的，必须每次传参：${bad.join(', ')}`);
assert.ok(depNames.length >= 100, `deps 只有 ${depNames.length} 个，疑似抽取不全`);
console.log(`✓ ${depNames.length} 个工厂依赖里没有请求期闭包`);

console.log('\n── 装配器只建一次，且建在 startConsoleServer 顶部 ──');
const declIdx = mLines.findIndex((l) => l.includes('let createConsoleRoutesSocialV2AgentImpl = null;'));
// 拆分后 startConsoleServer 已搬进 bridge-stage-06c.js，形态可能是 export async；缩进不限，只要装配器紧跟其后。
const fnIdx = mLines.findIndex((l) => /^\s*(export\s+)?(async\s+)?function startConsoleServer\(\)\s*\{/.test(l));
assert.ok(fnIdx > 0 && declIdx === fnIdx + 1, '装配器必须紧跟 startConsoleServer 声明');
console.log('✓ 装配器位置正确');

console.log('\n✓ 第 153 刀直测通过：244 行 reserved2 Agent API 已搬出，请求期闭包走传参，return 协议完整');