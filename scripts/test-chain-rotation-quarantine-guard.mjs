#!/usr/bin/env node
/**
 * 回归用例：轮换不许把「今天已经撞墙的档」顶到链首
 * ---------------------------------------------------------------
 * 现场（2026-12-02 老大截图「处理失败 · 本轮运行失败 · 当前请求的额度已用尽 QUOTA」）：
 * 桥接 15:37 已把 modelscope/ZhipuAI/GLM-5.2 隔离到次日 00:05，但 `chain-rotation.mjs`
 * 只按「每日刷新 +1000」加分，又把它顶回链首 —— 每条真实长请求先撞墙，整轮失败。
 *
 * 为什么必须用**影子副本**跑：
 *   chain-rotation 的 ROOT 是脚本自身位置推出的（没有环境变量可改指向），
 *   直接在真库上造故障就是改生产 config/state。这里把脚本 + 最小 config/state
 *   复制到临时目录，只在副本里注入「链首被隔离」，断言它必须让位。
 *
 * 断言（缺一条都算失败）：
 *   1. 链首被运行态隔离 → 必须让位，且仍留在链上（只沉底不删档）
 *   2. 链首配了也跑不起来（uncallableTiers）→ 必须让位
 *   3. 正向对照：没有隔离时，每日刷新档照样顶头（防「一刀切沉底」式修坏）
 *   4. 反向对照：链序已最优时不抖动（changed=false）
 *   5. 只重排不增删：目标链档位集合与现状完全一致
 *   6. 每份报告都必须 preflight 通过（guardBlocked=false），否则断言形同虚设
 *
 * 用法：node scripts/test-chain-rotation-quarantine-guard.mjs   （0 外部依赖，不写生产文件）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// CHAINROT_SCRIPT：变异测试用（把护栏抠掉一份副本，本用例必须变红，否则等于没测）
const SRC_SCRIPT = process.env.CHAINROT_SCRIPT || path.join(SRC_ROOT, 'scripts', 'chain-rotation.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chainrot-guard-'));

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const tierObj = (t) => ({ provider: t.split('/')[0], model: t.split('/').slice(1).join('/') });

const QUAR_TIER = 'modelscope/ZhipuAI/GLM-5.2';   // 现场被隔离的那一档（每日刷新厂）
const DEAD_TIER = 'dumate/deepseek-v41-flash';    // 现场配了跑不起来（DSH 未注册 provider）
const OK_TIER = 'officeace/glm-5.3';              // 健康、非每日刷新的免费档

/** 造一个影子仓库并跑 --json，返回 report */
function runShadow({ order, quarantine = {}, uncallable = [], pinHeads = true }) {
  const dir = fs.mkdtempSync(path.join(TMP, 'run-'));
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  fs.copyFileSync(SRC_SCRIPT, path.join(dir, 'scripts', 'chain-rotation.mjs'));

  const chain = order.map(tierObj);
  const cfg = {
    consoleToken: 'shadow-token',
    consolePort: 1, // 影子环境绝不真发重启请求
    dsh: {
      privateChain: chain,
      modelChain: chain.map((e) => ({ ...e })),
      internalChain: chain.map((e) => ({ ...e })),
      housekeepingChain: chain.map((e) => ({ ...e })),
      modelChainPolicy: {
        dailyResetProviders: ['modelscope', 'router'],
        paidTiers: [],
        paidProviders: [],
        protectedProviders: ['hfapi'],
        privateExcludeProviders: [],
        rotationGuard: {
          enabled: true,
          requireFreshSnapshot: true,
          maxChainsChangedPerDay: 4, // 四条链都要能改，别让幅度上限掩盖断言
          minHeadStayDays: 0,        // 驻留期同理
          unhealthyKinds: ['quota', 'throttle', 'fail'],
          cooldownDays: 0,
          auditLog: false,           // 影子环境不写审计
          pinHeads,
          uncallableTiers: uncallable,
        },
      },
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  // 快照必须是今天，否则新鲜度闸会把目标一律打回现状，断言就测不到东西
  fs.writeFileSync(path.join(dir, 'state', 'credit-snapshots.json'),
    JSON.stringify({ [today()]: { accounts: {} } }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'state', 'model-chain-state.json'),
    JSON.stringify({ savedAt: Date.now(), quarantine, providerQuarantine: {} }, null, 2), 'utf8');

  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'chain-rotation.mjs'), '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) {
    console.log('  ! 影子运行失败：', String(r.stderr || r.stdout).slice(0, 400));
    return null;
  }
  try { return JSON.parse(r.stdout); } catch { return null; }
}

const heads = (rep) => (rep.chains || []).map((c) => `${c.label}:${c.target[0]}`).join(' | ');
const sameSet = (c) => [...c.current].sort().join('|') === [...c.target].sort().join('|');

console.log('\n链轮换护栏回归：隔离/不可调用档不许顶链首\n');

// ── 场景 1：链首那一档今天已撞额度墙（现场路径：pinHeads 想锁，但锁的是一堵墙）──
const s1 = runShadow({ order: [QUAR_TIER, DEAD_TIER, OK_TIER], quarantine: { [QUAR_TIER]: Date.now() + 3600_000 } });
check('场景1 影子报告可解析', !!s1);
if (s1) {
  check('场景1 门禁通过（断言才有意义）', s1.guardBlocked === false, JSON.stringify(s1.guardReasons || []).slice(0, 200));
  check('场景1 隔离档不让位就等于没修', s1.chains.every((c) => c.target[0] !== QUAR_TIER), heads(s1));
  check('场景1 隔离档仍在链上（只沉底不删档）', s1.chains.every((c) => c.target.includes(QUAR_TIER)), heads(s1));
  check('场景1 只重排不增删（集合相等）', s1.chains.every(sameSet));
  check('场景1 死链首强制让位（不被幅度/驻留上限拦下）',
    s1.chains.every((c) => c.changed === true), s1.chains.map((c) => `${c.label}:changed=${c.changed}`).join(' '));
}

// ── 场景 2：链首那一档「配了也跑不起来」（缺凭证/未注册 provider）────────────
const s2 = runShadow({ order: [QUAR_TIER, DEAD_TIER, OK_TIER], uncallable: [QUAR_TIER] });
check('场景2 影子报告可解析', !!s2);
if (s2) {
  check('场景2 不可调用档不顶链首', s2.chains.every((c) => c.target[0] !== QUAR_TIER), heads(s2));
  check('场景2 不可调用档仍在链上', s2.chains.every((c) => c.target.includes(QUAR_TIER)));
}

// ── 场景 3（正向对照）：无隔离 + 不锁链首 → 每日刷新档照常顶头 ─────────────
const s3 = runShadow({ order: [OK_TIER, QUAR_TIER, DEAD_TIER], pinHeads: false });
check('场景3 影子报告可解析', !!s3);
if (s3) {
  check('场景3 门禁通过', s3.guardBlocked === false);
  check('场景3 每日刷新档仍顶头（防一刀切沉底）', s3.chains.every((c) => c.target[0] === QUAR_TIER), heads(s3));
}

// ── 场景 4（反向对照）：链序已最优 + 锁链首 → 不许抖动 ───────────────────
const s4 = runShadow({ order: [OK_TIER, QUAR_TIER, DEAD_TIER], pinHeads: true });
check('场景4 影子报告可解析', !!s4);
if (s4) {
  check('场景4 链序已最优时不抖动（changed=false）', s4.chains.every((c) => c.changed === false), heads(s4));
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 影子目录清不掉不影响结论 */ }

console.log(`\n结果：通过 ${pass} / 失败 ${fail}\n`);
process.exitCode = fail ? 1 : 0;
