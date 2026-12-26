// 待跟进台账回归（2026-11-17）
//
// 守的是什么：老大要「待推进 / 有风险的坑，超过 12h 没人动就自动跟到控制台」。
// 这条链的判据全在 ageFollowups：首次出现时间落台账、挂满 12h 才算 stale、
// 条目改写/完成会重置、读盘失败不会把年龄清零。
// 这些错了会变成两种事故：①永远不提醒（台账每次被清）；②天天误报（年龄永远很大）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addManual, ageFollowups, followKey, loadLedger, loadManual, removeManual, saveLedger, setDismissed } from '../scripts/library-followups.mjs';
import { buildTouches, parseWorkLog } from '../scripts/library-index.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed += 1; }
  catch (error) { console.log(`  ✗ ${name}\n      ${error?.message ?? error}`); failed += 1; }
}

const H = 3600000;
const T0 = Date.UTC(2026, 10, 17, 8, 0, 0);
const item = { project: 'QQ微信桥接', source: 'card-next', title: '把尾巴加到 30 条' };

console.log('\n[1] 首次出现 = 年龄 0');
const first = ageFollowups({ items: [item], ledger: null, now: T0 });
await check('ageHours=0 且不算 stale', () => {
  assert.equal(first.items[0].ageHours, 0);
  assert.equal(first.items[0].stale, false);
});
await check('台账写入 firstSeenAt', () => {
  const e = first.ledger.items[followKey(item)];
  assert.equal(e.firstSeenAt, T0);
  assert.equal(e.lastSeenAt, T0);
});

console.log('\n[2] 12 小时阈值');
const at11 = ageFollowups({ items: [item], ledger: first.ledger, now: T0 + 11 * H });
await check('11 小时不跟进', () => assert.equal(at11.items[0].stale, false));
const at13 = ageFollowups({ items: [item], ledger: first.ledger, now: T0 + 13 * H });
await check('13 小时进待跟进', () => {
  assert.equal(at13.items[0].stale, true);
  assert.equal(at13.items[0].ageHours, 13);
  assert.equal(at13.staleCount, 1);
});

console.log('\n[3] 条目被改写/完成 → 年龄重置');
const renamed = { ...item, title: '把尾巴加到 30 条（已完成 30 条）' };
const afterRename = ageFollowups({ items: [renamed], ledger: at13.ledger, now: T0 + 14 * H });
await check('标题变了 → 新 key、年龄归零', () => {
  assert.equal(afterRename.items[0].ageHours, 0);
  assert.equal(afterRename.items[0].stale, false);
});
await check('旧 key 仍留在台账里（24h 内不删，防误清）', () => {
  assert.ok(afterRename.ledger.items[followKey(item)]);
});
const afterDrop = ageFollowups({ items: [renamed], ledger: at13.ledger, now: T0 + 40 * H });
await check('旧条目 24h 没再出现 → 从台账剔除', () => {
  assert.equal(afterDrop.ledger.items[followKey(item)], undefined);
});

console.log('\n[4] 重复与脏数据');
const dup = ageFollowups({ items: [item, { ...item }, null, { title: '' }], ledger: null, now: T0 });
await check('同一轮重复只算一条', () => assert.equal(dup.items.length, 1));
await check('空标题/空对象被跳过', () => assert.ok(dup.items.every((i) => i.title)));

console.log('\n[5] 台账读写容错');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'followup-'));
const file = path.join(dir, 'ledger.json');
const r = await saveLedger({ version: 1, items: { a: { firstSeenAt: T0, lastSeenAt: T0 } } }, file);
await check('save + load 能对上', async () => {
  assert.equal(r, true);
  const back = await loadLedger(file);
  assert.equal(back.items.a.firstSeenAt, T0);
});
await check('坏文件当空台账，不抛', async () => {
  fs.writeFileSync(file, '{坏掉的 json');
  assert.equal(await loadLedger(file), null);
});

console.log('\n[6] 手动登记：年龄从真实登记时间算');
const manual = { project: 'QQ微信桥接', source: 'manual', title: '按上下文长度换本子', firstSeenAt: T0 - 30 * H };
const m1 = ageFollowups({ items: [manual], ledger: null, now: T0 });
await check('自带 firstSeenAt 覆盖「首次扫描时间」', () => {
  assert.equal(m1.items[0].firstSeenAt, T0 - 30 * H);
  assert.equal(m1.items[0].ageHours, 30);
  assert.equal(m1.items[0].stale, true);
});

console.log('\n[7] 「动过」证据：日志提到过 → 年龄重置');
const itemKey = followKey(item);
const touched = { [itemKey]: { at: T0 + 10 * H, why: '19:30 把尾巴加到 30 条' } };
const at13touch = ageFollowups({ items: [item], ledger: at13.ledger, now: T0 + 13 * H, touched });
await check('有较新的动过证据 → 不算 stale', () => {
  assert.equal(at13touch.items[0].stale, false);
  assert.equal(at13touch.items[0].ageHours, 3);
  assert.equal(at13touch.ledger.items[itemKey].lastTouchAt, T0 + 10 * H);
});
await check('证据比首次出现还早 → 不采信（年龄不会归零）', () => {
  const old = { [itemKey]: { at: T0 - 5 * H, why: '更早的日志' } };
  const out = ageFollowups({ items: [item], ledger: at13.ledger, now: T0 + 13 * H, touched: old });
  assert.equal(out.items[0].stale, true);
  assert.equal(out.items[0].ageHours, 13);
});

console.log('\n[8] 手动「已处理」：不再提醒，可恢复');
await check('先写一声已处理', async () => {
  const f2 = path.join(dir, 'ledger2.json');
  fs.writeFileSync(f2, JSON.stringify(at13.ledger));
  const res = await setDismissed(itemKey, true, { now: T0 + 20 * H, file: f2 });
  assert.equal(res.ok, true);
  const back = await loadLedger(f2);
  assert.equal(back.items[itemKey].dismissedAt, T0 + 20 * H);
});
await check('已处理的条目 stale=false、dismissed=true', () => {
  const ledger = JSON.parse(JSON.stringify(at13.ledger));
  ledger.items[itemKey].dismissedAt = T0 + 15 * H;
  const out = ageFollowups({ items: [item], ledger, now: T0 + 20 * H });
  assert.equal(out.items[0].stale, false);
  assert.equal(out.items[0].dismissed, true);
  assert.equal(out.staleCount, 0);
});
await check('恢复跟进后重新按年龄算', () => {
  const ledger = JSON.parse(JSON.stringify(at13.ledger));
  ledger.items[itemKey].dismissedAt = T0 + 15 * H;
  const f3 = path.join(dir, 'ledger3.json');
  fs.writeFileSync(f3, JSON.stringify(ledger));
  return setDismissed(itemKey, false, { file: f3 }).then(async (res) => {
    assert.equal(res.ok, true);
    const back = await loadLedger(f3);
    assert.equal(back.items[itemKey].dismissedAt, undefined);
  });
});
await check('台账里没有的 key → 拒绝（不写空条目）', async () => {
  const res = await setDismissed('不存在|xxx|yyy', true, { file: path.join(dir, 'ledger2.json') });
  assert.equal(res.ok, false);
});
await check('dismissed 与 touched 并存时，动过证据仍记着', () => {
  const ledger = JSON.parse(JSON.stringify(at13.ledger));
  ledger.items[itemKey].dismissedAt = T0 + 15 * H;
  const out = ageFollowups({ items: [item], ledger, now: T0 + 20 * H, touched });
  assert.equal(out.items[0].dismissed, true);
  assert.equal(out.ledger.items[itemKey].lastTouchAt, T0 + 10 * H);
});

console.log('\n[9] 手动登记表：增 / 去重 / 删');
const mfile = path.join(dir, 'manual.json');
await check('addManual 写入并带 createdAt', async () => {
  const res = await addManual({ project: 'QQ微信桥接', title: '按上下文长度换本子', now: T0, file: mfile });
  assert.equal(res.ok, true);
  assert.equal(res.item.createdAt, T0);
  const ledger = await loadManual(mfile);
  assert.equal(ledger.items.length, 1);
});
await check('同项目同标题去重', async () => {
  const res = await addManual({ project: 'QQ微信桥接', title: '按上下文长度换本子', now: T0 + H, file: mfile });
  assert.equal(res.duplicated, true);
  const ledger = await loadManual(mfile);
  assert.equal(ledger.items.length, 1);
});
await check('标题太短拒绝', async () => {
  const res = await addManual({ project: '', title: '嗯', file: mfile });
  assert.equal(res.ok, false);
});
await check('removeManual 能撤', async () => {
  const ledger = await loadManual(mfile);
  const res = await removeManual(ledger.items[0].id, { file: mfile });
  assert.equal(res.ok, true);
  const back = await loadManual(mfile);
  assert.equal(back.items.length, 0);
});
console.log('\n[10] 工作日志解析 / 「动过」证据（6 字连续片段）');
const sample = [
  '# 工作日志',
  '## 2026-11-17',
  '- `18:50` 新增待跟进（正文里提到 [待推进] 这个机制）',
  '- `19:05` [待推进] 按上下文长度换本子',
  '- **没有时间的加粗待办，分不清年份，不当证据**',
].join('\n');
const rows = parseWorkLog(sample, 'QQ微信桥接');
await check('只认带时间的行（没时间的加粗待办不算）', () => assert.equal(rows.length, 2));
await check('时间取日期头 + 行内时分，正文不含时间前缀', () => {
  assert.equal(rows[0].at, new Date(2026, 10, 17, 18, 50).getTime());
  assert.ok(rows[0].text.startsWith('新增待跟进'));
});
await check('行首 [待推进] 保留在正文开头（供上层严格匹配）', () => {
  assert.ok(rows[1].text.startsWith('[待推进] 按上下文长度换本子'));
});
const logs = [
  { at: T0 + 2 * H, text: '尾巴加到30条已经改完，跑了一轮', project: 'QQ微信桥接' },
  { at: T0 + 3 * H, text: '今天天气不错', project: 'QQ微信桥接' },
  { at: T0 + 4 * H, text: '尾巴加到30条是别的项目干的', project: 'RVC变声唱歌' },
];
const fi = [{ project: 'QQ微信桥接', source: 'card-next', title: '把尾巴加到 30 条吧' }];
const touchMap = buildTouches(fi, logs);
await check('日志里有连续 6 字重合 → 记为动过（取最新一条）', () => {
  const hit = touchMap[followKey(fi[0])];
  assert.ok(hit);
  assert.equal(hit.at, T0 + 2 * H);
});
await check('同句但在别的项目下 → 不算（防跨项目误判）', () => {
  const onlyOther = buildTouches(fi, [logs[2]]);
  assert.equal(onlyOther[followKey(fi[0])], undefined);
});
await check('标题短于 6 字 / 完全对不上 → 不算证据', () => {
  assert.equal(buildTouches([{ ...fi[0], title: '重启 DSH' }], logs)[followKey({ ...fi[0], title: '重启 DSH' })], undefined);
  assert.equal(buildTouches(fi, [logs[1]])[followKey(fi[0])], undefined);
});
// 跨项目模板句：「控制台图书馆专属」这种每个项目日志都会写的句子，不能当成「动过」
const boilerLogs = [
  { at: T0 + H, text: '控制台图书馆待跟进面板加好了，尾巴也加长到 30 条', project: 'QQ微信桥接' },
  { at: T0 + 2 * H, text: '控制台图书馆待跟进面板改好了', project: '模型链与路由' },
  { at: T0 + 3 * H, text: '控制台图书馆待跟进面板改好了', project: 'RVC变声唱歌' },
];
const boilerItem = [{ project: 'QQ微信桥接', source: 'card-next', title: '控制台图书馆待跟进面板要加一个登记框' }];
await check('跨 3 个项目的模板句被过滤，不当动过证据', () => {
  assert.equal(buildTouches(boilerItem, boilerLogs)[followKey(boilerItem[0])], undefined);
});
fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed) process.exit(1);

