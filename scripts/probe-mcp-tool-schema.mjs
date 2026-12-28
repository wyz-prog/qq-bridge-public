/**
 * MCP 工具 schema 闸门探针
 *
 * 干什么：把 snowluma MCP 真正以 stdio 起起来，走标准 tools/list，递归扫描每个工具的
 * inputSchema，找「严格上游（灵犀 / Gemini 系 / 部分 OpenAI 兼容网关）会直接 400」的形态：
 *   ① anyOf / oneOf
 *   ② 联合 type（type 是数组，如 ["string","number"]）
 *   ③ 非字符串 enum（如 enum: [6, 10]）
 * 有则逐条打印并 exit 1；全干净 exit 0。可直接挂 pre-commit / CI。
 *
 * 用法（在 D:/qq-bridge 下跑）：
 *   node scripts/probe-mcp-tool-schema.mjs                  # 默认懒加载模式（41 工具）
 *   node scripts/probe-mcp-tool-schema.mjs --all            # 关掉懒加载，全量 83 工具
 *   node scripts/probe-mcp-tool-schema.mjs --dump           # 顺带把 tools/list 落盘到系统临时目录
 *   node scripts/probe-mcp-tool-schema.mjs --dump=/abs/x.json
 *   SCHEMA_OUT=/abs/x.json node scripts/...                 # 等价的旧写法
 *   node scripts/probe-mcp-tool-schema.mjs path/to/other.js # 指定别的 MCP 入口（默认 src/mcp/mcp-snowluma-safe.js）
 *
 * 坑：dump 默认路径用 os.tmpdir()，别写死 /tmp——Windows 上 /tmp 不存在，
 *     Node 会把它解析成 C:/tmp，而 Git Bash 的 /tmp 指向 %LOCALAPPDATA%\Temp，两边对不上，
 *     require('/tmp/x.json') 会 Cannot find module。要固定路径就传绝对 Windows 路径。
 */
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// 仓库根一律按脚本自身位置推，**不认 process.cwd()**：
// 回归审计（kb-regression-audit）用 `cwd: <资料库根>` 调这个脚本，
// 若把 cwd 当基准，`src/mcp/mcp-snowluma-safe.js` 就解析不到 → MCP 子进程秒退 → -32000。
// 症状极具误导性：单独在 D:/qq-bridge 下跑永远绿，只有审计里才红。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const all = argv.includes('--all');
const dumpArg = argv.find((a) => a === '--dump' || a.startsWith('--dump='));
const entryArg = argv.find((a) => !a.startsWith('--')) ?? 'src/mcp/mcp-snowluma-safe.js';
const entry = path.isAbsolute(entryArg) ? entryArg : path.join(REPO_ROOT, entryArg);

const dumpPath = dumpArg
  ? dumpArg.includes('=')
    ? dumpArg.slice(dumpArg.indexOf('=') + 1)
    : path.join(os.tmpdir(), 'snowluma-tools.json')
  : process.env.SCHEMA_OUT || null;

// ── 串行锁（2026-11-24）───────────────────────────────────────────────────
// 症状：回归审计并行跑用例时本探针偶发 `code: -32000`（stdio 握手前就挂），
// 单独跑却永远全绿（bad=0 / 41 或 83 工具）→ 审计里挂着一条「红」，看着像方案回归。
// 根因：两个探针实例同时起 snowluma MCP 子进程，抢同一个 QQ 连接/凭据文件，
// 握手阶段就失败。**这是环境互斥，不是 schema 问题**，所以解法是排队而不是改断言。
// 拿不到锁就等（最多 60s）；等超时照跑但打警告，避免把锁的 bug 变成新的假红。
const LOCK_FILE = path.join(os.tmpdir(), 'probe-mcp-tool-schema.lock');
const LOCK_WAIT_MS = 60_000;
function lockHeldByLivePid() {
  try {
    const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
    if (!Number.isFinite(pid) || pid <= 0) return false;
    if (pid === process.pid) return false;
    process.kill(pid, 0); // 只探活，不发信号
    return true;
  } catch { return false; } // 进程不存在或文件读不到 → 视为可抢
}
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function acquireLock() {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      if (!lockHeldByLivePid()) { try { fs.unlinkSync(LOCK_FILE); } catch {} continue; }
      if (Date.now() > deadline) return false;
      sleepSync(250);
    }
  }
}
const locked = acquireLock();
if (!locked) console.warn('[probe] 等锁超时 60s，仍要继续（结果可能受并行实例干扰）');
const releaseLock = () => { try { if (fs.readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_FILE); } catch {} };
process.on('exit', releaseLock);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { releaseLock(); process.exit(130); });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [entry],
  cwd: REPO_ROOT,
  // 懒加载模式下 QQ_MCP_LAZY_TOOLS 为空串即"按默认策略"；--all 时置 0 关掉懒加载
  env: { ...process.env, QQ_MCP_LAZY_TOOLS: all ? '0' : (process.env.QQ_MCP_LAZY_TOOLS ?? '') },
  stderr: 'ignore'
});

const client = new Client({ name: 'schema-verify', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

const { tools } = await client.listTools();
const payload = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));

const bad = [];
function walk(node, at, toolName) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, `${at}[${i}]`, toolName));
    return;
  }
  if (node.anyOf) bad.push({ tool: toolName, at, kind: 'anyOf' });
  if (node.oneOf) bad.push({ tool: toolName, at, kind: 'oneOf' });
  if (Array.isArray(node.type)) bad.push({ tool: toolName, at, kind: `type:${node.type.join('|')}` });
  if (Array.isArray(node.enum) && node.enum.some((v) => typeof v !== 'string')) {
    bad.push({ tool: toolName, at, kind: `enum:${JSON.stringify(node.enum)}` });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'enum' || k === 'default' || k === 'examples') continue;
    walk(v, `${at}.${k}`, toolName);
  }
}

for (const t of tools) walk(t.inputSchema, 'input', t.name);

const kb = Buffer.byteLength(JSON.stringify(payload)) / 1024;
console.log(`mode=${all ? 'all' : 'lazy'}  tools=${tools.length}  schemaBytes=${kb.toFixed(1)}KB  bad=${bad.length}`);
for (const b of bad.slice(0, 20)) console.log(`  ✗ ${b.tool} ${b.at} → ${b.kind}`);
if (bad.length > 20) console.log(`  … 另有 ${bad.length - 20} 处未打印`);

await client.close();

if (dumpPath) {
  fs.mkdirSync(path.dirname(dumpPath), { recursive: true });
  fs.writeFileSync(dumpPath, JSON.stringify(payload));
  console.log(`已写出 ${dumpPath}`);
}

if (bad.length) {
  console.error(`\n✗ ${bad.length} 处坏形态，严格上游会 400。修改 schema 源头（z.union → z.coerce.string 等）后复跑。`);
}
process.exit(bad.length ? 1 : 0);
