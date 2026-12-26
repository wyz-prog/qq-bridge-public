// 情绪否决权（语义判定撤销词表误记）测试 · 2026-11-28
// 覆盖：①两个账本的「减法」能不能把冤枉的扣分原样减回去 ②只有扣分类会被撤
//       ③语义说「有这事」时不撤 ④语义接口失败时不撤（不能把故障当否决）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPeopleEmotion } from '../src/emotion/emotion-people.js';
import { createEmotionStore, resolveEmotionConfig } from '../src/emotion/emotion-lib.js';
import { createEmotionShadow, VETOABLE_EVENTS } from '../src/emotion/emotion-semantic.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}
const quiet = () => {};
const cfg = resolveEmotionConfig({});
const T0 = new Date(2026, 10, 28, 18, 40, 0).getTime();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emoveto-'));

const near = (a, b, tol = 0.25) => Math.abs(Number(a) - Number(b)) <= tol;
const sum = (o) => Object.values(o || {}).reduce((s, v) => s + Number(v || 0), 0);

console.log('\n【1】旧会话账本：撤销后回到记账前的数值');
{
  const store = createEmotionStore(path.join(dir, 'emotion.json'), { log: quiet });
  const key = 'private:9001';
  const before = { ...store.get(key, cfg, T0).emotions };
  const r = store.applyMessage(key, {
    sender: '梧桐片月', text: '我不要你了', isOwner: true, abandonStance: 'cling_hard'
  }, cfg, T0);
  check('词表记了 abandon', r.applied.some((a) => String(a.event).startsWith('abandon_')),
    JSON.stringify(r.applied.map((a) => a.event)));
  const mid = { ...store.get(key, cfg, T0).emotions };
  check('记账后难过确实涨了', Number(mid.sadness) > Number(before.sadness),
    `${before.sadness} → ${mid.sadness}`);

  const rev = store.revokeApplied(key, r.applied, cfg, { reason: '测试：语义否决', now: T0 });
  check('revoke 返回了被撤的条目', rev.revoked.length > 0, JSON.stringify(rev.revoked));
  const after = store.get(key, cfg, T0).emotions;
  const drift = Object.keys(before).reduce((m, k) => Math.max(m, Math.abs(Number(after[k]) - Number(before[k]))), 0);
  check('撤完与记账前一致（误差 ≤0.25）', drift <= 0.25, `最大漂移 ${drift}`);
  const revRow = (store.get(key, cfg, T0).history || []).filter((h) => h.type === 'revoke');
  check('留了一条 revoke 流水（原记录不删）', revRow.length === rev.revoked.length && revRow[0].revokedType,
    JSON.stringify(revRow.slice(-1)));
}

console.log('\n【2】按人账本：撤销按人 + 整体心情两层');
{
  const pe = createPeopleEmotion({ dbPath: path.join(dir, 'emotion.db'), log: quiet });
  check('可用', pe.available === true);
  const qq = '9002';
  const r = pe.recordInbound({
    qq, name: '梧桐片月', conv: `private:${qq}`, text: '我不要你了',
    isOwner: true, abandonStance: 'cling_hard', at: T0
  });
  const mid = pe.snapshot({ qq, at: T0 });
  const rev = pe.revokeInbound({
    qq, conv: `private:${qq}`, applied: r.applied,
    types: [...VETOABLE_EVENTS], reason: '测试：语义否决', at: T0
  });
  check('撤回了条目', rev.revoked.length > 0, JSON.stringify(rev.revoked));
  const after = pe.snapshot({ qq, at: T0 });
  check('按人层难过回落', Number(after.feeling.sadness) < Number(mid.feeling.sadness),
    `${mid.feeling.sadness} → ${after.feeling.sadness}`);
  check('整体心情也回落', Number(after.mood.sadness) < Number(mid.mood.sadness),
    `${mid.mood.sadness} → ${after.mood.sadness}`);
}

console.log('\n【3】否决权开关：只撤扣分、语义认了不撤、故障不撤');
{
  const vetoes = [];
  const mkShadow = (judge, cfgPatch = {}) => createEmotionShadow({
    stateDir: path.join(dir, `shadow-${Math.random().toString(36).slice(2)}`),
    getConfig: () => ({ socialV2: { emotionShadow: { enabled: true, revoke: true, ...cfgPatch } } }),
    log: quiet,
    judge,
    onVeto: (v) => vetoes.push(v)
  });
  const dropAll = { config: { llmModel: 'stub' }, async judge() { return { events: [], uncertain: [], missed: [], method: 'llm' }; } };
  const keepAll = { config: { llmModel: 'stub' }, async judge({ candidates }) { return { events: candidates.map((type) => ({ type, confidence: 0.9 })), uncertain: [], missed: [], method: 'llm' }; } };
  const broken = { config: { llmModel: 'stub' }, async judge() { return { events: [], uncertain: [], missed: [], method: 'error' }; } };

  await mkShadow(dropAll).judgeMessage({
    key: 'private:9003', qq: '9003', sender: '老大', text: '好了好了，我们先不聊了',
    isOwner: true, ruleEvents: ['abandon_cling_hard'], ctx: { globalApplied: [] }
  });
  check('扣分类被语义否 → 触发撤销', vetoes.length === 1 && vetoes[0].drop[0] === 'abandon_cling_hard',
    JSON.stringify(vetoes.map((v) => v.drop)));

  vetoes.length = 0;
  await mkShadow(dropAll).judgeMessage({
    key: 'private:9004', qq: '9004', sender: '老大', text: '先不聊了',
    isOwner: true, ruleEvents: ['farewell'], ctx: { globalApplied: [] }
  });
  check('非扣分类（farewell）即使被否也不撤', vetoes.length === 0, JSON.stringify(vetoes.map((v) => v.drop)));

  vetoes.length = 0;
  await mkShadow(keepAll).judgeMessage({
    key: 'private:9005', qq: '9005', sender: '老大', text: '我不要你了',
    isOwner: true, ruleEvents: ['abandon_cling_hard'], ctx: { globalApplied: [] }
  });
  check('语义认了这笔 → 不撤（真说不要你了照给难过）', vetoes.length === 0, JSON.stringify(vetoes.map((v) => v.drop)));

  vetoes.length = 0;
  await mkShadow(broken).judgeMessage({
    key: 'private:9006', qq: '9006', sender: '老大', text: '我不要你了',
    isOwner: true, ruleEvents: ['abandon_cling_hard'], ctx: { globalApplied: [] }
  });
  check('语义接口失败 → 不撤（故障不能伪装成否决）', vetoes.length === 0, JSON.stringify(vetoes.map((v) => v.drop)));

  vetoes.length = 0;
  await mkShadow(dropAll, { revoke: false }).judgeMessage({
    key: 'private:9007', qq: '9007', sender: '老大', text: '我不要你了',
    isOwner: true, ruleEvents: ['abandon_cling_hard'], ctx: { globalApplied: [] }
  });
  check('revoke=false 时退回纯影子', vetoes.length === 0, JSON.stringify(vetoes.map((v) => v.drop)));

  // 2026-12-02：LLM 把玩笑判成「hurt_owner + joke」时不能当成语义确认，
  // 否则「你从屏幕里出来啊」照样扣 anger+12.7 / sadness+11.4。
  const jokeJudge = { config: { llmModel: 'stub' }, async judge({ candidates }) {
    return { events: candidates.map((type) => ({ type, framing: 'joke', confidence: 0.7, reason: '撒娇玩梗' })), uncertain: [], missed: [], method: 'llm' };
  } };
  const seriousJudge = { config: { llmModel: 'stub' }, async judge({ candidates }) {
    return { events: candidates.map((type) => ({ type, framing: 'serious', confidence: 0.8, reason: '认真凶她' })), uncertain: [], missed: [], method: 'llm' };
  } };

  vetoes.length = 0;
  await mkShadow(jokeJudge).judgeMessage({
    key: 'private:9008', qq: '9008', sender: '老大', text: '你从屏幕里出来啊',
    isOwner: true, ruleEvents: ['hurt_owner'], ctx: { globalApplied: [] }
  });
  check('玩笑 framing 的 hurt_owner 被否 → 触发撤销', vetoes.length === 1 && vetoes[0].drop[0] === 'hurt_owner',
    JSON.stringify(vetoes.map((v) => v.drop)));

  vetoes.length = 0;
  await mkShadow(seriousJudge).judgeMessage({
    key: 'private:9009', qq: '9009', sender: '老大', text: '你真烦',
    isOwner: true, ruleEvents: ['hurt_owner'], ctx: { globalApplied: [] }
  });
  check('认真 framing 的 hurt_owner 照记 → 不撤', vetoes.length === 0,
    JSON.stringify(vetoes.map((v) => v.drop)));
}

console.log(`\n否决权测试：${pass} 通过 / ${fail} 失败`);
try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
process.exit(fail ? 1 : 0);
