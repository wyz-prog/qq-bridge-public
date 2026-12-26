// 逐个 R 用例单独起子进程跑 test-audit-regressions.mjs。
// 为什么要拆进程：S 与各 stage 的 Impl 缓存都是模块级单例，同一进程里连跑会互相串味
// （单跑绿、整套红）。这里一个用例一个进程，结果按退出码汇总。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const CASES = (process.env.AUDIT_CASES ?? 'R1,R2,R3,R4,R5,R6,R7,R8,R9,R10,R11,R12,R13,R14,R15,R16').split(',').map((s) => s.trim()).filter(Boolean);

let failed = 0;
for (const c of CASES) {
  const t0 = Date.now();
  const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'test-audit-regressions.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, AUDIT_ONLY: c, QQ_BRIDGE_TEST_LIVE: '0' },
  });
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  const line = out.split(/\r?\n/).find((l) => /^(PASS|FAIL) /.test(l)) ?? '(no result line)';
  const ok = res.status === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c}  ${Math.round((Date.now() - t0) / 1000)}s  ${line.slice(0, 200)}`);
  if (!ok) {
    const fails = out.split(/\r?\n/).filter((l) => l.startsWith('FAIL ')).slice(0, 3);
    for (const f of fails) console.log('    ' + f.slice(0, 300));
  }
}
console.log(`\n回归用例：${CASES.length - failed}/${CASES.length} 通过`);
process.exitCode = failed ? 1 : 0;