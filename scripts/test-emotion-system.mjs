// 情绪系统回归测试（2026-10-30）
// 覆盖：事件召回、强度折减、半衰期衰减、表现模式、提示词、持久化。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EMOTION_KEYS, resolveEmotionConfig, createEmotionRecord, decayEmotionRecord,
  detectEmotionEvents, applyEmotionEvent, emotionSnapshot, primaryEmotion,
  expressionModes, buildEmotionPrompt, createEmotionStore,
  outreachBackoffMs, buildOutreachNote, applyChatBoost, softGain
} from '../src/emotion/emotion-lib.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}
function approx(a, b, tol = 1.2) { return Math.abs(Number(a) - Number(b)) <= tol; }

const cfg = resolveEmotionConfig({});
const now = Date.UTC(2026, 9, 30, 12, 0, 0);

console.log('\n【1】初始状态与平静提示');
{
  const rec = createEmotionRecord(cfg, now);
  check('八个维度齐全', EMOTION_KEYS.every((k) => Number.isFinite(rec.emotions[k])));
  check('初始为平静', primaryEmotion(rec, cfg, now).label === '平静');
  const p = buildEmotionPrompt(rec, cfg, { now });
  check('平静时不强行演情绪', p.includes('心情比较平') && p.includes('不用刻意演'));
  check('提示词不暴露分数', !/\d+\s*\/\s*100/.test(p));
}

console.log('\n【2】被夸 → 开心/害羞/亲近上升');
{
  const rec = createEmotionRecord(cfg, now);
  const before = { ...rec.emotions };
  const r = detectEmotionEvents('小吉真可爱，夸夸你', { sender: '小明', isGroup: true, directedAtSelf: true });
  check('识别到被夸', r.some((e) => e.type === 'praise'), JSON.stringify(r));
  for (const e of r) applyEmotionEvent(rec, e, cfg, { now, isGroup: true, directedAtSelf: true });
  check('开心上升', rec.emotions.joy > before.joy, `${before.joy}→${rec.emotions.joy}`);
  check('害羞上升', rec.emotions.shyness > before.shyness);
  check('亲近上升', rec.emotions.affection > before.affection);
}

console.log('\n【3】被骂 → 生气；老大骂 → 更伤心');
{
  const rec = createEmotionRecord(cfg, now);
  const r = detectEmotionEvents('你真笨，滚', { sender: '小明', isGroup: true, directedAtSelf: true });
  check('识别到攻击', r.some((e) => e.type === 'attack'), JSON.stringify(r));
  for (const e of r) applyEmotionEvent(rec, e, cfg, { now, isGroup: true, directedAtSelf: true });
  check('生气上升', rec.emotions.anger > 8);
  check('亲近下降', rec.emotions.affection < 55);

  const rec2 = createEmotionRecord(cfg, now);
  const r2 = detectEmotionEvents('你真笨，滚', { sender: '老大', isGroup: false, isOwner: true });
  check('老大攻击走 hurt_owner', r2.some((e) => e.type === 'hurt_owner'), JSON.stringify(r2));
  for (const e of r2) applyEmotionEvent(rec2, e, cfg, { now, isOwner: true });
  check('老大骂会伤心', rec2.emotions.sadness > 15, `sadness=${rec2.emotions.sadness}`);
}

console.log('\n【4】群聊未指向她的攻击不记账');
{
  const rec = createEmotionRecord(cfg, now);
  const r = detectEmotionEvents('你真笨，滚', { sender: '路人', isGroup: true, directedAtSelf: false });
  check('不产生事件', r.length === 0, JSON.stringify(r));
  check('记录未变', rec.emotions.anger === 8);
}

console.log('\n【5】道歉能消气，但不是瞬间清零');
{
  const rec = createEmotionRecord(cfg, now);
  for (const e of detectEmotionEvents('你真笨，滚', { sender: '小明', isGroup: true, directedAtSelf: true })) {
    applyEmotionEvent(rec, e, cfg, { now, isGroup: true, directedAtSelf: true });
  }
  const angry = rec.emotions.anger;
  for (const e of detectEmotionEvents('对不起，是我不好', { sender: '小明', isGroup: true, directedAtSelf: true })) {
    applyEmotionEvent(rec, e, cfg, { now: now + 1000, isGroup: true, directedAtSelf: true });
  }
  check('生气下降', rec.emotions.anger < angry, `${angry}→${rec.emotions.anger}`);
  check('没有清零', rec.emotions.anger > 8, `anger=${rec.emotions.anger}`);
}

console.log('\n【6】笑死不再被误判成攻击');
{
  const r = detectEmotionEvents('哈哈哈哈笑死', { sender: '小明', isGroup: true, directedAtSelf: false });
  check('识别为好笑', r.some((e) => e.type === 'laughter'), JSON.stringify(r));
  check('没有攻击事件', !r.some((e) => e.type === 'attack'), JSON.stringify(r));
}

console.log('\n【7】玩心积累 → 犯贱模式');
{
  const rec = createEmotionRecord(cfg, now);
  for (let i = 0; i < 4; i += 1) {
    const e = { type: 'laughter', cause: '聊得好笑', strength: 1 };
    applyEmotionEvent(rec, e, cfg, { now: now + i * 60000 });
  }
  check('玩心超过阈值', rec.emotions.playfulness >= 52, `playfulness=${rec.emotions.playfulness}`);
  check('出现犯贱模式', expressionModes(rec, cfg, now + 5 * 60000).some((m) => m.key === '犯贱'));
}

console.log('\n【8】亲近积累 → 撒娇模式');
{
  const rec = createEmotionRecord(cfg, now);
  for (let i = 0; i < 2; i += 1) {
    const e = { type: 'affection', cause: '对方在亲近你', strength: 1 };
    applyEmotionEvent(rec, e, cfg, { now: now + i * 60000, isOwner: true });
  }
  check('亲近超过阈值', rec.emotions.affection >= 62, `affection=${rec.emotions.affection}`);
  check('出现撒娇模式', expressionModes(rec, cfg, now + 5 * 60000).some((m) => m.key === '撒娇'));
}

console.log('\n【9】半衰期衰减：4 小时后开心明显回落');
{
  const rec = createEmotionRecord(cfg, now);
  rec.emotions.joy = 80;
  rec.updatedAt = now;
  decayEmotionRecord(rec, cfg, now + 4 * 60 * 60 * 1000);
  // joy 半衰期 2h，4h 后应落在 45 + 35*0.25 ≈ 53.75
  check('按半衰期衰减', approx(rec.emotions.joy, 53.8, 2), `joy=${rec.emotions.joy}`);
  check('没有掉到基线以下', rec.emotions.joy >= 45);
}

console.log('\n【10】提示词：完整版有规则，日常版更短');
{
  const rec = createEmotionRecord(cfg, now);
  rec.emotions.anger = 70;
  rec.lastCause = '被「小明」骂了';
  rec.lastEventAt = now;
  const full = buildEmotionPrompt(rec, cfg, { full: true, now });
  const brief = buildEmotionPrompt(rec, cfg, { full: false, now });
  check('完整版包含情绪系统规则', full.includes('【情绪系统】'));
  check('日常版不重复规则', !brief.includes('【情绪系统】'));
  check('日常版包含此刻情绪', brief.includes('【此刻情绪】') && brief.includes('生气'));
  check('完整版更长', full.length > brief.length);
  check('带原因但不带分数', brief.includes('小明') && !/\d+\s*\/\s*100/.test(brief));
}

console.log('\n【11】持久化：写入后可重新读回');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emotion-test-'));
  const file = path.join(dir, 'emotion.json');
  const store = createEmotionStore(file);
  const r = store.applyMessage('private:1', { sender: '老大', text: '抱抱你，摸摸头', isOwner: true }, cfg, now);
  check('产生被亲近事件', r.events.some((e) => e.type === 'affection'), JSON.stringify(r.events));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('已落盘', raw.conversations['private:1']?.emotions?.affection > 55);
  const store2 = createEmotionStore(file);
  const snap = store2.snapshot('private:1', cfg, now + 1000);
  check('重新读回同一状态', snap.emotions.affection === Math.round(raw.conversations['private:1'].emotions.affection));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n【12】关闭开关后不注入');
{
  const rec = createEmotionRecord(cfg, now);
  const off = resolveEmotionConfig({ socialV2: { emotion: { enabled: false } } });
  check('关闭后提示为空', buildEmotionPrompt(rec, off, { now }) === '');
}

console.log('\n【13】被冷落闸门：按会话分桶 + 情绪沉淀 + 软恢复');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emotion-outreach-'));
  const file = path.join(dir, 'emotion.json');
  const store = createEmotionStore(file);
  const oc = resolveEmotionConfig({}).outreach;
  const a = 'private:1001';
  const b = 'private:1002';

  check('初始计数为 0', store.getOutreach(a, now).coldStreak === 0);
  store.markOutreachInitiation(a, now);
  store.markOutreachInitiation(a, now + 1000);
  store.markOutreachInitiation(a, now + 2000);
  check('A 连续 3 次主动发起已计数', store.getOutreach(a, now + 3000).coldStreak === 3);
  check('B 不受 A 影响（按会话隔离）', store.getOutreach(b, now + 3000).coldStreak === 0);

  store.recordInboundAt(a, now + 4000);
  check('A 被回复后计数归零', store.getOutreach(a, now + 5000).coldStreak === 0);
  store.markOutreachInitiation(a, now + 6000);
  store.markOutreachInitiation(a, now + 7000);
  store.markOutreachInitiation(a, now + 8000);

  // 被拦：情绪沉淀落在共享整体心情上
  const before = { ...store.raw().conversations['self'].emotions };
  store.markOutreachHeld(a, cfg, now + 9000);
  const after = { ...store.raw().conversations['self'].emotions };
  check('被拦后失落上升', after.disappointed > before.disappointed, `${before.disappointed}->${after.disappointed}`);
  check('被拦后孤独上升', after.lonely > before.lonely);
  check('被拦后亲近下降', after.affection < before.affection);
  check('被拦记下时间点', store.getOutreach(a, now + 9500).heldAt === now + 9000);

  check('未歇够不软恢复', store.tryRecoverOutreach(a, oc, now + 10000) === false);
  check('歇够后软恢复归零', store.tryRecoverOutreach(a, oc, now + 9000 + oc.recoverMs + 1000) === true);
  check('软恢复后计数归零', store.getOutreach(a, now + 9000 + oc.recoverMs + 2000).coldStreak === 0);
  check('B 始终独立', store.getOutreach(b, now).coldStreak === 0);

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('分桶结构已落盘', !!raw.conversations['self']?.outreachByPeer?.[a]);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n【14】两不误：感受早出现（时间驱动）+ 行为软退避（指数）');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emotion-outreach2-'));
  const file = path.join(dir, 'emotion.json');
  const store = createEmotionStore(file);
  const oc = resolveEmotionConfig({}).outreach;
  const a = 'private:2001';

  // 指数退避：第一次没回就收敛，但永不彻底封死。
  check('没被冷落时不等待', outreachBackoffMs(0, oc) === 0);
  check('第 1 次没回等一个 base', outreachBackoffMs(1, oc) === oc.baseBackoffMs);
  check('第 2 次没回等两个 base', outreachBackoffMs(2, oc) === oc.baseBackoffMs * 2);
  check('第 3 次没回等四个 base', outreachBackoffMs(3, oc) === oc.baseBackoffMs * 4);
  check('再多次也钳在上限（永不封死）', outreachBackoffMs(20, oc) === oc.maxBackoffMs);

  // 注记：第一次没回就可见，但给对方合理回复时间（不误伤延迟回复）。
  store.markOutreachInitiation(a, now);
  const st1 = store.getOutreach(a, now);
  check('刚发完不算被冷落', buildOutreachNote(st1, oc, now + 1000) === '');
  const light = buildOutreachNote(st1, oc, now + oc.noReplyMs + 1000);
  check('过了合理回复时间就出现感受', light.includes('讪讪'));
  store.markOutreachInitiation(a, now + oc.baseBackoffMs + 1000);
  const heavy = buildOutreachNote(store.getOutreach(a, now + oc.baseBackoffMs + 1000), oc, now + oc.baseBackoffMs + oc.noReplyMs + 2000);
  check('连着没回会落寞', heavy.includes('落寞'));
  store.recordInboundAt(a, now + oc.baseBackoffMs + 3000);
  check('对方一回复注记立刻消失', buildOutreachNote(store.getOutreach(a, now + oc.baseBackoffMs + 4000), oc, now + oc.baseBackoffMs + 4000) === '');

  // 时间驱动 tick：渐进、节流、上限、回暖。
  const b = 'private:2002';
  store.markOutreachInitiation(b, now);
  const e0 = { ...store.raw().conversations['self'].emotions };
  const r1 = store.noteOutreachIdle(b, oc, now + oc.noReplyMs + 1000);
  const e1 = { ...store.raw().conversations['self'].emotions };
  check('沉默够久才 tick', r1.ticked === true);
  check('孤独随时间上升', e1.lonely > e0.lonely);
  check('失落随时间上升', e1.disappointed > e0.disappointed);
  check('亲近轻微回落', e1.affection < e0.affection);
  const r2 = store.noteOutreachIdle(b, oc, now + oc.noReplyMs + 2000);
  check('冷却内不重复堆叠', r2.ticked === false);
  const r3 = store.noteOutreachIdle(b, oc, now + oc.noReplyMs + oc.tickCooldownMs + 2000);
  check('歇过一个冷却周期再涨一次', r3.ticked === true);
  check('tick 有上限不堆爆', store.raw().conversations['self'].emotions.lonely <= oc.tickCap);
  store.recordInboundAt(b, now + oc.noReplyMs + oc.tickCooldownMs + 3000);
  check('对方回复后不再 idle', store.noteOutreachIdle(b, oc, now + oc.noReplyMs + oc.tickCooldownMs + 4000).idle === false);

  // 软恢复：heldAt 不被反复刷新，歇够真能恢复。
  const c = 'private:2003';
  store.markOutreachInitiation(c, now);
  store.markOutreachHeld(c, cfg, now + 1000);
  const held1 = store.getOutreach(c, now + 2000).heldAt;
  store.markOutreachHeld(c, cfg, now + oc.tickCooldownMs + 3000);
  const held2 = store.getOutreach(c, now + oc.tickCooldownMs + 4000).heldAt;
  check('被反复拦下不刷新歇够计时', held1 === held2);
  check('未歇够不恢复', store.tryRecoverOutreach(c, oc, held1 + oc.recoverMs - 1000) === false);
  check('歇够后真能恢复', store.tryRecoverOutreach(c, oc, held1 + oc.recoverMs + 1000) === true);
  check('恢复后可重新主动找一次', outreachBackoffMs(store.getOutreach(c, held1 + oc.recoverMs + 2000).coldStreak, oc) === 0);

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n【15】越聊越嗨有软上限：连聊 60 条也不会钉在 100');
{
  check('水位以下全额生效', softGain(45, 10) === 10, String(softGain(45, 10)));
  check('接近上限时增益衰减', softGain(78, 10) < 2, String(softGain(78, 10)));
  check('到顶后不再上涨', softGain(90, 10) === 0, String(softGain(90, 10)));
  check('负增量不受影响', softGain(90, -7) === -7, String(softGain(90, -7)));

  const rec = createEmotionRecord(cfg, now);
  let t = now;
  for (let i = 0; i < 60; i += 1) {
    t += 60 * 1000;
    applyChatBoost(rec, cfg, { now: t, streak: 5, envScale: 1.15, posFactor: 1 });
    decayEmotionRecord(rec, cfg, t);
  }
  check('连聊后开心没有钉在 100', rec.emotions.joy < 85, `joy=${rec.emotions.joy}`);
  check('连聊后玩心没有钉在 100', rec.emotions.playfulness < 85, `playfulness=${rec.emotions.playfulness}`);
  check('但仍然明显高于基线', rec.emotions.joy > cfg.baseline.joy + 10, `joy=${rec.emotions.joy}`);
}

console.log('\n【16】原因跟着主导情绪走：被骂不会写成「开心的原因」');
{
  const rec = createEmotionRecord(cfg, now);
  rec.emotions.joy = 70;
  rec.lastCause = '刚才聊得好笑';
  rec.lastCauseByKey = { joy: { cause: '刚才聊得好笑', at: now, delta: 12 } };
  for (const e of detectEmotionEvents('你真笨，滚', { sender: '小明', isGroup: true, directedAtSelf: true })) {
    applyEmotionEvent(rec, e, cfg, { now: now + 1000, isGroup: true, directedAtSelf: true });
  }
  const snap = emotionSnapshot(rec, cfg, now + 2000);
  check('主导仍是开心', snap.key === 'joy', snap.key);
  check('原因没有被攻击覆盖', snap.cause === '刚才聊得好笑', snap.cause);

  // 老存档（没有 delta）的起因不给展示，避免「明显开心（被骂了）」续命
  const legacy = createEmotionRecord(cfg, now);
  legacy.emotions.joy = 70;
  legacy.lastCause = '被「小明」骂了';
  legacy.lastCauseByKey = { joy: { cause: '被「小明」骂了', at: now } };
  check('无方向的旧起因不硬套', emotionSnapshot(legacy, cfg, now + 1000).cause === '');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
