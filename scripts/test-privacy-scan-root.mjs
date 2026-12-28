#!/usr/bin/env node
/**
 * privacy-scan 默认搜索根的回归（2026-12-27）。
 *
 * 现场：`scripts/privacy-scan.mjs` 把默认 ROOT 写成 `path.resolve(__dirname, '..')`。
 * 在主仓里跑，那一级正好是仓库根，一切正常；但装成 npm 包后它是 `node_modules/privacy-scan`，
 * 于是 `npx privacy-scan` **扫的是包自己**：8 个文件、✅ 没有新增敏感信息、exit 0。
 * 实测用一个干净目录、里面只放一行 `-----BEGIN … PRIVATE KEY-----`，照样绿 —— 这就是「装完第一跑就骗你」。
 *
 * 所以本测试**必须模拟 npm 布局**（脚本在包目录里、用户仓库在别处），否则它测的永远是「主仓内跑」那种正常情况。
 * 做法：把 privacy-scan.mjs 与 lib/ 拷进 `<tmp>/pkg/src/`，把 user 仓建在 `<tmp>/repo/`，cwd 指向 repo。
 *
 * 判据（修好才成立）：
 *  ① 包布局下、不传 --root、仓里有一行私钥头 → exit 1，且「扫描文件数：1」（是那个仓，不是包自己）。
 *  ② 默认根落在「package.json 的 name 是 privacy-scan」的目录（cwd 就是包目录、且不在 git 仓里）
 *     → exit 2（防复发判据真的会拦）；显式 --root 指同一目录不拦（发布闸要用这条路）。
 *  ③ cwd 不在任何 git 仓里时不冒出「搜索根是本包自身」（退回 cwd，不误伤）。
 *
 * 跑：node scripts/test-privacy-scan-root.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';
import { pickLang, ruleLabel } from './lib/privacy-lang.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NODE = process.execPath;

let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { console.log(`  ✓ ${name}`); return; }
  failed += 1;
  console.log(`  ✗ ${name}${detail ? `  — ${detail}` : ''}`);
};

const run = (scan, args, cwd) => spawnSync(NODE, [scan, ...args], { cwd, encoding: 'utf8', windowsHide: true });

// 探针内容用拼接构造，不写字面量：字面量私钥头会让「断言本机事实必须收口」那类闸误判。
const PEM_HEAD = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');

// ── 造 npm 布局：<tmp>/pkg/{package.json,src/privacy-scan.mjs,src/lib/*}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-root-'));
const pkg = path.join(tmp, 'pkg');
const pkgSrc = path.join(pkg, 'src');
fs.mkdirSync(pkgSrc, { recursive: true });
fs.copyFileSync(path.join(HERE, 'privacy-scan.mjs'), path.join(pkgSrc, 'privacy-scan.mjs'));
fs.cpSync(path.join(HERE, 'lib'), path.join(pkgSrc, 'lib'), { recursive: true });
fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'privacy-scan', version: '0.0.0' }));
const SCAN = path.join(pkgSrc, 'privacy-scan.mjs');

// ── 用户仓：git init + 一行私钥头
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo, { recursive: true });
fs.writeFileSync(path.join(repo, 'leak.js'), `const p = "${PEM_HEAD}";\n`);
let repoReady = true;
{
  const g = spawnSync(gitBin(), ['init', '-q'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  if (g.status !== 0) {
    // 不 exit 0：②③ 不依赖 git，照样能验；只是 ① 这组判不了，标 SKIP 继续往下跑
    repoReady = false;
    console.log(`SKIP ①：临时目录里 git init 失败（${String(g.stderr || '').trim()}），跳过依赖 git 的那组断言`);
  } else {
    spawnSync(gitBin(), ['add', 'leak.js'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  }
}

// ① 包布局 + 不传 --root（依赖 git：没有仓就无从验证「扫的是 cwd 那个仓」）
if (repoReady) {
  const r1 = run(SCAN, [], repo);
  const out1 = String(r1.stdout || '');
  check('包布局下、仓里有一行私钥头、不传 --root，退出码是 1', r1.status === 1, `实际 exit=${r1.status}；stdout=${out1.trim().slice(0, 200)}`);
  check('扫到的是 cwd 这个仓（1 个文件），不是包自己（8 个）', /扫描文件数：1\b/.test(out1), out1.trim().split('\n')[1] || '');
  check('命中行报出私钥头规则', /私钥头/.test(out1), '');
}

// ② --root 指向「本包名」的目录 → 必须 exit 2
const fake = path.join(tmp, 'fake-pkg');
fs.mkdirSync(fake, { recursive: true });
fs.writeFileSync(path.join(fake, 'package.json'), JSON.stringify({ name: 'privacy-scan', version: '0.0.0' }));
fs.writeFileSync(path.join(fake, 'x.js'), `const p = "${PEM_HEAD}";\n`);
const r2 = run(SCAN, [], fake);
check('默认根落在本包目录时退出码是 2（防复发判据生效）', r2.status === 2, `实际 exit=${r2.status}`);
// 显式 --root 指同一目录 = 调用方的正当用途（publish-guard 就是这样扫包目录的），不能拦
const r2b = run(SCAN, [`--root=${fake}`], repo);
check('显式 --root 指向包目录时照扫：里面有私钥头就是 exit 1，不是 2', r2b.status === 1, `实际 exit=${r2b.status}`);

// ③ cwd 不在任何 git 仓里 → 退回 cwd，不报「本包自身」
const plain = path.join(tmp, 'plain');
fs.mkdirSync(plain, { recursive: true });
const r3 = run(SCAN, [], plain);
check('非 git 目录里不会误报「搜索根是本包自身」', !/本包自身/.test(String(r3.stderr || '')), String(r3.stderr || '').trim().slice(0, 160));

// ④ 语言选择与规则名翻译（--lang=en 是 Show HN 的前置：英文读者第一跑要看得懂）
check('pickLang：默认中文，--lang=en 与环境变量都能切英文', pickLang([], {}) === 'zh' && pickLang(['--lang=en'], {}) === 'en' && pickLang([], { PRIVACY_SCAN_LANG: 'en_US' }) === 'en', '');
check('ruleLabel：只翻显示名，中文原名原样返回（指纹按原名算，不能动）', ruleLabel('私钥头', 'zh') === '私钥头' && ruleLabel('私钥头', 'en') === 'Private key header', '');

// 临时目录用完就清：每跑一次留一个 ps-root-* 在 temp 里，攒久了没人分得清该不该删
fs.rmSync(tmp, { recursive: true, force: true });

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
