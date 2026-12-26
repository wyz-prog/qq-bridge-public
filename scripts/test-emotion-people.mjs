// 人际情绪整合层测试（2026-10-30）
// 覆盖：按人隔离、整体心情波及、事件去重跨调用（history 落库）、
//       事件流水自查、亲疏计算、夜间唤醒意愿、不可用降级。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPeopleEmotion, closenessOf } from '../src/emotion/emotion-people.js';
import { createEmotionDb } from '../src/emotion/emotion-db.js';
import { resolveEmotionConfig, createEmotionRecord } from '../src/emotion/emotion-lib.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const cfg = resolveEmotionConfig({});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emopeople-'));
const dbPath = path.join(dir, 'emotion.db');
const quiet = () => {};
const T0 = new Date(2026, 9, 30, 14, 0, 0).getTime(); // 下午，非睡眠时段

console.log('\n【1】按人记账：A 被骂不该算到 B 头上');
let pe = createPeopleEmotion({ dbPath, log: quiet });
{
  check('可用', pe.available === true);

  const before = pe.snapshot({ qq: '20001', at: T0 });
  const beforeAnger = before.feeling.anger;
  const beforeMood = before.mood.anger;

  // A 在群里点名骂她
  const r1 = pe.recordInbound({
    qq: '20001', name: '张三', conv: 'group:9', text: '你真垃圾，滚吧',
    isGroup: true, directedAtSelf: true, at: T0
  });
  check('识别出攻击事件', r1.applied.some((a) => a.type === 'attack' || a.type === 'attack_dirty'),
    JSON.stringify(r1.applied.map((a) => a.type)));

  const aAfter = pe.snapshot({ qq: '20001', at: T0 + 10 });
  check('张三身上的怒气明显上升', aAfter.feeling.anger > beforeAnger + 10,
    `${beforeAnger} → ${aAfter.feeling.anger}`);
  check('张三的好感被拉低', aAfter.feeling.affection < before.feeling.affection,
    `${before.feeling.affection} → ${aAfter.feeling.affection}`);

  // B 只是路过，什么都没做
  const bAfter = pe.snapshot({ qq: '20002', at: T0 + 10 });
  check('B（路人）没有情绪档案被平白写上', bAfter.person === null,
    JSON.stringify(bAfter.person));
}

console.log('\n【2】整体心情会被波及，但不是原样照搬');
{
  const snap = pe.snapshot({ qq: '20002', at: T0 + 10 });
  const moodAnger = snap.mood.anger;
  const aAnger = pe.snapshot({ qq: '20001', at: T0 + 10 }).feeling.anger;
  check('整体心情的怒气也涨了（会波及别人）', moodAnger > cfg.baseline.anger + 2,
    `${cfg.baseline.anger} → ${moodAnger}`);
  check('整体心情涨幅小于对张三本人的涨幅', moodAnger - cfg.baseline.anger < aAnger - cfg.baseline.anger,
    `mood+${(moodAnger - cfg.baseline.anger).toFixed(1)} vs 张三+${(aAnger - cfg.baseline.anger).toFixed(1)}`);

  // B 见到她时，实际情绪被整体心情带高 —— 这就是「波及到别人」
  const bEff = snap.effective.anger;
  check('B 感知到的她比基线更冲', bEff > cfg.baseline.anger,
    `${cfg.baseline.anger} → ${bEff.toFixed(1)}`);
  check('但没有张三那么冲', bEff < aAnger, `${bEff.toFixed(1)} vs ${aAnger}`);

  // 单次轻骂只漏几分，够不上「整体心情」的量级；再让两个人先后开火，
  // 整体心情才会真的沉下来 —— 这时给 B 的情绪行必须点明「不是针对你」。
  pe.recordInbound({ qq: '20005', name: '赵六', conv: 'group:9', text: '你也就这水平，废物', isGroup: true, directedAtSelf: true, at: T0 + 20 });
  pe.recordInbound({ qq: '20006', name: '孙七', conv: 'group:9', text: '真垃圾，闭嘴吧', isGroup: true, directedAtSelf: true, at: T0 + 30 });
  const line2 = pe.emotionLine({ qq: '20002', at: T0 + 40 });
  check('给 B 的情绪行里点明了整体心情', /整体心情/.test(line2), line2.slice(0, 160));
}

console.log('\n【3】事件去重跨调用生效（证明 history 真的落库）');
{
  const t = T0 + 60 * 1000;
  const first = pe.recordInbound({
    qq: '20003', name: '李四', conv: 'group:9', text: '你就是个废物',
    isGroup: true, directedAtSelf: true, at: t
  });
  const second = pe.recordInbound({
    qq: '20003', name: '李四', conv: 'group:9', text: '你就是个废物',
    isGroup: true, directedAtSelf: true, at: t + 5000
  });
  const third = pe.recordInbound({
    qq: '20003', name: '李四', conv: 'group:9', text: '你就是个废物',
    isGroup: true, directedAtSelf: true, at: t + 10000
  });
  const d1 = first.applied[0]?.delta?.anger ?? 0;
  const d2 = second.applied[0]?.delta?.anger ?? 0;
  const d3 = third.applied[0]?.delta?.anger ?? 0;
  check('连骂三次，第二次比第一次轻', d2 < d1, `${d1} → ${d2}`);
  check('第三次比第二次还轻（持续递减）', d3 < d2, `${d2} → ${d3}`);
  check('但不会降到 0（持续攻击仍会积累）', d3 > 0, String(d3));

  // 直接开库确认 history 有内容
  const raw = createEmotionDb(dbPath, { log: quiet });
  const rec = raw.loadPersonRecord('20003');
  check('库里存了完整记录而非只有 8 个数字', Array.isArray(rec?.history) && rec.history.length >= 1,
    `history=${rec?.history?.length}`);
  check('昼夜锚点也落库了', Number.isFinite(Number(rec?.circadianAt)), String(rec?.circadianAt));
  raw.close();
}

console.log('\n【4】她能自己查');
{
  const attacks = pe.selfQuery({ action: 'events', type: 'attack' });
  check('能查出被攻击的记录', attacks.events.length >= 1, JSON.stringify(attacks.events.length));
  const anyAttackDirty = pe.selfQuery({ action: 'events', type: 'attack_dirty' });
  const total = attacks.events.length + anyAttackDirty.events.length;
  check('攻击类事件能定位到人', total >= 1
    && [...attacks.events, ...anyAttackDirty.events].every((e) => !!e.qq));

  const people = pe.selfQuery({ action: 'people' });
  check('最近互动的人可列出', people.people.length >= 2, String(people.people.length));
  check('列出来的人带互动次数', people.people.every((p) => typeof p.interactions === 'number'));

  const mood = pe.selfQuery({ action: 'mood' });
  check('能读自己整体心情', typeof mood.mood.emotions.anger === 'number');

  const feel = pe.selfQuery({ action: 'feeling', qq: '20001' });
  check('能读对某人的感觉', feel.person && feel.feeling && typeof feel.feeling.emotions.anger === 'number');

  const count = pe.selfQuery({ action: 'count' });
  check('能数见过多少人', count.count >= 2, String(count.count));
}

console.log('\n【5】亲疏：聊得多、好感高才算近');
{
  const stranger = closenessOf({ interactions: 0 }, null);
  const casual = closenessOf({ interactions: 8 }, { emotions: { affection: 55 } });
  const close = closenessOf({ interactions: 60 }, { emotions: { affection: 85 } });
  check('没见过的人亲疏为 0', stranger === 0, String(stranger));
  check('熟人比泛泛之交更近', close > casual, `${close.toFixed(2)} vs ${casual.toFixed(2)}`);
  check('亲疏被夹在 0~1', close <= 1 && casual >= 0);
  // 聊得多但天天互怼（好感低）不该被判成挚友
  const hostile = closenessOf({ interactions: 80 }, { emotions: { affection: 10 } });
  check('聊得多但好感低的人不会算成很亲', hostile < close, `${hostile.toFixed(2)} vs ${close.toFixed(2)}`);
}

console.log('\n【6】熬夜到凌晨：她自己决定不接话');
{
  const t22 = new Date(2026, 9, 30, 22, 0, 0).getTime();
  pe.recordInbound({ qq: '20004', name: '王五', conv: 'group:9', text: '在吗', isGroup: true, at: t22 });
  const t3 = new Date(2026, 9, 31, 3, 0, 0).getTime();
  const rel = pe.reluctance({ qq: '20004', isGroup: true, at: t3 });
  check('凌晨三点困到不想被唤醒', rel.reluctant === true, JSON.stringify(rel));
  check('原因是困', (rel.causes || []).includes('已经很困了'), JSON.stringify(rel.causes));

  const day = pe.reluctance({ qq: '20004', isGroup: true, at: T0 });
  check('白天同一句不会摆脸色', day.reluctant === false, JSON.stringify(day));

  const called = pe.reluctance({ qq: '20004', isGroup: true, directedAtSelf: true, at: t3 });
  check('点名喊她会放宽（但不强求）', called.level < rel.level, `${called.level} vs ${rel.level}`);
}

console.log('\n【7】整体心情是「一天的量」，不会因为一个人就崩掉');
{
  // 加一个新的、关系更远的人，看他受波及的程度应随亲疏不同
  const far = pe.snapshot({ qq: '29999', at: T0 + 120 });
  check('陌生人的实际情绪仍以整体心情为主', far.effective.anger > cfg.baseline.anger,
    `${cfg.baseline.anger} → ${far.effective.anger.toFixed(1)}`);
}

console.log('\n【8】不可用时不能连累桥接');
{
  const blocker = path.join(dir, 'blocker.txt');
  fs.writeFileSync(blocker, 'x');
  const broken = createPeopleEmotion({ dbPath: path.join(blocker, 'x.db'), log: quiet });
  check('判定为不可用', broken.available === false);
  let alive = true;
  try {
    const r = broken.recordInbound({ qq: '1', name: 'x', text: '你真垃圾', isGroup: true, directedAtSelf: true, at: T0 });
    if (!Array.isArray(r.events) || r.events.length !== 0) alive = false;
    if (broken.emotionLine({ qq: '1', at: T0 }) !== '') alive = false;
    if (broken.selfQuery({ action: 'events' }).events.length !== 0) alive = false;
    const rel = broken.reluctance({ qq: '1', at: T0 });
    if (rel.reluctant !== false) alive = false;
  } catch { alive = false; }
  check('降级后不抛异常且返回安全值', alive);
  broken.close();
}

console.log('\n【9】饱和回归：连聊 60 条不会把心情顶死');
{
  const t0 = T0 + 10 * 60 * 1000;
  for (let i = 0; i < 60; i += 1) {
    pe.recordInbound({ qq: '20010', name: '话痨', conv: 'group:9', text: '在干嘛呀', isGroup: true, at: t0 + i * 60000 });
  }
  const after = pe.snapshot({ qq: '20010', at: t0 + 61 * 60000 });
  check('个人开心没有被钉在 100', after.feeling.joy < 85, `joy=${after.feeling.joy}`);
  check('整体心情的开心也没有被钉死', after.mood.joy < 85, `mood.joy=${after.mood.joy}`);
  check('整体心情的困倦不低于 floor', after.mood.fatigue >= 10, `mood.fatigue=${after.mood.fatigue}`);
}

console.log('\n【10】整体心情不会同时报「心情不错」和「情绪低沉」');
{
  const raw = createEmotionDb(dbPath, { log: quiet });
  const moodRec = {
    ...createEmotionRecord(cfg, Date.now()),
    emotions: { ...cfg.baseline, joy: 79, sadness: 26 },
    updatedAt: Date.now()
  };
  raw.saveMoodRecord(moodRec, Date.now());
  raw.close();
  const line = pe.emotionLine({ qq: '29999', at: Date.now() });
  check('仍然报整体心情', /整体心情/.test(line), line.slice(-120));
  check('正负不自相矛盾', !(line.includes('心情不错') && line.includes('情绪低沉')), line.slice(-120));
}

console.log('\n【11】自查读数和注入同源（会衰减）');
{
  const oldNow = Date.now() - 5 * 3600 * 1000;
  const raw = createEmotionDb(dbPath, { log: quiet });
  raw.touchPerson('20009', '老账', oldNow);
  const rec = createEmotionRecord(cfg, oldNow);
  rec.emotions.anger = 90;
  rec.updatedAt = oldNow;
  raw.savePersonRecord('20009', rec, oldNow);
  raw.writeFeeling('20009', rec.emotions, cfg, oldNow);
  raw.close();

  const feel = pe.selfQuery({ action: 'feeling', qq: '20009' });
  check('怒气读数已按半衰期衰减', feel.feeling.emotions.anger < 30, `anger=${feel.feeling.emotions.anger}`);
  check('读数时间戳是此刻', Math.abs(Number(feel.feeling.updatedAt) - Date.now()) < 10000);
  check('整体心情自查仍可用', typeof pe.selfQuery({ action: 'mood' }).mood.emotions.anger === 'number');
}

console.log('\n【12】情境归因：她先惹的，对方说气话不再加码生气（2026-11-19）');
{
  // 两个互不相干的 QQ，保证互不干扰：一个不归因（照原逻辑），一个归因（她先撩）。
  const t = T0 + 20 * 60 * 1000;
  const plain = pe.recordInbound({
    qq: '31001', name: '甲', conv: 'c2c:31001', text: '你烦死了，别烦我', at: t
  });
  const provoked = pe.recordInbound({
    qq: '31002', name: '乙', conv: 'c2c:31002', text: '你烦死了，别烦我',
    selfPrevText: '略略略，你急啦', selfPrevAt: t - 60 * 1000, at: t
  });
  const angerOf = (r) => Number(r.applied.find((a) => a.delta && a.delta.anger)?.delta.anger || 0);
  check('不归因时照常加生气', angerOf(plain) > 0, JSON.stringify(plain.applied));
  check('她先惹时生气增量被压到约 20%', angerOf(provoked) > 0 && angerOf(provoked) < angerOf(plain) * 0.4,
    `${angerOf(provoked)} vs ${angerOf(plain)}`);
  check('起因写明是她先惹的', provoked.applied.some((a) => String(a.cause || '').includes('是你先')),
    JSON.stringify(provoked.applied.map((a) => a.cause)));
}

pe.close();
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
