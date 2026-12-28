#!/usr/bin/env node
/**
 * test-tool-ledger-gate.mjs —— 工具台账闸的用例
 *
 * 覆盖六条：常驻含退役名要红、常驻含台账查不到的名字要红、常驻超 90 条要红、
 * 快照过期只黄不红、全好要绿、没有快照要黄并提示先扫。
 * 全部在临时目录里造快照/规则，再用环境变量指过去跑子进程，不碰真实 state。
 * 跑法：node scripts/test-tool-ledger-gate.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tool-ledger-gate.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-gate-'));

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ok  ${name}`); } catch (e) { fail++; console.log(`  ✗  ${name}\n      ${e.message}`); }
};

function run({ snapshot, rules }) {
  const snapPath = path.join(tmp, 'snapshot.json');
  const rulePath = path.join(tmp, 'rules.json');
  // 造「没有快照」的场景：文件本来就不存在时 unlink 会抛 ENOENT，这里就是要它不存在
  if (snapshot === null) { try { fs.unlinkSync(snapPath); } catch { /* 本来就没这份文件，正是要的状态 */ } } else fs.writeFileSync(snapPath, JSON.stringify(snapshot));
  fs.writeFileSync(rulePath, JSON.stringify(rules));
  const r = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, TOOL_LEDGER_SNAPSHOT: snapPath, TOOL_LEDGER_RULES: rulePath },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const fresh = () => new Date().toISOString();
const snapOf = (tools, at = fresh()) => ({
  at,
  sessions: 3,
  mountedMcp: [],
  counts: { live: 0, standby: 0, retired: 0 },
  tools,
});
const rulesOf = (alwaysOn) => ({ alwaysOn });

console.log('\n[1] 常驻名单 × 台账');
check('常驻里有已退役的名字 → 红（12-26 空转就是这个形状）', () => {
  const r = run({
    snapshot: snapOf({ qq_say: { kind: 'live', lastDays: 0, headerCount: 10, sessions: 3 }, desktop_windows: { kind: 'retired', lastDays: 7, headerCount: 5, sessions: 2 } }),
    rules: rulesOf(['qq_say', 'desktop_windows']),
  });
  if (r.code !== 1) throw new Error(`应 exit 1，实际 ${r.code}`);
  if (!r.out.includes('已退役')) throw new Error('没报「已退役」');
  if (!r.out.includes('desktop_windows')) throw new Error('没点名具体工具');
});

check('常驻里有台账查不到的名字 → 红（要么写错，要么工具早没了）', () => {
  const r = run({
    snapshot: snapOf({ qq_say: { kind: 'live', lastDays: 0, headerCount: 10, sessions: 3 } }),
    rules: rulesOf(['qq_say', 'ghost_tool_not_exist']),
  });
  if (r.code !== 1) throw new Error(`应 exit 1，实际 ${r.code}`);
  if (!r.out.includes('查不到')) throw new Error('没报「查不到」');
});

check('备而不用（standby）留在常驻里不算错，要绿', () => {
  const r = run({
    snapshot: snapOf({ qq_say: { kind: 'live', lastDays: 0, headerCount: 10, sessions: 3 }, bsk_tabs: { kind: 'standby', lastDays: 19, headerCount: 4, sessions: 2 } }),
    rules: rulesOf(['qq_say', 'bsk_tabs']),
  });
  if (r.code !== 0) throw new Error(`应 exit 0，实际 ${r.code}\n${r.out}`);
});

console.log('\n[2] 防膨胀与过期');
check('常驻超 90 条 → 红（常驻涨上去等于把按需做回全量）', () => {
  const tools = {};
  const always = [];
  for (let i = 0; i < 95; i++) {
    tools[`t_${i}`] = { kind: 'live', lastDays: 0, headerCount: 1, sessions: 1 };
    always.push(`t_${i}`);
  }
  const r = run({ snapshot: snapOf(tools), rules: rulesOf(always) });
  if (r.code !== 1) throw new Error(`应 exit 1，实际 ${r.code}`);
  if (!r.out.includes('90')) throw new Error('没提 90 条上限');
});

check('快照 30 天没重扫 → 只黄不红（提示重扫，不能拦死）', () => {
  const old = new Date(Date.now() - 30 * 86400_000).toISOString();
  const r = run({
    snapshot: snapOf({ qq_say: { kind: 'live', lastDays: 0, headerCount: 10, sessions: 3 } }, old),
    rules: rulesOf(['qq_say']),
  });
  if (r.code !== 0) throw new Error(`应 exit 0，实际 ${r.code}`);
  if (!r.out.includes('△')) throw new Error('没给黄色提示');
  if (!r.out.includes('没重扫')) throw new Error('没提示重扫');
});

console.log('\n[3] 边界');
check('没有快照 → 黄并提示先跑 --scan，不直接红', () => {
  const r = run({ snapshot: null, rules: rulesOf(['qq_say']) });
  if (r.code !== 0) throw new Error(`应 exit 0，实际 ${r.code}`);
  if (!r.out.includes('--scan')) throw new Error('没给 --scan 指引');
});

check('没有快照但常驻里有静态名单的退役名 → 照样红（兜底不能只在快照分支里跑）', () => {
  const r = run({ snapshot: null, rules: rulesOf(['qq_say', 'desktop_windows']) });
  if (r.code !== 1) throw new Error(`应 exit 1，实际 ${r.code}\n${r.out}`);
  if (!r.out.includes('静态名单')) throw new Error('没报静态名单命中');
  if (!r.out.includes('desktop_windows')) throw new Error('没点名具体工具');
});

check('规则文件坏了 → 红（读不到常驻名单就没法判）', () => {
  const snapPath = path.join(tmp, 'snapshot.json');
  const rulePath = path.join(tmp, 'rules.json');
  fs.writeFileSync(snapPath, JSON.stringify(snapOf({ qq_say: { kind: 'live', lastDays: 0, headerCount: 1, sessions: 1 } })));
  fs.writeFileSync(rulePath, '{ 这不是 json');
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, TOOL_LEDGER_SNAPSHOT: snapPath, TOOL_LEDGER_RULES: rulePath } });
  if (r.status !== 1) throw new Error(`应 exit 1，实际 ${r.status}`);
  if (!`${r.stdout}${r.stderr}`.includes('读不到常驻名单')) throw new Error('没报读不到名单');
});

// ── [4] 摘 MCP 的进度口径：只认 tool/call 的真实调用，不认会话里存的历史工具表 ──
// 背景：2026-12-27 之前 patrol 判「仍靠 snowluma 的会话 N/28」是数 sessionShapes.snowluma，
// 那是会话当时存下来的工具表，MCP 关了也不会变 → 天天报 9/28 的假数。
const writeSession = (root, id, events) => {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(`${events.map((e) => JSON.stringify(e)).join('\n')}\n`)));
};
const headerEv = (at, names) => ({ type: 'request/header', time: at, data: { header: { tools: names.map((n) => ({ name: n })) } } });
const callEv = (at, name) => ({ type: 'tool/call', time: at, data: { name, arguments: '{}', callId: `c${at}` } });

console.log('\n[4] 摘 MCP 的进度口径');
check('近 24h 真调过 snow 旧名才算残留；只存旧工具表没调过不算', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'sessions-a-'));
  const rulesPath = path.join(tmp, 'rules-empty.json');
  fs.writeFileSync(rulesPath, JSON.stringify({ alwaysOn: [] }));
  const now = Date.now();
  // A：今天真调过（有 request/header 才进 sessionShapes，也才能被判活跃）
  writeSession(root, 'session-a', [
    headerEv(now - 60_000, ['qq_say', 'mcp__snowluma__qq_send_message']),
    callEv(now - 30_000, 'mcp__snowluma__qq_send_message'),
    callEv(now - 20_000, 'qq_say'),
  ]);
  // B：工具表里还是旧名，但一次都没真调过 —— 旧口径会把它误报成「仍靠 snowluma」
  writeSession(root, 'session-b', [headerEv(now - 120_000, ['mcp__snowluma__qq_send_message'])]);
  // C：三天多以前调过，已出 1 天窗口
  writeSession(root, 'session-c', [
    headerEv(now - 3.5 * 86400_000, ['mcp__snowluma__qq_send_message']),
    callEv(now - 3.5 * 86400_000, 'mcp__snowluma__qq_send_message'),
  ]);
  const snapPath = path.join(tmp, 'scan-snap.json');
  const r = spawnSync(process.execPath, [SCRIPT, '--scan', `--sessions=${root}`], {
    encoding: 'utf8',
    env: { ...process.env, TOOL_LEDGER_SNAPSHOT: snapPath, TOOL_LEDGER_RULES: rulesPath },
  });
  if (r.status !== 0) throw new Error(`--scan 应 exit 0，实际 ${r.status}\n${r.stdout}${r.stderr}`);
  const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  if (snap.mcpMigration?.stillSnowlumaCount !== 1) throw new Error(`应只有 1 个真调过，实际 ${snap.mcpMigration?.stillSnowlumaCount}（${JSON.stringify(snap.mcpMigration)}）`);
  if (snap.mcpMigration.stillSnowluma[0] !== 'session-a') throw new Error(`应点名 session-a，实际 ${snap.mcpMigration.stillSnowluma.join(',')}`);
  const bShape = snap.sessionShapes.find((s) => s.id === 'session-b');
  if (bShape?.snowluma !== 1) throw new Error('session-b 的历史工具表应仍带 1 个 snowluma 名（用来证明旧口径为什么误报）');
  if (bShape?.snowCalls1d !== 0) throw new Error('session-b 没有真实调用，snowCalls1d 应为 0');
});

check('profile 里 disabled: true 的 MCP 不算「挂载中」', () => {
  const dshHome = path.join(tmp, 'dsh-home');
  const prof = path.join(dshHome, 'profiles', 'desktop');
  fs.mkdirSync(prof, { recursive: true });
  fs.writeFileSync(path.join(prof, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: mcp-fake-server',
    '      disabled: true',
    "      name: 'x'",
    '    - id: mcp-live-server',
    "      name: 'y'",
  ].join('\n'));
  const root = fs.mkdtempSync(path.join(tmp, 'sessions-b-'));
  const rulesPath = path.join(tmp, 'rules-empty2.json');
  fs.writeFileSync(rulesPath, JSON.stringify({ alwaysOn: [] }));
  // 只在 4 天前出现过一次的工具名：不判 live，再看它被判 standby（挂载中）还是 retired
  writeSession(root, 'session-x', [headerEv(Date.now() - 4 * 86400_000, ['mcp__fake-server__do_thing'])]);
  const snapPath = path.join(tmp, 'scan-snap2.json');
  const r = spawnSync(process.execPath, [SCRIPT, '--scan', `--sessions=${root}`], {
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: dshHome, TOOL_LEDGER_SNAPSHOT: snapPath, TOOL_LEDGER_RULES: rulesPath },
  });
  if (r.status !== 0) throw new Error(`--scan 应 exit 0，实际 ${r.status}\n${r.stdout}${r.stderr}`);
  const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  if (snap.mountedMcp.includes('fake-server')) throw new Error(`disabled 的 fake-server 被当成挂载中：${snap.mountedMcp.join(',')}`);
  if (!snap.mountedMcp.includes('live-server')) throw new Error(`启用的 live-server 没被算进挂载：${snap.mountedMcp.join(',')}`);
  const kind = snap.tools['mcp__fake-server__do_thing']?.kind;
  if (kind !== 'retired') throw new Error(`disabled 的 MCP 名字应判 retired，实际 ${kind}`);
});

check('下一条非 mcp id 的 disabled 不会误删前面的 mcp 条目', () => {
  const dshHome = path.join(tmp, 'dsh-home2');
  const prof = path.join(dshHome, 'profiles', 'desktop');
  fs.mkdirSync(prof, { recursive: true });
  fs.writeFileSync(path.join(prof, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: mcp-residual-a',
    "      name: 'x'",
    '    - id: plain-insert',
    '      disabled: true',
    "      name: 'y'",
  ].join('\n'));
  const root = fs.mkdtempSync(path.join(tmp, 'sessions-c-'));
  const rulesPath = path.join(tmp, 'rules-empty3.json');
  fs.writeFileSync(rulesPath, JSON.stringify({ alwaysOn: [] }));
  writeSession(root, 'session-r', [headerEv(Date.now() - 4 * 86400_000, ['qq_say'])]);
  const snapPath = path.join(tmp, 'scan-snap3.json');
  const r = spawnSync(process.execPath, [SCRIPT, '--scan', `--sessions=${root}`], {
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: dshHome, TOOL_LEDGER_SNAPSHOT: snapPath, TOOL_LEDGER_RULES: rulesPath },
  });
  if (r.status !== 0) throw new Error(`--scan 应 exit 0，实际 ${r.status}\n${r.stdout}${r.stderr}`);
  const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  if (!snap.mountedMcp.includes('residual-a')) {
    throw new Error(`plain-insert 的 disabled 误删了前面的 mcp-residual-a：${snap.mountedMcp.join(',')}`);
  }
});

check('最后一次 snowluma 调用在 7 天前也要保留到 lastSnowCallAt', () => {
  const root = fs.mkdtempSync(path.join(tmp, 'sessions-d-'));
  const rulesPath = path.join(tmp, 'rules-empty4.json');
  fs.writeFileSync(rulesPath, JSON.stringify({ alwaysOn: [] }));
  const old = Date.now() - 8 * 86400_000;
  writeSession(root, 'session-old', [
    headerEv(old, ['mcp__snowluma__qq_send_message']),
    callEv(old, 'mcp__snowluma__qq_send_message'),
  ]);
  const snapPath = path.join(tmp, 'scan-snap4.json');
  const r = spawnSync(process.execPath, [SCRIPT, '--scan', `--sessions=${root}`], {
    encoding: 'utf8',
    env: { ...process.env, TOOL_LEDGER_SNAPSHOT: snapPath, TOOL_LEDGER_RULES: rulesPath },
  });
  if (r.status !== 0) throw new Error(`--scan 应 exit 0，实际 ${r.status}\n${r.stdout}${r.stderr}`);
  const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  if (!snap.mcpMigration?.lastSnowCallAt) throw new Error('超 7 天的最后调用时间被丢掉了（lastSnowCallAt 为 null）');
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录已被系统清掉也无所谓，不影响结论 */ }
console.log(`\n结果：${pass} 通过 / ${pass + fail} 条`);
process.exit(fail ? 1 : 0);