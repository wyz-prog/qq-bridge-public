#!/usr/bin/env node
/**
 * tool-ledger-gate.mjs —— 工具台账闸（2026-12-27）
 *
 * 解决的问题：工具只会越装越多，没人记得哪个退役了、哪个还在用。靠一次人工台账
 * （docs/工具台账-现役与退役对照-20261227.md）只能解决当天，下个月又脏了。
 * 这里把它做成可重复跑的闸，三条口径：
 *   ① 常驻名单（config/tool-scope-rules.json 的 alwaysOn）里不许出现「已退役」的名字
 *      —— 12-26 上下文空转就是这么来的：39 条常驻全是退役死名，凑不满下限就静默全量。
 *   ② 常驻名单里每个名字都必须在台账里查得到（写了个不存在的名字 = 白付 token 且抬高下限）。
 *   ③ 台账本身不许过期（快照超过 maxAgeDays 天没重扫 → 黄，提示重扫）。
 * 加 --scan 时全量重扫：会话工具表 + 注册源 + MCP 挂载，重建快照，并报「新增/消失/退役」。
 *
 * 用法：
 *   node scripts/tool-ledger-gate.mjs              # 轻量校验（读快照，毫秒级，可挂提交前）
 *   node scripts/tool-ledger-gate.mjs --scan       # 全量重扫并更新快照（几十秒）
 *   node scripts/tool-ledger-gate.mjs --scan --dry  # 全量重扫但只报不写
 *   node scripts/tool-ledger-gate.mjs --json       # 机器可读
 *   node scripts/tool-ledger-gate.mjs --help
 *
 * 判定口径（与 docs/工具台账-现役与退役对照-20261227.md 一致）：
 *   live    = 近 3 天出现在会话工具表里；或 MCP 服务器仍挂载且最近 3 天有真实调用
 *   standby = 注册源还在本机，只是最近没挂上来 —— 不是淘汰，清掉会丢能力
 *   retired = 注册源在全部包里都找不到，且停止出现在工具表
 *
 * 退出码：0 = 通过（可含黄）；1 = 有红。只读，除了 --scan 会写快照。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { KNOWN_RETIRED_SET } from './lib/tool-ledger-retired.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(`--${f}`);
const argOf = (name, dflt) => {
  const i = ARGS.findIndex((a) => a.startsWith(`--${name}=`));
  return i >= 0 ? ARGS[i].split('=').slice(1).join('=') : dflt;
};

if (has('help')) {
  console.log(`工具台账闸
  node scripts/tool-ledger-gate.mjs              轻量校验（读快照，毫秒级）
  node scripts/tool-ledger-gate.mjs --scan       全量重扫并更新快照
  node scripts/tool-ledger-gate.mjs --scan --dry 重扫但不写盘
  node scripts/tool-ledger-gate.mjs --json       机器可读
  --sessions=<目录>   会话归档根，默认 /srv/\agent-data\\.dsh\\sessions
  --max-age=<天>      快照过期阈值，默认 14
环境变量：TOOL_LEDGER_SESSIONS 可覆盖会话归档路径。`);
  process.exit(0);
}

const SESSIONS = argOf('sessions', process.env.TOOL_LEDGER_SESSIONS || '/srv/\agent-data\\.dsh\\sessions');
// DSH 家目录从 home 推导（不写死用户名，否则 privacy-scan 会拦：公开仓里不能出现本机用户目录）。
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
// 测试与隔离运行用：允许用环境变量指向别处的快照/规则，默认是本仓的。
const SNAPSHOT = process.env.TOOL_LEDGER_SNAPSHOT || path.join(ROOT, 'state', 'tool-ledger-snapshot.json');
const RULES = process.env.TOOL_LEDGER_RULES || path.join(ROOT, 'config', 'tool-scope-rules.json');
const PROFILE_CORDIS = path.join(DSH_HOME, 'profiles', 'desktop', 'cordis.patch.yml');
const MAX_AGE_DAYS = Number(argOf('max-age', '14'));
const LIVE_DAYS = 3;
const DAY = 86400_000;
const AS_JSON = has('json');

const reds = [];
const yellows = [];
const notes = [];
const red = (m) => reds.push(m);
const yellow = (m) => yellows.push(m);

// ── 会话归档：zstd 多帧解压，取每会话最新一轮 request/header 的工具表 ────────────
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
function unzstd(buf) {
  const starts = [];
  for (let i = buf.indexOf(ZSTD_MAGIC); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + 4)) starts.push(i);
  if (!starts.length) return null;
  const parts = [];
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k];
    const e = k + 1 < starts.length ? starts[k + 1] : buf.length;
    try { parts.push(zlib.zstdDecompressSync(buf.subarray(s, e))); } catch { /* 尾部半帧忽略 */ }
  }
  return parts.length ? Buffer.concat(parts) : null;
}

function listSessionFiles(dir) {
  const out = [];
  (function walk(d, depth) {
    if (depth > 4) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === 'session.v4.jsonl.zstd') out.push(p);
    }
  })(dir, 0);
  return out;
}

/** 扫会话：返回 { toolStat, shapes }（shapes = 每个会话最新一轮的工具表形状，诊断用） */
function scanSessions() {
  const files = listSessionFiles(SESSIONS);
  const toolStat = new Map(); // name -> { last, count, sessions:Set }
  const shapes = [];
  let scanned = 0;
  const nowMs = Date.now();
  const CALL_WINDOW_MS = LIVE_DAYS * DAY;
  for (const f of files) {
    let raw;
    try { raw = fs.readFileSync(f); } catch { continue; }
    const body = unzstd(raw);
    if (!body) continue;
    scanned++;
    const dir = path.basename(path.dirname(f));
    let latest = null;
    // 真实调用（tool/call）：判「谁还在靠 MCP」不能看工具表快照——会话文件里那份工具表是当时那一轮
    // 存下来的，MCP 关了它也不会变，于是永远报「还有会话靠 snowluma」（2026-12-27 修正）。
    // 调用只发生在 call 那一刻，所以只认 call 事件的时间戳。
    const calls = { total3d: 0, snow3d: 0, bare3d: 0, lastAt: 0, snow1d: 0, lastSnowAt: 0 };
    for (const line of body.toString('utf8').split('\n')) {
      if (!line) continue;
      const isHeader = line.includes('"request/header"');
      const isCall = !isHeader && line.includes('"tool/call"');
      if (!isHeader && !isCall) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (isHeader) {
        const tools = ev?.data?.header?.tools;
        if (!Array.isArray(tools) || !tools.length) continue;
        latest = { at: Number(ev.time) || 0, names: tools.map((t) => String(t?.name ?? t?.function?.name ?? '')) };
        continue;
      }
      if (ev?.type !== 'tool/call') continue;
      const nm = String(ev?.data?.name ?? '');
      const at = Number(ev.time) || 0;
      if (at > calls.lastAt) calls.lastAt = at;
      // 最后一次 snowluma 调用时间不受 3 天窗口限制：窗口外的历史调用也要留下最后时间，
      // 否则报告里「最后一次 mcp__snowluma__ 调用」会变成 null。
      if (/^mcp__snowluma__/.test(nm) && at > calls.lastSnowAt) calls.lastSnowAt = at;
      // 2026-12-27 根修：工具的最后一次「真实调用时间」只在这里写。
      // 旧代码在下方用会话 request/header 的时间当 last（shapeAt），于是出现「近 0 天 168 个」
      // 这种假数：某会话正常跑一轮，它工具表里的几十个名字就全被刷成「刚刚用过」，
      // 连一年没碰过的 cancel_alarm 都算「现役」。挂载 ≠ 调用。
      // 这里不受 CALL_WINDOW_MS 限制：窗口外的老调用也要留下最后时间，否则「从没调过」
      // 与「很久以前调过」会混成同一个 last=0。
      if (nm) {
        const te = toolStat.get(nm) ?? { last: 0, count: 0, sessions: new Set() };
        te.last = Math.max(te.last, at);
        te.sessions.add(dir);
        toolStat.set(nm, te);
      }
      if (!nm || nowMs - at > CALL_WINDOW_MS) continue;
      calls.total3d++;
      if (/^mcp__snowluma__/.test(nm)) {
        calls.snow3d++;
        // 1 天窗口单独记：mcp-snowluma 已于 2026-12-26 21:05 关掉，此后任何一次调用都是
        // 「模型还在照旧记忆/旧预设尝试调它」的残留信号，不是依赖。判摘 MCP 用这个。
        if (nowMs - at <= DAY) calls.snow1d++;
      } else if (/^qq_/.test(nm)) calls.bare3d++;
    }
    // 没有 request/header 的会话也不该从迁移统计里消失：它可能正是「还在调 snowluma 旧名」的那个。
    // 有 header 就用 header 时间，没有就退回最后一次调用的时间；两者都没有才跳过。
    const shapeAt = latest?.at ?? calls.lastAt;
    if (!shapeAt) continue;
    const names = latest?.names ?? [];
    for (const n of names) {
      if (!n) continue;
      const e = toolStat.get(n) ?? { last: 0, count: 0, sessions: new Set() };
      // 2026-12-27：这里不再写 e.last。request/header 里的工具表只说明「当时挂载了」，
      // 不说明「调用过」；拿它当最后调用时间会把整张表刷成「刚刚用过」。
      // 保留 count（header 出现次数，快照字段名叫 headerCount）与 sessions，供诊断「谁还挂着谁」。
      e.count++;
      e.sessions.add(dir);
      toolStat.set(n, e);
    }
    shapes.push({
      id: dir,
      at: new Date(shapeAt).toISOString(),
      total: names.length,
      bareQq: names.filter((n) => /^qq_/.test(n)).length,
      snowluma: names.filter((n) => /^mcp__snowluma__/.test(n)).length,
      // 真实调用（近 3 天）：判「摘 MCP 还差谁」只看这三个数，不看上面的工具表名字
      calls3d: calls.total3d,
      snowCalls3d: calls.snow3d,
      bareCalls3d: calls.bare3d,
      lastCallAt: calls.lastAt ? new Date(calls.lastAt).toISOString() : null,
      snowCalls1d: calls.snow1d,
      lastSnowCallAt: calls.lastSnowAt ? new Date(calls.lastSnowAt).toISOString() : null,
    });
  }
  return { files: files.length, scanned, toolStat, shapes };
}

// ── 注册源：扫本机插件与 profile 依赖里的字符串标识符 ──────────────────────────
const SRC_ROOTS = [
  path.join(DSH_HOME, 'profiles', 'desktop', 'node_modules'),
  path.join(DSH_HOME, 'plugins'),
  '/srv/\agent-data\\.dsh\\plugins',
];
function collectRegisteredIds() {
  const ids = new Set();
  let files = 0;
  let bytes = 0;
  const seen = new Set();
  const walk = (d, depth) => {
    if (depth > 6 || !fs.existsSync(d)) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (!/\.(js|mjs|cjs)$/.test(e.name)) continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.size > 4 * 1024 * 1024) continue;
      let real;
      try { real = fs.realpathSync(p).toLowerCase(); } catch { real = p.toLowerCase(); }
      if (seen.has(real)) continue;
      seen.add(real);
      let s;
      try { s = fs.readFileSync(p, 'utf8'); } catch { continue; }
      files++;
      bytes += s.length;
      for (const m of s.matchAll(/['"`]([a-z][a-z0-9_]{3,40})['"`]/g)) ids.add(m[1]);
    }
  };
  for (const r of SRC_ROOTS) walk(r, 0);
  return { ids, files, bytes };
}

function readMountedMcp() {
  const out = new Set();
  if (!fs.existsSync(PROFILE_CORDIS)) return out;
  // 只算「真挂载」：disabled: true 的条目等于没挂。2026-12-27 之前这里不看 disabled，
  // 于是已经关掉的 mcp-snowluma 仍被当成挂载中，它那 50 个旧名一律判「备而不用」——
  // 台账永远显示「还在挂载」，跟实际工具面不符。
  let cur = null;
  for (const line of fs.readFileSync(PROFILE_CORDIS, 'utf8').split('\n')) {
    const idAny = line.match(/^\s*-\s*id:\s*([\w-]+)/);
    if (idAny) {
      // 遇到下一条 `- id:` 就重置 cur：上一个条目的 disabled 不能落到下一个非 mcp id 上，
      // 否则 disabled 会误删前面残留的 mcp 条目（不能依赖条目相邻顺序）。
      cur = null;
      const mcp = line.match(/^\s*-\s*id:\s*mcp-([\w-]+)/);
      if (mcp) { cur = mcp[1]; out.add(cur); }
      continue;
    }
    if (cur && /^\s+disabled:\s*true\b/.test(line)) { out.delete(cur); cur = null; }
  }
  return out;
}

function classify(name, stat, ids, mounted) {
  const lastDays = (Date.now() - stat.last) / DAY;
  if (lastDays <= LIVE_DAYS) return { kind: 'live', lastDays };
  if (name.startsWith('mcp__')) {
    const server = name.split('__')[1] ?? '';
    return mounted.has(server) ? { kind: 'standby', lastDays } : { kind: 'retired', lastDays };
  }
  return ids.has(name) ? { kind: 'standby', lastDays } : { kind: 'retired', lastDays };
}

function doScan(dry) {
  console.log('[1/3] 扫会话归档…');
  const s = scanSessions();
  console.log(`      ${s.files} 个会话文件，解析出工具表 ${s.scanned} 个`);
  console.log('[2/3] 扫注册源…');
  const reg = collectRegisteredIds();
  console.log(`      ${reg.files} 个 js 文件 / ${(reg.bytes / 1048576).toFixed(1)} MB，标识符 ${reg.ids.size} 个`);
  console.log('[3/3] 读 MCP 挂载…');
  const mounted = readMountedMcp();
  console.log(`      ${mounted.size} 个：${[...mounted].join(', ') || '无'}`);

  const tools = {};
  const counts = { live: 0, standby: 0, retired: 0 };
  for (const [name, stat] of s.toolStat) {
    const c = classify(name, stat, reg.ids, mounted);
    counts[c.kind]++;
    tools[name] = { kind: c.kind, lastDays: +c.lastDays.toFixed(1), headerCount: stat.count, sessions: stat.sessions.size };
  }
  const snap = {
    at: new Date().toISOString(),
    sessions: s.scanned,
    mountedMcp: [...mounted],
    counts,
    // 每个会话最新一轮工具表的形状：查「家会话/群会话用的是新名还是旧名」时就靠它。
    sessionShapes: s.shapes,
    // 摘 snowluma MCP 的进度：mcp-snowluma 已于 2026-12-26 21:05 disabled，此后任何一次
    // mcp__snowluma__ 调用都只可能是「旧预设/旧记忆还在教它这么调」，且必然 unknown tool。
    // 所以判据收成近 24 小时——近 3 天窗口会把这之前的正常调用也算进来，天天报假数。
    mcpMigration: (() => {
      const active7d = s.shapes.filter((r) => (Date.now() - Date.parse(r.at)) / DAY <= 7);
      const still = active7d.filter((r) => (r.snowCalls1d ?? 0) > 0);
      // 最后一次 snowluma 调用时间不限于近 7 天活跃会话：8 天前调过、近 7 天静默的会话，
      // 其最后调用时间也该保留，否则报告里「最后一次 mcp__snowluma__ 调用」会显示 null。
      const lastSnow = s.shapes.reduce((m, r) => (r.lastSnowCallAt && r.lastSnowCallAt > m ? r.lastSnowCallAt : m), '');
      return {
        basis: 'tool/call 事件（近 24 小时，MCP 下线后仍尝试调用）',
        windowDays: 7,
        activeSessions: active7d.length,
        stillSnowluma: still.map((r) => r.id),
        stillSnowlumaCount: still.length,
        lastSnowCallAt: lastSnow || null,
      };
    })(),
    tools,
  };
  // 上一份快照必须在写盘之前读：先写再读的话 prev 就是刚写的那份，added/gone 恒为空，
// 「新增了扫不到注册源的名字」这条红线永远不触发（审查 7dbe0376 发现①）。
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')); } catch { }

  if (!dry) {
    fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
    fs.writeFileSync(SNAPSHOT, JSON.stringify(snap) + '\n');
    console.log(`\n快照已写：${SNAPSHOT}`);
  } else {
    console.log('\n（--dry：没写盘）');
  }
  console.log(`现役在用 ${counts.live} / 备而不用 ${counts.standby} / 已退役 ${counts.retired}`);

  // 与上一份快照对比，报新增/消失（--dry 也报，方便先看后写）
  if (prev?.tools) {
    const added = Object.keys(tools).filter((n) => !(n in prev.tools));
    const gone = Object.keys(prev.tools).filter((n) => !(n in tools));
    const brandNew = added.filter((n) => tools[n].kind === 'retired');
    if (added.length) notes.push(`新增 ${added.length} 个名字：${added.slice(0, 12).join(', ')}${added.length > 12 ? ' …' : ''}`);
    if (gone.length) notes.push(`消失 ${gone.length} 个名字（新会话覆盖或插件卸了）`);
    // 只给黄不给红：这条依赖「注册源扫描够全」——万一某个插件的名字是拼出来的、没被引号包住，
    // 就会被误判成「扫不到注册源」。所以它是让人去看一眼，不是拦提交。真红线由静态名单
    // （scripts/lib/tool-ledger-retired.mjs）兜底，那份是人工核过的。
    if (brandNew.length) yellow(`新增了 ${brandNew.length} 个扫不到注册源的名字：${brandNew.slice(0, 8).join(', ')} —— 先核是插件注册没扫到，还是真幽灵工具`);
  }
  return snap;
}

// ── 闸：常驻名单 × 台账 ───────────────────────────────────────────────────
let snap = null;
try { snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')); } catch { }

if (has('scan') || !snap) {
  if (!snap && !has('scan')) {
    yellow(`还没有台账快照（${SNAPSHOT}），先跑一次：node scripts/tool-ledger-gate.mjs --scan`);
  }
  if (has('scan')) snap = doScan(has('dry'));
}

// --shapes：打印每个会话最新一轮的工具表形状（查「家会话/群会话用新名还是旧名」）
if (has('shapes')) {
  const sh = (snap?.sessionShapes ?? []).slice().sort((a, b) => (a.at < b.at ? 1 : -1));
  if (!sh.length) {
    console.log('快照里没有会话形状数据，先跑一次 --scan');
    process.exit(0);
  }
  console.log('会话'.padEnd(20), '总工具', 'qq裸名', '快照snow', '近3天调用', '↳snow', '↳裸qq', '最后写于', '距今');
  for (const r of sh) {
    const d = (Date.now() - Date.parse(r.at)) / DAY;
    console.log(
      String(r.id).slice(0, 18).padEnd(20),
      String(r.total).padStart(6),
      String(r.bareQq).padStart(7),
      String(r.snowluma).padStart(9),
      String(r.calls3d ?? '-').padStart(10),
      String(r.snowCalls3d ?? '-').padStart(7),
      String(r.bareCalls3d ?? '-').padStart(7),
      ` ${r.at.slice(5, 16).replace('T', ' ')}`,
      `${d.toFixed(1)}天`,
    );
  }
  const mig = snap?.mcpMigration;
  if (mig) {
    console.log(`\n近 7 天活跃 ${mig.activeSessions} 个会话`);
    console.log(`口径：${mig.basis}`);
    console.log(`仍在尝试调用 snowluma 旧名的 ${mig.stillSnowlumaCount} 个${mig.stillSnowlumaCount ? `（旧预设/旧记忆残留，不是依赖：MCP 已下线，这些调用一律走 unknown 自愈）：${mig.stillSnowluma.join(', ')}` : ''}`);
    if (mig.lastSnowCallAt) console.log(`最后一次 mcp__snowluma__ 调用：${mig.lastSnowCallAt}`);
    console.log('（"快照snow" 列只是历史工具表里的名字，不参与判断——MCP 关了它也不会变）');
  } else {
    console.log('\n快照是旧口径（没有 tool/call 统计），先跑一次 --scan 再判摘 MCP 的进度');
  }
  process.exit(0);
}

let always = [];
try {
  always = JSON.parse(fs.readFileSync(RULES, 'utf8')).alwaysOn ?? [];
} catch {
  red(`读不到常驻名单：${RULES}`);
}

// 静态名单兜底必须脱离快照分支：没有快照、或快照过期到读不到，这条也要跑
// （审查 7dbe0376 发现②：之前写在 if (snap?.tools) 里，等于「承诺了但当没快照时不执行」）。
const staticRetired = always.filter((n) => KNOWN_RETIRED_SET.has(n));
if (staticRetired.length) {
  red(`常驻名单里有 ${staticRetired.length} 个静态名单里已确认退役的名字：${staticRetired.join(', ')} —— 见 scripts/lib/tool-ledger-retired.mjs`);
}
if (always.length > 90) {
  red(`常驻名单 ${always.length} 条，超过 90 条上限 —— 常驻是每轮必发，涨上去等于把「按需」做回「全量」`);
}

if (snap?.tools && always.length) {
  // 静态名单已经点名的不再重复报
  const retiredInAlways = always.filter((n) => snap.tools[n]?.kind === 'retired' && !KNOWN_RETIRED_SET.has(n));
  const unknownInAlways = always.filter((n) => !(n in snap.tools) && !KNOWN_RETIRED_SET.has(n));
  const ageDays = (Date.now() - Date.parse(snap.at)) / DAY;

  if (retiredInAlways.length) {
    red(`常驻名单里有 ${retiredInAlways.length} 个台账判为已退役的名字：${retiredInAlways.join(', ')} —— 每轮白付 token，还会把「凑不满下限」的 floor 抬高，最坏触发全量下发`);
  }
  if (unknownInAlways.length) {
    red(`常驻名单里有 ${unknownInAlways.length} 个台账里查不到的名字：${unknownInAlways.join(', ')} —— 要么写错了，要么工具早没了`);
  }
  if (ageDays > MAX_AGE_DAYS) {
    yellow(`台账快照已 ${ageDays.toFixed(1)} 天没重扫（阈值 ${MAX_AGE_DAYS} 天），跑一次 --scan 更新`);
  }
  const maxSessions = Math.max(0, ...Object.values(snap.tools).map((t) => t.sessions ?? 0));
  notes.push(`台账：快照 ${ageDays.toFixed(1)} 天前 / ${snap.sessions} 个会话 / 现役 ${snap.counts.live} · 备而不用 ${snap.counts.standby} · 已退役 ${snap.counts.retired}`);
  notes.push(`常驻名单 ${always.length} 条，能在台账里查到${staticRetired.length ? '' : '、无退役名'}`);
  if (maxSessions) notes.push(`覆盖最多会话的工具出现在 ${maxSessions} 个会话里`);
}

if (AS_JSON) {
  console.log(JSON.stringify({ ok: reds.length === 0, reds, yellows, notes, counts: snap?.counts ?? null, snapshotAt: snap?.at ?? null }, null, 2));
} else {
  console.log('\n── 工具台账闸 ──');
  for (const n of notes) console.log(`· ${n}`);
  for (const y of yellows) console.log(`△ ${y}`);
  for (const r of reds) console.log(`✗ ${r}`);
  console.log(reds.length ? `\n✗ 有 ${reds.length} 项红线` : '\n✓ 通过');
}
process.exit(reds.length ? 1 : 0);