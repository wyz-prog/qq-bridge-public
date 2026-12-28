#!/usr/bin/env node
/**
 * 发布前硬闸（2026-12-24）。
 *
 * 为什么要它：导出器（oss-export.mjs）已经保证"导出的这一份是干净的"，
 * 但**发布动作发生在导出之后**——谁在导出目录里敲一句 `npm publish`，
 * 就没有任何东西再看一眼了。社区口径一致（npm 官方安全文档 / OWASP NPM 速查 /
 * safeguard 指南）：npm 打包的是"目录里没被 ignore 的一切"，靠人肉记性必漏，
 * 正确做法是 files 白名单 + 发布前先看真实 tarball，把检查挂在 prepublishOnly 上。
 *
 * 它查五件事（任何一条不过就 exit 1，发布中止）：
 *   ① package.json 有非空 files 白名单（没白名单 = npm 用默认规则，最容易带上私料）
 *   ② npm pack --dry-run 的真实清单里没有危险档名（.npmrc、.env 系列、.key、.pem、id_rsa、.git）
 *   ③ main / bin / exports 指向的每个文件都真的在清单里（"装上去 require 不到"是发布事故）
 *   ④ 清单里每个文本文件逐个扫私料：本机用户名/用户目录/绝对路径/带上下文的 9-10 位号/
 *      密钥前缀/内网地址。规则按"带上下文才算"设计，避免裸数字把闸冲垮
 *   ⑤ 若同仓有 scripts/privacy-scan.mjs，再叠一层它的规则（--root=<包目录>，不带 baseline）
 *
 * 用法：
 *   node scripts/publish-guard.mjs                # 扫 packages/* 下每个包
 *   node scripts/publish-guard.mjs --pkg=<目录>   # 只扫一个包（prepublishOnly 用这个形态）
 *   node scripts/publish-guard.mjs --json         # 机读
 *
 * 退出码：0 = 全部通过；1 = 有拦截项；2 = 环境问题（没装 npm / 目录不存在）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (n) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : null;
};
const asJson = argv.includes('--json');
const HERE = path.dirname(fileURLToPath(import.meta.url));

const user = (() => { try { return String(os.userInfo().username || ''); } catch { return ''; } })();
const home = os.homedir();

/** 危险档名：这些东西一旦进包就是事故，不看内容直接拦。 */
const DANGER_NAME_RE = /(^|\/)(\.npmrc|\.env(\.[\w-]+)?|\.netrc|id_(rsa|ed25519|ecdsa)|\.git|\.ssh)(\/|$)|\.(key|pem|p12|pfx)$/i;
/** 允许的占位（文档/示例里写死的假值）。 */
const ALLOW = [/\b12345678\b/, /C:[\\/]Users[\\/]user\b/, /your-org/, /example\.com/];

/** 内容规则：全部"带上下文才算"，裸数字不拦（否则源码里的常量会把闸冲垮）。 */
function contentRules() {
  const rules = [];
  if (user) {
    rules.push({ id: '本机用户名', re: new RegExp(`(?<![0-9A-Za-z_])${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9A-Za-z_])`, 'g') });
  }
  if (home) {
    rules.push({ id: '本机用户目录', re: new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\/g, '[\\\\/]'), 'g') });
  }
  rules.push({ id: '带上下文的 QQ/群号', re: /(?:group|private|qq|QQ|群号|QQ号|uin)[:：=\s]*\d{9,10}\b/g });
  rules.push({ id: '密钥前缀', re: /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/g });
  rules.push({ id: '私钥块', re: /-----BEGIN (?:RSA |OPENSSH |EC |PGP )?PRIVATE KEY-----/g });
  rules.push({ id: 'npm token 赋值', re: /_authToken\s*=\s*\S+/g });
  // 只拦 RFC1918 私网段；127.0.0.1/localhost 是回环、不含任何可归属身份信息，社区 secret 扫描同口径
  // （snagsniffer：private ranges included, except loopback ... which name no host anyone owns），文档示例里常见，不再误拦。
  rules.push({ id: '内网地址', re: /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g });
  // 只拦"含个人标识"的路径：盘符本身不是私料（社区同口径——/srv/tools\git.exe 这种工具候选路径
  // 既不含用户名也不含个人目录，写死它是环境约定，不是泄漏）。真正的私料是带用户名的
  // /home/user\…，那一类已由上面的「本机用户目录」「本机用户名」两条动态规则拦住。
  return rules;
}

const TEXT_EXT = /\.(mjs|cjs|js|json|md|txt|yml|yaml|sh|ps1|ts|map)$/i;

/** 跑 npm pack --dry-run，拿真实 tarball 清单。 */
function packList(pkgDir) {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: pkgDir, encoding: 'utf8', shell: process.platform === 'win32', timeout: 120000,
  });
  if (r.status !== 0) return { error: `npm pack 失败（exit=${r.status}）：${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' / ')}` };
  try {
    const out = JSON.parse(r.stdout);
    const first = Array.isArray(out) ? out[0] : out;
    return { files: (first?.files || []).map((f) => f.path).filter(Boolean) };
  } catch (error) {
    return { error: `npm pack 输出解析不了：${error?.message ?? error}` };
  }
}

/** 入口字段里所有"指向文件"的路径。 */
function entryTargets(pj) {
  const out = new Set();
  const add = (v) => { if (typeof v === 'string' && v.trim()) out.add(v.replace(/^\.\//, '')); };
  add(pj.main); add(pj.module); add(pj.types); add(pj.typings);
  if (typeof pj.bin === 'string') add(pj.bin);
  else if (pj.bin && typeof pj.bin === 'object') Object.values(pj.bin).forEach(add);
  const walk = (v) => {
    if (typeof v === 'string') add(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  if (pj.exports) walk(pj.exports);
  return [...out].filter((t) => /\.[a-z]+$/i.test(t) && !t.includes('*'));
}

/** ⑥ bin 入口真跑一次 --help：必须 exit 0 且真的打了东西（对外包的第一句对话）。
 *  必须直接 node 跑入口、不经 npx：npx 会把 `--help` 当自己的参数截走，包根本没收到，
 *  复测会得到「0 行输出」的假阴性（2026-12-25 实测：tarball 直跑 14 行，npx 跑 0 行）。
 *  要核 npm 上那一版，就 `npm pack <pkg>@<ver>` 解包后直跑，别用 npx。 */
function helpCheck(pkgDir, pj) {
  const bins = typeof pj.bin === 'string'
    ? [pj.bin]
    : (pj.bin && typeof pj.bin === 'object' ? Object.values(pj.bin) : []);
  const out = [];
  for (const rel of bins) {
    const abs = path.join(pkgDir, rel);
    if (!fs.existsSync(abs)) {
      out.push({ level: 'block', id: `bin 指向的文件不存在：${rel}`, where: pj.name });
      continue;
    }
    // 审查建议 8cb5e0d（两条收进一处）：①补 windowsHide，别在桌面弹黑窗（仓库 spawn 规范同 src/）；
    // ②timeout / ENOENT 这类「根本没跑起来」原来和「跑起来了但退出码非 0」混在同一个分支，
    // 报错只说 exit=null，看不出是被超时杀掉还是文件不是可执行的 —— 带上 r.error 的 code 才能定性。
    const r = spawnSync(process.execPath, [abs, '--help'], { cwd: pkgDir, encoding: 'utf8', timeout: 60000, windowsHide: true });
    const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
    // 建议 acecae4（收低）：两个失败分支各算一遍同样的「前两行」，提上来共用一次。
    const tail = text.split('\n').slice(0, 2).join(' / ');
    if (r.error) {
      const code = r.error.code || r.error.message || 'unknown';
      out.push({ level: 'block', id: `bin 敲 --help 根本没跑起来（${code}）：${rel}${tail ? `：${tail}` : ''}`, where: `${pj.name}/${rel}` });
    } else if (r.status !== 0) {
      out.push({ level: 'block', id: `bin 敲 --help 没正常退出（exit=${r.status}）：${tail}`, where: `${pj.name}/${rel}` });
    } else if (text.length < 20) {
      out.push({ level: 'block', id: 'bin 敲 --help 什么都没打（对外用户第一句就问用法，静默=不可用）', where: `${pj.name}/${rel}` });
    }
  }
  return out;
}

/** ⑦ 未知参数必须非 0 退出，且要说一句人话：认不出来的 flag 不许静默按默认逻辑跑下去。 */
function unknownFlagCheck(pkgDir, pj) {
  const bins = typeof pj.bin === 'string'
    ? [pj.bin]
    : (pj.bin && typeof pj.bin === 'object' ? Object.values(pj.bin) : []);
  const out = [];
  const BOGUS = '--pg-unknown-flag-probe';
  for (const rel of bins) {
    const abs = path.join(pkgDir, rel);
    if (!fs.existsSync(abs)) continue; // ③ 与 ⑥ 已经报过「文件不在/跑不起来」
    const r = spawnSync(process.execPath, [abs, BOGUS], { cwd: pkgDir, encoding: 'utf8', timeout: 60000 });
    const text = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (r.status === 0) {
      out.push({ level: 'block', id: `bin 对未知参数 ${BOGUS} 静默当没看见（exit 0）：认不出来的参数必须报错，否则用户敲错一个字母就会按默认逻辑跑一遍`, where: `${pj.name}/${rel}` });
    } else if (!text) {
      out.push({ level: 'block', id: `bin 对未知参数 ${BOGUS} 非 0 退出但一句话没说（exit=${r.status}）：至少要打一句「不认识这个参数」`, where: `${pj.name}/${rel}` });
    }
  }
  return out;
}

function scanOne(pkgDir) {
  const findings = [];
  const pjPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pjPath)) return { pkg: pkgDir, findings: [{ level: 'block', id: '缺 package.json', where: pkgDir }] };
  let pj;
  try { pj = JSON.parse(fs.readFileSync(pjPath, 'utf8')); } catch (e) {
    return { pkg: pkgDir, findings: [{ level: 'block', id: `package.json 解析失败：${e.message}`, where: pkgDir }] };
  }

  // ① files 白名单
  if (!Array.isArray(pj.files) || !pj.files.length) {
    findings.push({ level: 'block', id: '没有 files 白名单（npm 会用默认规则，最容易把私料带出去）', where: `${pj.name}/package.json` });
  }

  // ② 真实 tarball 清单
  const packed = packList(pkgDir);
  if (packed.error) {
    findings.push({ level: 'block', id: packed.error, where: `${pj.name}` });
    return { pkg: pj.name, findings, files: [] };
  }
  const files = packed.files;
  for (const f of files) {
    if (DANGER_NAME_RE.test(f)) findings.push({ level: 'block', id: `危险档名会被发布：${f}`, where: pj.name });
  }

  // ③ 入口文件必须真的在包里
  for (const t of entryTargets(pj)) {
    if (!files.includes(t)) findings.push({ level: 'block', id: `入口指向的文件没被打进包：${t}（装上会 require 不到）`, where: pj.name });
  }

  // ⑥ bin 入口真跑一次 --help（2026-12-25 补）。①②③④ 管的是「包里有什么」，管不住
  // 「装上以后第一句话怎么答」。2026-12-25 用 npx 从 npm 实装六个包时踩到三种形态：
  //   A 敲 --help 直接跑默认逻辑、报一屏看不懂的错（coverage-ratchet / test-teeth）；
  //   B 敲 --help 静默什么都不打、exit 0（privacy-scan）；
  //   C help 里自称内部脚本名（spawn-safety 写 node check-spawn-usage.mjs、json-parse-gate 写 json-gate），
  //     用户照着抄根本敲不出来。三种都过得了静态检查，只有真跑一次才现形。
  findings.push(...helpCheck(pkgDir, pj));

  // ⑦ 未知参数不许静默（2026-12-25 补）。⑥ 管「敲 --help 会不会说话」，这一项管另一面：
  // 敲了个**不认识的**参数，会不会照样按默认逻辑干下去。这正是「想先看用法、敲了 --help，
  // 结果把全量推到公开仓」那类事故的同源根因——参数解析静默过滤未知项，剩下的默认值成立，
  // 于是用户以为在问用法、程序以为在干活。判据：喂一个绝不存在的 flag，必须非 0 退出。
  findings.push(...unknownFlagCheck(pkgDir, pj));

  // ④ 内容扫描（只扫会真的发出去的文件）
  const rules = contentRules();
  for (const f of files) {
    if (!TEXT_EXT.test(f)) continue;
    const abs = path.join(pkgDir, f);
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const lines = text.split('\n');
    for (const rule of rules) {
      lines.forEach((line, i) => {
        if (ALLOW.some((re) => re.test(line))) return;
        rule.re.lastIndex = 0;
        if (rule.re.test(line)) findings.push({ level: 'block', id: `内容命中「${rule.id}」`, where: `${pj.name}/${f}:${i + 1}` });
      });
    }
  }

  return { pkg: pj.name, files, findings };
}

/** ⑤ 叠一层本仓 privacy-scan（若存在），对包目录跑一次、不带 baseline。 */
function privacyScan(pkgDir, pkgName) {
  const scanPath = path.join(HERE, 'privacy-scan.mjs');
  if (!fs.existsSync(scanPath)) return { skipped: '没找到 scripts/privacy-scan.mjs' };
  const r = spawnSync(process.execPath, [scanPath, `--root=${pkgDir}`], { encoding: 'utf8', timeout: 180000 });
  if (r.status === 0) return { ok: true };
  const lines = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').filter((l) => l.includes('新增') || l.includes('→'));
  return { ok: false, detail: lines.slice(0, 6), pkg: pkgName };
}

function main() {
  const one = argOf('pkg');
  const targets = one ? [path.resolve(one)] : (() => {
    const base = path.resolve(HERE, '..', 'packages');
    if (!fs.existsSync(base)) return [];
    return fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(base, d.name, 'package.json')))
      .map((d) => path.join(base, d.name));
  })();

  if (!targets.length) {
    console.error('[publish-guard] 没找到任何要检查的包（缺 packages/*/package.json）');
    process.exit(2);
  }

  const results = targets.map((dir) => {
    const r = scanOne(dir);
    const extra = privacyScan(dir, r.pkg);
    if (extra.ok === false) r.findings.push({ level: 'block', id: `privacy-scan 报新增：${(extra.detail || []).join(' / ')}`, where: r.pkg });
    return r;
  });

  const blocked = results.flatMap((r) => r.findings);
  if (asJson) {
    console.log(JSON.stringify({ ok: blocked.length === 0, results }, null, 2));
  } else {
    for (const r of results) {
      const n = r.findings.length;
      console.log(`${n ? '✘' : '✓'} ${r.pkg}：${(r.files || []).length} 个文件${n ? `，${n} 条拦截` : ''}`);
      for (const f of r.findings) console.log(`    · [${f.level}] ${f.id}${f.where ? `  ← ${f.where}` : ''}`);
    }
    console.log(blocked.length ? `\n[publish-guard] 拦下 ${blocked.length} 条，发布中止` : '\n[publish-guard] 全部通过，可以发布');
  }
  process.exit(blocked.length ? 1 : 0);
}

main();
