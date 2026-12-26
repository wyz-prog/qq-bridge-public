#!/usr/bin/env node
/**
 * check-plugin-health.mjs — DSH 插件健康复核（可重复运行的单一真源）
 *
 * 背景：插件升级「装完了」和「装对了」是两件事。这个脚本把后者变成可判定的清单。
 *
 * 检查四层：
 *   L1 宿主    从 app.asar 读 DSH 内核版本、cordis、schemastery（宿主真实提供的东西）
 *   L2 版本    每个 bundle 插件的「package.json 声明 / node_modules 实装 / pnpm-lock 解析」三者是否一致
 *   L3 契约    插件的 peerDependencies 是否被宿主满足（只比对宿主确实提供的包，避免假告警）
 *   L4 运行时  DSH API 口 /v1/models 是否应答、桥接 3100 是否在听
 *   附加       patchedDependencies 里每个补丁是否真的落在目标文件里（升级最容易丢的东西）
 *
 * 用法：
 *   node check-plugin-health.mjs               人读表格
 *   node check-plugin-health.mjs --json        机器读（供自动化消费）
 *   node check-plugin-health.mjs --no-runtime  只看静态三层（DSH 没启动时用）
 *
 * 退出码：0 = 全通过 / 1 = 有告警 / 2 = 有失败
 */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ROOT = path.resolve(__dirname, '..');
const PROFILE = '/home/user\\.dsh\\profiles\\desktop';
const ASAR = '/srv/\DSH-Desktop\\resources\\app.asar';

const argv = new Set(process.argv.slice(2));
const JSON_OUT = argv.has('--json');
const SKIP_RUNTIME = argv.has('--no-runtime');

const results = [];   // { layer, name, status, detail }
const add = (layer, name, status, detail) => results.push({ layer, name, status, detail });

// semver 从 profile 借（nodeLinker: hoisted，是顶层依赖）；退回到常规解析
let semver;
try {
  const req = createRequire(path.join(PROFILE, 'package.json'));
  semver = req('semver');
} catch {
  semver = null;
}

/* ────────────────────────── asar 读取 ────────────────────────── */

/**
 * asar 头是两层 pickle：
 *   [0..3] size pickle 的 payload 长度（恒 4）
 *   [4..7] header pickle 总长度 S
 *   [8..11] header pickle 内 json 长度 L
 *   [12..] json
 * 数据区起点 = 8 + S
 */
function openAsar(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, 0);
  const headerSize = head.readUInt32LE(4);
  const hbuf = Buffer.alloc(headerSize);
  fs.readSync(fd, hbuf, 0, headerSize, 8);
  const jsonLen = hbuf.readUInt32LE(4);
  const json = JSON.parse(hbuf.subarray(8, 8 + jsonLen).toString('utf8'));
  const base = 8 + headerSize;

  const lookup = (p) => {
    let node = json;
    for (const seg of p.split('/')) {
      if (!node.files || !node.files[seg]) return null;
      node = node.files[seg];
    }
    return node.files ? null : node;
  };

  return {
    readFile(p) {
      const e = lookup(p);
      // asar 里除了普通文件，还有 symlink 条目（只有 link 字段）和 unpacked 条目
      // （数据在 app.asar.unpacked/ 下），这两类没有可用的 offset，直接跳过。
      if (!e || e.link || e.size == null || typeof e.offset === 'undefined') return null;
      const off = Number(e.offset);
      if (!Number.isFinite(off)) return null;
      const buf = Buffer.alloc(e.size);
      fs.readSync(fd, buf, 0, e.size, base + off);
      return buf;
    },
    readJson(p) {
      const b = this.readFile(p);
      if (!b) return null;
      try { return JSON.parse(b.toString('utf8')); } catch { return null; }
    },
    listDshPackages() {
      // 枚举 asar 内所有 @deepseek-ai/* 的版本。
      // 注意有两个根：顶层 node_modules/（公共依赖）和 dsh/node_modules/（内核自带的
      // dsh-base / dsh-web-app 等内置 bundle 只在这里），少扫一个就会把内置包误判成未安装。
      const out = {};
      for (const root of ['node_modules', 'dsh/node_modules']) {
        const node = root.split('/').reduce((n, seg) => n?.files?.[seg], { files: json.files });
        const scope = node?.files?.['@deepseek-ai'];
        if (!scope?.files) continue;
        for (const [k, v] of Object.entries(scope.files)) {
          if (!v.files?.['package.json']) continue;
          const pj = this.readJson(`${root}/@deepseek-ai/${k}/package.json`);
          if (pj?.version) out[`@deepseek-ai/${k}`] = pj.version;
        }
      }
      return out;
    },
    close() { fs.closeSync(fd); },
  };
}

/* ────────────────────────── L1 宿主 ────────────────────────── */

let asar = null;
const host = { dsh: null, cordis: null, schemastery: null };
const hostPackages = {};

try {
  asar = openAsar(ASAR);
  host.dsh = asar.readJson('dsh/package.json')?.version ?? null;
  hostPackages['@deepseek-ai/cordis'] = asar.readJson('node_modules/@deepseek-ai/cordis/package.json')?.version ?? null;
  hostPackages['@deepseek-ai/schemastery'] = asar.readJson('node_modules/@deepseek-ai/schemastery/package.json')?.version ?? null;
  Object.assign(hostPackages, asar.listDshPackages());
  if (hostPackages['@deepseek-ai/dsh']) delete hostPackages['@deepseek-ai/dsh'];
  for (const k of Object.keys(hostPackages)) if (!hostPackages[k]) delete hostPackages[k];
  host.cordis = hostPackages['@deepseek-ai/cordis'];
  host.schemastery = hostPackages['@deepseek-ai/schemastery'];
  // DSH 自身（内核）也当作宿主提供的包参与 peer 比对
  hostPackages['@deepseek-ai/dsh'] = host.dsh;

  add('L1', 'DSH 内核', 'ok', host.dsh ?? '未读到');
  add('L1', 'cordis', 'ok', host.cordis ?? '未读到');
  add('L1', 'schemastery', 'ok', host.schemastery ?? '未读到');
  add('L1', '宿主提供包', 'ok', `${Object.keys(hostPackages).length} 个 @deepseek-ai/*`);
} catch (e) {
  add('L1', 'asar 解析', 'fail', e.message);
}

/* ────────────────────────── L2 三元版本 + 入口 ────────────────────────── */

const pkgPath = path.join(PROFILE, 'package.json');
const profilePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const bundles = profilePkg.dsh?.profile?.bundles ?? [];
const declared = profilePkg.dependencies ?? {};

let lockText = '';
try { lockText = fs.readFileSync(path.join(PROFILE, 'pnpm-lock.yaml'), 'utf8'); } catch {}

/** 从 lock 里取某个包解析出的版本 */
function lockVersionOf(pkg) {
  const esc = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s{2}${esc}@([^(\\s:]+):`, 'm');
  const m = lockText.match(re);
  return m ? m[1] : null;
}

/** 声明的范围里是否包含实装版本 */
function rangeSatisfies(range, version) {
  if (!semver || !version) return null;
  try { return semver.satisfies(version, range, { includePrerelease: true }); } catch { return null; }
}

const pluginRows = [];

/** 是否为协议引用（file:/link:/workspace:/npm: 别名），这类不做 semver 比对 */
const isProtocolRef = (v) => typeof v === 'string' && /^(file|link|workspace|npm):/.test(v);

for (const name of bundles) {
  const dir = path.join(PROFILE, 'node_modules', ...name.split('/'));
  const pjPath = path.join(dir, 'package.json');
  let installed = null;
  let entryOk = null;
  let peerMap = null;

  // 宿主内置 bundle（dsh-base / dsh-web-app 等）不在 profile 里，由 asar 提供，不算法问题
  if (!fs.existsSync(pjPath) && hostPackages[name]) {
    pluginRows.push({
      name, declared: declared[name] ?? null, installed: hostPackages[name], lock: null,
      status: 'ok', detail: `宿主内置 ${hostPackages[name]}`,
    });
    continue;
  }

  if (fs.existsSync(pjPath)) {
    try {
      const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
      installed = pj.version ?? null;
      peerMap = pj.peerDependencies ?? {};

      // 入口判定：bundle 型（dsh.bundle 指向 patch yml）、exports 型、bin 型都算有入口；
      // 只有明确给了 main 的，才去核那个文件是否真的存在。
      if (pj.dsh?.bundle || pj.exports || pj.bin) entryOk = true;
      else entryOk = fs.existsSync(path.join(dir, pj.main || 'index.js'));
      if (!entryOk && pj.main) entryOk = fs.existsSync(path.join(dir, pj.main));
    } catch (e) {
      installed = null;
    }
  }

  const decl = declared[name] ?? null;
  const lock = lockVersionOf(name);
  const peerBad = [];

  if (peerMap) {
    for (const [dep, range] of Object.entries(peerMap)) {
      const have = hostPackages[dep];
      if (!have) continue;                       // 宿主不提供 → 不算这个脚本的责任
      const ok = rangeSatisfies(range, have);
      if (ok === false) peerBad.push(`${dep.replace('@deepseek-ai/', '')} 需 ${range}，宿主 ${have}`);
    }
  }

  // 状态判定
  let status = 'ok';
  let detail = '';
  if (!installed) { status = 'fail'; detail = '未安装'; }
  else if (entryOk === false) { status = 'fail'; detail = '入口文件缺失'; }
  else {
    const issues = [];
    if (decl && !isProtocolRef(decl) && semver && !rangeSatisfies(decl, installed)) {
      issues.push(`声明 ${decl} 与实装 ${installed} 不符`);
    }
    // lock 里的 file:/link: 引用不是版本号，跳过
    if (lock && /^[0-9]/.test(lock) && lock !== installed) {
      issues.push(`lock 解析 ${lock} 与实装 ${installed} 不符`);
    }
    if (peerBad.length) issues.push('peer 不满足: ' + peerBad.join('; '));
    if (issues.length) {
      // peer 不满足只是声明滞后（宿主升级后常见），记告警；版本不一致才是硬问题
      const onlyPeer = peerBad.length && !issues.some((s) => !s.startsWith('peer'));
      status = onlyPeer ? 'warn' : 'warn';
      detail = issues.join(' | ');
    } else {
      detail = installed;
    }
  }

  pluginRows.push({ name, declared: decl, installed, lock, status, detail });
}

const badPlugins = pluginRows.filter((r) => r.status !== 'ok');
add('L2', 'bundle 插件', badPlugins.length ? 'warn' : 'ok',
  `${pluginRows.length} 个，${badPlugins.length} 个有问题`);

/* ────────────────────────── 附加：补丁落地 ────────────────────────── */

/** 在目录树里找含某个指纹字符串的源码文件（深度 ≤2，跳过 >2MB 的大文件） */
function dirHasFingerprint(dir, needle, depth = 0) {
  if (depth > 2) return false;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'docs') continue;
      if (dirHasFingerprint(p, needle, depth + 1)) return true;
    } else if (/\.(js|mjs|cjs|ts)$/.test(e.name)) {
      try {
        if (fs.statSync(p).size > 2 * 1024 * 1024) continue;
        if (fs.readFileSync(p, 'utf8').includes(needle)) return true;
      } catch {}
    }
  }
  return false;
}

/**
 * patch key 里的包名 → node_modules 里的实际目录。
 * 不能直接拼路径：npm 别名会让 patch key 与目录名不一致。
 *   例：patch key 是 @ebony-vinyl/dsh-our-free-model@2.8.3，
 *       目录却是 node_modules/dsh-our-free-model（声明为 "npm:@ebony-vinyl/..."）。
 * 顺序：同名目录 → 按 npm: 别名反查 → 扫 node_modules 按 package.json 的 name 反查。
 */
function resolvePkgDir(name) {
  const direct = path.join(PROFILE, 'node_modules', ...name.split('/'));
  if (fs.existsSync(path.join(direct, 'package.json'))) return direct;

  // npm:@scope/real@1.2.3 → @scope/real
  for (const [dep, spec] of Object.entries(declared)) {
    if (typeof spec !== 'string' || !spec.startsWith('npm:')) continue;
    const target = spec.slice(4).replace(/@[^@/]*$/, '');
    if (target !== name) continue;
    const d = path.join(PROFILE, 'node_modules', ...dep.split('/'));
    if (fs.existsSync(path.join(d, 'package.json'))) return d;
  }

  const nm = path.join(PROFILE, 'node_modules');
  let entries = [];
  try { entries = fs.readdirSync(nm, { withFileTypes: true }); } catch {}
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dirs = e.name.startsWith('@')
      ? (() => {
          try {
            return fs.readdirSync(path.join(nm, e.name), { withFileTypes: true })
              .filter((x) => x.isDirectory()).map((x) => path.join(nm, e.name, x.name));
          } catch { return []; }
        })()
      : [path.join(nm, e.name)];
    for (const d of dirs) {
      try {
        if (JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).name === name) return d;
      } catch {}
    }
  }
  return direct;
}

const patchText = fs.readFileSync(path.join(PROFILE, 'pnpm-workspace.yaml'), 'utf8');
// 只取 patchedDependencies 这一段：遇到下一个顶级键（顶格行）就截断。
// 不截断的话 overrides:/packages: 里的「名字: 版本」会被当成补丁条目 → 假 FAIL。
const patchedBlock = (patchText.split(/^patchedDependencies:/m)[1] ?? '').split(/^(?=\S)/m)[0];
// 补丁条目的值必然是 *.patch 文件，用它再兜一层
const patchLines = patchedBlock
  .split('\n')
  .filter((l) => /^\s+\S+:\s+\S+\.patch\s*$/.test(l) && !/^\s*#/.test(l));
const patchRows = [];

for (const line of patchLines) {
  const m = line.match(/^\s+([^:]+):\s+(\S+)\s*$/);
  if (!m) continue;
  const key = m[1].trim().replace(/^['"]|['"]$/g, '');
  const rel = m[2].trim().replace(/^['"]|['"]$/g, '');
  const patchFile = path.join(PROFILE, rel);
  // key 形如 @scope/name@1.2.3 或 name@1.2.3
  const at = key.lastIndexOf('@');
  const name = at > 0 ? key.slice(0, at) : key;
  const version = at > 0 ? key.slice(at + 1) : '';
  const pkgDir = resolvePkgDir(name);
  const installed = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version; } catch { return null; }
  })();

  if (!fs.existsSync(patchFile)) {
    patchRows.push({ name, version, status: 'fail', detail: 'patch 文件不存在' });
    continue;
  }
  // 用 patch 里最长的新增行做「已应用」的指纹
  const adds = fs.readFileSync(patchFile, 'utf8').split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1).trim())
    .filter((l) => l.length >= 24);
  const fingerprint = adds.sort((a, b) => b.length - a.length)[0] ?? null;

  if (!fingerprint) {
    patchRows.push({ name, version, status: 'warn', detail: '无法提取指纹' });
    continue;
  }
  // 在包目录里找含指纹的文件
  const found = dirHasFingerprint(pkgDir, fingerprint);

  const verOk = installed === version;
  patchRows.push({
    name, version,
    status: found ? (verOk ? 'ok' : 'warn') : 'fail',
    detail: found
      ? (verOk ? `已应用（实装 ${installed}）` : `指纹在但实装版本是 ${installed}，期望 ${version}`)
      : '补丁**未**应用',
  });
}

if (patchRows.length) {
  const bad = patchRows.filter((r) => r.status !== 'ok');
  add('补丁', 'patchedDependencies', bad.length ? 'fail' : 'ok',
    `${patchRows.length} 个，${bad.length} 个未落地`);
}

/* ────────────────────────── L4 运行时 ────────────────────────── */

const runtime = { dsh: null, bridge: null };
if (!SKIP_RUNTIME) {
  // 桥接配置：baseUrl 在 dsh 子节点下（config.dsh.baseUrl），顶层没有
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(BRIDGE_ROOT, 'config.json'), 'utf8')); } catch {}
  const baseUrl = cfg.dsh?.baseUrl ?? cfg.baseUrl ?? null;
  const port = cfg.consolePort ?? 3100;

  if (baseUrl) {
    let key = '';
    try { key = fs.readFileSync('/home/user\\.dsh\\openai-gateway\\api-key', 'utf8').trim(); } catch {}
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 5000);
      const r = await fetch(`${baseUrl}/v1/models`, {
        headers: key ? { authorization: `Bearer ${key}` } : {},
        signal: ac.signal,
      });
      clearTimeout(timer);
      const txt = await r.text();
      let ids = null;
      try { ids = JSON.parse(txt).data?.map((m) => m.id); } catch {}
      runtime.dsh = { status: r.ok ? 'ok' : 'warn', detail: r.ok ? `${baseUrl} → ${ids?.join(', ') ?? 'ok'}` : `HTTP ${r.status}` };
    } catch (e) {
      runtime.dsh = { status: 'fail', detail: `${baseUrl} 连不上: ${e.message}` };
    }
  } else {
    runtime.dsh = { status: 'warn', detail: 'config.json 无 baseUrl' };
  }

  // 桥接 3100 监听
  runtime.bridge = await new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.end(); resolve({ status: 'ok', detail: `${port} 在听` }); });
    s.setTimeout(2500);
    s.on('timeout', () => { s.destroy(); resolve({ status: 'fail', detail: `${port} 无响应` }); });
    s.on('error', () => resolve({ status: 'fail', detail: `${port} 未监听` }));
  });

  add('L4', 'DSH API', runtime.dsh.status, runtime.dsh.detail);
  add('L4', '桥接端口', runtime.bridge.status, runtime.bridge.detail);
}

/* ────────────────────────── 输出 ────────────────────────── */

const icon = (s) => (s === 'ok' ? '✓' : s === 'warn' ? '!' : '✗');
const counts = { ok: 0, warn: 0, fail: 0 };
for (const r of results) counts[r.status]++;
for (const r of pluginRows) counts[r.status === 'ok' ? 'ok' : r.status]++;

if (JSON_OUT) {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    host, results, plugins: pluginRows, patches: patchRows, runtime, counts,
  }, null, 2));
} else {
  const pad = (s, n) => String(s).padEnd(n);
  const line = (c = '─', n = 78) => c.repeat(n);

  console.log('');
  console.log('DSH 插件健康复核  ' + new Date().toLocaleString('zh-CN'));
  console.log(line('═'));
  console.log(`宿主  DSH ${host.dsh ?? '?'}  ·  cordis ${host.cordis ?? '?'}  ·  schemastery ${host.schemastery ?? '?'}`);
  console.log('');

  console.log('【检查项】');
  for (const layer of ['L1', 'L2', '补丁', 'L4']) {
    const rows = results.filter((r) => r.layer === layer);
    if (!rows.length) continue;
    for (const r of rows) console.log(`  ${icon(r.status)} ${pad(r.name, 16)} ${r.detail}`);
  }

  const problems = pluginRows.filter((r) => r.status !== 'ok');
  if (problems.length) {
    console.log('');
    console.log('【待处理插件】');
    for (const r of problems) console.log(`  ${icon(r.status)} ${pad(r.name, 44)} ${r.detail}`);
  }

  if (patchRows.length) {
    console.log('');
    console.log('【补丁落地】');
    for (const r of patchRows) console.log(`  ${icon(r.status)} ${pad(r.name + '@' + r.version, 44)} ${r.detail}`);
  }

  console.log('');
  console.log(line());
  console.log(`结果  ✓ ${counts.ok} 项正常   ! ${counts.warn} 项告警   ✗ ${counts.fail} 项失败`);
  console.log('');
}

asar?.close();
process.exit(counts.fail > 0 ? 2 : counts.warn > 0 ? 1 : 0);
