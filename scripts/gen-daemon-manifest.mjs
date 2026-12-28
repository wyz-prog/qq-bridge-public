// 把 daemons.json 里「属于本仓 scripts/ 的脚本」导出成一份可入库的相对路径清单。
//
// 为什么需要这份清单（2026-12-22 根因）：
//   scripts/test-no-console-flash.mjs 的 C6 判据要在「干净检出 / CI」上识别后台链，
//   它原来的唯一权威来源是仓库根的 daemons.json。但 daemons.json 是**本机私有运行态**
//   （含 /home/user/... 绝对路径与内部业务备注），.gitignore 里本就按隐私处理，
//   于是干净检出里没有它 → BACKGROUND 集为空 → C6 判据空跑 → CI 必红。
//   这不是"测试写坏了"，是「判据的输入没跟着代码走」。
//
// 解法：本仓 scripts/ 下的那些托管脚本，改成写进一份不含隐私的清单（scripts/daemon-scripts.json）
//   并入库；daemons.json 仍留本机，作为额外增量来源。这样 CI 与本地覆盖同一批仓内脚本。
//
// 用法：
//   node scripts/gen-daemon-manifest.mjs           重写清单（需本机有 daemons.json）
//   node scripts/gen-daemon-manifest.mjs --check   只比对；清单与本机不一致 → 退出码 1
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'scripts', 'daemon-scripts.json');
const CHECK = process.argv.includes('--check');
const toPosix = (p) => p.replace(/\\/g, '/');

/** daemons.json 的一条 script 是否落在本仓里；是则返回 posix 相对路径，否则 null。 */
function repoRelative(script) {
  if (!script) return null;
  const abs = isAbsolute(script) ? script : join(ROOT, script);
  const rel = toPosix(relative(ROOT, abs));
  // Windows 上 relative() 跨盘会原样返回绝对路径（/home/user '..'；
  // 少了 isAbsolute 这一判，本机用户名就会被写进公开库的清单里（实测踩过）。
  if (isAbsolute(rel) || rel.startsWith('..')) return null;   // 仓外脚本（rules-watch、edge-watchdog 等）不进清单
  if (!rel.startsWith(`scripts/`)) return null;               // 只收本仓 scripts/ 下的托管脚本
  return rel;
}

function build() {
  const file = join(ROOT, 'daemons.json');
  if (!existsSync(file)) {
    console.error('[gen-daemon-manifest] 没有 daemons.json（干净检出就是这样；清单不该在这里重生成）');
    return null;
  }
  const { daemons = [] } = JSON.parse(readFileSync(file, 'utf8'));
  const scripts = [...new Set(daemons.map((d) => repoRelative(d.script)).filter(Boolean))].sort();
  return {
    _note: '本仓 scripts/ 下被 daemons.json 托管的脚本清单。由 scripts/gen-daemon-manifest.mjs 生成，供 test-no-console-flash 的 C6 判据在干净检出/CI 上使用（daemons.json 含本机路径，不入库）。改了 daemons.json 里的仓内脚本就重跑一次。',
    generatedBy: 'scripts/gen-daemon-manifest.mjs',
    scripts,
  };
}

const next = build();
if (!next) process.exit(2);

if (CHECK) {
  const cur = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { scripts: [] };
  const a = JSON.stringify(cur.scripts || []);
  const b = JSON.stringify(next.scripts);
  if (a !== b) {
    console.error(`[gen-daemon-manifest] 清单与本机 daemons.json 不一致：\n  清单 ${a}\n  本机 ${b}`);
    process.exit(1);
  }
  console.log(`[gen-daemon-manifest] 清单一致（${next.scripts.length} 条）`);
  process.exit(0);
}

writeFileSync(OUT, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
console.log(`[gen-daemon-manifest] 已写 ${toPosix(relative(ROOT, OUT))}（${next.scripts.length} 条）`);
for (const s of next.scripts) console.log(`  ${s}`);
