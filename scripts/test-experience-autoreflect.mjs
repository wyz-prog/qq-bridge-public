// 策略经验自动反刍（experience-autoreflect.js）的回归测试。
//
// 约定同 test-evolution.mjs：用临时 state 目录、import 真实源码，不复制实现。
// 小模型调用用注入的假 chat，不花真钱、不依赖网络。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  maybeAutoReflect, buildTranscript, parseReflectReply, resetAutoReflectState, isGrounded
} from '../src/experience/experience-autoreflect.js';
import { loadExperiences, addExperience, recallExperiences, EXPERIENCE_DEFAULTS, resolveExperienceConfig } from '../src/experience/experience-lib.js';

const cfg = { experience: { enabled: true } };

function tmpState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autoreflect-'));
}

function recent() {
  return [
    { sender: '老大', text: '我今晚又得熬夜赶方案，胃有点疼', isSelf: false, at: Date.now() - 3000 },
    { sender: '我', text: '行啊你去，疼了别找我，我可不管；记得把胃药带上', isSelf: true, at: Date.now() - 2000 },
    { sender: '老大', text: '你是不是心疼我', isSelf: false, at: Date.now() - 1000 },
    { sender: '我', text: '我哪有，少自作多情', isSelf: true, at: Date.now() }
  ];
}

const goodReply = JSON.stringify({
  worth: true, confidence: 0.82,
  scene: '他明知熬夜伤身体还硬要去（胃疼、赶方案）时',
  action: '嘴上先放行并怼一句，紧接着补一个具体的拦（带胃药）',
  outcome: 'good',
  evidence: '行啊你去，疼了别找我；记得把胃药带上'
});

async function waitFor(fn, ms = 1500) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

function readStats(dir) {
  const f = path.join(dir, 'experience', 'auto-reflect.jsonl');
  try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

// ① 文案拼装：标注双方、跳过空消息
{
  const t = buildTranscript([{ sender: 'A', text: '你好', isSelf: false }, { text: '' }, { text: '嗯', isSelf: true }], { lookback: 8 });
  assert.match(t, /A：你好/);
  assert.match(t, /我：嗯/);
}

// ② JSON 解析：容忍 ```json 包裹和前后废话
{
  const j = parseReflectReply('好的，结果如下\n```json\n{"worth":true,"confidence":0.9}\n```\n完');
  assert.equal(j.worth, true);
  assert.equal(j.confidence, 0.9);
  assert.equal(parseReflectReply('没有 json'), null);
}

// ③ 正常路径：worth=true 且够格 → 落库 + 记一行观测
{
  const dir = tmpState();
  resetAutoReflectState();
  let calls = 0;
  const r = maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:1', recent: recent(), at: Date.now(),
    chat: async () => { calls += 1; return { text: goodReply, usage: { total_tokens: 120 } }; }
  });
  assert.equal(r.scheduled, true);
  assert.ok(await waitFor(() => readStats(dir).length === 1));
  const items = loadExperiences(dir).items;
  assert.equal(items.length, 1);
  assert.match(items[0].scene, /熬夜/);
  assert.equal(items[0].outcome, 'good');
  assert.deepEqual(items[0].tags, ['自动复盘']);
  // ADR-0045：来源身份必须跟着会话走，不能全写成 self:auto-reflect——
  // 否则交叉验证永远只有一张嘴，机制修好了也没第二个投票人。
  assert.equal(items[0].source.kind, 'chat');
  assert.equal(items[0].source.ref, 'private:1');
  assert.equal(items[0].source.trust, 0.7);
  const row = readStats(dir)[0];
  assert.equal(row.stored, true);
  assert.equal(row.ok, true);
  assert.equal(calls, 1);

  // ④ 同会话冷却：10 分钟内不再触发（连 chat 都不该调）
  let calls2 = 0;
  const r2 = maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:1', recent: recent(), at: Date.now() + 1000,
    chat: async () => { calls2 += 1; return { text: goodReply }; }
  });
  assert.equal(r2.scheduled, false);
  assert.equal(r2.reason, 'gap');
  assert.equal(calls2, 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑤ 模型说 worth=false → D2（2026-12-06）之后仍落 observe 层。
// 源码注释写明：硬门只留 isGrounded，worth/confidence 不再是硬拒；
// 这条测试原来按旧口径断言「worth=false 就 not-worth 不写」，已经过期。
{
  const dir = tmpState();
  resetAutoReflectState();
  maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:2', recent: recent(), at: Date.now(),
    chat: async () => ({ text: JSON.stringify({
      worth: false, confidence: 0.9,
      scene: '他熬夜赶方案还嘴硬说没事时',
      action: '先放行再补一句具体的拦',
      outcome: 'good',
      evidence: '行啊你去，疼了别找我；记得把胃药带上'
    }) })
  });
  assert.ok(await waitFor(() => readStats(dir).length === 1));
  const items = loadExperiences(dir).items;
  assert.equal(items.length, 1, 'worth=false 也要进 observe 层（D2）');
  assert.equal(items[0].layer, 'observe');
  const row = readStats(dir)[0];
  assert.equal(row.worth, false);
  assert.equal(row.stored, true);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑤b 字段太薄（scene/action 都 <4 字）→ thin-fields，不写。
// 这是源码里真实存在的硬拒，单独覆盖，不和 worth 混在一起。
{
  const dir = tmpState();
  resetAutoReflectState();
  maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:2b', recent: recent(), at: Date.now(),
    chat: async () => ({ text: JSON.stringify({
      worth: true, confidence: 0.9,
      scene: '闲聊', action: '同意',
      outcome: 'good',
      evidence: '行啊你去，疼了别找我；记得把胃药带上'
    }) })
  });
  assert.ok(await waitFor(() => readStats(dir).length === 1));
  assert.equal(loadExperiences(dir).items.length, 0);
  assert.equal(readStats(dir)[0].reason, 'thin-fields');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑥ 低置信度 / 烂 JSON：D2（2026-12-06）之后置信度不再是硬门，
// 低置信度也落 observe（conf 压到下限 0.2）；烂 JSON 仍然 bad-json、不写、不抛。
// 旧断言「low-confidence 不写」已过期，按新口径分开覆盖。
{
  const dir = tmpState();
  resetAutoReflectState();
  maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:3', recent: recent(), at: Date.now(),
    chat: async () => ({ text: JSON.stringify({
      worth: true, confidence: 0.2,
      scene: '他熬夜赶方案还嘴硬说没事时',
      action: '先放行再补一句具体的拦',
      outcome: 'good',
      evidence: '行啊你去，疼了别找我；记得把胃药带上'
    }) })
  });
  assert.ok(await waitFor(() => readStats(dir).length === 1));
  const low = loadExperiences(dir).items;
  assert.equal(low.length, 1, '低置信度不再硬拒，落 observe');
  assert.equal(low[0].layer, 'observe');
  assert.equal(low[0].conf, 0.2, '置信度压到下限 0.2');
  assert.equal(readStats(dir)[0].stored, true);
  fs.rmSync(dir, { recursive: true, force: true });

  const dir2 = tmpState();
  resetAutoReflectState();
  maybeAutoReflect({
    stateDir: dir2, cfg, key: 'private:4', recent: recent(), at: Date.now(),
    chat: async () => ({ text: '我拒绝输出' })
  });
  assert.ok(await waitFor(() => readStats(dir2).length === 1));
  assert.equal(loadExperiences(dir2).items.length, 0);
  assert.equal(readStats(dir2)[0].reason, 'bad-json');
  fs.rmSync(dir2, { recursive: true, force: true });
}

// ⑦ 素材太薄（只有她说话 / 对方只说了一个字）→ 直接不排期
{
  const dir = tmpState();
  resetAutoReflectState();
  const r = maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:5', at: Date.now(),
    recent: [{ sender: '我', text: '在的在的，你说', isSelf: true }, { sender: '老大', text: '嗯', isSelf: false }],
    chat: async () => { throw new Error('不该被调用'); }
  });
  assert.equal(r.scheduled, false);
  assert.equal(r.reason, 'thin');
  assert.equal(readStats(dir).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑧ 总开关关掉
{
  const dir = tmpState();
  resetAutoReflectState();
  const r = maybeAutoReflect({
    stateDir: dir, cfg: { experience: { enabled: true, autoReflect: { enabled: false } } },
    key: 'private:6', recent: recent(), at: Date.now(),
    chat: async () => { throw new Error('不该被调用'); }
  });
  assert.equal(r.scheduled, false);
  assert.equal(r.reason, 'off');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑨ 证据落地检查：编出来的原话一律不写（实测 qwen-flash 会编）
{
  assert.equal(isGrounded('行啊你去，疼了别找我', '对话：行啊你去，疼了别找我，我可不管；记得把胃药带上'), true);
  assert.equal(isGrounded('你昨天说好要给我买包', '对话：行啊你去，疼了别找我'), false);

  const dir = tmpState();
  resetAutoReflectState();
  maybeAutoReflect({
    stateDir: dir, cfg, key: 'private:7', recent: recent(), at: Date.now(),
    chat: async () => ({
      text: JSON.stringify({
        worth: true, confidence: 0.9,
        scene: '他熬夜到很晚还嘴硬说不困',
        action: '嘴上放行但补一句具体的拦',
        outcome: 'good',
        evidence: '你昨天答应我不熬夜的，怎么又说话不算话'
      })
    })
  });
  assert.ok(await waitFor(() => readStats(dir).length === 1));
  assert.equal(loadExperiences(dir).items.length, 0);
  assert.equal(readStats(dir)[0].reason, 'evidence-not-grounded');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑩ 召回精度：库变大后，权重项不能替相似度兜底
//    场景是一条长句（≈28 个 bigram），查询故意只和它重叠一个「不好」。
//    旧口径 score = 0.034*0.65 + 0.5*0.35 ≈ 0.197 > minScore 0.18 → 会硬塞；
//    新口径先卡 minSim 0.1 → 不召回。
{
  const dir = tmpState();
  const scene = '他明知对自己不好还硬要去做，肚子疼还吃冰，熬夜，冒雨不穿外套';
  addExperience(dir, { scene, action: '嘴上放行但补一句具体的拦', outcome: 'good' });
  const query = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥心情不好';
  const strict = recallExperiences(dir, query, { ecfg: resolveExperienceConfig({}) });
  assert.equal(strict.length, 0, '只重叠一个 bigram 不该召回');
  // 2026-12-12：召回现在是两道闸（minSim 比例 + minHits 命中个数），两道都关掉才回到舊口径。
  const loose = recallExperiences(dir, query, { ecfg: { ...EXPERIENCE_DEFAULTS, minSim: 0, minHits: 1 } });
  assert.equal(loose.length, 1, '两道闸都关掉后应能复现旧行为（证明闸门真的在起作用）');
  // 真像的仍然能召回
  const strong = recallExperiences(dir, '他肚子疼还吃冰，熬夜不穿外套', { ecfg: resolveExperienceConfig({}) });
  assert.equal(strong.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑪ 命中/强化分开记：同一场景再记一次只涨 reinforcedCount，不涨 hitCount
{
  const dir = tmpState();
  const input = { scene: '他熬夜还嘴硬说不困时', action: '先怼一句再让他去睡', outcome: 'good' };
  addExperience(dir, input);
  addExperience(dir, input);
  const it = loadExperiences(dir).items[0];
  assert.equal(it.reinforcedCount, 1);
  assert.equal(Number(it.hitCount) || 0, 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('✅ experience-autoreflect 11 组测试通过');
