#!/usr/bin/env node
/**
 * session-list-rootfix.mjs —— DSH 会话列表「越归档越堆」根修（2026-12-08）
 *
 * ── 根因（实测，不是推测）──────────────────────────────────────────────────
 *   DSH 侧栏会话列表的数据源 = workspace.json 各工作区的 sessionIds（实测 agents
 *   150 + slang-agent 213 + plugin-proxy-ws 5 = 368 个在册）。归档标记写在
 *   global.archivedSessionIds（643 条），但**从不从 sessionIds 移除**。
 *   桥接每次换会话调 archiveSession 只写标记 → 归档越多次，archivedSessionIds
 *   越长、列表纹丝不动 → 实测 342 个「已归档仍在册」，界面堆成一坨。
 *   本机两套磁盘清理脚本（auto-clean-sessions / prune-dsh-sessions）只搬 sessions
 *   目录、不碰 sessionIds，所以治不到列表。
 *
 * ── 本脚本做什么 ───────────────────────────────────────────────────────────
 *   ① --probe：受控实验，取一个「已归档仍在册」会话调用 DSH archiveSession，
 *      对比调用前后 sessionIds —— 一锤定音判断 API 是否会把会话从列表移除。
 *   ② --dry-run（默认）：列出「已归档仍在册」清单，不改动。
 *   ③ --apply：对 workspace.json 做事务性修复——把已归档 id 从各工作区 sessionIds
 *      移除。遵循删除红线：只移除已归档且在册的；home session、活跃映射、未归档
 *      的一律保留；先备份，原子写。
 *
 * ── 安全边界 ───────────────────────────────────────────────────────────────
 *   · 只改 workspace.json 的 tables.workspaces.*.sessionIds（移除已归档 id）
 *   · global.archivedSessionIds 原样保留（可逆：id 还在，随时能写回列表）
 *   · 小吉的家（home session）+ state.sessions 活跃映射：永不动
 *   · DSH 运行中改文件可能被内存态覆盖 —— apply 后必须 ops.mjs dsh-restart 才生效
 *
 * 用法：
 *   node scripts/session-list-rootfix.mjs                 # dry-run 清单（默认）
 *   node scripts/session-list-rootfix.mjs --probe         # 受控实验（调一次 archiveSession）
 *   node scripts/session-list-rootfix.mjs --apply         # 执行根修（先备份）
 *   node scripts/session-list-rootfix.mjs --selftest      # 自检分类判据（可变红）
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { pickRemovable } from './lib-session-list-prune.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HOME = os.homedir();
const WS_FILE = path.join(HOME, '.dsh', 'storages', 'workspace.json');
const STATE_SESSIONS = path.join(ROOT, 'state', 'sessions.json');
const HOME_SESSION = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const PROBE = args.includes('--probe');
const SELFTEST = args.includes('--selftest');

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

// pickRemovable 已迁至 lib-session-list-prune.mjs（桥接常驻清扫与根修脚本共用单一真源）
export { pickRemovable } from './lib-session-list-prune.mjs';

function collectProtected() {
  const s = readJson(STATE_SESSIONS, {});
  const set = new Set(Object.values(s?.sessions || {}).filter(Boolean));
  set.add(HOME_SESSION);
  return set;
}

/** 返回 { ws, archived, protected, perWorkspace:[{id,path,remove,keep}], totalRemove } */
function analyze() {
  const ws = readJson(WS_FILE, null);
  if (!ws) throw new Error('读不到 workspace.json');
  const archived = new Set(ws?.global?.archivedSessionIds || []);
  const protectedIds = collectProtected();
  const wss = ws?.tables?.workspaces || {};
  const perWorkspace = [];
  let totalRemove = 0;
  for (const [id, w] of Object.entries(wss)) {
    const remove = pickRemovable({ sessionIds: w.sessionIds, archived, protectedIds });
    const keep = (w.sessionIds || []).filter((s) => !remove.includes(s));
    totalRemove += remove.length;
    perWorkspace.push({ id, path: String(w.path || ''), title: String(w.title || ''), total: (w.sessionIds || []).length, remove, keep });
  }
  return { ws, archived, protectedIds, perWorkspace, totalRemove };
}

async function probe() {
  const a = analyze();
  // 找一个「已归档仍在册、且不在保护集」的样本
  let sample = null;
  for (const w of a.perWorkspace) {
    if (w.remove.length) { sample = { wsId: w.id, sid: w.remove[0] }; break; }
  }
  if (!sample) { console.log('没有「已归档仍在册」的样本可测'); return; }

  const { NodeApiClient, discoverDshLaunchToken } = await import('../src/dsh/dsh-client.js');
  const port = process.env.DSH_API_PORT || '59885';
  const baseUrl = `http://127.0.0.1:${port}`;
  const auth = { token: discoverDshLaunchToken(), header: 'authorization' };
  const api = new NodeApiClient(baseUrl, undefined, auth);

  const before = new Set((a.ws.tables.workspaces[sample.wsId]?.sessionIds) || []);
  console.log(`受控实验：样本 ${sample.sid}（在 ${sample.wsId} 在册，已归档）`);
  console.log(`  调用前 sessionIds 含该 id = ${before.has(sample.sid)}（共 ${before.size} 个）`);
  try {
    await api.workspace.archiveSession({ sessionId: sample.sid });
    console.log('  archiveSession 调用成功（等待文件回写...）');
  } catch (e) {
    console.log('  archiveSession 调用失败：', e?.message || e);
    return;
  }
  // 等 DSH 回写 workspace.json
  await new Promise((r) => setTimeout(r, 1500));
  const after = readJson(WS_FILE, null);
  const afterSet = new Set((after?.tables?.workspaces?.[sample.wsId]?.sessionIds) || []);
  console.log(`  调用后 sessionIds 含该 id = ${afterSet.has(sample.sid)}（共 ${afterSet.size} 个）`);
  if (!afterSet.has(sample.sid)) {
    console.log('  结论：archiveSession ✅ 会把会话从 sessionIds 移除 → 根修应走「对 342 个批量调 API」');
  } else {
    console.log('  结论：archiveSession ❌ 不移除 sessionIds（只写标记）→ 根修必须改 workspace.json');
  }
}

function selftest() {
  const archived = new Set(['session-a', 'session-b', 'session-c']);
  const protectedIds = new Set(['session-c', 'session-home']);
  const cases = [
    [{ sessionIds: ['session-a', 'session-x'], archived, protectedIds }, ['session-a']],
    [{ sessionIds: ['session-b', 'session-c', 'session-x'], archived, protectedIds }, ['session-b']], // c 受保护
    [{ sessionIds: ['session-x', 'session-y'], archived, protectedIds }, []],
    [{ sessionIds: undefined, archived, protectedIds }, []],
  ];
  let pass = 0;
  for (const [input, want] of cases) {
    const got = pickRemovable(input);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      console.error(`FAIL want=${JSON.stringify(want)} got=${JSON.stringify(got)}`); process.exit(1);
    }
    pass++;
  }
  // 反向：把归档集合清空，必须一个都不移除
  if (pickRemovable({ sessionIds: ['session-a'], archived: new Set(), protectedIds: new Set() }).length !== 0) {
    console.error('FAIL 反向注入：归档集空时不应移除任何 id'); process.exit(1);
  }
  console.log(`selftest PASS ${pass + 1}/${pass + 1}`);
}

function report(a) {
  console.log('=== DSH 会话列表根修（workspace.json sessionIds）===');
  console.log(`归档台账 ${a.archived.size} ｜ 保护集 ${a.protectedIds.size}（含家会话+活跃）`);
  console.log('--- 各工作区「已归档仍在册」统计 ---');
  for (const w of a.perWorkspace) {
    if (w.total === 0) continue;
    console.log(`  ${(w.title || w.path).slice(0, 24).padEnd(26)} 在册${String(w.total).padStart(4)}  可移除${String(w.remove.length).padStart(4)}  保留${String(w.keep.length).padStart(4)}`);
  }
  console.log(`--- 合计可移除（已归档 ∩ 在册，排除保护）${a.totalRemove} 个 ---`);
  const sample = a.perWorkspace.flatMap((w) => w.remove.slice(0, 2).map((sid) => `${sid.slice(0, 20)} @ ${(w.title || w.path).slice(0, 18)}`));
  for (const s of sample.slice(0, 8)) console.log('   ', s);
}

function applyFix(a) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const bak = WS_FILE + `.bak-rootfix-${stamp}`;
  fs.copyFileSync(WS_FILE, bak);
  console.log(`已备份 → ${bak}`);

  const ws = structuredClone(a.ws);
  let removed = 0;
  for (const w of a.perWorkspace) {
    if (!w.remove.length) continue;
    const target = ws.tables.workspaces[w.id];
    const rmSet = new Set(w.remove);
    target.sessionIds = (target.sessionIds || []).filter((s) => !rmSet.has(s));
    removed += w.remove.length;
  }
  // 原子写：临时文件 + rename
  const tmp = WS_FILE + `.tmp-rootfix-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(ws, null, 2));
  fs.renameSync(tmp, WS_FILE);
  console.log(`已从 sessionIds 移除 ${removed} 个已归档会话；archivedSessionIds ${a.archived.size} 条原样保留（可逆）`);
  console.log('⚠️ DSH 运行中可能仍是旧内存态 → 必须 ops.mjs dsh-restart 后列表才刷新');
  return { bak, removed };
}

async function main() {
  if (SELFTEST) return selftest();
  if (PROBE) return probe();
  const a = analyze();
  report(a);
  if (APPLY) {
    if (a.totalRemove === 0) { console.log('没有可移除项，跳过'); return; }
    applyFix(a);
  } else {
    console.log('\n（dry-run：未改动任何文件；确认后加 --apply，或先 --probe 验证 API 行为）');
  }
}

Promise.resolve(main()).catch((e) => { console.error('ERR', e?.message || e); process.exit(1); });
