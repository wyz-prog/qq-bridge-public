#!/usr/bin/env node
// lazy-mcp-hub.mjs v2 —— 按需调用的 MCP 门面（多后端合一，但各管各的）
//
// 由来：每个 MCP 服务器都是常驻进程、各 45~110MB。实测若干服务器多天 0 次调用，内存却一直占着；
// 完全停用又会丢能力。折中：这些服务器不再各自常驻，统一挂到本门面后面，
// 门面只暴露 4 个元工具，真调某个工具时才把对应后端拉起来，闲置按后端各自回收。
//
// v2 相对 v1 的改进（对齐社区成熟做法，2026-12-14）：
//   · 参考 GitLab 官方 lazy-mcp（4 元工具 list_servers/list_commands/describe/invoke）：
//     补上 hub_describe —— 先拿单个工具的完整入参 schema 再调，模型不用瞎猜参数。
//   · 参考 mcp-tool-search（search_tools/get_tool_schema/call_tool）：hub_tools 支持关键词过滤，
//     并按后端分组；连接有超时、并发有上限、闲置按后端配置。
//   · 参考 multi-mcp（lazy / always_on 双态、per-server idle）：idleMinutes 可写全局也可写单后端，
//     alwaysOn 的后端永不回收。
//   · 参考 MCP 官方 client best practices：用 initialize.instructions 预先广告后端目录
//     （模型开屏就知道有什么，省一轮 hub_tools）；tools 数组固定为 4 个，不中途增删，
//     避免破坏 prompt 前缀缓存。
//   · 自己加的：连续失败熔断（同一后端连挂 3 次，60 秒内不再尝试拉起，免得每请求都卡超时）。
//
// 工具：hub_tools / hub_describe / hub_call / hub_status
// 配置：/srv/qq-bridge\config\lazy-hub.json（可用 LAZY_HUB_CONFIG 覆盖）
// 日志：stderr 与 logs\lazy-hub.log（stdout 只走 JSON-RPC，绝不打日志）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CFG_PATH = process.env.LAZY_HUB_CONFIG || path.join(ROOT, 'config', 'lazy-hub.json');
const HUB_LOG = path.join(ROOT, 'logs', 'lazy-hub.log');

function log(msg) {
  const line = `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${msg}\n`;
  try { fs.appendFileSync(HUB_LOG, line, 'utf8'); } catch {}
}

function loadCfg() {
  const j = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  const idleMinutes = Number(j.idleMinutes) > 0 ? Number(j.idleMinutes) : 10;
  const connectTimeoutMs = Number(j.connectTimeoutMs) > 0 ? Number(j.connectTimeoutMs) : 20000;
  const maxConcurrent = Number(j.maxConcurrent) > 0 ? Number(j.maxConcurrent) : 3;
  return { idleMinutes, connectTimeoutMs, maxConcurrent, backends: j.backends || {} };
}

let cfg = loadCfg();
let cfgMtime = 0;
try { cfgMtime = fs.statSync(CFG_PATH).mtimeMs; } catch {}

function idleMsOf(bname) {
  const b = cfg.backends[bname] || {};
  const m = Number(b.idleMinutes) > 0 ? Number(b.idleMinutes) : cfg.idleMinutes;
  return m * 60_000;
}

// 工具名 → 后端名（清单可热重载，见下方 watchCfg）
let route = new Map();
function rebuildRoute() {
  route = new Map();
  for (const [bname, b] of Object.entries(cfg.backends)) {
    for (const t of Object.keys(b.tools || {})) route.set(t, bname);
  }
}
rebuildRoute();

// 社区同类（lazy-mcp）靠 SIGHUP 热重载配置；Windows 没有 SIGHUP，改用清单 mtime 轮询（15s）。
// 好处：以后新增/删除后端只改 lazy-hub.json，不用重启门面、更不用重启 DSH。
// 注意：initialize.instructions 里的目录只在连接建立时发一次，新加的后端要靠 hub_tools 才能看到。
function watchCfg() {
  try {
    const m = fs.statSync(CFG_PATH).mtimeMs;
    if (m === cfgMtime) return;
    cfgMtime = m;
    cfg = loadCfg();
    rebuildRoute();
    log(`清单已热重载：后端 ${Object.keys(cfg.backends).length} 个，工具 ${route.size} 条`);
  } catch (e) {
    log(`清单热重载失败（继续用旧清单）：${e.message}`);
  }
}
setInterval(watchCfg, 15_000).unref?.();

// 给模型开屏看的目录（initialize.instructions）
const INSTRUCTIONS = [
  '这是一个按需调用的 MCP 门面：后端服务器平时不启动，调用时才拉起，闲置自动回收。',
  '可用后端与工具：' +
    Object.entries(cfg.backends)
      .map(([n, b]) => `${n}(${b.note || ''})=${Object.keys(b.tools || {}).join(',')}`)
      .join(' | '),
  '用法：不确定参数先 hub_describe({name}) 拿 schema；直接调用用 hub_call({name,arguments})；只看清单用 hub_tools。',
].join('\n');

// 后端实例池：bname -> { client, transport, lastUsed, tools:[], schema:Map, starting, fails, blockedUntil }
const pool = new Map();

function stateOf(bname) {
  let s = pool.get(bname);
  if (!s) {
    s = { client: null, transport: null, lastUsed: 0, tools: [], schema: new Map(), starting: null, fails: 0, blockedUntil: 0, lastError: null };
    pool.set(bname, s);
  }
  return s;
}

function runningCount() {
  let n = 0;
  for (const s of pool.values()) if (s.client) n++;
  return n;
}

// 并发上限：超了就先把最久没用的回收掉（LRU）
async function makeRoom(keep) {
  if (runningCount() < cfg.maxConcurrent) return;
  const cands = [...pool.entries()].filter(([n, s]) => s.client && n !== keep);
  cands.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [n] of cands) {
    if (runningCount() < cfg.maxConcurrent) break;
    await dropBackend(n, `并发上限 ${cfg.maxConcurrent}，淘汰最久未用`);
  }
}

async function ensureBackend(bname) {
  const b = cfg.backends[bname];
  if (!b) throw new Error(`未知后端：${bname}`);
  const s = stateOf(bname);
  if (s.client) { s.lastUsed = Date.now(); return s; }
  if (s.starting) return s.starting;
  if (Date.now() < s.blockedUntil) {
    throw new Error(`后端 ${bname} 连续失败 ${s.fails} 次，熔断中，${Math.ceil((s.blockedUntil - Date.now()) / 1000)} 秒后再试（上次错误：${s.lastError || '未知'}）`);
  }

  await makeRoom(bname);

  s.starting = (async () => {
    const transport = new StdioClientTransport({
      command: b.command,
      args: b.args || [],
      cwd: b.cwd || ROOT,
      env: { ...process.env, ...(b.env || {}) },
      stderr: 'ignore',
    });
    const client = new Client({ name: 'lazy-mcp-hub', version: '2.0.0' }, { capabilities: {} });
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`拉起超时（${cfg.connectTimeoutMs}ms 未完成 initialize）`)), cfg.connectTimeoutMs);
    });
    try {
      await Promise.race([client.connect(transport), timeout]);
      const tl = await client.listTools();
      s.client = client;
      s.transport = transport;
      s.tools = (tl.tools || []).map((t) => t.name);
      s.schema.clear();
      for (const t of tl.tools || []) s.schema.set(t.name, t);
      s.lastUsed = Date.now();
      s.fails = 0;
      s.lastError = null;
      log(`后端 ${bname} 已拉起（${s.tools.length} 个工具）`);
      return s;
    } catch (e) {
      clearTimeout(timer);
      try { await transport.close(); } catch {}
      s.fails += 1;
      s.lastError = e.message;
      if (s.fails >= 3) s.blockedUntil = Date.now() + 60_000;
      log(`后端 ${bname} 拉起失败（第 ${s.fails} 次）：${e.message}`);
      throw e;
    } finally {
      clearTimeout(timer);
      s.starting = null;
    }
  })();

  return s.starting;
}

async function dropBackend(bname, why) {
  const s = pool.get(bname);
  if (!s) return;
  try { if (s.client) await s.client.close(); } catch {}
  try { if (s.transport) await s.transport.close(); } catch {}
  s.client = null;
  s.transport = null;
  s.tools = [];
  s.schema.clear();
  log(`后端 ${bname} 已回收（${why}）`);
}

function idleRecycle() {
  const now = Date.now();
  for (const [bname, s] of [...pool]) {
    if (!s.client) continue;
    const b = cfg.backends[bname] || {};
    if (b.alwaysOn) continue;
    const limit = idleMsOf(bname);
    if (now - s.lastUsed > limit) dropBackend(bname, `闲置超过 ${Math.round(limit / 60000)} 分钟`);
  }
}
setInterval(idleRecycle, 30_000).unref?.();

const server = new McpServer({ name: 'lazy-hub', version: '2.0.0' }, { instructions: INSTRUCTIONS });

const ok = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
const err = (msg) => ({ content: [{ type: 'text', text: `错误：${msg}` }], isError: true });

function blurbs(bname) {
  const b = cfg.backends[bname] || {};
  return Object.entries(b.tools || {}).map(([k, v]) => ({ name: k, desc: v }));
}

// 中文口语查询做字符覆盖率匹配：搜「截图」时 desc 里是「截当前整块…图」，整词包含会漏。
// 规则：全文包含 = 100 分；否则按 query 去重字符的覆盖率打分，≥0.6 视为命中。
function matchScore(query, item, backend) {
  const q = query.toLowerCase();
  const hay = `${backend} ${item.name} ${item.desc}`.toLowerCase();
  if (hay.includes(q)) return 100;
  const chars = [...new Set(q.replace(/\s/g, ''))];
  if (!chars.length) return 0;
  const hit = chars.filter((ch) => hay.includes(ch)).length;
  const ratio = hit / chars.length;
  return ratio >= 0.6 ? Math.round(ratio * 60) : 0;
}

server.registerTool(
  'hub_tools',
  {
    title: '列出/搜索按需后端工具',
    description: '列出本门面后挂的后端与工具（不启动任何后端）。可传 backend 只看一个，或传 query 按关键词搜（工具名/说明都匹配）。',
    inputSchema: { backend: z.string().optional(), query: z.string().optional() },
  },
  async ({ backend, query }) => {
    const names = backend ? [backend] : Object.keys(cfg.backends);
    const q = (query || '').trim().toLowerCase();
    const out = {};
    for (const n of names) {
      const b = cfg.backends[n];
      if (!b) { out[n] = { error: '未知后端' }; continue; }
      let items = blurbs(n);
      if (q) {
        items = items
          .map((x) => ({ ...x, score: matchScore(q, x, n) }))
          .filter((x) => x.score > 0)
          .sort((a, b2) => b2.score - a.score);
      }
      if (q && items.length === 0) continue;
      out[n] = {
        note: b.note || '',
        running: Boolean(pool.get(n) && pool.get(n).client),
        idleMinutes: idleMsOf(n) / 60000,
        tools: items.map((x) => `${x.name} — ${x.desc}`),
      };
    }
    return ok(Object.keys(out).length ? out : { matches: 0, hint: '换个关键词；或不传 query 看全部' });
  },
);

server.registerTool(
  'hub_describe',
  {
    title: '拿单个工具的完整入参 schema',
    description: '按工具名返回它的完整定义（参数名、类型、必填、说明）。调用前不确定参数就先问它——这一步会拉起对应后端（约 1-2 秒），结果会缓存。',
    inputSchema: { name: z.string() },
  },
  async ({ name }) => {
    const bname = route.get(name);
    if (!bname) return err(`没有工具 ${name}。用 hub_tools 搜一下。`);
    try {
      const s = await ensureBackend(bname);
      const t = s.schema.get(name);
      if (!t) return err(`后端 ${bname} 里没有 ${name}（现有：${s.tools.join(', ')}）`);
      s.lastUsed = Date.now();
      return ok({ server: bname, ...t });
    } catch (e) {
      return err(e.message);
    }
  },
);

server.registerTool(
  'hub_call',
  {
    title: '按需调用后端工具',
    description:
      '按工具名直接调用后端的工具。第一次调用会自动拉起对应后端（约 0.5-2 秒），之后复用；闲置按后端配置回收。' +
      '不确定参数先 hub_describe({name})。参数放 arguments，形状与该工具原本一致。',
    inputSchema: { name: z.string(), arguments: z.record(z.any()).optional() },
  },
  async ({ name, arguments: args }) => {
    const bname = route.get(name);
    if (!bname) {
      const near = [...route.keys()].filter((k) => k.includes(name) || name.includes(k)).slice(0, 8);
      return err(`没有工具 ${name}。已知工具：${[...route.keys()].join(', ')}${near.length ? `；相近：${near.join(', ')}` : ''}`);
    }
    try {
      const s = await ensureBackend(bname);
      s.lastUsed = Date.now();
      const r = await s.client.callTool({ name, arguments: args || {} });
      s.lastUsed = Date.now();
      return { content: r.content || [], isError: Boolean(r.isError) };
    } catch (e1) {
      log(`调用 ${name} 失败：${e1.message}，回收后端后重试一次`);
      await dropBackend(bname, '调用失败');
      try {
        const s2 = await ensureBackend(bname);
        const r2 = await s2.client.callTool({ name, arguments: args || {} });
        s2.lastUsed = Date.now();
        return { content: r2.content || [], isError: Boolean(r2.isError) };
      } catch (e2) {
        return err(`${name} 调用失败：${e2.message}`);
      }
    }
  },
);

server.registerTool(
  'hub_status',
  {
    title: '门面运行状态',
    description: '看哪些后端已被拉起、各自闲置多久/多久后回收、失败次数与熔断状态，以及并发上限。',
    inputSchema: {},
  },
  async () => {
    const running = {};
    const now = Date.now();
    for (const [n, s] of pool) {
      if (!s.client && !s.fails) continue;
      running[n] = {
        running: Boolean(s.client),
        tools: s.client ? s.tools : [],
        idleSeconds: s.client ? Math.round((now - s.lastUsed) / 1000) : null,
        recycleAfterSec: s.client ? Math.round(idleMsOf(n) / 1000) : null,
        fails: s.fails,
        blocked: s.blockedUntil > now ? `${Math.ceil((s.blockedUntil - now) / 1000)}s` : 'no',
        lastError: s.lastError,
      };
    }
    return ok({
      config: CFG_PATH,
      idleMinutesDefault: cfg.idleMinutes,
      connectTimeoutMs: cfg.connectTimeoutMs,
      maxConcurrent: cfg.maxConcurrent,
      backendsTotal: Object.keys(cfg.backends).length,
      toolsTotal: route.size,
      running,
      note: Object.keys(running).length === 0 ? '当前 0 个后端进程（全按需）' : '',
    });
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
log(`lazy-hub v2 启动，后端 ${Object.keys(cfg.backends).length} 个，工具 ${route.size} 条，并发上限 ${cfg.maxConcurrent}，默认闲置回收 ${cfg.idleMinutes} 分钟`);
