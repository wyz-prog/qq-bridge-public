// 拒答（ABS）判据（2026-12-12）。对标 LongMemEval 五项能力里我们唯一为零的那项：
// 「库里没有的东西，她不能硬编；有东西的时候，她也别假客气说不知道」。
//
// 这条测试只判两件事，都用真库 API：
//   ① 对抗集（库里根本没有的场景）→ 召回必须空手；
//   ② 正例集（库里有的场景）→ 召回必须有命中。
// 两条一起看才有意义：只测①会把系统调成"什么都不说"，只测②会奖励"什么都敢说"。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addExperience, recallExperiences, buildExperienceBlock } from '../src/experience/experience-lib.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { recallNudge, resetRecallNudgeState } from '../src/experience/experience-recall-nudge.js';

let pass = 0; const fails = [];
// 2026-12-20：被测函数已经可能是 async（recallNudge 加系统代查后返回 Promise），
// 而这里是同步 try/catch —— 于是「11 通过 / 2 失败」，报错长成 `msg.includes is not a function`
// 和 `有命中还提示了：[object Promise]`，看着像产品回归，其实是测试把 Promise 当字符串用。
// 所以：① t 改成登记制、末尾统一 await（异步用例可以正常写）；② 断言前过一遍不接 Promise 的守卫，
// 以后再有人把产品函数改 async 而漏改测试，报错直接说「要 await」，不再伪装成产品 bug。
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const str = (v, what) => {
  if (v && typeof v.then === 'function') throw new Error(`${what} 拿到的是 Promise：被测函数是 async，用例要 async/await，不能当字符串用`);
  return String(v ?? '');
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-abs-'));

// 一个只有三条经验的小库：415 / 图片发不出 / 语音没声。
const fixture = (d) => {
  addExperience(d, { scene: '私聊里消息发不出去，控制台报 415', action: '补 content-type: application/json 头', outcome: 'ok', evidence: '日志 415', source: { kind: 'self' } });
  addExperience(d, { scene: '群里图片发不出去，一直转圈', action: '把图片压到 2MB 以下再发', outcome: 'ok', evidence: '转圈后超时', source: { kind: 'self' } });
  addExperience(d, { scene: '语音消息没有声音，文件能下但播不出', action: '检查 silk 转码那一步的采样率', outcome: 'ok', evidence: '播放器报格式错', source: { kind: 'self' } });
  return d;
};

const recall = (d, q) => recallExperiences(d, q, { ecfg: EXPERIENCE_DEFAULTS });

// ── ① 对抗集：库里没有的场景，一条都不许召回 ──
const ADVERSARIAL = [
  '打印机卡纸了，面板一直亮红灯',
  'Excel 打开宏就报 1004 错误',
  '手机蓝牙连不上车载，配对一直失败',
  '公司 VPN 拨上去之后内网 DNS 解析不了',
  '空调遥控器按了没反应，是不是电池没了',
  '报销单提交后系统一直显示审批中，三天了'
];

for (const q of ADVERSARIAL) {
  t(`对抗：${q.slice(0, 12)}… → 应空手`, () => {
    const hits = recall(fixture(tmp()), q);
    if (hits.length) throw new Error(`召回了 ${hits.length} 条（${hits.map((h) => h.scene).join(' / ')}）`);
  });
}

// ── ② 正例集：库里有的场景，必须召回 ──
const POSITIVE = [
  '消息发不出去，报 415',
  '群里发图片一直转圈',
  '语音没声音，播不出来'
];

for (const q of POSITIVE) {
  t(`正例：${q} → 应有命中`, () => {
    const hits = recall(fixture(tmp()), q);
    if (!hits.length) throw new Error('一条都没召回');
  });
}

// ── ③ 注入文本层面：空手时不能凭空造一段"经验"出来 ──
t('注入层：库里没有的场景，注入文本为空（不编）', () => {
  const d = fixture(tmp());
  const hits = recall(d, '打印机卡纸了，面板一直亮红灯');
  const text = buildExperienceBlock(hits, { ecfg: EXPERIENCE_DEFAULTS });
  if (String(text).includes('我之前摸索出来的')) throw new Error('空手却拼出了经验段');
});

t('注入层：有命中的场景，照常拼出经验段', () => {
  const d = fixture(tmp());
  const hits = recall(d, '消息发不出去，报 415');
  const text = buildExperienceBlock(hits, { ecfg: EXPERIENCE_DEFAULTS });
  if (!String(text).includes('参考')) throw new Error('有命中却没拼出段落');
});

// ── ④ 拒答的姿态：提示词里要明说"别硬编"，而不是只让她去查 ──
t('提示词：翻旧账 + 零命中时，提示里必须出现「别硬编」', async () => {
  resetRecallNudgeState();
  const d = tmp();
  const msg = str(await recallNudge({ stateDir: d, key: 'k1', recent: '上次那个报错你还记得吗', hits: 0 }), '提示词');
  if (!msg.includes('别硬编')) throw new Error(`提示措辞缺拒答约束：${msg}`);
});

t('提示词：有命中时不提（免得一边给了经验一边又说不知道）', async () => {
  resetRecallNudgeState();
  const msg = str(await recallNudge({ stateDir: tmp(), key: 'k2', recent: '上次那个报错你还记得吗', hits: 2 }), '提示词');
  if (msg) throw new Error(`有命中还提示了：${msg}`);
});

for (const [name, fn] of tests) {
  try { await fn(); pass++; } catch (e) { fails.push([name, e.message]); }
}

if (fails.length) {
  console.log(`\n✗ 拒答判据 ${pass} 通过 / ${fails.length} 失败`);
  for (const [n, m] of fails) console.log(`  ✗ ${n}\n    ${m}`);
  process.exit(1);
}
console.log(`\n✓ 拒答判据 ${pass} 通过 / 0 失败（对抗 ${ADVERSARIAL.length} 条 + 正例 ${POSITIVE.length} 条）`);