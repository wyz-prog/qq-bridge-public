/**
 * 「要老大定的事」收件箱测试（纯本地，不连 QQ、不连桥接）
 *
 * 覆盖四个真实会踩的点：
 *  1. 并发写：命令行新增与控制台勾选可能同时发生 → 后写者不能吃掉先写者的条目
 *  2. 去重：同一天把同一件事报两次不该堆两条
 *  3. 序号定位：老大在控制台按「第 2 条」勾，prune 之后不能勾到别的
 *  4. 撤销：勾错的条要能回到待定
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-todo-'));
process.env.OWNER_TODO_DIR = TMP;

const {
  addItem, listItems, markDone, reopen, prune, openCount, readState, KEEP_DONE_DAYS
} = await import('../src/owner/owner-todo-lib.js');

let pass = 0, fail = 0;
const check = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  OK   ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

console.log('## 基本增删');
const a = addItem({ title: '要不要把压缩阈值再降一档', why: '影子数据只有一天', priority: 'high' });
check(!!a.id && a.status === 'open', '新增返回带 id 的开放项', a.id);
const b = addItem({ title: '旧控制台目录要不要整个删掉' });
check(listItems().open.length === 2, '两条都能读到', String(listItems().open.length));
check(listItems().open[0].title.includes('压缩阈值'), '高优先级排在最前', listItems().open[0].priority);

console.log('## 去重与更新');
const a2 = addItem({ title: '要不要把压缩阈值再降一档', why: '补充了新的依据' });
check(a2.id === a.id, '同名未处理项合并为同一条', `${a.id} → ${a2.id}`);
check(listItems().open.length === 2, '合并不新增条目');
check(readState().items.find((x) => x.id === a.id).why === '补充了新的依据', '合并时刷新了理由');

console.log('## 标记与撤销');
const doneB = markDone('2', '控制台勾选');
check(doneB.status === 'done' && doneB.doneAt > 0, '按序号标记已处理', doneB.title);
const afterDone = listItems({ includeDone: true });
check(afterDone.open.length === 1 && afterDone.done.length === 1, '打开项减一、已处理加一');
const back = reopen(b.id);
check(back.status === 'open' && !back.doneAt, '撤销回到待定');
check(openCount() === 2, '撤销后计数回到 2', String(openCount()));

console.log('## 定位容错');
check(markDone(a.id.slice(0, 15), '按 id 前缀').status === 'done', '支持 id 前缀');
check(reopen('压缩阈值').status === 'open', '支持标题片段定位');
let threw = false;
try { markDone('不存在的条目 xyz'); } catch { threw = true; }
check(threw, '找不到条目时明确报错，不静默成功');

console.log('## 并发写（两个进程同时 add）');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-todo-cc-'));
  const run = (title) => new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'scripts/owner-todo.mjs'), 'add', title], {
      env: { ...process.env, OWNER_TODO_DIR: dir }, stdio: 'ignore'
    });
    p.on('exit', (code) => resolve(code));
  });
  const titles = Array.from({ length: 8 }, (_, i) => `并发条目 ${i + 1}`);
  const codes = await Promise.all(titles.map(run));
  check(codes.every((c) => c === 0), '8 个并发进程都成功退出', codes.join(','));
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'owner-todo.json'), 'utf8'));
  check(st.items.length === 8, '并发写入没有互相吃掉（8/8）', `${st.items.length}/8`);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('## 清理');
{
  // 造一条 20 天前处理完的，prune 应清掉
  const st = readState();
  st.items.push({ id: 'old-one', title: '很久以前处理掉的', status: 'done', createdAt: 1, doneAt: Date.now() - 20 * 86400_000, updatedAt: 1, priority: 'normal', why: '', options: [], links: [], source: '', doneNote: '' });
  fs.writeFileSync(path.join(TMP, 'owner-todo.json'), JSON.stringify(st, null, 2));
  const removed = prune(KEEP_DONE_DAYS);
  check(removed === 1, '清掉超期已处理项', `清了 ${removed} 条`);
  check(!readState().items.some((x) => x.id === 'old-one'), '超期项确实不在了');
}

console.log('## 损坏文件不拖垮');
{
  fs.writeFileSync(path.join(TMP, 'owner-todo.json'), '{ 半截 json');
  const r = listItems();
  check(Array.isArray(r.open) && r.open.length === 0, '文件损坏时退回空表而不是抛错');
  const again = addItem({ title: '损坏后还能写' });
  check(!!again.id && listItems().open.length === 1, '损坏后仍可正常写入');
}

console.log('## 锁被占用时必须立刻失败（不能卡住主进程）');
{
  // 2026-11-20：控制台的「勾掉待办」跑在桥接主进程里，同步自旋会停掉整个消息循环。
  // 原实现抢不到锁会重试 4 次 × 3 秒 = 最坏 12 秒。这里锁死「400ms 内必须抛 LOCK_BUSY」。
  const lock = path.join(TMP, 'owner-todo.json.lock');
  fs.writeFileSync(lock, 'someone-else');
  const t0 = Date.now();
  let code = null;
  try { markDone('1', '并发时点了勾', { lockTimeoutMs: 400 }); } catch (e) { code = e.code; }
  const ms = Date.now() - t0;
  check(code === 'LOCK_BUSY', '抢不到锁抛 LOCK_BUSY 而不是闷等', String(code));
  check(ms < 1200, '400ms 上限内返回（实测不超 1.2s）', `${ms}ms`);
  fs.rmSync(lock, { force: true });
  // 锁释放后必须立刻能写，证明上面的失败没有留下残骸
  const after = listItems();
  check(after.open.length > 0, '锁释放后清单仍可读');
}

console.log('## 按序号勾的必须就是列表里看到的那条');
{
  // 2026-11-20 实测事故：脚本让标「第 4 条」，程序标掉了「第 1 条」。
  // 原因是显示走「优先级→创建时间」排序，定位走原始写入顺序。
  // 这里故意让写入顺序与显示顺序相反：先加 low，再加 high。
  const before = listItems().open.length;
  addItem({ title: '序号校准·低', priority: 'low' });
  addItem({ title: '序号校准·高', priority: 'high' });
  const open = listItems().open;
  const shownFirst = open[0];
  const shownLast = open[open.length - 1];
  check(shownFirst.title === '序号校准·高', '显示顺序：高优先级排在前', shownFirst.title);
  const hit = markDone('1', '按第 1 条勾');
  check(hit.id === shownFirst.id, '按序号 1 勾掉的正是显示的第 1 条', `${hit.title}`);
  const hitLast = markDone(String(open.length - 1), '按最后一条勾');
  check(hitLast.id === shownLast.id, '按序号 N 勾掉的正是显示的第 N 条', `${hitLast.title}`);
  check(listItems().open.length === before, '两条都从开放池移除', String(listItems().open.length));
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
