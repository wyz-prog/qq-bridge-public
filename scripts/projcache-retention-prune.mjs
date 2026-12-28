/**
 * projcache-retention-prune.mjs —— 按「已归档 ∩ 非活跃」把会话投影文件移入隔离区
 *
 * 背景（2026-12-08 实测）：
 *  - DSH 的 archiveSession 是空操作（session/list 内存态不减、文件不回写、asar 无实现、无删除端点）
 *  - 界面按 projcache 投影全量渲染 → 归档会话仍显示
 *  - 删 projcache 投影文件 = 从界面移除（15s 未重建），移入隔离区可恢复
 *  - 保留期(mtime)判据在 DSH 失效：归档会话被反复投影，projcache 与源文件 mtime 永远 <30d
 *    → 改用「已归档 ∩ 非活跃 ∩ 排除家会话」安全子集（等价 A 意图：可恢复、先清单后动）
 *
 * 用法：
 *   node scripts/projcache-retention-prune.mjs --selftest   判据自检（含反向注入）
 *   node scripts/projcache-retention-prune.mjs               dry-run 出清单
 *   node scripts/projcache-retention-prune.mjs --probe      单样本删除/重建实验（自动恢复）
 *   node scripts/projcache-retention-prune.mjs --apply      移入隔离区（备份+可逆）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const DS = path.join(os.homedir(), '.dsh');
const PC = path.join(DS, 'storages', 'session_projcache', 'sessions');
const WS = path.join(DS, 'storages', 'workspace.json');
const STATE = path.join(process.cwd(), 'state', 'sessions.json');
const QUARANTINE = path.join(process.cwd(), 'state', 'projcache-quarantine-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));

const SELFTEST = process.argv.includes('--selftest');
const PROBE = process.argv.includes('--probe');
const APPLY = process.argv.includes('--apply');

/** 纯函数：从投影清单里挑出应移入隔离区的 sid（已归档、非保护、非活跃） */
export function pickProjcacheRemovable({ entries, archived, protectedIds }) {
  if (!Array.isArray(entries)) return [];
  if (!(archived instanceof Set)) return [];
  const prot = protectedIds instanceof Set ? protectedIds : new Set();
  return entries
    .filter((e) => e && e.sid && archived.has(e.sid) && !prot.has(e.sid))
    .map((e) => e.sid);
}

/** 纯函数：判据反向注入——归档集为空时必须返回空（防误删） */
export function selectNoneWhenNoArchive({ entries, archived, protectedIds }) {
  return pickProjcacheRemovable({ entries, archived: new Set(), protectedIds });
}

function selftest() {
  const cases = [];
  const entries = [
    { sid: 'session-a', mtime: 1 }, { sid: 'session-b', mtime: 2 },
    { sid: 'session-c', mtime: 3 }, { sid: 'session-home', mtime: 4 },
  ];
  const archived = new Set(['session-a', 'session-b', 'session-home']);
  const prot = new Set(['session-home']);
  const got = pickProjcacheRemovable({ entries, archived, protectedIds: prot });
  cases.push(['归档∩非保护→只选a,b', JSON.stringify(got) === JSON.stringify(['session-a', 'session-b'])]);
  cases.push(['未归档c不选', !got.includes('session-c')]);
  cases.push(['保护home不选', !got.includes('session-home')]);
  const none = selectNoneWhenNoArchive({ entries, archived, protectedIds: prot });
  cases.push(['反向注入:归档集空→0', none.length === 0]);
  cases.push(['反向注入:保护全量→0', pickProjcacheRemovable({ entries, archived, protectedIds: new Set(entries.map((e) => e.sid)) }).length === 0]);
  cases.push(['坏输入→0', pickProjcacheRemovable({ entries: null, archived, protectedIds: prot }).length === 0]);
  let pass = 0;
  for (const [name, ok] of cases) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (ok) pass++; }
  console.log(`selftest ${pass}/${cases.length}`);
  return pass === cases.length;
}

function loadContext() {
  const ws = JSON.parse(fs.readFileSync(WS, 'utf8'));
  const archived = new Set(ws?.global?.archivedSessionIds || []);
  const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const active = new Set(Object.values(state?.sessions || {}));
  const prot = new Set([HOME, ...active]);
  const entries = fs.readdirSync(PC).filter((f) => f.endsWith('.json')).map((f) => {
    const p = path.join(PC, f);
    return { sid: f.slice(0, -5), file: p, mtime: fs.statSync(p).mtimeMs };
  });
  return { archived, active, prot, entries };
}

function report(ctx, removable) {
  const set = new Set(removable);
  const stat = { total: ctx.entries.length, archived: ctx.archived.size, active: ctx.active.size, removable: removable.length };
  console.log(`投影总数 ${stat.total} | 归档台账 ${stat.archived} | 活跃映射 ${stat.active} | 可隔离 ${stat.removable}`);
  const byDir = {};
  for (const e of ctx.entries) {
    if (!set.has(e.sid)) continue;
    let cwd = '';
    try {
      const rec = JSON.parse(fs.readFileSync(e.file, 'utf8'))?.record?.identity || {};
      cwd = String(rec.cwd || '');
    } catch { /* ignore */ }
    const key = cwd.replace(/\\/g, '/').split('/').slice(-2).join('/') || '(无cwd)';
    byDir[key] = (byDir[key] || 0) + 1;
  }
  console.log('可隔离按cwd分布:');
  for (const [k, v] of Object.entries(byDir).sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${v}  ${k}`);
  console.log('样本:', removable.slice(0, 8).join(', '));
  return stat;
}

async function probe() {
  const ctx = loadContext();
  const removable = pickProjcacheRemovable({ entries: ctx.entries, archived: ctx.archived, protectedIds: ctx.prot });
  if (!removable.length) { console.log('无可隔离样本'); return; }
  const sid = removable[0];
  const file = path.join(PC, sid + '.json');
  const bak = file + '.bak-probe';
  if (!fs.existsSync(file)) { console.log('样本文件不存在'); return; }
  fs.copyFileSync(file, bak);
  const before = fs.existsSync(file);
  fs.unlinkSync(file);
  console.log(`样本 ${sid} | 删除前存在=${before} | 等待 25s 观察是否重建...`);
  await new Promise((r) => setTimeout(r, 25000));
  const rebuilt = fs.existsSync(file);
  console.log(`结果: ${rebuilt ? '已重建（删projcache无效）' : '未重建（删projcache=从界面移除，可行）'}`);
  if (!rebuilt && fs.existsSync(bak)) fs.renameSync(bak, file);
  else if (rebuilt && fs.existsSync(bak)) fs.unlinkSync(bak);
  console.log('样本已恢复');
}

function apply(ctx, removable) {
  if (!removable.length) { console.log('无可隔离项'); return; }
  fs.mkdirSync(QUARANTINE, { recursive: true });
  const set = new Set(removable);
  let moved = 0;
  for (const e of ctx.entries) {
    if (!set.has(e.sid)) continue;
    const dst = path.join(QUARANTINE, path.basename(e.file));
    try { fs.renameSync(e.file, dst); moved++; } catch (err) { console.log('移动失败', e.sid, err?.message); }
  }
  console.log(`已移入隔离区 ${moved}/${removable.length}`);
  console.log('隔离区:', QUARANTINE);
  // 复核
  const after = fs.readdirSync(PC).filter((f) => f.endsWith('.json'));
  const left = after.filter((f) => set.has(f.slice(0, -5)));
  console.log(`复核: 目标残留 ${left.length}（应为0）| 投影剩余 ${after.length}`);
  console.log('恢复命令: 把隔离区文件移回 ' + PC);
}

async function main() {
  if (SELFTEST) { if (!selftest()) process.exitCode = 1; return; }
  const ctx = loadContext();
  const removable = pickProjcacheRemovable({ entries: ctx.entries, archived: ctx.archived, protectedIds: ctx.prot });
  if (PROBE) return probe();
  report(ctx, removable);
  if (APPLY) apply(ctx, removable);
  else console.log('\n（dry-run：未动任何文件；确认后加 --apply，或先 --probe 验证重建行为）');
}

main().catch((e) => { console.error('ERR', e?.message || e); process.exit(1); });
