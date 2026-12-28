#!/usr/bin/env node
/**
 * 待执行单 CLI —— AI（小码酱）每次开工读一次，接住老大在 QQ 上的拍板。
 *
 *   node scripts/owner-exec-pending.mjs              # 列出待办（人话）
 *   node scripts/owner-exec-pending.mjs --json        # 机器读
 *   node scripts/owner-exec-pending.mjs --done <id> --note "怎么执行的"
 *
 * 这是执行闭环的「接单端」：QQ /定 → 落单 → 本命令读单 → AI 写代码/改配置/重启/验证
 * → --done 销账 → 回执 QQ。全程事件驱动，零定时器。
 */
import { pendingList, pendingCount, markExecuted, readPending, creditSnapshot } from './lib-pending-exec.mjs';

const argv = process.argv.slice(2);
const doneIdx = argv.indexOf('--done');

if (doneIdx >= 0) {
  const target = argv[doneIdx + 1];
  const noteIdx = argv.indexOf('--note');
  const note = noteIdx >= 0 ? argv[noteIdx + 1] : '';
  if (!target) { console.log('用法：--done <单号或决断id> [--note "说明"]'); process.exit(1); }
  const it = markExecuted(target, note);
  console.log(it ? `已销账：${it.title}（${note || it.decision}）` : `没找到待执行单：${target}`);
  process.exit(it ? 0 : 1);
}

const list = pendingList();
const credit = creditSnapshot();
if (argv.includes('--json')) {
  console.log(JSON.stringify({ count: list.length, credit, items: list }, null, 2));
} else if (!list.length) {
  console.log('待执行单：空。老大还没在 QQ 上拍新板。');
} else {
  const creditLine = credit.ok
    ? (credit.hasCredit ? `积分：够（可用 ${credit.available}，截至 ${credit.asOf}）` : `⚠️ 积分不足（截至 ${credit.asOf}）——先别硬跑，等余额恢复或切免费档`)
    : '积分：探针读不到，按有处理';
  console.log(`待执行单 ${list.length} 条（老大专拍，接了就办）｜${creditLine}`);
  for (const [i, x] of list.entries()) {
    console.log(`\n${i + 1}. ${x.title}`);
    console.log(`   决定：${x.decision}`);
    console.log(`   单号：${x.id}  决断id：${x.todoId}  拍于：${new Date(x.decidedAt).toLocaleString('zh-CN')}`);
  }
  console.log('\n执行完：node scripts/owner-exec-pending.mjs --done <单号> --note "怎么做的"');
}
