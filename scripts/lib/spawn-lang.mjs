/**
 * spawn-safety 的中英文案表（2026-12-27）。
 *
 * 与 privacy-scan 同一个理由：npm/HN 的读者第一次跑 `npx spawn-safety --help`
 * 看到的不能全是中文，但默认必须仍是中文——`scripts/test-*` 与各道闸按中文
 * 输出做断言。所以只加 `--lang=en`，默认 zh 一个字都不动。
 *
 * JSON 输出的键名是契约，不跟着语言变。
 */
import { makePickLang } from './cli-lang.mjs';

export const pickLang = makePickLang('SPAWN_SAFETY_LANG');

export const MSG = {
  zh: {
    argBad: (bad) => `spawn-safety：不认识这些参数 → ${bad.join(' ')}`,
    usage: '用法：spawn-safety [--json] [--update] [--help] [<项目根>]',
    help: [
      '用法：spawn-safety [--json] [--update] [--help] [<项目根>]',
      '      （从 npm 装的就是这个命令名；在主仓里等价的完整写法是 node scripts/check-spawn-usage.mjs，参数一模一样）',
      '',
      '  不给参数        扫 <项目根>/src 的子进程调用，报 shell:true 与「基线外新增缺 windowsHide」',
      '  --json          机器可读输出（含 outbound 列表）',
      '  --update        把当前所有缺 windowsHide 的调用点写成基线（首次用时跑一次）',
      '  --lang=en       英文输出（默认中文）',
      '  --help          打印这段，什么都不做',
      '  <项目根>        默认是脚本所在仓库；给一个含 src/ 的目录即可扫别的项目',
      '',
      '判据：',
      '  · shell:true                    → 红（运行期不该起 shell，不进基线豁免）',
      '  · 缺 windowsHide                → 基线内放行，基线外新增即红；没有基线文件时只提示不红',
      '  · 会 git push 的脚本           → 必须同时有 dry-run 类出口与 --help，缺一个就红',
      '',
      '退出码：0 = 过（可能带提示）；1 = 有红。',
    ],
    baselineUnreadable: (code) => `[check-spawn-usage] 基线读不动（${code}），按无基线处理`,
    baselineUpdated: (n) => `[check-spawn-usage] 基线已更新：${n} 处缺隐藏`,
    summary: (n, s, k) => `[check-spawn-usage] src 子进程调用 ${n} 处；shell:true ${s}；缺隐藏基线内 ${k}`,
    shellHeader: (n) => `  ✗ ${n} 处 shell:true（运行期不该起 shell）：`,
    freshHeader: (n) => `  ✗ ${n} 处基线外新增缺 windowsHide：`,
    okNoBad: '  ✓ 没有 shell:true 与基线外新增缺隐藏',
    noBaseline: (p, n) => `  ℹ 没找到基线（${p}），这 ${n} 处缺隐藏先当存量、不判红；`,
    noBaselineTail: '要盯住以后新增的，跑一次 --update 把现状固化成基线',
    outboundHeader: (n) => `  ✗ ${n} 个会 git push 的脚本缺「不出门」的出口（要 --dry-run 类 + --help）：`,
    outboundOk: '  ✓ 会 git push 的脚本全部都有 dry-run 与 --help 出口',
  },
  en: {
    argBad: (bad) => `spawn-safety: unknown option(s) -> ${bad.join(' ')}`,
    usage: 'Usage: spawn-safety [--json] [--update] [--lang=en] [--help] [<project-root>]',
    help: [
      'Usage: spawn-safety [--json] [--update] [--lang=en] [--help] [<project-root>]',
      '       Flags a child_process call that will pop a console window or start a shell.',
      '',
      '  (no args)       scan <root>/src, report shell:true and new calls missing windowsHide',
      '  --json          machine-readable output (includes the outbound list)',
      '  --update        write every current windowsHide-missing call into the baseline (run once)',
      '  --lang=en       English output (Chinese by default)',
      '  --help          print this and do nothing',
      '  <project-root>  defaults to the repo this script lives in; pass any dir containing src/',
      '',
      'Rules:',
      '  · shell:true              -> fail (never start a shell at runtime; not baselined)',
      '  · missing windowsHide     -> allowed inside the baseline, fail when new; no baseline = warning only',
      '  · scripts that git push   -> must also expose a dry-run switch and --help, or fail',
      '',
      'Exit: 0 = pass (may include notes); 1 = at least one failure.',
    ],
    baselineUnreadable: (code) => `[check-spawn-usage] baseline unreadable (${code}); continuing without it`,
    baselineUpdated: (n) => `[check-spawn-usage] baseline updated: ${n} call(s) missing windowsHide`,
    summary: (n, s, k) => `[check-spawn-usage] ${n} child_process call(s) under src; shell:true ${s}; baselined without windowsHide ${k}`,
    shellHeader: (n) => `  x ${n} shell:true call(s) (never start a shell at runtime):`,
    freshHeader: (n) => `  x ${n} new call(s) missing windowsHide (outside the baseline):`,
    okNoBad: '  ok no shell:true and no new windowsHide-missing calls',
    noBaseline: (p, n) => `  i no baseline found (${p}); the ${n} windowsHide-missing call(s) are treated as existing, not failures;`,
    noBaselineTail: 'run --update once to freeze the current state so new ones get caught',
    outboundHeader: (n) => `  x ${n} script(s) that git push without a "stay local" exit (needs a dry-run switch and --help):`,
    outboundOk: '  ok every script that git push also has a dry-run switch and --help',
  },
};
