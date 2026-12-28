// inbound-silence 单测：静默看门狗不能误报、也不能漏报。
// 跑法：node scripts/test-inbound-silence.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  recordInbound, readLastInbound, decideSilenceCatchup, defaultStateDir, QUIET_MS, GAP_MS,
} from '../src/inbound/inbound-silence.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'is-'));

// 1) 时间戳落盘与读回
{
  const dir = tmp();
  recordInbound('private:1', 1700000000000, dir);
  const got = readLastInbound(dir);
  ok(got && got.at === 1700000000000, '时间戳能读回', JSON.stringify(got));
  ok(got && got.key === 'private:1', '键名能读回');
}

// 2) 文件不存在 / 内容坏了 → 返回 null（不能抛）
{
  const dir = tmp();
  ok(readLastInbound(dir) === null, '文件不存在返回 null');
  fs.writeFileSync(path.join(dir, 'last-inbound.json'), '{坏掉的', 'utf8');
  ok(readLastInbound(dir) === null, '坏文件返回 null');
}

// 3) 时钟回拨保护：未来时间戳当没见过
{
  const dir = tmp();
  recordInbound('private:1', Date.now() + 3600_000, dir);
  ok(readLastInbound(dir) === null, '未来时间戳被丢弃');
}

// 4) 判定：刚有消息不触发
{
  const now = 10_000_000;
  const r = decideSilenceCatchup({ now, lastInboundAt: now - 30_000 });
  ok(r.due === false && r.reason === '最近有消息', '刚收到消息不补', r.reason);
}

// 5) 判定：静默超过阈值就触发
{
  const now = 10_000_000;
  const r = decideSilenceCatchup({ now, lastInboundAt: now - QUIET_MS - 1 });
  ok(r.due === true, '静默超阈值要补', r.reason);
  ok(/静默 \d+s/.test(r.reason), '原因里带静默秒数', r.reason);
}

// 6) 判定：刚补过要等下一跳（防止每 5 秒查一次历史）
{
  const now = 10_000_000;
  const r = decideSilenceCatchup({ now, lastInboundAt: now - QUIET_MS - 1, lastAttemptAt: now - GAP_MS + 1000 });
  ok(r.due === false && r.reason === '刚补过，等下一跳', '两次补之间有间隔', r.reason);
}

// 7) 判定：没有基准就不抢开机那次补历史的活
{
  const r = decideSilenceCatchup({ now: 10_000_000, lastInboundAt: 0 });
  ok(r.due === false && r.reason === '无入站基准', '无基准不触发', r.reason);
}

// 8) 阈值常量是显式数字（防止有人改成 0 导致每跳都查历史）
{
  ok(QUIET_MS >= 60_000 && GAP_MS >= 60_000, '阈值不小于 1 分钟', `${QUIET_MS}/${GAP_MS}`);
}

// 9) defaultStateDir 指向仓库 state 目录（不再靠调用方传路径）
{
  const repoState = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'state');
  const d = defaultStateDir();
  ok(path.resolve(d) === path.resolve(repoState), 'defaultStateDir 落在仓根 state 目录', d);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
