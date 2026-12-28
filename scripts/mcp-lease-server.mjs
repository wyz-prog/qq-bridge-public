#!/usr/bin/env node
/**
 * mcp-lease-server.mjs — 把 task-lease 包成 MCP server（2026-12-12，N16）
 *
 * 为什么需要：
 *   豆包不接 hook，但它支持通过 MCP 接外部系统（官方插件文档写明 "通过 CLI 或 MCP 连接"）。
 *   社区同类做法（ai-team-sync / asynkor / antigravity-mcp-server）都是同一个套路：
 *   把"文件占用"做成一个 MCP server，谁改文件谁先调 acquire，抢不到就停。
 *   这比自己写协议对接省事，而且豆包侧只需要"加一个 MCP 插件"，不用改它。
 *
 * 设计原则：
 *   · **不重写互斥逻辑**。acquire 直接调 `task-lease.mjs guard`，release 调 `release`。
 *     一套逻辑两处入口必然漂移，这里只做协议翻译。
 *   · stdout 只走 JSON-RPC（一行一条），任何日志走 stderr——MCP 客户端会把 stdout 当协议流。
 *   · 冲突不是崩溃，是 `isError: true` 的正常返回：模型看到原因就能自己改道或问我。
 *
 * 工具：
 *   lease_acquire  files[] 必填，desc 选填，ttlMin 选填
 *   lease_release  files[] 必填
 *   lease_status   无参
 *
 * 用法（豆包/Claude Desktop 的 MCP 配置里）：
 *   command: node
 *   args: ["D:/qq-bridge/scripts/mcp-lease-server.mjs"]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEASE = path.join(ROOT, 'scripts', 'task-lease.mjs');
const WS = process.env.COORD_WS || 'doubao-mcp';
const PROTOCOL = '2024-11-05';

const say = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const logErr = (s) => { try { process.stderr.write(`[mcp-lease] ${s}\n`); } catch { /* 忽略 */ } };

function runLease(args) {
  // 用同一个 COORD_WS，保证与主助手/子会话在同一张台账里排队
  const r = spawnSync(process.execPath, [LEASE, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, COORD_WS: WS } });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

const TOOLS = [
  {
    name: 'lease_acquire',
    description: '改文件前先占租约。抢占失败说明别的 agent 正在改同一批文件——停下来换文件或问人，不要硬写。',
    inputSchema: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: '要改的文件绝对路径' },
        desc: { type: 'string', description: '这轮要做什么（写清楚，方便别人看台账）' },
        ttlMin: { type: 'number', description: '租约分钟数，默认 30' },
      },
      required: ['files'],
    },
  },
  {
    name: 'lease_release',
    description: '改完立刻释放租约。不释放会让别人多等一轮 TTL。',
    inputSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string' } } }, required: ['files'] },
  },
  {
    name: 'lease_status',
    description: '看当前台账里有谁占着什么。动手前不确定就先看一眼。',
    inputSchema: { type: 'object', properties: {} },
  },
];

function callTool(name, a = {}) {
  const files = Array.isArray(a.files) ? a.files.filter((f) => typeof f === 'string' && f.trim()) : [];
  if (name === 'lease_acquire') {
    if (!files.length) return { isError: true, content: [{ type: 'text', text: 'files 必填（要改的文件绝对路径）' }] };
    const args = ['guard', ...files];
    if (a.desc) args.push('-d', String(a.desc));
    if (a.ttlMin) args.push('--ttl', String(Math.max(1, Number(a.ttlMin) || 30)));
    const r = runLease(args);
    if (r.status === 0) return { content: [{ type: 'text', text: `已占用（${WS}）：${files.join('、')}\n改完请调 lease_release。` }] };
    return { isError: true, content: [{ type: 'text', text: `没占到，别硬写。\n${r.out || r.err || `exit ${r.status}`}\n先看看 lease_status，换文件或问人。` }] };
  }
  if (name === 'lease_release') {
    if (!files.length) return { isError: true, content: [{ type: 'text', text: 'files 必填' }] };
    const r = runLease(['release', ...files]);
    return { isError: r.status !== 0, content: [{ type: 'text', text: r.out || r.err || `exit ${r.status}` }] };
  }
  if (name === 'lease_status') {
    let text = '';
    try {
      const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json'), 'utf8'));
      const ls = j.leases || [];
      text = ls.length
        ? ls.map((l) => `- ${l.session || l.ws || '?'}：${(l.files || []).join('、')}（TTL ${Math.round(((l.ttl || 300000) / 60000))} 分钟）`).join('\n')
        : '台账为空：现在没人占文件。';
    } catch { text = '读不到台账（可能还没人用过租约）'; }
    return { content: [{ type: 'text', text }] };
  }
  return { isError: true, content: [{ type: 'text', text: `未知工具 ${name}` }] };
}

function handle(msg) {
  const { id, method, params } = msg;
  const ok = (result) => say({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => say({ jsonrpc: '2.0', id, error: { code, message } });

  if (method === 'initialize') {
    // 握手时记下客户端指纹，并用 COORD_CLIENT 传给 task-lease —— 事件里带 client= 才能区分
    // "豆包真调用"与"自测脚本"。ws 名谁都能自称，clientInfo 是客户端自己报的，改不了别人。
    const ci = (params && params.clientInfo) || {};
    const name = String(ci.name || 'unknown').slice(0, 28);
    const ver = String(ci.version || '').slice(0, 16);
    if (!process.env.COORD_CLIENT) process.env.COORD_CLIENT = ver ? `${name}/${ver}` : name;
    logErr(`握手 client=${process.env.COORD_CLIENT} ws=${WS}`);
    return ok({ protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'qq-bridge-lease', version: '1.0.0' } });
  }
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    const name = params && params.name;
    try { return ok(callTool(name, (params && params.arguments) || {})); }
    catch (e) { return ok({ isError: true, content: [{ type: 'text', text: `工具执行异常：${e.message}` }] }); }
  }
  if (method === 'ping') return ok({});
  if (method === 'notifications/initialized' || (typeof method === 'string' && method.startsWith('notifications/'))) return undefined; // 通知不回应
  return fail(-32601, `不支持的方法：${method}`);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl = buf.indexOf('\n');
  while (nl >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      let msg = null;
      try { msg = JSON.parse(line); } catch { logErr('非 JSON 输入，忽略'); }
      if (msg) { try { handle(msg); } catch (e) { logErr(`处理失败：${e.message}`); } }
    }
    nl = buf.indexOf('\n');
  }
});
process.stdin.on('end', () => process.exit(0));
logErr(`启动（ws=${WS}）`);
