#!/usr/bin/env node
// 防复发检查 CLI：node scripts/check-exitcode-in-test.mjs [目录]
// 逻辑在 scripts/lib/exitcode-check.mjs（那边有单测）。这里只做输出与退出码。
import path from 'node:path';
import { scanDir } from './lib/exitcode-check.mjs';

const dir = process.argv[2] || path.resolve(import.meta.dirname);
const { bad, checked, testCalls } = scanDir(dir);
console.log(`检查 ${checked} 个 test-*.mjs（${testCalls} 个 test()/it() 调用）`);
if (bad.length === 0) {
  console.log('ok - 没有在 test() 回调里直接写 process.exitCode');
  process.exit(0);
}
console.log(`not ok - ${bad.length} 处高危写法（先存 before 再还原才允许）：`);
for (const b of bad) console.log('  ' + b);
process.exit(1);