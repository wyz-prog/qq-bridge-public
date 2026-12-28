#!/usr/bin/env node
// 脚本文件关联体检：钉死「.mjs 被 ShellExecute 交出去 → 落到编辑器」和「自发布包 bin 没 shebang」两类坑。
//
// 事由（2026-12-27 实锤）：跑一次 npx privacy-scan 就弹一次 Trae。链路是
//   npm cmd-shim 按 bin 首行 #! 决定 Windows shim 带不带 node → 没有 shebang 就写成「直接执行 .mjs」
//   → .mjs 不在 PATHEXT，cmd 执行不了就交 ShellExecute → 本机 .mjs 当时登记给 Trae CN → 每跑一次弹一次。
// 社区口径：npm 要求 bin 目标首行 `#!/usr/bin/env node`（Windows 内核不认 shebang，但 cmd-shim 读它来决定
//   .cmd/.ps1 里带不带 node）；文件关联按 MS Learn「文件类型」走 HKCU\Software\Classes\<ext>=ProgID
//   + ProgID\shell\open\command，HKEY_CLASSES_ROOT 只读不写。
// 判据：
//   1. 本机 .mjs 的「真正生效的默认关联」open 命令必须含 node.exe（而不是编辑器）。
//      真正生效的那条不一定是 Classes 回退：Win11 24H2+（本机 26H2 / build 26300 实测）默认应用权威登记在
//      FileExts\<ext>\UserChoiceLatest（带 Hash + ProgId 子键），老机器在 FileExts\<ext>\UserChoice。
//      这两处存在时会盖掉 Classes 回退，所以必须先看它们，否则「被改成编辑器」会被漏判成绿;
//   2. oss 包目录里每个 bin 目标首行必须是 #! 且提到 node（否则 shim 又回到「直接执行脚本」）。
// 只读，不改注册表。红了怎么修：① 生效来源是 UserChoice*/UserChoice 且被改成编辑器 → 到「设置 → 默认应用 → 按文件类型指定默认值」
//   搜 .mjs 选回 Node.js JavaScript Runtime（只有这条 GUI 路能写入带 Hash 的 UserChoiceLatest，程序硬写会被校验打回）；
//   ② 生效来源是 Classes 回退 → 按 MS Learn 写法把 .mjs 的 ProgID 指到 node；③ 给源文件补 shebang 再重新导出发版。
// 用法：node scripts/check-script-file-assoc.mjs [--json]（位置参数由 check-all 传入，目前只用于在 --json 里回显 root；
//   要检查别的发布源目录请用环境变量 SCRIPT_ASSOC_PACKAGES）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const argRoot = argv.find((a) => !a.startsWith('--'));
const ROOT = argRoot && fs.existsSync(argRoot)
  ? path.resolve(argRoot)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 发布源目录（oss-export 的产物）；不在本机时跳过这一段，不判红。
const OSS_PACKAGES = process.env.SCRIPT_ASSOC_PACKAGES || '/srv/\oss-public\\packages';
const REG = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');

// reg query 的输出是「名称 类型 值」对齐的三列，值可能含空格 → 只按类型标记切一刀。
export function parseRegValue(stdout) {
  const m = /REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/.exec(stdout || '');
  return m ? m[1].trim() : null;
}

// 列出某个键下的值名（不含 (默认)），用于看「打开方式」候选里还有谁排队。
export function parseRegValueNames(stdout) {
  const names = [];
  for (const line of (stdout || '').split(/\r?\n/)) {
    const m = /^(?:\s{4})(\S.*?)\s+REG_(?:EXPAND_)?(?:SZ|NONE|MULTI_SZ)\b/.exec(line);
    if (m && m[1].trim() !== '(Default)') names.push(m[1].trim());
  }
  return names;
}

export function regQuery(key, name) {
  const args = name ? ['query', key, '/v', name] : ['query', key, '/ve'];
  const r = spawnSync(REG, args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  return parseRegValue(r.stdout);
}

// 判 open 命令是不是 node：编辑器注册的通常是 "...\Trae CN.exe" "%1" 这种。
export function judgeCommand(command) {
  if (!command) return { ok: false, why: '读不到 open 命令' };
  if (/[\\/]node(\.exe)?("|\s|$)/i.test(command)) return { ok: true, why: command };
  return { ok: false, why: `open 命令不是 node：${command}` };
}

// 谁在真正决定双击落点：UserChoiceLatest（Win11 24H2+）> UserChoice（老机器）> Classes\<ext> 回退。
// 前两处带 Hash，是 Windows 校验过的用户选择；只看回退会把「用户选择被改/被抢」漏成绿。
export function pickGoverningProgId({ choiceLatest, choice }) {
  if (choiceLatest) return { progId: choiceLatest, source: 'UserChoiceLatest' };
  if (choice) return { progId: choice, source: 'UserChoice' };
  return { progId: null, source: 'Classes 回退' };
}

export function judgeBinEntries(entries) {
  const bad = [];
  for (const e of entries) {
    if (!/^#!.*\bnode\b/.test(e.firstLine || '')) bad.push(e);
  }
  return { total: entries.length, bad };
}

// 扫发布源里的 bin 目标，拿到它们各自的首行。
export function collectBinEntries(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const pkgDir = path.join(dir, ent.name);
    const pj = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pj)) continue;
    let j;
    try { j = JSON.parse(fs.readFileSync(pj, 'utf8')); } catch { continue; }
    if (!j.bin) continue;
    const bins = typeof j.bin === 'string' ? { [j.name]: j.bin } : j.bin;
    for (const [name, rel] of Object.entries(bins)) {
      const f = path.join(pkgDir, rel);
      let firstLine = '<文件缺失>';
      if (fs.existsSync(f)) {
        // bin 可能指向目录（{"p":"src"}）或读不了的文件；读失败要落成一条可判红的记录，
        // 不能让整个体检崩在栈追踪上（2026-12-27 审查发现）。
        try {
          firstLine = fs.readFileSync(f, 'utf8').split(/\r?\n/, 1)[0];
        } catch (e) {
          firstLine = `<读取失败:${e.code || 'ERROR'}>`;
        }
      }
      out.push({ pkg: j.name || ent.name, bin: name, target: rel, firstLine });
    }
  }
  return out;
}

function main() {
  const problems = [];
  const info = [];

  if (process.platform === 'win32') {
    const ext = '.mjs';
    const fileExts = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}`;
    const choiceLatest = regQuery(`${fileExts}\\UserChoiceLatest\\ProgId`, 'ProgId');
    const choice = regQuery(`${fileExts}\\UserChoice`, 'ProgId');
    const classesProgId = regQuery(`HKCU\\Software\\Classes\\${ext}`) || regQuery(`HKCR\\${ext}`);
    const picked = pickGoverningProgId({ choiceLatest, choice });
    const effective = picked.progId
      ? picked
      : { progId: classesProgId, source: 'Classes 回退' };
    if (!effective.progId) {
      info.push(`${ext} 没有默认 ProgID：双击不会拉起任何程序（不算红）`);
    } else {
      const cmd = regQuery(`HKCU\\Software\\Classes\\${effective.progId}\\shell\\open\\command`)
        ?? regQuery(`HKCR\\${effective.progId}\\shell\\open\\command`);
      const j = judgeCommand(cmd);
      if (j.ok) info.push(`${ext} →（${effective.source}）ProgID ${effective.progId} → ${cmd}`);
      else problems.push(`${ext} 生效中的默认关联不是 node（来源 ${effective.source}，ProgID ${effective.progId}：${j.why}）`);
    }
    const claimRaw = spawnSync(REG, ['query', 'HKCR\\.mjs\\OpenWithProgids'], { encoding: 'utf8', windowsHide: true });
    if (claimRaw.status === 0) {
      const names = parseRegValueNames(claimRaw.stdout);
      if (names.length) info.push(`右键「打开方式」里还排队着：${names.join('、')}（只影响右键菜单，不改双击默认）`);
    }
  } else {
    info.push('非 Windows，跳过注册表判据');
  }

  const entries = collectBinEntries(OSS_PACKAGES);
  if (!entries.length) info.push(`没有可查的发布源（${OSS_PACKAGES} 不存在或无 bin）`);
  const binJudge = judgeBinEntries(entries);
  for (const e of binJudge.bad) {
    problems.push(`bin 缺 shebang：${e.pkg}:${e.bin} → ${e.target}（首行=${JSON.stringify(e.firstLine)}）`);
  }
  if (entries.length) info.push(`${binJudge.total} 个 bin 目标已核 shebang`);

  if (asJson) {
    console.log(JSON.stringify({ root: ROOT, problems, info, bins: binJudge }, null, 2));
    process.exit(problems.length ? 1 : 0);
  }
  console.log(`[check-script-file-assoc] 问题 ${problems.length} 处`);
  for (const line of info) console.log(`  · ${line}`);
  if (!problems.length) {
    console.log('  ✓ .mjs 双击/被交出去时落点是 node，自发布包 bin 都带 shebang');
    process.exit(0);
  }
  for (const line of problems) console.log(`  ✗ ${line}`);
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
