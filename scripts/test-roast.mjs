// 被骂还嘴模块测试。跑法：node scripts/test-roast.mjs
import assert from 'node:assert/strict';
import {
  ROAST_TYPES,
  ROAST_GENERIC,
  detectRoast,
  buildRoastNudge,
  pickRoastProbe,
  roastCatalog,
  normalizeForDetect
} from '../src/roast-lib.js';

let pass = 0;
function ok(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`FAIL  ${name}\n      ${e.message}`);
    process.exitCode = 1;
  }
}

console.log('roast-lib');

// ── 语料自检 ───────────────────────────────────────────────────────────────
ok('语料非空且每类都有多个角度', () => {
  assert.ok(ROAST_TYPES.length >= 6, `类型太少：${ROAST_TYPES.length}`);
  for (const t of ROAST_TYPES) {
    assert.ok(t.name && t.label, '类型必须有 name/label');
    assert.ok(Array.isArray(t.jabs) && t.jabs.length >= 3, `${t.name} 角度太少`);
    for (const j of t.jabs) {
      assert.ok(j.how && j.eg, `${t.name} 的角度缺 how/eg`);
    }
  }
});

// 安全红线：这套语料是"不带脏字的还嘴"，任何一条样例里出现脏话/人身攻击词都要在评审时挡掉。
// 这里只自动拦最典型的一批——真正的把关还是人看。
ok('样例里没有脏话与人身攻击', () => {
  const banned = ['傻逼', '煞笔', '尼玛', '你妈', '他妈', '草泥马', '操你', '死全家', '滚你', '婊', '贱人', '低能儿', '去死'];
  const all = [...ROAST_TYPES.flatMap((t) => t.jabs), ...ROAST_GENERIC];
  for (const j of all) {
    for (const b of banned) {
      assert.ok(!j.eg.includes(b), `样例「${j.eg}」含违禁词「${b}」`);
      assert.ok(!j.how.includes(b), `方法「${j.how}」含违禁词「${b}」`);
    }
  }
});

ok('样例里不碰家人/长相/地域/性别', () => {
  const banned = ['你妈', '家人', '父母', '丑', '残疾', '穷鬼', '外地', '乡下', '女的', '男的'];
  const all = [...ROAST_TYPES.flatMap((t) => t.jabs), ...ROAST_GENERIC];
  for (const j of all) {
    for (const b of banned) {
      assert.ok(!j.eg.includes(b), `样例「${j.eg}」踩线「${b}」`);
    }
  }
});

// ── 召回 ───────────────────────────────────────────────────────────────────
ok('识别骂胖', () => {
  const r = detectRoast('你这大肥鱼又胖了吧');
  assert.ok(r.types.includes('fat'), JSON.stringify(r));
});

ok('识别人工智障', () => {
  const r = detectRoast('就是个破AI，人工智障');
  assert.ok(r.types.includes('ai'), JSON.stringify(r));
});

ok('识别骂蠢', () => {
  const r = detectRoast('你怎么这么蠢啊');
  assert.ok(r.types.includes('stupid'), JSON.stringify(r));
});

ok('识别激将', () => {
  const r = detectRoast('就这？你敢不敢再来一次');
  assert.ok(r.types.length > 0, JSON.stringify(r));
});

// 2026-11-28 真机事故（22:37:57）：老大说「要不要加你自己决定，就这一次机会」，
// 「就这」子串命中 → 好感判攻击 -14、情绪判 hurt_owner（生气+20.7/难过+18.6）。
ok('「就这一次机会」不算挑衅（短口语词必须独立成句）', () => {
  for (const s of ['要不要加你自己决定，就这一次机会', '那就这么定 反正我是信得过你的', '就这一回，下不为例']) {
    const r = detectRoast(s);
    assert.ok(!r.types.includes('provoke'), `「${s}」被误判 provoke：${JSON.stringify(r)}`);
  }
});

ok('独立的「就这」仍算挑衅', () => {
  for (const s of ['就这？', '哈哈哈哈就这', '就这吧']) {
    const r = detectRoast(s);
    assert.ok(r.types.includes('provoke'), `「${s}」该命中 provoke：${JSON.stringify(r)}`);
  }
});

ok('识别阴阳怪气', () => {
  const r = detectRoast('哦，好厉害哦');
  assert.ok(r.types.includes('sarcasm'), JSON.stringify(r));
});

ok('普通闲聊不误报', () => {
  for (const s of ['今天吃了白米饭', '我去睡觉了', '你在干嘛呀', '这周五有空吗']) {
    const r = detectRoast(s);
    assert.equal(r.types.length, 0, `「${s}」被误判成 ${r.types.join(',')}`);
  }
});

ok('空输入安全', () => {
  assert.deepEqual(detectRoast('').types, []);
  assert.deepEqual(detectRoast(null).types, []);
  assert.deepEqual(detectRoast(undefined).types, []);
});

ok('去 CQ 码与 @ 后仍能识别', () => {
  const r = detectRoast('[CQ:at,qq=123]  @小鲸鱼 你就是个垃圾');
  assert.ok(r.types.length > 0, JSON.stringify(r));
});

ok('归一化去空白与大小写', () => {
  assert.equal(normalizeForDetect('  [CQ:face,id=1]  你 是 A I '), '你是ai');
});

// ── 注入 ───────────────────────────────────────────────────────────────────
ok('私聊给 5 条以内、群聊给 3 条以内', () => {
  const priv = buildRoastNudge({ types: ['fat'], isGroup: false });
  const grp = buildRoastNudge({ types: ['fat'], isGroup: true });
  const count = (s) => (s.match(/^· /gm) || []).length;
  assert.ok(count(priv) >= 1 && count(priv) <= 5, `私聊 ${count(priv)} 条`);
  assert.ok(count(grp) >= 1 && count(grp) <= 3, `群聊 ${count(grp)} 条`);
});

ok('未命中类型时走兜底而不是空串', () => {
  const s = buildRoastNudge({ types: [] });
  assert.ok(s.includes('·'), '兜底也要给刀');
});

ok('注入内容含三条硬约束', () => {
  const s = buildRoastNudge({ types: ['stupid'] });
  assert.ok(s.includes('不许照抄'), '必须禁止照抄');
  assert.ok(s.includes('一个脏字都不许带'), '必须禁止脏话');
  assert.ok(s.includes('立刻收'), '必须给出收手条件');
  assert.ok(s.includes('哦'), '必须给冷处理方案');
});

ok('老大在场时追加"顶一句就够"', () => {
  const s = buildRoastNudge({ types: ['fat'], isOwner: true });
  assert.ok(s.includes('他是老大'));
  assert.ok(s.includes('别追打'));
});

ok('连续两轮角度不重复', () => {
  const a = buildRoastNudge({ types: ['useless'] });
  const b = buildRoastNudge({ types: ['useless'] });
  assert.notEqual(a, b, '相邻两轮给了完全相同的角度');
  // 完全相同的样例句也不该出现（说明两轮各自取到同一把刀）
  const firstEg = (s) => (s.split('\n')[1] || '').trim();
  assert.notEqual(firstEg(a), firstEg(b), '相邻两轮第一把刀一样');
});

ok('多类型命中最多取两类', () => {
  const s = buildRoastNudge({ types: ['fat', 'stupid', 'useless', 'lame'] });
  const typeLines = s.split('\n').filter((l) => l.startsWith('- 他在')).length;
  assert.ok(typeLines <= 2, `给了 ${typeLines} 类，会变成大表`);
});

// ── 探针 ───────────────────────────────────────────────────────────────────
ok('探针跳过自己发的消息', () => {
  const msgs = [
    { sender: '我', text: '你就是个垃圾', isSelf: true },
    { sender: '群友', text: '今天天气不错', isSelf: false }
  ];
  assert.equal(pickRoastProbe(msgs), null, '把自己说的话当成别人在骂自己');
});

ok('探针从后往前找最近一条', () => {
  const msgs = [
    { sender: 'A', text: '你个破AI', isSelf: false },
    { sender: 'B', text: '吃饭了吗', isSelf: false },
    // 攻击样本必须用词库确实认的骂法：'真蠢'/'真笨'这类形容词短骂不在词库（避免把
    // 「我真蠢」自嘲误判成骂人），词库只认「蠢货」这种带名词的。用 '真蠢' 会让这条
    // 测试测不到「倒序找最近」——因为只有 A 的『破AI』命中，倒序第一个命中就是 A。
    { sender: 'C', text: '蠢货', isSelf: false }
  ];
  const r = pickRoastProbe(msgs);
  assert.equal(r.message.sender, 'C');
});

ok('探针只回看最近若干条', () => {
  const old = { sender: 'A', text: '你个傻逼', isSelf: false };
  const rest = Array.from({ length: 10 }, (_, i) => ({ sender: 'B', text: `闲聊${i}`, isSelf: false }));
  assert.equal(pickRoastProbe([old, ...rest], { lookback: 8 }), null, '把很久以前的骂翻出来了');
});

ok('探针保留老大身份供 nudge 使用', () => {
  const msgs = [{ sender: '老大', text: '你好胖', isOwner: true, isSelf: false }];
  const r = pickRoastProbe(msgs);
  assert.equal(r.message.isOwner, true);
});

ok('空列表安全', () => {
  assert.equal(pickRoastProbe([]), null);
  assert.equal(pickRoastProbe(null), null);
});

ok('语料目录可枚举', () => {
  const cat = roastCatalog();
  assert.ok(cat.length >= 6);
  assert.ok(cat.every((c) => c.jabs >= 3));
});

// ── 接入验证（真跑 bridge 的 prompt 拼装）────────────────────────────────────
// 上面测的都是纯函数。但真正决定她会不会还嘴的，是 buildWakePromptV2 有没有把这段
// 拼进去 —— 上一轮表情包就栽在「提示写好了，注入路径没接上」上，所以这里必须实跑。
console.log('\n接入 bridge');

const { bridgeHarness } = await import('./audit-bridge-harness.mjs');

async function okBridge(name, run) {
  let h;
  try {
    h = await bridgeHarness({ config: { socialV2: { roast: { enabled: true, lookback: 8 } } } });
    await run(h);
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`FAIL  ${name}\n      ${e.message}`);
    process.exitCode = 1;
  } finally {
    try { await h?.close(); } catch {}
  }
}

const KEY = 'private:10001';

await okBridge('被骂时唤醒 prompt 里带还嘴段', async (h) => {
  const st = h.getSocialV2State(KEY);
  st.bootstrapSent = true;
  st.recentMessages = [{ sender: '路人', text: '你个破AI，真蠢', isSelf: false, isOwner: false, time: Date.now() }];
  const p = h.buildWakePromptV2(KEY, 'atMention');
  assert.ok(p.includes('【他刚才在骂你】'), '唤醒 prompt 没带还嘴段，等于白写');
  assert.ok(p.includes('不许照抄'));
});

await okBridge('没人骂的时候不注入（零成本）', async (h) => {
  const st = h.getSocialV2State(KEY);
  st.bootstrapSent = true;
  st.recentMessages = [{ sender: '老大', text: '今天吃饭了吗', isSelf: false, isOwner: true, time: Date.now() }];
  const p = h.buildWakePromptV2(KEY, 'atMention');
  assert.ok(!p.includes('【他刚才在骂你】'), '没人骂还注入，每轮白烧 token');
});

await okBridge('bootstrap 轮不重复注入', async (h) => {
  const st = h.getSocialV2State(KEY);
  st.bootstrapSent = false;
  st.recentMessages = [{ sender: '路人', text: '你个蠢货', isSelf: false, isOwner: false, time: Date.now() }];
  const p = h.buildWakePromptV2(KEY, 'bootstrap');
  assert.ok(!p.includes('【他刚才在骂你】'), 'bootstrap 已经很长，不需要再叠这段');
});

await okBridge('群聊里骂的明显不是她 → 不注入', async (h) => {
  const gk = 'group:20002';
  const st = h.getSocialV2State(gk);
  st.bootstrapSent = true;
  st.recentMessages = [{ sender: '群友', text: '这游戏是真垃圾，玩不下去', isSelf: false, isOwner: false, time: Date.now() }];
  const p = h.buildWakePromptV2(gk, 'atMention');
  assert.ok(!p.includes('【他刚才在骂你】'), '群聊里别人吐槽游戏，她不该跳出来对号入座');
});

await okBridge('群聊里明确骂她 → 注入且压到 3 条', async (h) => {
  const gk = 'group:20002';
  const st = h.getSocialV2State(gk);
  st.bootstrapSent = true;
  st.recentMessages = [{ sender: '群友', text: '小鲸鱼你就是个弱智', isSelf: false, isOwner: false, time: Date.now() }];
  const p = h.buildWakePromptV2(gk, 'atMention');
  assert.ok(p.includes('【他刚才在骂你】'));
  // 2026-12-11 修：原来在全篇 prompt 里数 `· ` 行，别的段落（比如「24 分钟前：…」的观察行）
  // 也用这个符号，于是本条报「群聊给了 4 条」——实际还嘴段正好 3 条。改成只数还嘴段内部。
  const jestSeg = (p.split('【他刚才在骂你】')[1] || '').split('\n\n')[0];
  const jabs = (jestSeg.match(/^· /gm) || []).length;
  assert.ok(jabs >= 1 && jabs <= 3, `还嘴段给了 ${jabs} 条，超预算`);
});

await okBridge('老大骂她时提醒别追打', async (h) => {
  const st = h.getSocialV2State(KEY);
  st.bootstrapSent = true;
  st.recentMessages = [{ sender: '老大', text: '你蠢死了', isSelf: false, isOwner: true, time: Date.now() }];
  const p = h.buildWakePromptV2(KEY, 'atMention');
  assert.ok(p.includes('他是老大'), '对老大也要按"顶一句就够"来，否则她会追着老大骂');
});

console.log(`\n${pass} passed`);
