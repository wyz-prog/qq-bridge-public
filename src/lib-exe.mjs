// 系统命令绝对路径解析：别用裸命令名（走 PATH）。
// （2026-12-18 从 scripts/lib-exe.mjs 搬入 src 侧：它被桥接运行时用到，属于 src 的层，
//   scripts 侧只留 6 行转发壳。搬的是同一份实现，测试锚点仍在 scripts/test-*.mjs 里。）
// 2026-12-15 事故：豆包沙箱 PowerShell 派生的进程 PATH 里没有 System32，
// execFileSync('netstat') 直接 ENOENT，看门狗判活全部 catch 成 false，
// 一个健康实例上线就在喊「3001 未监听、SnowLuma 进程不存在」。
//
// 第二个坑：powershell.exe 不在 System32 根下，而在 System32\WindowsPowerShell\v1.0\，
// 只拼 SYS32 会 existsSync=false → 调用方 catch 成 false，判活永远失败。
//
// 用法：
//   import { EXE, CHILD_ENV } from './lib-exe.mjs';
//   execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'], ...)
//   spawn(cmd, args, { env: CHILD_ENV })   // 给子孙补回 System32
import fs from 'fs';

const SYS32 = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\`;
const DIRS = [SYS32, `${SYS32}WindowsPowerShell\\v1.0\\`];

export function EXE(name) {
  const file = /\.exe$/i.test(name) ? name : `${name}.exe`;
  for (const dir of DIRS) {
    try { if (fs.existsSync(dir + file)) return dir + file; } catch {}
  }
  return name; // 极端情况（SystemRoot 异常）退回裸名，至少不比原来更差
}

// 子进程环境：System32 补回 PATH 最前面，spawn 出去的整棵进程树都不再受残缺 PATH 影响。
export const CHILD_ENV = { ...process.env, PATH: `${SYS32};${process.env.PATH || ''}` };
export const SYS32_DIR = SYS32;
