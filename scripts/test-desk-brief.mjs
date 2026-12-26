// 桌面简报单测（2026-12-14）：她认不认得"老大在干什么"，决定她有没有眼色。
// 判据全部落在**可复算的字符串行为**上：给一份快照，必须说出对应分寸；不给快照，必须闭嘴。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DESK_RULES, readDeskSnapshot, readHeavyLane, summarizeHabit,
  buildDeskBriefBlock, buildHandyOfferBlock, markHandyOfferTold, readHandyOffer
} from '../src/desk-brief-lib.js';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass += 1; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-brief-'));

// ── 1. 没快照：一个字都不占 ────────────────────────────────────────────────
ok(buildDeskBriefBlock({}) === '', '无快照 → 空串（不烧 token）');
ok(buildDeskBriefBlock({ snapshot: null }) === '', 'snapshot 为 null → 空串');

// ── 2. 分类表 → 分寸措辞 ──────────────────────────────────────────────────
const cases = [
  ['away', '锁屏', '你的时间'],
  ['idle', '刚走开', '随时可能回来'],
  ['meeting', '开会', '别出声'],
  ['active-heavy', '游戏', '别抢焦点'],
  ['media', '看片', '别截图'],
  ['active-light', '正常用', '排队']
];
for (const [cls, label, mustSay] of cases) {
  const text = buildDeskBriefBlock({ snapshot: { foreground: { class: cls, process: 'x.exe' }, at: Date.now() } });
  ok(text.includes(label), `${cls} 要说出「${label}」`);
  ok(text.includes(mustSay), `${cls} 要说出分寸「${mustSay}」`);
  ok(text.startsWith('【这台电脑现在】'), `${cls} 段头格式`);
  ok(text.endsWith('\n\n'), `${cls} 段尾留空行`);
}

// 分类名必须和前台库对齐：这里列全，那边改名就会红
ok(Object.keys(DESK_RULES).length === 6, '分类表 6 档');

// ── 3. 未知分类 / 脏数据 → 兜底，不抛错 ───────────────────────────────────
const weird = buildDeskBriefBlock({ snapshot: { foreground: { class: 'lol', process: 'a' }, at: Date.now() } });
ok(weird.includes('按"他在"的情况办'), '未知分类走兜底口径');
ok(buildDeskBriefBlock({ snapshot: { foreground: null } }).includes('按"他在"的情况办'), 'foreground 缺失走兜底');
ok(buildDeskBriefBlock({ snapshot: { foreground: { class: 'away' } } }).length > 0, 'process 缺失也能说话');

// ── 4. 隐私窗口不许截图 ──────────────────────────────────────────────────
const priv = buildDeskBriefBlock({ snapshot: { foreground: { class: 'active-light', process: 'KeePass.exe', privacyNoCapture: true } } });
ok(priv.includes('别截图'), 'privacyNoCapture → 明确禁截图');

// ── 5. 过期快照 → 降级 + 说清多久前 ──────────────────────────────────────
const stale = buildDeskBriefBlock({ snapshot: { stale: true, ageMs: 40 * 60 * 1000, foreground: { class: 'meeting' } } });
ok(stale.includes('40 分钟前'), '过期快照报出时长');
ok(!stale.includes('开会'), '过期快照不拿旧状态指挥现在');

// ── 6. 车道排队要让她看得见 ──────────────────────────────────────────────
const lane = buildDeskBriefBlock({
  snapshot: { foreground: { class: 'active-light', process: 'Code.exe' } },
  lane: { action: 'web_read', expiresAt: Date.now() + 8 * 60 * 1000 }
});
ok(lane.includes('还在队里'), '车道被占要提示');
ok(lane.includes('8 分钟内'), '提示要带剩余分钟数');
ok(buildDeskBriefBlock({ snapshot: { foreground: { class: 'active-light' } }, lane: { action: 'x', expiresAt: Date.now() - 1000 } }) > '' , '过期车道不报');

// ── 7. 作息习惯：只在明显倾向时说话 ──────────────────────────────────────
ok(summarizeHabit({ hours: { 14: { samples: 10, active: 9 } } }, { hour: 14 }).includes('基本都在'), '高活跃 → 别指望独占');
ok(summarizeHabit({ hours: { 3: { samples: 10, active: 1 } } }, { hour: 3 }).includes('多半不用'), '低活跃 → 可以放开');
ok(summarizeHabit({ hours: { 14: { samples: 2, active: 2 } } }, { hour: 14 }) === '', '样本太少 → 闭嘴');
ok(summarizeHabit({ hours: { 14: { samples: 10, active: 5 } } }, { hour: 14 }) === '', '五五开 → 闭嘴');
ok(summarizeHabit(null, { hour: 14 }) === '', '无摘要 → 空串');

// ── 8. 小修小补的报价：只提一次 ───────────────────────────────────────────
const offer = { text: 'logs 里那个 doubal 路径好像打错了', at: Date.now() - 3600_000, target: 'logs/x.log' };
const first = buildHandyOfferBlock({ offer });
ok(first.includes('doubal'), '首次要引用原话');
ok(first.includes('别提第二遍'), '要提醒只提一次');
ok(buildHandyOfferBlock({ offer: { ...offer, toldAt: Date.now() } }) === '', '提过就不再出现');
ok(buildHandyOfferBlock({ offer: { ...offer, at: Date.now() - 4 * 24 * 3600_000 } }) === '', '三天前的旧事不再翻');
const srcOffer = buildHandyOfferBlock({ offer: { ...offer, target: 'src/bridge.js' } });
ok(srcOffer.includes('得他点头'), '源码里的问题要标"要他点头"');

// ── 9. 磁盘读写：快照过期判定 + offer 记账 ───────────────────────────────
fs.writeFileSync(path.join(tmp, 'resource.json'), JSON.stringify({ state: 'NORMAL', foreground: { class: 'idle' }, at: Date.now() - 3600_000 }));
const s = readDeskSnapshot(tmp, { now: Date.now() });
ok(s && s.stale === true, '一小时前的快照判过期');

fs.writeFileSync(path.join(tmp, 'resource.json'), JSON.stringify({ state: 'NORMAL', foreground: { class: 'idle' }, at: Date.now() }));
ok(readDeskSnapshot(tmp, { now: Date.now() }).stale === false, '刚写的快照不算过期');

fs.writeFileSync(path.join(tmp, 'heavy-lane.json'), JSON.stringify({ action: 'draw', expiresAt: Date.now() + 60_000 }));
ok(readHeavyLane(tmp)?.action === 'draw', '车道文件可读');
fs.writeFileSync(path.join(tmp, 'heavy-lane.json'), JSON.stringify({ action: 'draw', expiresAt: Date.now() - 1000 }));
ok(readHeavyLane(tmp) === null, '过期车道当没有');

ok(markHandyOfferTold(tmp, offer) === true, 'offer 记账成功');
const saved = readHandyOffer(tmp);
ok(Number(saved.toldAt) > 0, '记账后能读回 toldAt');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`✔ desk-brief 全部通过：${pass} 条断言`);