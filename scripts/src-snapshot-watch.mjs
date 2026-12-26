#!/usr/bin/env node
// src-snapshot-watch.mjs — 监视 src/*.js 落盘：合法改写留快照；未持租约的改写——默认告警，--enforce 时**直接回滚**
// （2026-12-14 第二版：从"留证"升级为"强制执行"，因为用户明确不接受"靠自觉"的 advisory 锁。）
//
// 为什么这么做（社区结论见下）：
//   1) 豆包的 Edit/Write 是平台工具，没有写前钩子，advisory 锁（agentlocks/agent-coherence 同为 advisory）
//      拦不住"不调 acquire 的写"。社区里真正的强制只有两条路：
//        a. OS 级强制：Windows LockFileEx/独占共享模式——能拦，但会连 git checkout、构建、重启一起挡，
//           且只要持锁进程崩了锁就没了（OS 自动释放），误伤面大。先不默认启。
//        b. 写后强制回滚（fail-closed）：检测到"未持租约的落盘"就恢复上一合法版本——写不进去 = 等于拦了。
//           AgentSafeFS（npm）的 rollback 同思路：恢复前校验快照与目标状态，fail-closed，不回滚覆盖更新的数据。
//   本项目选 b：侵入小、可逆、可测；机制见下。
//
// 判定"合法"：读 coord 的 leases.json，任何一条**未过期**租约的 files 里覆盖该文件名 → 合法。
//   合法改写 → copy 进 state/src-snapshots/（回滚基线，每文件保留 5 版）。
//   违规改写 → 违规版本存 state/src-violations/（取证，不覆盖基线），然后（--enforce）用基线最新版回滚目标文件。
//   回滚自身触发的变化用 5 秒抑制窗口跳过，避免回滚→检测→回滚的死循环。
//
// 用法：
//   node scripts/src-snapshot-watch.mjs [--agent=doubao] [--enforce]
//   （不加 --enforce = 只告警不动作，兼容旧行为；测试新逻辑也用它）
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/srv/\qq-bridge';
const SRC = path.join(ROOT, 'src');
const SNAP_DIR = path.join(ROOT, 'state', 'src-snapshots');
const VIOL_DIR = path.join(ROOT, 'state', 'src-violations');
const ALERT = path.join(ROOT, 'state', 'lease-bypass-alert.log');
const KEEP = 5;
const ENFORCE = process.argv.includes('--enforce');
const AGENT = (process.argv.find((a) => a.startsWith('--agent=')) || '').slice(8)
  || process.env.AGENT_NAME || process.env.DOUBAO_AGENT || 'doubao';
const ALERT_WINDOW_MS = 10 * 60 * 1000;
const ALERT_COUNT = 3;

fs.mkdirSync(SNAP_DIR, { recursive: true });
fs.mkdirSync(VIOL_DIR, { recursive: true });
const recent = new Map();
const pending = new Map();
const suppressed = new Map(); // file -> 抑制截止时间戳（回滚自身触发的变化不重复处理）

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.floor(Math.random() * 1000)}`;
}

function leaseCovers(base) {
  try {
    const ledger = path.join(process.env.USERPROFILE || '', '.workbuddy', 'coord', 'leases.json');
    const j = JSON.parse(fs.readFileSync(ledger, 'utf8'));
    const now = Date.now();
    return (Array.isArray(j.leases) ? j.leases : []).some((l) => {
      const hb = Date.parse(l.heartbeatAt || l.acquiredAt || 0) || 0;
      if (hb && now - hb > (Number(l.ttlMin) || 120) * 60000) return false; // 过期租约不算合法
      return (l.files || []).some((f) => {
        const n = String(f).replace(/\\/g, '/');
        return n === base || n.endsWith('/' + base) || n.endsWith(base);
      });
    });
  } catch {
    return false;
  }
}

function latestSnapshot(base) {
  const all = fs.readdirSync(SNAP_DIR).filter((n) => n.startsWith(`${base}.`)).sort();
  return all.length ? path.join(SNAP_DIR, all[all.length - 1]) : null;
}

// 豁免（2026-12-14）：git 操作（checkout/pull/rebase）会批量改 src，index.lock 存在期间不过度执法，
// 否则 git 恢复出来的文件会被我们回滚掉，git 工作区和索引打架。批量脚本同理，放一个 pause 文件跳过。
function enforcementActive() {
  if (!ENFORCE) return false;
  try { if (fs.existsSync(path.join(ROOT, '.git', 'index.lock'))) return false; } catch {}
  try { if (fs.existsSync(path.join(ROOT, 'state', 'src-snapshot-watch.pause'))) return false; } catch {}
  return true;
}

function prune(base) {
  const all = fs.readdirSync(SNAP_DIR).filter((n) => n.startsWith(`${base}.`)).sort();
  for (const n of all.slice(0, Math.max(0, all.length - KEEP))) fs.unlinkSync(path.join(SNAP_DIR, n));
}

function touchRecent(file, base) {
  const now = Date.now();
  const arr = (recent.get(file) || []).filter((t) => now - t < ALERT_WINDOW_MS);
  arr.push(now);
  recent.set(file, arr);
  if (arr.length >= ALERT_COUNT) {
    fs.appendFileSync(ALERT, `${new Date().toISOString()} ${base} 10 分钟内被改写 ${arr.length} 次（有人在同时改这个文件）\n`);
  }
}

function snapshot(file, isBaseline = false) {
  try {
    if (!fs.existsSync(file)) return;
    const base = path.basename(file);
    if (isBaseline) {
      fs.copyFileSync(file, path.join(SNAP_DIR, `${base}.${stamp()}.js`));
      prune(base);
      return;
    }
    if ((suppressed.get(file) || 0) > Date.now()) return; // 回滚自身触发的落盘，跳过

    if (leaseCovers(base)) {
      // 合法改写：留基线
      fs.copyFileSync(file, path.join(SNAP_DIR, `${base}.${stamp()}.js`));
      prune(base);
      touchRecent(file, base);
      return;
    }

    // 违规改写：先存档取证（绝不进基线目录，否则回滚目标会变成违规版自己）
    const viol = path.join(VIOL_DIR, `${base}.${stamp()}.js`);
    fs.copyFileSync(file, viol);
    let note = '未持有租约改写';
    if (enforcementActive()) {
      const prev = latestSnapshot(base);
      if (prev) {
        suppressed.set(file, Date.now() + 5000);
        fs.copyFileSync(prev, file); // 回滚到上一合法版（fail-closed）
        note += `，已回滚到上一版 ${path.basename(prev)}`;
      } else {
        note += '，但无历史版本可回滚（新文件，仅存档）';
      }
    }
    fs.appendFileSync(ALERT, `${new Date().toISOString()} [agent:${AGENT}] ${note} ${base}（违规版存 ${path.basename(viol)}）\n`);
    touchRecent(file, base);
  } catch (e) {
    console.error('[snapshot] fail', e?.message);
  }
}

function onChange(dir, file) {
  const full = path.join(dir, String(file));
  if (!full.endsWith('.js')) return;
  clearTimeout(pending.get(full));
  pending.set(full, setTimeout(() => { pending.delete(full); snapshot(full); }, 2000));
}

// 启动基线：给当前每个 src/*.js 留一份（基线不算"改写"）
for (const n of fs.readdirSync(SRC)) {
  if (n.endsWith('.js')) snapshot(path.join(SRC, n), true);
}

fs.watch(SRC, { recursive: false }, (ev, file) => { if (file) onChange(SRC, file); });
fs.appendFileSync(ALERT, `${new Date().toISOString()} [agent:${AGENT}] watcher 启动 mode=${ENFORCE ? 'ENFORCE' : 'WARN'}\n`);
console.log(`[src-snapshot-watch] watching ${SRC} -> ${SNAP_DIR} (agent=${AGENT}, mode=${ENFORCE ? 'ENFORCE' : 'WARN'})`);