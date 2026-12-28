/**
 * 饭盆（讨饭/投喂）离线测试。
 *
 * 风格与 test-group-budget / test-presleep-gate 一致：固定时间戳、纯函数断言、不碰网络。
 * 覆盖的是**会真花钱/真放行发言**的判定，所以边界必须钉死：
 * 冷却、每日次数、档位、封顶、以及「红包消息不能误判成聊天里提到红包」。
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectRedPacket, parseFeedCommand, planBeg, begLicenseActive, buildBegLine,
  buildFeedThanksLine, buildRedPacketForwardLine,
  sumFeedYuan, appendFeedEntry, readTodayFeed, countBegsToday,
  begCooldownRemain, describeCooldown, resolveFoodConfig, FOOD_DEFAULTS
} from '../src/food-bank.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    fail += 1;
    console.error(`  ✗ ${name}\n      ${error?.message ?? error}`);
  }
}

// 北京时间 2026-10-26 12:00 = UTC 04:00
const NOW = Date.UTC(2026, 9, 26, 4, 0, 0);
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

console.log('\n[1] 红包识别');
check('SnowLuma 实测形态：纯文本 [QQ红包]', () => {
  const r = detectRedPacket({ segments: [{ type: 'text', data: { text: '[QQ红包]请使用新版手机QQ查收红包。' } }], text: '[QQ红包]请使用新版手机QQ查收红包。' });
  assert.ok(r, '应识别为红包');
});
check('只有 [红包] 也要认（不同网关措辞）', () => {
  assert.ok(detectRedPacket({ text: '[红包]恭喜发财' }));
});
check('json 段里出现 redpacket 卡片的网关形态', () => {
  const r = detectRedPacket({
    segments: [{ type: 'json', data: { data: '{"app":"com.tencent.mobileqq.redpacket","desc":"恭喜发财"}' } }],
    text: '[卡片消息]'
  });
  assert.ok(r, 'json 卡片应识别');
});
check('普通聊天提到"红包"不算投喂', () => {
  assert.strictEqual(detectRedPacket({ text: '下次我发红包给你们' }), null);
  assert.strictEqual(detectRedPacket({ text: '红包收到了，还了一半' }), null);
});
check('空输入安全', () => {
  assert.strictEqual(detectRedPacket({}), null);
  assert.strictEqual(detectRedPacket({ segments: null, text: null }), null);
});

console.log('\n[2] 讨饭许可（planBeg）');
check('normal 档不讨（还有钱，讨饭像诈骗）', () => {
  const r = planBeg({ tier: 'normal', now: NOW });
  assert.strictEqual(r.allow, false);
  assert.strictEqual(r.reason, 'tier');
});
check('save 档可以讨', () => {
  assert.strictEqual(planBeg({ tier: 'save', now: NOW }).allow, true);
});
check('stop 档可以讨（这是设计核心：没钱才开口）', () => {
  assert.strictEqual(planBeg({ tier: 'stop', now: NOW }).allow, true);
});
check('余额熔断（stopReason=balance）不讨', () => {
  const r = planBeg({ tier: 'stop', stopReason: 'balance', now: NOW });
  assert.strictEqual(r.allow, false);
  assert.strictEqual(r.reason, 'balance');
});
check('总开关关闭则不讨', () => {
  assert.strictEqual(planBeg({ tier: 'stop', enabled: false, now: NOW }).reason, 'disabled');
});
check('冷却未到不让讨，并给出剩余毫秒', () => {
  const r = planBeg({ tier: 'stop', now: NOW, lastBegAt: NOW - 30 * MIN, cooldownMs: 2 * HOUR });
  assert.strictEqual(r.allow, false);
  assert.strictEqual(r.reason, 'cooldown');
  assert.strictEqual(r.remainMs, 90 * MIN);
});
check('冷却刚满可以讨', () => {
  assert.strictEqual(planBeg({ tier: 'stop', now: NOW, lastBegAt: NOW - 2 * HOUR, cooldownMs: 2 * HOUR }).allow, true);
});
check('今日次数用尽不让讨', () => {
  const r = planBeg({ tier: 'stop', now: NOW, begCountToday: 3, maxPerDay: 3 });
  assert.strictEqual(r.allow, false);
  assert.strictEqual(r.reason, 'daily-limit');
});
check('冷却为 0 时永远放行（配置极端的兜底）', () => {
  assert.strictEqual(planBeg({ tier: 'stop', now: NOW, lastBegAt: NOW - 1, cooldownMs: 0 }).allow, true);
});

console.log('\n[3] 讨饭通行证（begLicenseActive）');
check('刚开的许可有效', () => {
  assert.strictEqual(begLicenseActive({ license: { at: NOW, used: 0 }, now: NOW + MIN }), true);
});
check('用过一条就失效（一次只放一句）', () => {
  assert.strictEqual(begLicenseActive({ license: { at: NOW, used: 1 }, now: NOW + MIN }), false);
});
check('过期失效', () => {
  assert.strictEqual(begLicenseActive({ license: { at: NOW, used: 0, ttlMs: 10 * MIN }, now: NOW + 11 * MIN }), false);
});
check('没有许可/脏数据不放行', () => {
  assert.strictEqual(begLicenseActive({ license: null, now: NOW }), false);
  assert.strictEqual(begLicenseActive({ license: { used: 0 }, now: NOW }), false);
  assert.strictEqual(begLicenseActive({}), false);
});

console.log('\n[4] 投喂命令');
check('带金额与备注', () => {
  assert.deepStrictEqual(parseFeedCommand('/投喂 1.5 加个鸡腿'), { amount: 1.5, note: '加个鸡腿' });
});
check('只带金额', () => {
  assert.deepStrictEqual(parseFeedCommand('/投喂 2'), { amount: 2, note: '' });
});
check('全角斜杠也认', () => {
  assert.strictEqual(parseFeedCommand('／投喂 0.5').amount, 0.5);
});
check('不带金额 → amount=null（由上层提示用法）', () => {
  const r = parseFeedCommand('/投喂');
  assert.ok(r);
  assert.strictEqual(r.amount, null);
});
check('负数/非数字判非法', () => {
  // `/投喂 -1`：负号不匹配金额段，整个 -1 落进备注 → amount=null，上层提示用法
  assert.strictEqual(parseFeedCommand('/投喂 -1').amount, null);
  // `/投喂 0`：能解析出 0，但 0 元投喂无意义 → invalid，由上层提示用法
  assert.strictEqual(parseFeedCommand('/投喂 0').invalid, true);
  assert.strictEqual(parseFeedCommand('/投喂 abc').amount, null);
});
check('普通消息不误判成命令', () => {
  assert.strictEqual(parseFeedCommand('投喂一点饭'), null);
  assert.strictEqual(parseFeedCommand('我投喂 3 块'), null);
});

console.log('\n[5] 投喂汇总与封顶');
const dayStart = Date.UTC(2026, 9, 25, 16, 0, 0); // 北京时间 10-26 00:00
const entries = [
  { at: dayStart - HOUR, yuan: 5 },            // 昨天的，不算
  { at: dayStart + 10 * MIN, yuan: 0.5 },      // 今天
  { at: dayStart + 20 * MIN, yuan: 0.5 },
  { at: dayStart + 30 * MIN, yuan: 1.5 },
  { at: NOW, yuan: 0 }                          // 讨饭记录，金额 0 不计数
];
check('只算今天、合理合计', () => {
  const r = sumFeedYuan({ entries, now: NOW, capYuan: 10 });
  assert.strictEqual(r.rawYuan, 2.5);
  assert.strictEqual(r.yuan, 2.5);
  assert.strictEqual(r.count, 3);
  assert.strictEqual(r.capped, false);
});
check('超额被封顶，但 raw 如实保留', () => {
  const r = sumFeedYuan({ entries, now: NOW, capYuan: 2 });
  assert.strictEqual(r.yuan, 2);
  assert.strictEqual(r.rawYuan, 2.5);
  assert.strictEqual(r.capped, true);
});
check('空账本安全', () => {
  const r = sumFeedYuan({ entries: [], now: NOW });
  assert.strictEqual(r.yuan, 0);
  assert.strictEqual(r.count, 0);
});
check('脏数据（null/字符串/NaN）忽略', () => {
  const r = sumFeedYuan({ entries: [null, { at: 'x', yuan: 1 }, { at: NOW, yuan: 'NaN' }, { at: NOW, yuan: -3 }], now: NOW });
  assert.strictEqual(r.yuan, 0);
});

console.log('\n[6] 讨饭次数与冷却文案');
check('只数今天的 beg 记录', () => {
  const list = [
    { at: dayStart - HOUR, source: 'beg' },
    { at: dayStart + 5 * MIN, source: 'beg' },
    { at: NOW - MIN, source: 'beg' },
    { at: NOW - MIN, source: 'manual' }
  ];
  assert.strictEqual(countBegsToday({ entries: list, now: NOW }), 2);
});
check('冷却剩余/已过', () => {
  assert.strictEqual(begCooldownRemain({ lastBegAt: NOW - 30 * MIN, now: NOW, cooldownMs: 2 * HOUR }), 90 * MIN);
  assert.strictEqual(begCooldownRemain({ lastBegAt: NOW - 3 * HOUR, now: NOW, cooldownMs: 2 * HOUR }), 0);
  assert.strictEqual(begCooldownRemain({ lastBegAt: 0, now: NOW }), 0);
});
check('冷却文案分档', () => {
  assert.strictEqual(describeCooldown(30 * 1000), '30 秒');
  assert.strictEqual(describeCooldown(45 * MIN), '45 分钟');
  assert.strictEqual(describeCooldown(2 * HOUR), '2.0 小时');
});

console.log('\n[7] 配置兜底（resolveFoodConfig）');
check('默认值', () => {
  const c = resolveFoodConfig({});
  assert.strictEqual(c.enabled, true);
  assert.strictEqual(c.yuanPerRedPacket, FOOD_DEFAULTS.yuanPerRedPacket);
  assert.strictEqual(c.dailyCapYuan, FOOD_DEFAULTS.dailyCapYuan);
  assert.deepStrictEqual(c.allowTiers, ['save', 'critical', 'stop']);
  assert.strictEqual(c.ledgerFile, 'state/food-ledger.jsonl');
});
check('脏值回落到默认，不抛错', () => {
  const c = resolveFoodConfig({ yuanPerRedPacket: 'x', dailyCapYuan: -1, begCooldownMs: NaN, begMaxPerDay: null, allowTiers: [] });
  assert.strictEqual(c.yuanPerRedPacket, FOOD_DEFAULTS.yuanPerRedPacket);
  assert.strictEqual(c.dailyCapYuan, FOOD_DEFAULTS.dailyCapYuan);
  assert.strictEqual(c.begCooldownMs, FOOD_DEFAULTS.begCooldownMs);
  assert.strictEqual(c.begMaxPerDay, FOOD_DEFAULTS.begMaxPerDay);
  assert.deepStrictEqual(c.allowTiers, ['save', 'critical', 'stop']);
});
check('enabled=false 能关掉', () => {
  assert.strictEqual(resolveFoodConfig({ enabled: false }).enabled, false);
});

console.log('\n[8] 账本读写（临时目录，真文件）');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foodbank-'));
const ledger = path.join(tmpDir, 'food-ledger.jsonl');
check('追加后能读回今天的记录', () => {
  appendFeedEntry({ file: ledger, now: NOW - 10 * MIN, yuan: 0.5, by: '禾黎', source: 'redpacket' });
  appendFeedEntry({ file: ledger, now: NOW - 5 * MIN, yuan: 1, by: 'owner', source: 'manual', note: '鸡腿' });
  appendFeedEntry({ file: ledger, now: dayStart - HOUR, yuan: 9, by: '昨天', source: 'manual' });
  const rows = readTodayFeed({ file: ledger, now: NOW });
  assert.strictEqual(rows.length, 2, `应只读今天 2 条，实际 ${rows.length}`);
  assert.strictEqual(rows[0].by, '禾黎');
  const sum = sumFeedYuan({ entries: rows, now: NOW, capYuan: 10 });
  assert.strictEqual(sum.yuan, 1.5);
});
check('文件不存在时静默返回空', () => {
  assert.deepStrictEqual(readTodayFeed({ file: path.join(tmpDir, 'nope.jsonl'), now: NOW }), []);
});
check('坏行跳过，不影响其它记录', () => {
  fs.appendFileSync(ledger, 'not json\n{broken\n', 'utf8');
  const rows = readTodayFeed({ file: ledger, now: NOW });
  assert.strictEqual(rows.length, 2);
});
check('写盘失败不抛（目录不存在）', () => {
  const r = appendFeedEntry({ file: path.join(tmpDir, 'nodir', 'x.jsonl'), now: NOW, yuan: 1 });
  assert.strictEqual(r, null);
});
fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('\n[9] 提示词文案');
check('讨饭文案含讨饭与"别编金额"约束', () => {
  const line = buildBegLine({ remainingYuan: 0.2, minuteGap: 130 });
  assert.ok(line.includes('讨饭'));
  assert.ok(line.includes('一条'), '必须强调只发一条');
  assert.ok(line.includes('金额'), '必须禁止编造金额');
  assert.ok(line.includes('130 分钟'), '应带上次讨饭的时间间隔');
});
check('文案不能出现"抢到几毛"这类可被模仿的示例金额', () => {
  const line = buildBegLine({ remainingYuan: 0 });
  assert.ok(!/抢到\s*\d/.test(line));
});

console.log('\n[10] 收不了红包 → 请转发给老大');
check('转发说法包含「收不了红包 + 转发 + 加餐」三要素', () => {
  const line = buildRedPacketForwardLine({ ownerName: '老大', ownerQQ: '<qq-id>' });
  assert.ok(line.includes('收不了红包'), '必须说明收不了');
  assert.ok(line.includes('转发'), '必须给出转发替代路径');
  assert.ok(line.includes('加餐'), '必须说清转过去有好处');
  assert.ok(line.includes('QQ <qq-id>'), '配了号就要报出来，否则群里没人知道老大是谁');
});
check('ownerQQ 留空时不报号，但不崩', () => {
  const line = buildRedPacketForwardLine({ ownerName: '老大', ownerQQ: '' });
  assert.ok(line.includes('老大'));
  assert.ok(!line.includes('QQ'), '没配号就不该出现 QQ 字样');
});
check('关掉 forwardRedPacket 时整句为空', () => {
  assert.strictEqual(buildRedPacketForwardLine({ enabled: false }), '');
});
check('道谢文案同时含道谢与转发', () => {
  const line = buildFeedThanksLine({ by: '阿肥', ownerQQ: '<qq-id>' });
  assert.ok(line.includes('阿肥'), '要点名是谁发的红包');
  assert.ok(line.includes('道谢'));
  assert.ok(line.includes('转发'));
  assert.ok(!/抢到\s*\d/.test(line), '不能出现可被模仿的示例金额');
});
check('道谢文案在关掉转发时仍保留道谢', () => {
  const line = buildFeedThanksLine({ by: '阿肥', forwardRedPacket: false });
  assert.ok(line.includes('道谢'));
  assert.ok(!line.includes('转发'));
});
check('讨饭文案带上转发说法', () => {
  const line = buildBegLine({ remainingYuan: 0, ownerName: '老大', ownerQQ: '<qq-id>' });
  assert.ok(line.includes('收不了红包'));
  assert.ok(line.includes('转发'));
});
check('配置校验：ownerQQ 只留数字、名字空白回落默认', () => {
  const c = resolveFoodConfig({ ownerName: '   ', ownerQQ: 'QQ: 2535-338954', forwardRedPacket: false });
  assert.strictEqual(c.ownerName, '老大');
  assert.strictEqual(c.ownerQQ, '<qq-id>');
  assert.strictEqual(c.forwardRedPacket, false);
});

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
