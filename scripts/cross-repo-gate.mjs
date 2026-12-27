#!/usr/bin/env node
/**
 * 跨仓接口闸（2026-12-19，自动防线）。
 *
 * 自动防线剩下最实的一块：单仓的 git 闸看不见「隔壁那个仓变了」。本仓是宿主侧（D:/qq-bridge），
 * 真正跑在 DSH 里的是隔壁的 cordis 插件 dsh-qq-internal-bridge；插件升级了、接口改名了，
 * 本仓这边一个字的痕迹都没有，闸也照绿——这就是「跨仓串联判不出」。
 *
 * 做法不是去扫隔壁的代码（那会把两仓耦死），而是**钉接口**：
 *   docs/repo-links.json 声明每个耦合仓的路径 + 钉住的版本（package.json version）+ 钉住的 HEAD。
 * 判据三条：
 *   ① 路径在（盘改了/仓搬了 → 红，别静默跳过）；
 *   ② package.json 的 version 与钉的一致（不一致 = 隔壁升级了，本仓适配要跟进 → 红）；
 *   ③ HEAD 与钉的一致（不一致只提示，不红：隔壁自己提交是常态，但得知道它动了）。
 * 要接受新版本：`--sync` 重钉，并在提交说明里交代「插件版本 / 跨仓」。
 *
 * 用法：
 *   node scripts/cross-repo-gate.mjs            检查
 *   node scripts/cross-repo-gate.mjs --sync     把现在的版本/HEAD 重新钉上
 *   node scripts/cross-repo-gate.mjs --json
 *   node scripts/cross-repo-gate.mjs --root <dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const SPEC = 'docs/repo-links.json';

export function readSpec(root = '.') {
  const p = path.resolve(root, SPEC);
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const repos = Array.isArray(j) ? j : j.repos;
  if (!Array.isArray(repos)) throw new Error(`${SPEC} 缺 repos 数组`);
  return repos;
}

function gitOf(repoDir, args) {
  try {
    return execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  } catch {
    return '';
  }
}

export function pkgVersionOf(repoDir) {
  const f = path.join(repoDir, 'package.json');
  if (!fs.existsSync(f)) return null;
  try {
    return String(JSON.parse(fs.readFileSync(f, 'utf8')).version || '') || null;
  } catch {
    return null;
  }
}

/** 一条声明的判定：{id, ok, why, came: 实际, pinned: 钉住} */
export function checkRepo(repo) {
  const id = repo.id || repo.path;
  const dir = repo.path;
  if (!dir || !fs.existsSync(dir)) return { id, ok: false, why: `路径不存在：${dir}（仓搬了？盘没挂？）` };
  const got = { version: pkgVersionOf(dir), head: gitOf(dir, ['rev-parse', '--short', 'HEAD']) };
  const pin = repo.pin || {};
  const out = { id, ok: true, came: got, pinned: pin, notes: [] };
  if (pin.version && got.version !== pin.version) {
    out.ok = false;
    out.why = `package.json 版本 ${got.version ?? '（无）'} ≠ 钉住的 ${pin.version}——隔壁升级了，本仓适配要跟进`;
  }
  if (pin.head && got.head && pin.head !== got.head) {
    out.notes.push(`HEAD 从 ${pin.head} 走到 ${got.head}（只提示：隔壁自己的提交，知道它动了就行）`);
  }
  if (out.ok && !out.why) out.why = `版本 ${got.version ?? '—'} 与钉的一致`;
  return out;
}

/**
 * allowMissing：CI 用（v5.119）。隔壁仓长在本机磁盘上（D:/agent-data/...），GitHub Actions 里没有；
 * 路径不存在时本机要红（仓搬了/盘没挂），CI 里只记 SKIP 并打印出来——不静默跳过，也不假装对得上。
 * 版本漂了在任何环境下都是红：那说明本仓适配要跟进。
 */
export function runCheck({ root = '.', repos, allowMissing = false } = {}) {
  const list = repos || readSpec(root);
  const results = list.map((r) => {
    const res = checkRepo(r);
    if (allowMissing && !res.ok && /^路径不存在/.test(res.why || '')) {
      return { ...res, ok: true, skipped: true, why: `SKIP：${res.why}（CI 里没有隔壁仓，本机跑才算）` };
    }
    return res;
  });
  return {
    ok: results.every((r) => r.ok),
    total: results.length,
    bad: results.filter((r) => !r.ok),
    skipped: results.filter((r) => r.skipped),
    results,
  };
}

export function syncSpec(root = '.') {
  const list = readSpec(root);
  const next = list.map((r) => {
    const got = { version: pkgVersionOf(r.path), head: gitOf(r.path, ['rev-parse', '--short', 'HEAD']) };
    return { ...r, pin: { version: got.version, head: got.head } };
  });
  const p = path.resolve(root, SPEC);
  const cur = JSON.parse(fs.readFileSync(p, 'utf8'));
  const payload = Array.isArray(cur) ? next : { ...cur, repos: next };
  fs.writeFileSync(p, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return next;
}

function argOf(name, fallback) {
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

if (path.basename(process.argv[1] || '') === 'cross-repo-gate.mjs') {
  const root = argOf('--root', process.cwd());
  const json = process.argv.includes('--json');
  if (process.argv.includes('--sync')) {
    const next = syncSpec(root);
    console.log(`[跨仓] ✓ 已重钉 ${next.length} 个仓：${next.map((r) => `${r.id}@${r.pin.version}`).join('、')}`);
    process.exit(0);
  }
  let r;
  try {
    r = runCheck({ root, allowMissing: process.argv.includes('--ci') });
  } catch (e) {
    console.error(`[跨仓] 读不了 ${SPEC}：${e.message}`);
    process.exit(2);
  }
  if (json) console.log(JSON.stringify(r, null, 2));
  else if (r.ok) {
    console.log(`[跨仓] ✓ ${r.total} 个耦合仓的接口都对得上${r.skipped.length ? `（${r.skipped.length} 个在 CI 里跳过）` : ''}`);
    for (const x of r.results) {
      if (x.skipped) console.log(`  · ${x.id}：${x.why}`);
      for (const n of x.notes || []) console.log(`  · ${x.id}：${n}`);
    }
  } else {
    console.error(`[跨仓] ✗ ${r.bad.length}/${r.total} 个仓对不上：`);
    for (const b of r.bad) console.error(`  · ${b.id}：${b.why}`);
    console.error('  做法：确认隔壁这版接口兼容后，node scripts/cross-repo-gate.mjs --sync 重钉，并在 COMMIT_BATCH 里写清「插件版本 / 跨仓」。');
  }
  process.exit(r.ok ? 0 : 1);
}