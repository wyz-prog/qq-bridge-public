#!/usr/bin/env node
/**
 * dsh-upgrade-gate.mjs — 升级前闸门：当前已装插件能不能吃下目标版本（2026-12-13）
 *
 * 为什么要有它：
 *   12-13 升 0.3.0-rc.1 后窗口能开、世界全丢——dsh-world 的 peerDependencies 上限是 <0.3.0-0。
 *   这类失败在「装完才发现」，代价是回滚 + 重装 pnpm + 十几分钟。本脚本把判断挪到升级前：
 *   读每个已装插件的 peerDependencies / engines.dsh，对照目标版本，列出谁能升、谁会被跳过。
 *
 * 只读，不改任何文件。
 *
 * 用法：
 *   node scripts/dsh-upgrade-gate.mjs                         # 对照 npm 上最新 dsh 版本
 *   node scripts/dsh-upgrade-gate.mjs --target=0.3.0-rc.1     # 指定目标版本
 *   node scripts/dsh-upgrade-gate.mjs --json
 * 退出码：0 全部兼容 / 1 有部分插件被跳过 / 2 有关键插件阻塞
 */
import fs from 'node:fs';
import path from 'node:path';

const PROFILE = process.env.DSH_PROFILE_DIR || '/home/user\\.dsh\\profiles\\desktop';
const argOf = (n, d) => {
  const i = process.argv.indexOf(n);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const inl = process.argv.find(a => a.startsWith(n + '='));
  return inl ? inl.slice(n.length + 1) : d;
};
const JSON_OUT = process.argv.includes('--json');

/* ---- 最小 semver ---- */
const parse = (v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v).trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] };
};
const cmp = (a, b) => {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] - b[k];
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (+x !== +y) return +x - +y; continue; }
    if (nx !== ny) return nx ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};
const satisfies = (version, range) => {
  const v = parse(version);
  if (!v) return null; // 无法判断
  return range.split('||').some(alt => {
    const parts = alt.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return true;
    return parts.every(p => {
      if (p === '*' || p === 'latest') return true;
      let op = '=', body = p;
      const m = /^(>=|<=|>|<|=|~|\^)?(.*)$/.exec(p);
      if (m && m[1]) { op = m[1]; body = m[2]; }
      if (/^\d+$/.test(body)) body = body + '.x';
      if (/\.x$/.test(body)) {
        const seg = body.split('.').filter(s => s !== 'x').map(Number);
        const lo = { major: seg[0] ?? 0, minor: seg[1] ?? 0, patch: 0, pre: [] };
        const hi = { major: seg[0] ?? 0, minor: (seg[1] ?? 0) + (seg[1] === undefined ? 0 : 1), patch: 0, pre: [] };
        if (seg[1] === undefined) { hi.minor = 0; hi.major = (seg[0] ?? 0) + 1; }
        return cmp(v, lo) >= 0 && cmp(v, hi) < 0;
      }
      const t = parse(body);
      if (!t) return true;
      if (op === '>=') return cmp(v, t) >= 0;
      if (op === '<=') return cmp(v, t) <= 0;
      if (op === '>') return cmp(v, t) > 0;
      if (op === '<') return cmp(v, t) < 0;
      if (op === '=') return cmp(v, t) === 0;
      if (op === '~' || op === '^') {
        if (cmp(v, t) < 0) return false;
        if (op === '~') return v.major === t.major && v.minor === t.minor;
        if (t.major > 0) return v.major === t.major;
        if (t.minor > 0) return v.major === 0 && v.minor === t.minor;
        return v.major === 0 && v.minor === 0 && v.patch === t.patch;
      }
      return true;
    });
  });
};

/* ---- 目标版本 ---- */
let target = argOf('--target', null);
let targetSrc = 'arg';
if (!target) {
  try {
    const r = await fetch('https://registry.npmjs.org/@deepseek-ai%2Fdsh', { signal: AbortSignal.timeout(15000) });
    const j = await r.json();
    target = j['dist-tags']?.latest || null;
    targetSrc = 'npm latest';
  } catch { targetSrc = 'unknown'; }
}

/* ---- 收集插件 ---- */
const nm = path.join(PROFILE, 'node_modules');
const plugins = [];
const seen = new Set();
const consider = (name) => {
  if (!name || seen.has(name)) return;
  // 官方内置包（@deepseek-ai/*）由宿主自己带，版本随宿主走，不参与闸门判断。
  if (name.startsWith('@deepseek-ai/')) return;
  const dir = name.startsWith('@') ? path.join(nm, ...name.split('/')) : path.join(nm, name);
  const pj = path.join(dir, 'package.json');
  if (!fs.existsSync(pj)) return;
  seen.add(name);
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(pj, 'utf8')); } catch { return; }
  const peers = pkg.peerDependencies || {};
  // cordis 的版本号体系（4.x）与 dsh 版本（0.2/0.3）不同轴，拿目标 dsh 版本去套会全假阳性，单独放。
  const dshPeers = Object.entries(peers).filter(([k]) => k.startsWith('@deepseek-ai/dsh'));
  const cordisPeers = Object.entries(peers).filter(([k]) => k.startsWith('@deepseek-ai/cordis'));
  const engines = pkg.engines?.dsh || null;
  if (!dshPeers.length && !engines && !cordisPeers.length) return;
  plugins.push({ name, version: pkg.version || '?', dshPeers, cordisPeers, engines });
};
try {
  let profilePkg = {};
  try { profilePkg = JSON.parse(fs.readFileSync(path.join(PROFILE, 'package.json'), 'utf8')); } catch { /* ignore */ }
  for (const b of profilePkg.dsh?.profile?.bundles || []) consider(b);
  for (const d of fs.readdirSync(nm, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    if (d.name.startsWith('@')) {
      for (const s of fs.readdirSync(path.join(nm, d.name), { withFileTypes: true })) {
        if (s.isDirectory()) consider(`${d.name}/${s.name}`);
      }
    } else if (d.name.startsWith('dsh-') || d.name.startsWith('deepseek-')) consider(d.name);
  }
} catch (e) {
  console.error('扫描 profile 失败：', e.message);
  process.exit(2);
}

/* ---- 判定 ---- */
const rows = plugins.map(p => {
  const bad = [];
  for (const [k, range] of p.dshPeers) {
    if (!target) continue;
    const ok = satisfies(target, range);
    if (ok === false) bad.push(`${k}@${range}`);
  }
  if (p.engines && target) {
    const ok = satisfies(target, p.engines);
    if (ok === false) bad.push(`engines.dsh@${p.engines}`);
  }
  // cordis 只能对照当前已装版本检查，升级后会不会变需要看官方说明，标为「待确认」而不是阻塞。
  const cordisNote = p.cordisPeers.length ? `cordis 约束 ${p.cordisPeers.map(([, r]) => r).join(' | ')}（升级后需重查）` : null;
  return { name: p.name, version: p.version, blockers: bad, cordisNote, ok: bad.length === 0 };
});
const blocked = rows.filter(r => !r.ok);
const critical = blocked.filter(r => /world|qq|bridge|cost|memory|purr/i.test(r.name));

if (JSON_OUT) {
  console.log(JSON.stringify({ target, targetSrc, total: rows.length, blocked, ok: rows.length - blocked.length }, null, 2));
} else {
  console.log(`目标版本 ${target ?? '未知'}（${targetSrc}），已装带 dsh 约束的插件 ${rows.length} 个`);
  if (!target) console.log('拿不到目标版本，只列插件约束。');
  else if (!blocked.length) console.log('全部兼容，可以升。');
  else {
    console.log(`\n会被跳过的插件 ${blocked.length} 个：`);
    for (const b of blocked) console.log(`- ${b.name}@${b.version} → ${b.blockers.join('；')}`);
    if (critical.length) console.log(`\n其中关键插件（world/qq/记忆类）：${critical.map(c => c.name).join('、')}`);
  }
}
process.exit(!target ? 0 : critical.length ? 2 : blocked.length ? 1 : 0);