// lint-harness-close 的自测：用一组故意写坏的样本，验证「该报的报得出来、不该报的别误伤」
//
// 为什么要它：lint 全绿有两种可能——① 代码真的都干净；② 检查器本身就是个空壳（正则写错、
// 正则永远不匹配、块归属判错）。2026-11-08 之前就出过两次误判（可选链 h?.close() 被漏、
// 属性访问 a.h.close() 被漏），都是靠人工跑一遍才发现。把样本固化下来，改 lint 时跑一次即可。
//
// 做法：在临时目录里造 scripts/ + 7 个样本脚本，把 lint 指到那个 cwd 跑，断言输出与退出码。
// 用法：node scripts/lint-harness-close.selftest.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const lintPath = path.join(here, 'lint-harness-close.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-selftest-'));
const scriptsDir = path.join(tmp, 'scripts');
fs.mkdirSync(scriptsDir, { recursive: true });

const HEAD = '// uses audit-bridge-harness\nimport { bridgeHarness } from "./audit-bridge-harness.mjs";\n';

// name -> [源码, 期望在输出里出现的关键词（null = 不该出现在明细行里）]
const fixtures = {
  // 正确写法：finally 里关
  'good-finally.mjs': [HEAD + 'const h = await bridgeHarness({});\ntry { await run(h); } finally { await h.close(); }\n', ['OK', 'finally']],
  // 正确写法：吞掉关闭错误
  'good-swallow.mjs': [HEAD + 'const h = await bridgeHarness({});\ntry { await h.close(); } catch {}\n', ['OK', 'swallow']],
  // 错：只在条件分支里关
  'bad-cond.mjs': [HEAD + 'const h = await bridgeHarness({});\nif (flag) { await h.close(); }\n', ['WARN', 'cond']],
  // 错：try 里前面还有语句，那条一抛就跳过 close
  'bad-try.mjs': [HEAD + 'const h = await bridgeHarness({});\ntry { await run(h); await h.close(); } catch {}\n', ['WARN', 'try']],
  // 错：完全不关、也没有 exit 兜底 → 会挂
  'bad-noclose.mjs': [HEAD + 'const h = await bridgeHarness({});\n', ['ERROR', '未 close()']],
  // 次优：不关但靠 process.exit 兜底
  'bad-exit.mjs': [HEAD + 'const h = await bridgeHarness({});\nprocess.exit(0);\n', ['WARN', 'process.exit']],
  // 无法静态判定：不赋给变量
  'inline.mjs': [HEAD + 'await bridgeHarness({});\n', ['INFO', '未赋给变量']],
  // 纯注释/字符串里的假信号：不该被当成句柄（连明细行都不该有）
  'comment-only.mjs': ['// 注释里提到 X = await bridgeHarness(...) 不算句柄\nconsole.log("h.close() 在字符串里也不算");\n', null],
};

for (const [name, [body]] of Object.entries(fixtures)) {
  fs.writeFileSync(path.join(scriptsDir, name), body, 'utf8');
}

const r = spawnSync(process.execPath, [lintPath], { cwd: tmp, encoding: 'utf8' });
const out = `${r.stdout || ''}${r.stderr || ''}`;

let pass = 0;
let fail = 0;
const check = (label, fn) => {
  try { fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.error(`  ✗ ${label} —— ${e.message}`); fail++; }
};

const lineOf = (name) => out.split('\n').find((l) => l.includes(name)) || '';

for (const [name, [, expect]] of Object.entries(fixtures)) {
  const line = lineOf(name);
  if (expect === null) {
    check(`${name} 不该出现在明细里`, () => {
      if (line) throw new Error(`实际输出：${line.trim()}`);
    });
  } else {
    check(`${name} 应报 ${expect.join(' + ')}`, () => {
      if (!line) throw new Error('输出里找不到这一行');
      for (const kw of expect) {
        if (!line.includes(kw)) throw new Error(`缺关键词「${kw}」，实际：${line.trim()}`);
      }
    });
  }
}

check('有 ERROR 时退出码为 1', () => {
  if (r.status !== 1) throw new Error(`实际退出码 ${r.status}`);
});
check('汇总行统计正确（ERROR 1 · WARN 3）', () => {
  const sum = out.split('\n').find((l) => l.includes('共检查')) || '';
  if (!/ERROR\s*1/.test(sum) || !/WARN\s*3/.test(sum)) throw new Error(`实际：${sum.trim()}`);
});

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nlint 自测：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
