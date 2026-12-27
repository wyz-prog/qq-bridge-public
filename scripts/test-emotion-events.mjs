// 新情绪事件单测（2026-11-17）：被惦记 missed / 被记住 remembered / 在忙没空理 busy_dismiss。
// 三者都是本地零 token 词表召回，只改 emotion-lib.js 一处，emotion-people 复用同一检测函数。
import assert from 'node:assert/strict';
import {
  detectEmotionEvents, applyEmotionEvent, emotionSnapshot, buildEmotionPrompt,
  createEmotionRecord, resolveEmotionConfig, primaryEmotion
} from '../src/emotion/emotion-lib.js';

const cfg = resolveEmotionConfig({});
const now = Date.now();
let passed = 0;
function check(name, cond, extra = '') {
  assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
  passed++;
}

// ── 三个新事件都能被检测出来（等价于"已注册"，EMOTION_EVENTS 是内部常量不导出）──
console.log('\n【1】三个新事件都能被检测识别');
check('missed 可识别', detectEmotionEvents('在吗', { sender: '小明' }).some((e) => e.type === 'missed'));
check('remembered 可识别', detectEmotionEvents('你还记得吗', { sender: '小明' }).some((e) => e.type === 'remembered'));
check('busy_dismiss 可识别', detectEmotionEvents('在忙，晚点说', { sender: '小明' }).some((e) => e.type === 'busy_dismiss'));

// ── 被惦记 ──────────────────────────────────────────────────────────────────
console.log('\n【2】被惦记 missed：私聊命中、安心/开心/亲近上升');
{
  const r = detectEmotionEvents('在吗，好久不见，最近怎么样', { sender: '小明' });
  check('识别到被惦记', r.some((e) => e.type === 'missed'), JSON.stringify(r));
  const rec = createEmotionRecord(cfg, now);
  const before = { ...rec.emotions };
  for (const e of r) applyEmotionEvent(rec, e, cfg, { now });
  check('安心上升', rec.emotions.content > before.content, `${before.content}→${rec.emotions.content}`);
  check('开心上升', rec.emotions.joy > before.joy);
  check('亲近上升', rec.emotions.affection > before.affection);
}
console.log('\n【3】被惦记：群聊未点名不记');
{
  const r = detectEmotionEvents('在吗', { sender: '路人', isGroup: true, directedAtSelf: false });
  check('群里未点名不记', !r.some((e) => e.type === 'missed'), JSON.stringify(r));
}

// ── 被记住 ──────────────────────────────────────────────────────────────────
console.log('\n【4】被记住 remembered：命中、安心/亲近上升');
{
  const r = detectEmotionEvents('你还记得上次那个事吗', { sender: '小明' });
  check('识别到被记住', r.some((e) => e.type === 'remembered'), JSON.stringify(r));
  const rec = createEmotionRecord(cfg, now);
  const before = { ...rec.emotions };
  for (const e of r) applyEmotionEvent(rec, e, cfg, { now });
  check('安心上升', rec.emotions.content > before.content);
  check('亲近上升', rec.emotions.affection > before.affection);
}

// ── 在忙没空理 ──────────────────────────────────────────────────────────────
console.log('\n【5】在忙没空理 busy_dismiss：陈述式命中、失落/孤独上升');
{
  const r = detectEmotionEvents('在忙，晚点说', { sender: '小明' });
  check('识别到在忙', r.some((e) => e.type === 'busy_dismiss'), JSON.stringify(r));
  const rec = createEmotionRecord(cfg, now);
  const before = { ...rec.emotions };
  for (const e of r) applyEmotionEvent(rec, e, cfg, { now });
  check('失落上升', rec.emotions.disappointed > before.disappointed, `${before.disappointed}→${rec.emotions.disappointed}`);
  check('孤独上升', rec.emotions.lonely > before.lonely);
}
console.log('\n【6】在忙：问句/笑声让路（不误判）');
{
  for (const text of ['你忙不忙', '你忙吗？', '在忙什么呢哈哈']) {
    const r = detectEmotionEvents(text, { sender: '小明' });
    check(`「${text}」不误判为在忙`, !r.some((e) => e.type === 'busy_dismiss'), JSON.stringify(r));
  }
}

// ── 互斥与优先级 ────────────────────────────────────────────────────────────
console.log('\n【7】新事件不抢既有事件的戏');
{
  // 被夸优先：夸里带个"想你"不该既记 praise 又记 missed
  const r1 = detectEmotionEvents('你好厉害，夸夸你，想你了', { sender: '小明' });
  check('被夸时不记被惦记', r1.some((e) => e.type === 'praise') && !r1.some((e) => e.type === 'missed'), JSON.stringify(r1));
  // 攻击优先：骂人里带"在忙"不该记成忙
  const r2 = detectEmotionEvents('滚，没空理你', { sender: '小明' });
  check('攻击时不记在忙', r2.some((e) => e.type === 'attack') && !r2.some((e) => e.type === 'busy_dismiss'), JSON.stringify(r2));
}

// ── 能进提示词（演得出来）────────────────────────────────────────────────────
console.log('\n【8】忙而忽略 → 失落/孤独维度真实累积（验证"演得出来"）');
{
  const rec = createEmotionRecord(cfg, now);
  const before = { ...rec.emotions };
  for (let i = 0; i < 6; i++) {
    applyEmotionEvent(rec, { type: 'busy_dismiss', cause: '在忙', strength: 1 }, cfg, { now: now + i * 60000 });
  }
  // 用衰减前的瞬时值判断累积（emotionSnapshot 会按当前时刻衰减，深夜还可能被困倦盖过主情绪）。
  check('失落维度显著升高', rec.emotions.disappointed - before.disappointed > 20, `${before.disappointed}→${rec.emotions.disappointed}`);
  check('孤独维度显著升高', rec.emotions.lonely - before.lonely > 15, `${before.lonely}→${rec.emotions.lonely}`);
  // 提示词里确实有失落/孤独的表现通道——证明不是"加了演不出来"的死维度。
  const prompt = buildEmotionPrompt(rec, cfg, { full: true, now });
  check('提示词含失落/孤独表现通道', /失落|孤独|落寞/.test(prompt), prompt.slice(0, 120));
}

// 「不要你了」四档记账（2026-11-19 老大定）：同一句话，关系不同，账完全不同。
{
  const clingEv = detectEmotionEvents('我不要你了', { sender: '老大', isOwner: true, abandonStance: 'cling_hard' });
  check('老大说不要你 → 只记舍不得', clingEv.length === 1 && clingEv[0].type === 'abandon_cling_hard', JSON.stringify(clingEv.map((e) => e.type)));
  const clingRec = createEmotionRecord(cfg, now);
  const clingBefore = clingRec.emotions.sadness;
  applyEmotionEvent(clingRec, clingEv[0], cfg, { now });
  check('舍不得：难过显著升高', clingRec.emotions.sadness - clingBefore > 15, `${clingBefore}→${clingRec.emotions.sadness}`);

  const detachEv = detectEmotionEvents('我不要你了', { sender: '仇人', abandonStance: 'detach' });
  check('仇人说不要你 → 记「正好离开」', detachEv.length === 1 && detachEv[0].type === 'abandon_detach');
  const detachRec = createEmotionRecord(cfg, now);
  detachRec.emotions.affection = 60;
  const detachSad = detachRec.emotions.sadness;
  applyEmotionEvent(detachRec, detachEv[0], cfg, { now });
  check('想拉开距离：好感下降、难过不上涨', detachRec.emotions.affection < 60 && (detachRec.emotions.sadness - detachSad) < 3, `aff ${detachRec.emotions.affection}, sad ${detachSad}→${detachRec.emotions.sadness}`);

  const calmEv = detectEmotionEvents('我不要你了', { sender: '路人', abandonStance: 'calm' });
  check('陌生人 → 无所谓（难过只动一点）', calmEv[0].type === 'abandon_calm');
  // 被哄（2026-11-19 补）：老大哄她，难过要真的往下走，不能只涨好感。
  const comfortEv = detectEmotionEvents('抱抱，别哭了，我在呢', { sender: '老大', isOwner: true });
  check('被哄 → comfort 事件', comfortEv.some((e) => e.type === 'comfort'));
  const comfortRec = createEmotionRecord(cfg, now);
  comfortRec.emotions.sadness = 50;
  const before = comfortRec.emotions.sadness;
  for (const e of comfortEv) applyEmotionEvent(comfortRec, e, cfg, { now });
  check('被哄后难过明显下降', comfortRec.emotions.sadness < before - 6, `${before}→${comfortRec.emotions.sadness}`);
  check('「我在吃饭」不算被哄', !detectEmotionEvents('我在吃饭', { sender: '老大' }).some((e) => e.type === 'comfort'));
  check('群里别人互相安慰不算', !detectEmotionEvents('抱抱，别哭了', { sender: 'A', isGroup: true, directedAtSelf: false }).some((e) => e.type === 'comfort'));
  check('群里点名安慰才算', detectEmotionEvents('抱抱，别哭了', { sender: 'A', isGroup: true, directedAtSelf: true }).some((e) => e.type === 'comfort'));
}

// 2026-11-27 真机事故回放（18:38）：她刚嘱咐「外卖到了再爬起来，吃完跟我说一声报个平安」，
// 老大回「好」→ 被判 dismissive（失望+6.4、爱意-4.0），紧接着老大又发了「么么么😘」。
// 「好」是对嘱咐的照做/应答，不是没接话。
{
  const r = detectEmotionEvents('好', {
    sender: '梧桐片月', isOwner: true,
    selfPrevText: '外卖到了再爬起来，吃完跟我说一声报个平安'
  });
  check('对嘱咐回「好」不算敷衍', !r.some((e) => e.type === 'dismissive'), JSON.stringify(r));
  const r2 = detectEmotionEvents('哦', {
    sender: '梧桐片月', isOwner: true,
    selfPrevText: '你帮我把那个文件发我一下'
  });
  check('对请求回「哦」不算敷衍', !r2.some((e) => e.type === 'dismissive'), JSON.stringify(r2));
  // 她说完自己的情绪，对方只回一个「哦」——这才是真敷衍，不能被误放走。
  const r3 = detectEmotionEvents('哦', {
    sender: '梧桐片月', isOwner: true,
    selfPrevText: '我今天被领导骂了，好难受'
  });
  check('情绪倾诉后只回「哦」仍算敷衍', r3.some((e) => e.type === 'dismissive'), JSON.stringify(r3));
}

// ── 2026-11-28 真机事故回放（18:13）：先不聊了不该记成"舍不得" ─────────────
// 老大的原话：「好了好了，我们先不聊了，要重启工具才能挂载」。
// 以前：weak 告别 → abandon_cling_hard（难过+48.3 / 喜悦-17.2 / 孤单+16.1）+ 18 分钟冷淡期。
// 现在：落 closing → 只记 farewell（难过+2），不碰 abandon 那一族。
console.log('\n【O】先不聊了：落幕记账，不进"舍不得"');
{
  const MSG = '好了好了，我们先不聊了，要重启工具才能挂载';
  const ev = detectEmotionEvents(MSG, { sender: '梧桐片月', isOwner: true, abandonStance: 'cling_hard' });
  check('落幕只记 farewell', ev.length === 1 && ev[0].type === 'farewell', JSON.stringify(ev.map((e) => e.type)));
  check('不再记 abandon', !ev.some((e) => String(e.type).startsWith('abandon_')), JSON.stringify(ev.map((e) => e.type)));
  check('cause 带原话，不写"说不要你了"', /重启工具/.test(ev[0]?.cause || '') && !/说不要你了/.test(ev[0]?.cause || ''), ev[0]?.cause);
  const rec = createEmotionRecord(cfg, now);
  const sadBefore = rec.emotions.sadness;
  for (const e of ev) applyEmotionEvent(rec, e, cfg, { now, isOwner: true });
  check('难过只涨一点点（<8）', rec.emotions.sadness - sadBefore < 8, `${sadBefore}→${rec.emotions.sadness}`);
  check('主导情绪不被翻掉', primaryEmotion(rec, cfg, now).key !== 'sadness', primaryEmotion(rec, cfg, now).label);
  // 真关系否定仍在：同一句位置换成"我不要你了"，必须还是舍不得那一档。
  const real = detectEmotionEvents('我不要你了', { sender: '梧桐片月', isOwner: true, abandonStance: 'cling_hard' });
  check('真告别不受影响', real.some((e) => e.type === 'abandon_cling_hard'), JSON.stringify(real.map((e) => e.type)));
}

// ── 2026-11-20 亲密告别：弱档记账 + 幅度跨阈值（老大报「气得要走几天她仍乐观」）──

console.log('\n【N】亲密的人要走：弱档也记账 + 难过压过乐观底色');
{
  // ① 弱档告别在记账层不再丢失（原来裸用 ABANDON_RE 只认强档）
  const weakEv = detectEmotionEvents('咱俩就这样吧', { sender: '老大', isOwner: true, abandonStance: 'cling_hard' });
  check('弱档告别也记 abandon 事件', weakEv.length === 1 && weakEv[0].type === 'abandon_cling_hard', JSON.stringify(weakEv.map((e) => e.type)));
  const spokenEv = detectEmotionEvents('我要离开你了', { sender: '老大', isOwner: true, abandonStance: 'cling_hard' });
  check('口语告别记 abandon 事件', spokenEv[0]?.type === 'abandon_cling_hard', JSON.stringify(spokenEv.map((e) => e.type)));

  // ② 幅度：亲密档难过跨过主导阈值 45，主情绪从平静翻到伤心
  const rec = createEmotionRecord(cfg, now);
  const before = primaryEmotion(rec, cfg, now);
  for (const e of weakEv) applyEmotionEvent(rec, e, cfg, { now, isOwner: true });
  const after = primaryEmotion(rec, cfg, now);
  check('亲密档：主导从平静翻到伤心', before.label === '平静' && after.key === 'sadness', `${before.label}→${after.label} sad=${rec.emotions.sadness}`);
  check('亲密档：开心被压到基线以下', rec.emotions.joy < 45, `joy=${rec.emotions.joy}`);
  check('亲密档：孤独/失落也上来', rec.emotions.lonely > 20 && rec.emotions.disappointed > 12, `lonely=${rec.emotions.lonely} disp=${rec.emotions.disappointed}`);
  check('亲密档：不含任何挽留台词字段', !Object.keys(rec).some((k) => /beg|plead|挽留/.test(k)));

  // ③ 分层没破坏：陌生人/仇人不该被压出难过
  for (const [stance, who] of [['calm', '路人'], ['detach', '仇人']]) {
    const r2 = createEmotionRecord(cfg, now);
    const ev2 = detectEmotionEvents('我不要你了', { sender: who, abandonStance: stance });
    for (const e of ev2) applyEmotionEvent(r2, e, cfg, { now });
    check(`${who}档：难过不跨阈值`, primaryEmotion(r2, cfg, now).key !== 'sadness', `sad=${r2.emotions.sadness}`);
  }
}

// ── 情绪波动整体治理（2026-11-21）：重复递减，不分说话人 ─────────────────
// 老大看控制台截图：同一句「被骂了」记三次一模一样的 attack(+28)，太僵硬；
// 但要「情绪看整体，别按说话人分档」（分档会像几个人）。
// 实测封顶（14/20）会牵一发动全身：跨人传导涨不动、主导翻不过去、整体心情沉不下来。
// 所以只加「同类重复递减」——幅度保持原样维持情绪动力学，连续被骂则自然钝化。
{
  const attack = { type: 'attack', cause: '被骂了', strength: 1 };
  // ① 单次不封顶：attack 仍是原始 +28（保持主导情绪/跨人传导的力度）
  const r1 = createEmotionRecord(cfg, now);
  const d1 = applyEmotionEvent(r1, attack, cfg, { now });
  check('单次 attack 保持原始 +28', d1.anger === 28, JSON.stringify(d1));
  check('副项同号（joy 仍负）', d1.joy < 0 && d1.affection < 0);
  // ② 重复递减：同类 10 分钟内三次，幅度应递减而非三次一模一样
  const d2 = applyEmotionEvent(r1, attack, cfg, { now: now + 1000 });
  const d3 = applyEmotionEvent(r1, attack, cfg, { now: now + 2000 });
  check('第二次递减', d2.anger < d1.anger, `${d1.anger}→${d2.anger}`);
  check('第三次继续递减', d3.anger < d2.anger, `${d2.anger}→${d3.anger}`);
  check('三次不相等（防僵硬模板）', !(d1.anger === d2.anger && d2.anger === d3.anger));
  // ③ 关掉递减 = 回退到原行为（三次一模一样），可一键关
  const cfgNoDamp = resolveEmotionConfig({ socialV2: { emotion: { dampPerRepeat: 0 } } });
  const rOff = createEmotionRecord(cfgNoDamp, now);
  const dOff1 = applyEmotionEvent(rOff, attack, cfgNoDamp, { now });
  const dOff2 = applyEmotionEvent(rOff, attack, cfgNoDamp, { now: now + 1000 });
  check('dampPerRepeat=0 回退到原样', dOff1.anger === 28 && dOff2.anger === 28, `${dOff1.anger}/${dOff2.anger}`);
  // ④ 不按说话人分档：递减只对"同类事件"生效，不看 sender（这里 sender 根本不传，天然无分档）
  check('owner 私聊同样递减', (() => {
    const r = createEmotionRecord(cfg, now);
    const a = applyEmotionEvent(r, { type: 'hurt_owner', cause: 'x', strength: 1 }, cfg, { now });
    const b = applyEmotionEvent(r, { type: 'hurt_owner', cause: 'x', strength: 1 }, cfg, { now: now + 1000 });
    return b.anger < a.anger;
  })());
}

// ── 2026-11-22 补：hurt_owner 的界（「把正经讨论当吵架」待办的回归门禁）────────
//
// 背景：11-21 到 11-22 一共记了 6 次 hurt_owner（anger+20.7 / sadness+18.6），
// 全部落在老大私聊。但抽了当晚的原话（「养过好多狗，每条只能活3年」「边写作业边哭」
// 「你跟我呆了一辈子，只拿你当机器咋办」）回来重放，detectEmotionEvents 一个都不命中。
// 说明那 6 次不是被沉重话题触发的，而是被**真的骂人的话**触发的——判定侧没错。
//
// 但这组边界当时没有任何测试守着，改 affinity 词表时很容易把它撞坏：
//   · 太松 → 沉重话题/诉苦被当成骂她 → 正是「把正经讨论当吵架」
//   · 太紧 → 老大真骂了也不难过 → 「老大骂了会伤心」这条规矩丢了
// 所以把两侧都钉在这里。
console.log('\n【hurt_owner 的界】真骂要难过，诉苦/沉重话题不许算');
{
  // 真骂：老大私聊里说这些，要记 hurt_owner
  for (const t of ['滚', '你有病吧']) {
    const r = detectEmotionEvents(t, { sender: '老大', isOwner: true });
    check(`老大真骂要难过：${t}`, r.some((e) => e.type === 'hurt_owner'), JSON.stringify(r.map((e) => e.type)));
  }
  // 沉重话题 / 往她倾诉 / 平静拒绝：一句都不许记 hurt_owner。
  // 这一组就是 11-22 00:07 那次误判的嫌疑原话，实测证明判定侧没冤枉它们。
  for (const t of ['养过好多狗，每条只能活3年', '边写作业边哭', '你跟我呆了一辈子，只拿你当机器咋办',
                   '我不想理你了', '废话', '你个笨蛋']) {
    const r = detectEmotionEvents(t, { sender: '老大', isOwner: true });
    check(`诉苦/沉重话题不算被骂：${t}`, !r.some((e) => e.type === 'hurt_owner'), JSON.stringify(r.map((e) => e.type)));
  }
  // 「我不想理你了」走的是关系危机那条（detectAbandon），不该再叠一层「被骂」——
  // 叠了就是一句话扣两份，情绪会掉得莫名其妙。
  const rAb = detectEmotionEvents('我不想理你了', { sender: '老大', isOwner: true, abandonStance: 'cling_hard' });
  check('关系危机不跟 hurt_owner 叠加',
    rAb.some((e) => e.type === 'abandon_cling_hard') && !rAb.some((e) => e.type === 'hurt_owner'),
    JSON.stringify(rAb.map((e) => e.type)));
}

console.log(`\n新情绪事件测试全部通过（${passed} 项）。`);
