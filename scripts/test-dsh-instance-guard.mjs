#!/usr/bin/env node
/**
 * 自测 dsh-instance-guard.mjs —— 重点验「会不会把子进程误认成主实例」，
 * 因为误认的后果是把正常启动全拦死（她起不来），漏认的后果是双拉抢锁（黑窗口）。
 *
 * 覆盖：
 *   1. 单实例（主 + 4 子）→ 1 个主
 *   2. 两实例并存 → 2 个主
 *   3. 孤儿（主已死、只剩子）→ 2 个主（按定义：父不在名单即为根；宁可多拦）
 *   4. 空列表 → 0
 *   5. guardBeforeLaunch({skip:true}) 不拦（逃生门必须真的通）
 */
import { pickRoots, guardBeforeLaunch } from './dsh-instance-guard.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? `：${extra}` : ''}`); }
};

const one = [
  { ProcessId: 100, ParentProcessId: 555 },
  { ProcessId: 101, ParentProcessId: 100 },
  { ProcessId: 102, ParentProcessId: 100 },
  { ProcessId: 103, ParentProcessId: 100 },
  { ProcessId: 104, ParentProcessId: 100 },
];
const two = [...one, { ProcessId: 200, ParentProcessId: 556 }, { ProcessId: 201, ParentProcessId: 200 }];
const orphan = [{ ProcessId: 101, ParentProcessId: 100 }, { ProcessId: 102, ParentProcessId: 100 }];

ok('单实例 5 进程 → 1 个主', pickRoots(one).length === 1, String(pickRoots(one).length));
ok('单实例认出的就是主 pid 100', pickRoots(one)[0]?.ProcessId === 100);
ok('两实例并存 → 2 个主', pickRoots(two).length === 2, String(pickRoots(two).length));
ok('两个主是 100 与 200', pickRoots(two).map((p) => p.ProcessId).sort().join(',') === '100,200');
ok('孤儿（父不在名单）→ 2 个主，不吞', pickRoots(orphan).length === 2, String(pickRoots(orphan).length));
ok('空列表 → 0', pickRoots([]).length === 0);
ok('非数组输入不炸 → 0', pickRoots(null).length === 0);

const escape = guardBeforeLaunch({ skip: true });
ok('--force-launch 逃生门不拦', escape.blocked === false && escape.reason === 'skip', JSON.stringify(escape).slice(0, 120));

console.log(`\n${fail ? '✗' : '✓'} ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);
