#!/usr/bin/env node
/**
 * test-audit-green.mjs —— 钉住「证据里的 green 到底代表什么」
 * ---------------------------------------------------------------
 * 背景（2026-11-08）：
 *   kb-regression-audit 写出的 evidence.json 是 kb-gate 收工自检的唯一依据——
 *   `green` 为 true 就认为「改动之后验过了」。但此前 green 只算 `red + missingFile`，
 *   **anchor 腐化不算**：案例的 anchor 指向的函数已经改名/删掉，那条用例其实已经
 *   证明不了任何东西，证据却照样写 green:true，门禁就放行了。
 *   审计自己在汇总里明明把「腐化」列进「下一步要修」，两处结论相反。
 *
 * 本测试用一份隔离的知识库副本 + 一个真实能跑过的用例，构造「测试过 / anchor 坏」：
 *   ① 腐化时：red=0、anchorBad=1、green=false，且该案例进 failures（收工能点名）
 *   ② 把 anchor 改成真存在的符号后：green=true（证明不是恒 false）
 *
 * 依赖审计支持 KB_GATE_KB_ROOT（同 kb-library / kb-gate 的约定）指向隔离副本，
 * 所以全程不碰真实知识库与真实证据目录。
 *
 * 用法：node scripts/test-audit-green.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const AUDIT = path.join(SCRIPT_DIR, 'kb-regression-audit.mjs');
// 用仓库里现成、确定能过的用例当「绿」，避免本测试自己再造一个被测对象
const PASSING = path.join(SCRIPT_DIR, 'test-carry-over.mjs').replace(/\\/g, '/');
const GOOD_ANCHOR = 'CARRY_OVER_MAX_MSGS';   // test-carry-over.mjs 里确实存在
const BAD_ANCHOR = '绝对不存在_XYZ_符号';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-green-'));
const KB = path.join(TMP, 'kb');
const LIB_ID = '演示绿判';
const PROJ = path.join(KB, '01', LIB_ID);
const CASES = path.join(PROJ, '案例库');
const STATE = path.join(TMP, 'state');

let pass = 0;
let fail = 0;
const check = (label, cond, detail) => {
  if (cond) { console.log('  ✓', label); pass++; }
  else { console.error(`  ✗ ${label}${detail ? ' —— ' + detail : ''}`); fail++; }
};

try {
  fs.mkdirSync(CASES, { recursive: true });
  fs.writeFileSync(path.join(PROJ, '项目卡.md'), [
    `# ${LIB_ID}`, '', '## 归属',
    '- **代码**：`D:/qq-bridge`',
    `- **案例库**：\`${CASES.replace(/\\/g, '/')}\``, '',
  ].join('\n'), 'utf8');

  const writeCase = (anchor) => fs.writeFileSync(path.join(CASES, 'index.json'), JSON.stringify({
    cases: [{
      id: 'demo-green', title: '演示用例', domain: '演示', date: '2026-11-08',
      regression: PASSING, anchors: [`${PASSING}::${anchor}`],
      symptom: ['演示'], tags: ['演示'],
    }],
  }, null, 2), 'utf8');

  const run = () => {
    const r = spawnSync(process.execPath, [AUDIT, '--run', '--lib', LIB_ID], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, KB_GATE_KB_ROOT: KB, KB_GATE_STATE_DIR: STATE },
    });
    const evFile = path.join(STATE, 'evidence', LIB_ID + '.json');
    const ev = fs.existsSync(evFile) ? JSON.parse(fs.readFileSync(evFile, 'utf8')) : null;
    return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), ev };
  };

  // ① 用例能过，但 anchor 指向的符号不存在
  writeCase(BAD_ANCHOR);
  const bad = run();
  check('腐化时证据写出来了', !!bad.ev, bad.out.slice(0, 200));
  check('腐化不冒充「红」（red 仍为 0，测试本身是过的）', bad.ev && bad.ev.red === 0, JSON.stringify(bad.ev));
  check('腐化被记为 anchorBad = 1', bad.ev && bad.ev.anchorBad === 1, String(bad.ev && bad.ev.anchorBad));
  check('腐化时 green = false（本条测试的存在理由）', bad.ev && bad.ev.green === false, String(bad.ev && bad.ev.green));
  check('腐化案例进 failures，收工能点名',
    bad.ev && bad.ev.failures.some((f) => f.id === 'demo-green' && f.anchorBad),
    JSON.stringify(bad.ev && bad.ev.failures));

  // ② anchor 改成真存在的符号
  writeCase(GOOD_ANCHOR);
  const good = run();
  check('修好 anchor 后 green = true（不是恒 false）', good.ev && good.ev.green === true, JSON.stringify(good.ev).slice(0, 200));
  check('修好 anchor 后 anchorBad = 0', good.ev && good.ev.anchorBad === 0, String(good.ev && good.ev.anchorBad));
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n审计 green 判定：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
