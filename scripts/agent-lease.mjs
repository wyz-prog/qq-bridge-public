#!/usr/bin/env node
/**
 * agent-lease.mjs — agent 维度的租约包装（2026-12-14）
 *
 * 背景：coord 的共享台账管"谁占了哪个文件"（互斥），但记录里没有"是哪个 agent"这个维度——
 *   doubao / codebuddy / dsh 都往同一个 leases.json 写，事后排查只能靠 ws + sid 反推。
 *   社区对多 agent 的 practice 是"同一资源、按持有者身份分账"（agentlocks 的 lock per agent、
 *   Redlock 的 client id）。互斥必须共享台账（各锁各的等于没有互斥），但"身份"必须显式带上：
 *   谁持锁、持了什么、什么时候该续、谁释放的——每个 agent 一份自己的账。
 *
 * 做法（不重写互斥，只做包装 + 记账）：
 *   acquire = 调 task-lease.mjs guard（原逻辑）→ 成功后写 state/agent-leases/<agent>.json
 *   release = 调 task-lease.mjs release → 清自己的账
 *   status  = 合并展示：coord 活跃租约 + 各 agent 自己的账
 *
 * 用法：
 *   node scripts/agent-lease.mjs acquire <file...> -d "说明" [--ttl 45] [--agent doubao]
 *   node scripts/agent-lease.mjs release [<file...> | --all]
 *   node scripts/agent-lease.mjs status
 *
 * agent 名解析顺序：--agent > AGENT_NAME > DOUBAO_AGENT > "doubao"
 * 退出码：同 task-lease（0 成功；2 冲突/失败）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = '/srv/\qq-bridge';
const LEASE_DIR = path.join(ROOT, 'state', 'agent-leases');
const TASK_LEASE = path.join(ROOT, 'scripts', 'task-lease.mjs');

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}
const AGENT = argOf('--agent') || process.env.AGENT_NAME || process.env.DOUBAO_AGENT || 'doubao';
const ledgerPath = path.join(LEASE_DIR, `${AGENT}.json`);

function readLedger() {
  try { return JSON.parse(fs.readFileSync(ledgerPath, 'utf8')); } catch { return { agent: AGENT, held: [] }; }
}
function writeLedger(ledger) {
  fs.mkdirSync(LEASE_DIR, { recursive: true });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
}

function runTaskLease(args) {
  return spawnSync(process.execPath, [TASK_LEASE, ...args], { cwd: ROOT, encoding: 'utf8' });
}

const cmd = process.argv[2] || 'status';

if (cmd === 'acquire') {
  const desc = argOf('-d') || argOf('--desc') || '';
  const ttl = argOf('--ttl');
  const waitSec = Number(argOf('--wait') || 0);
  // 排除所有参数值，防止 "--wait 3" 的 3 被当成文件名（2026-12-14 实测踩到）
  const skip = new Set([desc, ttl, argOf('--wait'), AGENT, 'acquire'].filter(Boolean));
  const files = process.argv.slice(3).filter((a) => !a.startsWith('-') && !skip.has(a));
  if (files.length === 0) { console.error('要 acquire 至少一个文件'); process.exit(4); }
  const descTagged = `[agent:${AGENT}] ${desc}`.trim();
  let r = runTaskLease(['guard', ...files, '-d', descTagged, ...(ttl ? ['--ttl', ttl] : [])]);
  // 有序协调（2026-12-14）：冲突不立刻失败——默认硬失败，带 --wait N 秒则轮询排队，
  // 等前一个持有者释放后拿到锁。文件不隔离，只把"写的时刻"排成队（先进先出靠固定间隔重试）。
  if (r.status !== 0 && waitSec > 0) {
    const deadline = Date.now() + waitSec * 1000;
    let round = 0;
    while (Date.now() < deadline) {
      round += 1;
      await new Promise((res) => setTimeout(res, 3000));
      r = runTaskLease(['guard', ...files, '-d', descTagged, ...(ttl ? ['--ttl', ttl] : [])]);
      if (r.status === 0) { console.log(`[agent:${AGENT}] 排队第 ${round} 轮拿到锁`); break; }
      console.log(`[agent:${AGENT}] 文件被占，等待中（第 ${round} 轮）：${(r.stderr || '').trim().slice(0, 120)}`);
    }
  }
  if (r.status !== 0) {
    console.error((r.stderr || r.stdout || '').trim());
    process.exit(r.status || 2);
  }
  const ledger = readLedger();
  const now = new Date().toISOString();
  for (const f of files) {
    if (!ledger.held.some((h) => h.file === f)) ledger.held.push({ file: f, desc: descTagged, at: now, ttlMin: Number(ttl) || 45 });
  }
  writeLedger(ledger);
  console.log(JSON.stringify({ ok: true, agent: AGENT, files, desc: descTagged, ledger: ledgerPath }));
} else if (cmd === 'release') {
  const all = process.argv.includes('--all');
  const files = all ? [] : process.argv.slice(3).filter((a) => !a.startsWith('-'));
  const r = runTaskLease(['release', ...(all ? ['--all'] : files)]);
  const ledger = readLedger();
  if (all || files.length === 0) ledger.held = [];
  else ledger.held = ledger.held.filter((h) => !files.includes(h.file));
  writeLedger(ledger);
  process.stdout.write(r.stdout || '');
  if (r.status !== 0) { console.error((r.stderr || '').trim()); process.exit(r.status || 2); }
} else {
  // status：合并 coord 活跃租约 + 各 agent 账
  const r = runTaskLease(['status']);
  console.log(`== agent: ${AGENT} 自己的账（${ledgerPath}）==`);
  const ledger = readLedger();
  if (ledger.held.length === 0) console.log('  (空)');
  for (const h of ledger.held) console.log(`  ${h.file}  ttl=${h.ttlMin}min  @${h.at}  ${h.desc}`);
  console.log('== coord 共享台账（所有 agent）==');
  process.stdout.write(r.stdout || '');
  // 顺带列出其他 agent 的账
  try {
    const others = fs.readdirSync(LEASE_DIR).filter((n) => n.endsWith('.json') && n !== `${AGENT}.json`);
    if (others.length) {
      console.log('== 其他 agent 的账 ==');
      for (const n of others) {
        const j = JSON.parse(fs.readFileSync(path.join(LEASE_DIR, n), 'utf8'));
        console.log(`  [${j.agent}] ${j.held?.length || 0} 个文件`);
      }
    }
  } catch {}
}