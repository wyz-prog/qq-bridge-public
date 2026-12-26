#!/usr/bin/env node
/**
 * owner-todo 命令行 —— 「要老大定的事」写入口（核心逻辑在 src/owner-todo-lib.js）
 *
 * 老大定过规矩（2026-11-20）：凡是要他看/拍板的事，统一放控制台，他只看那一个地方。
 * 所以有事就用这个写进来，别只在聊天里说。
 *
 * 用法：
 *   node scripts/owner-todo.mjs add "标题" --why "为什么/背景" --option "A" --option "B" --priority high
 *   node scripts/owner-todo.mjs list [--all] [--json]
 *   node scripts/owner-todo.mjs done <id|序号|标题片段> [--note "怎么处理的"]
 *   node scripts/owner-todo.mjs reopen <id|序号|标题片段>
 *   node scripts/owner-todo.mjs prune [--days 14]
 *   node scripts/owner-todo.mjs count
 */
import {
  addItem, listItems, markDone, reopen, prune, openCount, FILE, KEEP_DONE_DAYS
} from '../src/owner/owner-todo-lib.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

function parseArgs(argv) {
  const pos = [];
  const opt = { option: [], link: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      if (key === 'option') opt.option.push(val);
      else if (key === 'link') opt.link.push(val);
      else opt[key] = val;
    } else pos.push(a);
  }
  return { pos, opt };
}

function str(v, dflt = '') {
  return v === true || v == null ? dflt : String(v);
}

function fmtTime(ms) {
  if (!ms) return '-';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const PR_LABEL = { high: '急', normal: '常', low: '低' };

function printList({ open, done }) {
  if (!open.length) console.log('（没有要老大定的事）');
  else {
    console.log(`要老大定的事：${open.length} 条`);
    open.forEach((x, i) => {
      console.log(`  ${i + 1}. [${PR_LABEL[x.priority] || '常'}] ${x.title}`);
      if (x.why) console.log(`     为什么：${x.why}`);
      if (x.options?.length) console.log(`     可选：${x.options.join(' ｜ ')}`);
      console.log(`     id=${x.id}  建于 ${fmtTime(x.createdAt)}`);
    });
  }
  if (done?.length) {
    console.log(`\n最近已处理：${done.length} 条`);
    for (const x of done) {
      console.log(`  ✓ ${x.title}${x.doneNote ? '（' + x.doneNote + '）' : ''}  ${fmtTime(x.doneAt)}`);
    }
  }
}

function main() {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  const cmd = pos[0] || 'list';
  try {
    if (cmd === 'add') {
      const item = addItem({
        title: pos[1],
        why: str(opt.why),
        options: opt.option,
        priority: str(opt.priority, 'normal'),
        links: opt.link,
        source: str(opt.source)
      });
      console.log(`已记下 ${item.id}  ${item.title}`);
      console.log('控制台「要你定的事」可见（页面 15 秒自动刷新，或点刷新）。');
      // 主动提醒（2026-12-08）：决断一进主区就派发到手机（Bark/QQ私聊）。
      // 同步跑但吞异常——派发器退出码恒 0，失败不外溢，不拖垮 add。
      try {
        const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
        const script = path.join(root, 'scripts', 'owner-remind-dispatch.mjs');
        const out = execFileSync(process.execPath, [script, '--only', item.id],
          { timeout: 15_000, windowsHide: true, cwd: root, encoding: 'utf8' });
        const r = JSON.parse(String(out).trim().split(/\r?\n/).pop() || '{}');
        if (r.pushed?.length) console.log(`📲 已主动提醒（${r.pushed.map((p) => p.level).join(',')}）`);
      } catch { /* 提醒是 courtesy，失败绝不影响 add 成功 */ }
    } else if (cmd === 'list') {
      const data = listItems({ includeDone: Boolean(opt.all), limitDone: 10 });
      if (opt.json) console.log(JSON.stringify(data, null, 2));
      else printList(data);
    } else if (cmd === 'done') {
      const it = markDone(pos[1], str(opt.note));
      console.log(`已处理：${it.title}`);
    } else if (cmd === 'reopen') {
      const it = reopen(pos[1]);
      console.log(`重新打开：${it.title}`);
    } else if (cmd === 'prune') {
      console.log(`清掉 ${prune(Number(opt.days) || KEEP_DONE_DAYS)} 条过期已处理项`);
    } else if (cmd === 'count') {
      console.log(openCount());
    } else if (cmd === 'path') {
      console.log(FILE);
    } else {
      console.log('用法：add <标题> [--why 文字] [--option 选项] [--priority high|normal|low]');
      console.log('      list [--all] [--json] | done <id|序号> [--note 文字] | reopen <id|序号> | prune [--days 14] | count | path');
      process.exit(2);
    }
  } catch (e) {
    console.error('错误：' + (e?.message || e));
    process.exit(1);
  }
}

main();
