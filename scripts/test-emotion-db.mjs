// 情绪数据库回归测试（2026-10-30）
// 覆盖：建库、人物档案、人际情绪读写、整体心情、事件流水查询、
//       持久化重开、组合 Santos-SiO2 Santos → 实际情绪、事件在人/整体之间的分配。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEmotionDb, effectiveEmotion, splitDeltas } from '../src/emotion/emotion-db.js';
import { resolveEmotionConfig } from '../src/emotion/emotion-lib.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const cfg = resolveEmotionConfig({});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emodb-'));
const dbPath = path.join(dir, 'emotion.db');
const quiet = () => {};
const now = Date.UTC(2026, 9, 30, 4, 0, 0); // 固定基准时间

console.log('\n【1】建库与人物档案');
{
  const db = createEmotionDb(dbPath, { log: quiet });
  check('SQLite 可用', db.available === true);
  db.touchPerson('10001', '小明', now);
  db.touchPerson('10002', '小红', now + 1000);
  db.touchPerson('10001', '小明', now + 2000); // 再互动一次
  check('人物数 = 2', db.peopleCount() === 2, String(db.peopleCount()));
  const p = db.personRow('10001');
  check('档案可读', !!p && p.name === '小明');
  check('互动累计 = 2', p.interactions === 2, String(p?.interactions));
  check('最后互动时间被更新', p.last_seen === now + 2000);
  check('没见过的人返回 null', db.personRow('99999') === null);
  const recent = db.recentPeople(5);
  check('最近互动按时间倒序', recent[0].qq === '10001', JSON.stringify(recent.map((r) => r.qq)));
  check('设置备注成功', db.setAlias('10001', '笨蛋豆浆') === true
    && db.personRow('10001').alias === '笨蛋豆浆');
  db.close();
}

console.log('\n【2】人际情绪读写');
{
  const db = createEmotionDb(dbPath, { log: quiet });
  const row = { joy: 70, anger: 5, sadness: 10, anxiety: 12, affection: 80, playfulness: 60, shyness: 25, fatigue: 30 };
  check('写入成功', db.writeFeeling('10001', row, cfg, now) === true);
  const back = db.feelingRow('10001');
  // 2026-11-16：维度已从 8 扩到 12（新增 content/disappointed/irritated/lonely），
  // 旧断言写死 8 是历史遗留；这里改成「写进去的 8 个都在，且总维度数 = 12」。
  const backKeys = Object.keys(back.emotions);
  check('八个维度都能读回', backKeys.length === 12
    && ['joy', 'anger', 'sadness', 'anxiety', 'affection', 'playfulness', 'shyness', 'fatigue'].every((k) => backKeys.includes(k)),
  JSON.stringify(backKeys));
  check('数值一致', back.emotions.joy === 70 && back.emotions.affection === 80);
  check('陌生人没有情绪档案', db.feelingRow('10003') === null);

  // 越界保护
  db.writeFeeling('10002', { joy: 999, anger: -50, fatigue: 33 }, cfg, now);
  const r2 = db.feelingRow('10002');
  check('超上限被夹到 100', r2.emotions.joy === 100, String(r2.emotions.joy));
  check('低于下限被夹到 0', r2.emotions.anger === 0, String(r2.emotions.anger));
  check('缺维度按基线补齐', r2.emotions.affection === cfg.baseline.affection, String(r2.emotions.affection));
  db.close();
}

console.log('\n【3】整体心情');
{
  const db = createEmotionDb(dbPath, { log: quiet });
  const before = db.moodRow(cfg);
  check('未写入时给基线', before.emotions.joy === cfg.baseline.joy);
  db.writeMood({ joy: 30, anger: 40, fatigue: 80 }, cfg, now);
  const after = db.moodRow(cfg);
  check('写入后可读', after.emotions.joy === 30 && after.emotions.anger === 40);
  check('更新时间被记录', after.updatedAt === now);
  db.close();
}

console.log('\n【4】事件流水：她能自己查');
{
  const db = createEmotionDb(dbPath, { log: quiet });
  db.recordEvent({ at: now - 5000, qq: '10001', conv: 'group:1', type: 'attack', cause: '被小明骂了', deltas: { anger: 28 } }, now);
  db.recordEvent({ at: now - 4000, qq: '10002', conv: 'group:1', type: 'praise', cause: '被小红夸了', deltas: { joy: 10 } }, now);
  db.recordEvent({ at: now - 3000, qq: '10001', conv: 'group:1', type: 'praise', cause: '又被夸了', deltas: { joy: 8 } }, now);
  db.recordEvent({ at: now - 2000, qq: null, conv: null, type: 'stay_up', cause: '熬夜', deltas: { fatigue: 20 } }, now);

  const all = db.queryEvents({ limit: 20 });
  check('四条事件都在', all.length === 4, String(all.length));
  check('按时间倒序', all[0].at === now - 2000 && all[0].type === 'stay_up');
  check('deltas 能解析回来', all[0].deltas.fatigue === 20);

  const byQq = db.queryEvents({ qq: '10001' });
  check('按人筛选只出两条', byQq.length === 2 && byQq.every((e) => e.qq === '10001'));

  const byType = db.queryEvents({ type: 'praise' });
  check('按类型筛选只出两条', byType.length === 2 && byType.every((e) => e.type === 'praise'));

  const byRange = db.queryEvents({ since: now - 4500, until: now - 2500 });
  check('按时间窗筛选', byRange.length === 2, String(byRange.length));

  const limited = db.queryEvents({ limit: 1 });
  check('limit 生效', limited.length === 1);

  const noOther = db.queryEvents({ qq: '10001', type: 'attack' });
  check('人+类型组合筛选', noOther.length === 1 && noOther[0].cause === '被小明骂了');
  // 这是她能回答「谁惹我生气了」的依据
  const attacks = db.queryEvents({ type: 'attack', limit: 10 });
  check('能查出谁惹我生气', attacks[0].qq === '10001', JSON.stringify(attacks[0]));
  db.close();
}

console.log('\n【5】持久化：关掉再开数据还在');
{
  const db = createEmotionDb(dbPath, { log: quiet });
  const p = db.personRow('10001');
  check('人物档案仍在', !!p && p.name === '小明' && p.alias === '笨蛋豆浆');
  const f = db.feelingRow('10001');
  check('人际情绪仍在', f.emotions.affection === 80);
  const m = db.moodRow(cfg);
  check('整体心情仍在', m.emotions.fatigue === 80);
  check('事件流水仍在', db.queryEvents({ limit: 50 }).length === 4);
  db.touchPerson('10001', '小明', now + 9000);
  // 预期 3：第【1】节两次 touch = 2，这次 +1 = 3。
  // 第【4】节的 recordEvent 只确保人物存在、**不涨互动数**（否则一条消息触发
  // 多个事件会把互动数灌水，进而把亲疏算高）。
  check('互动数继续累加（不是重置）', db.personRow('10001').interactions === 3,
    String(db.personRow('10001').interactions));
  db.close();
}

console.log('\n【6】波及：见到某人时的实际情绪');
{
  const mood = { emotions: { joy: 20, anger: 60, sadness: 30, anxiety: 20, affection: 30, playfulness: 20, shyness: 10, fatigue: 70 } };
  const close = { emotions: { joy: 55, anger: 5, sadness: 10, anxiety: 12, affection: 75, playfulness: 50, shyness: 20, fatigue: 30 } };

  // 陌生人：只看整体心情，带一点中性
  const stranger = effectiveEmotion(null, mood, { closeness: 0 });
  check('陌生人生气值接近整体心情', stranger.anger > 40 && stranger.anger < 61, String(stranger.anger));
  check('陌生人也低于整体心情（被中性拉低）', stranger.anger < mood.emotions.anger, String(stranger.anger));

  // 熟人：以对这个人的情绪为主，整体心情只渗一部分
  const friend = effectiveEmotion(close, mood, { closeness: 0.8 });
  check('熟人的生气主要来自关系（低）', friend.anger < 30, String(friend.anger));
  check('但仍被整体心情拉高（比干净值高）', friend.anger > close.emotions.anger, String(friend.anger));
  check('亲近值保持在关系一侧', friend.affection > 60, String(friend.affection));

  // 关键：整体心情变坏时，同一个熟人身上应当看得出差异
  const goodMood = { emotions: { ...mood.emotions, anger: 5, joy: 80 } };
  const friendHappy = effectiveEmotion(close, goodMood, { closeness: 0.8 });
  check('整体心情好时，对同一个人更温和', friendHappy.anger < friend.anger,
    `${friendHappy.anger} vs ${friend.anger}`);
  check('整体心情好时也更有兴致', friendHappy.joy > friend.joy, `${friendHappy.joy} vs ${friend.joy}`);

  // 溢出权重为 0 时应完全由关系决定
  const noSpill = effectiveEmotion(close, mood, { closeness: 0.8, spillover: 0 });
  check('溢出调 0 则完全看关系', noSpill.anger === close.emotions.anger && noSpill.affection === close.emotions.affection);
}

console.log('\n【7】一次事件如何分给「这个人」和「整体」');
{
  const deltas = { anger: 30, joy: -6 };
  const stranger = splitDeltas(deltas, { closeness: 0, leakage: 0.3 });
  const friend = splitDeltas(deltas, { closeness: 1, leakage: 0.3 });
  check('陌生人的账几乎只记在他自己身上', stranger.personal.anger > stranger.global.anger * 3,
    JSON.stringify(stranger));
  check('在意的人骂她会更多搅动整体心情', friend.global.anger > stranger.global.anger,
    `${friend.global.anger} vs ${stranger.global.anger}`);
  check('两部分相加守恒（约）',
    Math.abs((friend.personal.anger + friend.global.anger) - 30) < 0.5,
    String(friend.personal.anger + friend.global.anger));
  check('负值同样拆分', friend.personal.joy < 0 && friend.global.joy < 0);
  const zero = splitDeltas({ anger: 0, joy: 5 }, { closeness: 0.5 });
  check('零值 delta 被跳过', zero.personal.anger === undefined);
}

console.log('\n【8】不可用时不能连累桥接');
{
  // 真正能触发降级的路径：父级是一个**已存在的文件**，建目录必失败（ENOTDIR）。
  // 之前用「不存在的目录」是无效测试 —— mkdirSync 会递归把目录建出来，
  // 库反而创建成功了，等于什么都没测到。
  const blocker = path.join(dir, 'blocker.txt');
  fs.writeFileSync(blocker, 'x');
  const bad = createEmotionDb(path.join(blocker, 'x.db'), { log: quiet });
  // 空字符串路径在部分平台会被 SQLite 当成临时库、未必降级；改用 «文件名里带 NUL» ——
  // 这个在 Windows 与 Linux 上都必然打不开（2026-12-19：原来用 `bad<name>.db`，
  // Linux 上 `<` 是合法字符，库照开，断言在 CI 上整条翻车）。
  const alt = createEmotionDb(`${dir}${path.sep}bad\u0000name.db`, { log: quiet });
  for (const [label, db, shouldUsable] of [['父级是文件', bad, false], ['非法文件名', alt, false]]) {
    check(`${label} 应判定为不可用`, db.available === shouldUsable, String(db.available));
    let alive = true;
    try {
      db.touchPerson('1', 'x', now);
      db.writeMood({ joy: 1 }, cfg, now);
      db.writeFeeling('1', { joy: 1 }, cfg, now);
      const m = db.moodRow(cfg);
      db.queryEvents({});
      db.recentPeople();
      // 不可用时读回来的必须是基线，写入应当是无操作
      if (m.emotions.joy !== cfg.baseline.joy) alive = false;
      if (db.queryEvents({}).length !== 0) alive = false;
      if (db.peopleCount() !== 0) alive = false;
    } catch { alive = false; }
    check(`${label} 下不抛异常且返回安全值`, alive);
  }
  bad.close(); alt.close();
}

console.log('\n【9】只读打开（给查询进程用）');
{
  // 写端先落一条数据
  const writer = createEmotionDb(dbPath, { log: quiet });
  writer.writeMood({ joy: 66, anger: 22 }, cfg, now + 50000);
  writer.close();

  const ro = createEmotionDb(dbPath, { log: quiet, readOnly: true });
  check('只读模式能打开已存在的库', ro.available === true);
  const m = ro.moodRow(cfg);
  check('只读能读到写端的数据', m.emotions.joy === 66 && m.emotions.anger === 22,
    JSON.stringify(m.emotions));
  check('只读也能查事件流水', Array.isArray(ro.queryEvents({ limit: 5 })));
  ro.close();

  // 库文件不存在时应安静降级，不能抛
  const missing = createEmotionDb(path.join(dir, 'never-created.db'), { log: quiet, readOnly: true });
  check('只读打开不存在的库时安静降级', missing.available === false);
  check('降级后查询返回空', missing.queryEvents({}).length === 0);
  missing.close();
}

try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
