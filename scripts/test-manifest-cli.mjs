#!/usr/bin/env node
/**
 * test-manifest-cli —— 六个公开包的 manifest 必须有「接口」与「退出码」，且不能漂
 *
 * 为什么要有这个（2026-12-25，老大问「支持哪些接口」）：
 * README 里的 `## 接口` 段直接由 manifest 的 cli / exitCodes 渲染。手工维护的接口表一定会漂 ——
 * 改了个参数名、删了个 flag，README 还写着，用户照着敲报错就来开 issue。
 * 这里用「manifest 说的每个 --flag 必须在包里某个源文件中真的出现」把漂移变成提交前的红。
 *
 * 判据（三条，全绿才 exit 0）：
 *   M1 六个包都写了非空 cli 与 exitCodes
 *   M2 cli 里出现的每个 --flag（去掉 =<...> 与 | 分支）都能在 manifest.files 点名的源文件里找到
 *   M3 exitCodes 至少含一个以「0 =」开头的条目（退出码约定对使用者最重要）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAMES = ['privacy-scan', 'git-guards', 'coverage-ratchet', 'test-teeth', 'json-parse-gate', 'spawn-safety'];

let pass = 0;
let fail = 0;
const ok = (cond, msg, hint) => {
  if (cond) { pass += 1; console.log('  PASS ' + msg); }
  else { fail += 1; console.log('  FAIL ' + msg + (hint ? '（' + hint + '）' : '')); }
};

/** 从一条 cli 说明里抠出所有 --flag：`--only=eol|json` → ['--only']，`--help / -h` → ['--help','-h'] */
function flagsOf(line) {
  const out = new Set();
  for (const m of String(line).matchAll(/(?<![\w-])(--[a-z][a-z0-9-]*|-[a-z])(?![\w-])/gi)) out.add(m[1]);
  return [...out];
}

for (const name of NAMES) {
  const p = path.join(ROOT, 'plugins', name, 'manifest.json');
  let j;
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {
    ok(false, `${name} manifest 读不了/不是 JSON`, e.message);
    continue;
  }
  // M1
  const cli = Array.isArray(j.cli) ? j.cli : [];
  const codes = Array.isArray(j.exitCodes) ? j.exitCodes : [];
  ok(cli.length > 0, `${name} 写了接口清单（${cli.length} 条）`, 'manifest 缺 cli：README 的「## 接口」段会整段消失');
  ok(codes.length > 0, `${name} 写了退出码（${codes.length} 条）`, 'manifest 缺 exitCodes');
  // M3
  ok(codes.some((x) => /^\s*0\s*=/.test(String(x))), `${name} 退出码里有「0 = …」`, '使用者最先确认的就是「过」是什么码');

  // M2：把所有该包源文件拼起来，看每个 --flag 在不在
  let src = '';
  for (const rel of Object.keys(j.files || {})) {
    const f = path.join(ROOT, rel);
    if (fs.existsSync(f)) src += fs.readFileSync(f, 'utf8');
  }
  if (!src) { ok(false, `${name} 能读到源文件`, 'manifest.files 点名的文件一个都不存在'); continue; }
  const missing = [];
  for (const line of cli) {
    for (const flag of flagsOf(line)) {
      if (flag === '-h') continue;                 // 短写常在 argv 处理里合成，不单独断言
      // 2026-12-25 现场：一开始用 src.includes(flag)，把 --baseline 写成 --baselin 也照样绿 ——
      // 因为 '--baseline'.includes('--baselin') 成立（前缀包含）。必须带两侧边界。
      const re = new RegExp(`(?<![\\w-])${flag.replace(/-/g, '\\-')}(?![\\w-])`);
      if (!re.test(src)) missing.push(flag);
    }
  }
  ok(missing.length === 0, `${name} 接口表没漂（每个 --flag 源码里都在）`, missing.length ? '源码里找不到：' + [...new Set(missing)].join('、') : '');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
