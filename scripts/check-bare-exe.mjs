#!/usr/bin/env node
// 裸系统命令名体检：execFileSync/execSync/spawn 里直接写 'netstat' / 'tasklist' / 'taskkill' /
// 'powershell' / 'cmd' / 'where' / 'curl' 这类命令，会走 PATH 找可执行文件。
// 2026-12-15 事故：豆包沙箱 PowerShell 派生的进程 PATH 里没有 System32，
// execFileSync('netstat') → ENOENT → dsh-port-watchdog 的 isPortListening 全部 catch 成
// false，一个健康实例上线就喊「3001 未监听、SnowLuma 进程不存在」，还差点被当成
// 「QQ 没开」去反复拉起 QQ。
//
// 判据：出现裸命令名即报红，除非该文件里已有 EXE()/SystemRoot 这类绝对路径解析。
// 退出码：0 通过 / 1 有问题。
import fs from 'fs';
import path from 'path';

const ROOT = process.argv[2] || process.cwd();
const DIRS = ['scripts', 'src', 'kb'].map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d));
const BARE = ['netstat', 'tasklist', 'taskkill', 'powershell.exe', 'powershell', 'cmd.exe', 'where', 'where.exe', 'wmic', 'systeminfo', 'ipconfig', 'ping', 'curl',
  // 2026-12-19 补：重启 DSH 时用裸名 'wscript.exe' 拉起启动器 → spawn ENOENT 以异步 error 事件抛出，
  // 外层 try/catch 抓不住，脚本在「已经把 DSH 结束掉」之后崩了，DSH 真空了 1.9 分钟。
  // 这三个是同一类：库在自己机器上，但 shell 的 PATH 可能被裁得没有 System32。
  'wscript.exe', 'cscript.exe', 'schtasks', 'schtasks.exe', 'reg', 'reg.exe', 'explorer.exe'];
const CALL = /(execFileSync|execSync|spawnSync|spawn)\s*\(\s*(['"])([^'"]+)\2/g;
const RESOLVED = /(function\s+EXE\s*\(|SystemRoot|systemRoot|SYS32|win32\.SystemRoot)/;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    if (e.name === 'check-bare-exe.mjs' || e.name === 'lib-exe.mjs') continue; // 自身就是判据清单/解析器
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(mjs|js|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const hits = [];
for (const dir of DIRS) {
  for (const file of walk(dir)) {
    const src = fs.readFileSync(file, 'utf8');
    const hasResolver = RESOLVED.test(src);
    for (const m of src.matchAll(CALL)) {
      const cmd = m[3];
      const base = path.basename(cmd).toLowerCase();
      if (!BARE.includes(base)) continue;
      if (path.isAbsolute(cmd) || /[\\/]/.test(cmd)) continue; // 已是绝对/相对路径
      // 注释里的示例不算（2026-12-19：restart-dsh-when-idle.mjs 的说明文字里写着旧写法，
      // 被当成了真的调用，体检自己误报）。判据：这一行去掉前导空白后以 // 或 * 开头。
      const lineStart = src.lastIndexOf('\n', m.index) + 1;
      const lineText = src.slice(lineStart, src.indexOf('\n', m.index) === -1 ? src.length : src.indexOf('\n', m.index));
      if (/^\s*(\/\/|\*)/.test(lineText)) continue;
      if (hasResolver && /EXE\s*\(/.test(src.slice(Math.max(0, m.index - 120), m.index + cmd.length + 20))) continue;
      if (hasResolver && file.endsWith('dsh-port-watchdog.mjs')) continue;
      const line = src.slice(0, m.index).split('\n').length;
      hits.push({ file: path.relative(ROOT, file), line, cmd });
    }
  }
}

if (!hits.length) {
  console.log(`裸系统命令体检：0 处（扫了 ${DIRS.length} 个目录）`);
  process.exit(0);
}
console.log(`裸系统命令体检：${hits.length} 处走 PATH，换台机器/换 PATH 就会 ENOENT：`);
for (const h of hits) console.log(`  ${h.file}:${h.line}  ${h.cmd}`);
process.exit(1);
