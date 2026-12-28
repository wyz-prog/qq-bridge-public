// CI 监视队列的单元测试（2026-12-24）
// 目的：队列/守卫这套「按需拉起」的判据必须能被命令复现，而不是靠线上撞。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  enqueue, readQueue, writeQueue, matchRun, classify, shouldExit, dropEntries, resultPath, QUEUE_TIMEOUT_MS,
} from './lib/ci-watch-queue.mjs';

let pass = 0; let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` ${extra}` : ''}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciwq-'));

// ① 入队 + 同 sha 去重（含短 sha 撞车）
const a = enqueue(dir, 'abcdef1234567890');
ok('首次入队会写进队列', a.added === true && a.queue.length === 1);
const b = enqueue(dir, 'abcdef1234567890');
ok('同 sha 再入队不重复', b.added === false && b.queue.length === 1);
const b2 = enqueue(dir, 'abcdef1999999'); // 前 7 位相同
ok('短 sha 相同也不重复排队', b2.added === false, JSON.stringify(b2.queue));
const c = enqueue(dir, '9999999aaaa');
ok('不同 sha 会新增一条', c.added === true && c.queue.length === 2);
ok('每条都带自己的截止时间', c.queue.every((e) => Number.isFinite(e.deadline) && e.deadline > e.at));

// ② 匹配口径：镜像仓 headSha 不同，只能靠标题里的短 sha
const list = [
  { databaseId: 1, headSha: 'bbbbbbb1111', status: 'completed', conclusion: 'success', displayTitle: 'ci: aaa1111 本地短 sha' },
  { databaseId: 2, headSha: 'ddddddd2222', status: 'in_progress', conclusion: null, displayTitle: 'x' },
];
ok('标题里的短 sha 能匹配上（headSha 不同也能）', matchRun(list, 'aaa1111ffff')?.databaseId === 1);
ok('headSha 前缀能匹配上', matchRun(list, 'bbbbbbb9999')?.databaseId === 1);
ok('都对不上时返回 null', matchRun(list, 'zzzzzzz') === null);
ok('gh 返回空/坏数据不炸', matchRun(null, 'aaa1111') === null && matchRun([], 'aaa1111') === null);

// ③ 分类：完成 / 在跑 / 过期
const now = Date.now();
const q = [
  { sha: 'aaa1111ffff', at: now - 1000, deadline: now + 60000 },
  { sha: 'ddddddd2222', at: now - 1000, deadline: now + 60000 },
  { sha: 'ccccccc333', at: now - 999999, deadline: now - 1000 },
];
const cls = classify(q, list, now);
ok('完成的进 done（带 conclusion）', cls.done.length === 1 && cls.done[0].run.conclusion === 'success');
ok('到点没结果的进 expired（不会静默丢）', cls.expired.length === 1 && cls.expired[0].entry.sha === 'ccccccc333');
ok('剩下的留在 pending', cls.pending.length === 1 && cls.pending[0].sha === 'ddddddd2222');

// ④ 守卫退出判据：队列空 + 连续空闲 N 轮
ok('队列非空时不退出', shouldExit(q, 99) === false);
ok('队列空但还没空够轮数不退', shouldExit([], 1) === false);
ok('队列空且连续空闲到上限才退', shouldExit([], 3) === true);

// ⑤ 写队列是原子替换：不留 .tmp，读回来一致
writeQueue(dir, q);
const back = readQueue(dir);
ok('写回后可读且条数一致', back.length === 3);
ok('目录里没有残留 .tmp', fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length === 0);
ok('坏 JSON 不炸（当空队列）', (() => { fs.writeFileSync(path.join(dir, 'queue.json'), '{oops'); return readQueue(dir).length === 0; })());

// ⑥ 结果文件按短 sha 命名，互不覆盖
ok('结果文件按短 sha 命名，互不覆盖', resultPath(dir, 'abcdef1234567890') !== resultPath(dir, '9999999aaaa')
  && path.basename(resultPath(dir, 'abcdef1234567890')) === 'abcdef1.result.json');
ok('默认截止是 25 分钟', QUEUE_TIMEOUT_MS === 25 * 60 * 1000);

// ⑦ 缺陷回归（审查 3f44ca62 的两个高）：
// ⑦-1 完成/过期的条目必须真的从队列消失，不能下一轮又对它 recordResult 一次
const after = dropEntries(q, ['aaa1111ffff', 'ccccccc333']);
ok('做完的条目被摘掉', after.length === 1 && after[0].sha === 'ddddddd2222', JSON.stringify(after));
ok('摘除按短 sha 认（sha 写法有长短差异也摘得掉）', dropEntries(q, ['aaa1111']).length === 2);
ok('读-改-写之间新入队的条目不会被抹掉', dropEntries([...q, { sha: 'eeeeeee444', at: now, deadline: now + 1000 }], ['aaa1111ffff']).length === 3);

// ⑦-2 死锁残留必须能被判死（父进程清锁 + 守卫自愈都依赖这个判据）
// 用一个真起过、确认已退出的子进程来取「死 pid」，比硬编码 999999 更贴近真实残留锁。
const { spawnSync: spawnOne } = await import('node:child_process');
const childPid = Number(String(spawnOne(process.execPath, ['-e', ''], { stdio: 'ignore' }).pid || 0));
let childAlive = false;
if (childPid > 0) { try { process.kill(childPid, 0); childAlive = true; } catch { childAlive = false; } }
ok('已退出的子进程 pid 被判死（残留锁可清）', childPid > 0 && childAlive === false, `pid=${childPid}`);
let selfAlive = false;
try { process.kill(process.pid, 0); selfAlive = true; } catch { selfAlive = false; }
ok('活着的 pid 判活（不误杀正在跑的守卫）', selfAlive === true);

// ⑥ no-runner 判据（私有仓 Actions 拿不到托管机器的形态）——2026-12-25 之前零覆盖：
// 当时这条判据只在真实 gh 上验证过一次，改一个比较符就没人拦得住。
const { judgeNoRunner, parseRunLine } = await import('./lib/ci-run-judge.mjs');
const run7s = { id: '51636345010', conclusion: 'failure', started: '2026-12-24T17:45:28Z', updated: '2026-12-24T17:45:36Z' };
ok('no-runner：7 秒失败 + steps=0 + 无 runner → 成立', judgeNoRunner(run7s, [{ s: 0, r: '' }]) === true);
ok('no-runner：绑了 runner（真跑到机器上）→ 不成立', judgeNoRunner(run7s, [{ s: 0, r: 'GitHub Actions 2' }]) === false);
ok('no-runner：已经有步骤在跑（steps>0）→ 不成立', judgeNoRunner(run7s, [{ s: 3, r: '' }]) === false);
ok('no-runner：成功那次 → 不成立', judgeNoRunner({ ...run7s, conclusion: 'success' }, [{ s: 0, r: '' }]) === false);
ok('no-runner：跑了 5 分钟才失败 → 不成立（那是真跑挂了）', judgeNoRunner({ ...run7s, updated: '2026-12-24T17:50:28Z' }, [{ s: 0, r: '' }]) === false);
ok('no-runner：job 列表为空 → 不成立（拿不到 job 就别下结论）', judgeNoRunner(run7s, []) === false);
ok('no-runner：job 列表是 null → 不成立', judgeNoRunner(run7s, null) === false);
ok('no-runner：开始晚于结束（时钟乱）→ 不成立', judgeNoRunner({ ...run7s, updated: '2026-12-24T17:45:00Z' }, [{ s: 0, r: '' }]) === false);
ok('no-runner：gh 单行输出能切出四段', (() => {
  const x = parseRunLine('51636345010\tfailure\t2026-12-24T17:45:28Z\t2026-12-24T17:45:36Z');
  return !!x && x.id === '51636345010' && x.conclusion === 'failure' && x.started && x.updated;
})());
ok('no-runner：空输出切成 null', parseRunLine('') === null);

// ⑦ push 触发判据（2026-12-25 新增）：verify.yml 去掉 push 后，ci-sync 仍按老假设入队白等 25 分钟。
// 关键坑：这份 yml 的注释里就写着「去掉 push 触发」，按整篇 includes('push') 判会得出相反结论。
const { workflowHasPushTrigger } = await import('./lib/ci-run-judge.mjs');
ok('push 触发：块式 on: 下写 push → 监听', workflowHasPushTrigger('on:\n  push:\n  pull_request:\n') === true);
ok('push 触发：注释里提 push 不算配置', workflowHasPushTrigger('on:\n  # 去掉 push 触发，省额度\n  pull_request:\n') === false);
ok('push 触发：流式 [push, pull_request] → 监听', workflowHasPushTrigger('on: [push, pull_request]\n') === true);
ok('push 触发：流式无 push → 不监听', workflowHasPushTrigger('on: [pull_request, workflow_dispatch]\n') === false);
ok('push 触发：单值 on: push → 监听', workflowHasPushTrigger('on: push\n') === true);
ok('push 触发：没有 on 段 → null（判不了，交调用方走老逻辑）', workflowHasPushTrigger('name: verify\n') === null);
ok('push 触发：push 带 branches 过滤仍算监听', workflowHasPushTrigger('on:\n  push:\n    branches: [main]\njobs:\n  /srv/n    push: 1\n') === true);
// 2026-12-25：原实现块式扫描从第 0 行起扫，真实 verify.yml 第一行是 `name: verify`，
// 于是在第一行就 break、返回 false——结论蒙对（本来就没 push），但一旦 on: 段真加回 push 仍会判 false。
ok('push 触发：name: 在 on: 前面也照样扫（原来在第一行就 break）', workflowHasPushTrigger('name: verify\non:\n  # 注释\n  push:\n  pull_request:\n') === true);
ok('push 触发：真实 verify.yml 现状 = 不监听（去掉 push 触发那笔留下的现状）', (() => {
  const yml = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '.github', 'workflows', 'verify.yml'), 'utf8');
  return workflowHasPushTrigger(yml) === false;
})());

fs.rmSync(dir, { recursive: true, force: true });
console.log(fail ? `\n✗ 失败：${pass} 通过 / ${fail} 失败` : `\n✓ 全绿：${pass} 通过 / 0 失败`);
process.exit(fail ? 1 : 0);
