// 心念层「引用块不进好奇心」回归。跑法：node scripts/test-mind-quote.mjs
//
// 背景（2026-11-18）：情绪/语境判定的引用块污染已用 stripLeadingQuote 单一真源堵住，
// 当时复盘写「心念层 observe 吃 text 的问题已顺带覆盖（调用点传 plain）」——主路径确实
// 成立，但边界有洞：纯引用消息 plain 为空、退回 textContent 时，observe 内部两个纯函数
// (detectCuriositySignals / extractExplanation) 自己不剥引用，引用原文里的引号词会被
// 当成「新的好奇对象」入库，还会误触发问号 marker。本测试钉死 observe 入口统一剥引用。
//
// 全程临时目录，不碰真实 state/桥。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMindStore, resolveMindConfig } from '../src/mind/mind-lib.js';

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log(`  ok  ${name}`); }
  catch (e) { fail += 1; console.error(`FAIL  ${name}\n      ${e.message}`); }
}

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-quote-test-'));
const F = path.join(T, 'mind.json');
const store = createMindStore(F, { log: () => {} });
const mc = resolveMindConfig({});
const KEY = 'private:test';
let clock = new Date('2026-11-18T15:00:00+08:00').getTime();

function observe(text) {
  store.observe(KEY, { mcfg: mc, now: clock++, role: 'in', text });
  store.flush();
  const rec = JSON.parse(fs.readFileSync(F, 'utf8')).conversations[KEY] || {};
  return {
    subjects: (rec.questions || []).map((q) => q.subject),
    seenWords: rec.seenWords || []
  };
}

console.log('mind-lib · 引用块不进好奇心');

ok('纯引用消息（plain 空退回 textContent）：引用原文不进好奇对象', () => {
  const r = observe('[引用 小吉：他刚才说"量子纠缠到底是什么"来着]');
  assert.deepEqual(r.subjects, [], '引用里的引号词不该变成好奇对象');
  assert.deepEqual(r.seenWords, [], 'seenWords 也应为空');
});

ok('嵌套 sticker 的引用块同样剥干净', () => {
  const r = observe('[引用 小吉：哈哈 [sticker:开心] "薛定谔的猫"]');
  assert.deepEqual(r.subjects, [], '配平剥引用后不该残留');
});

ok('正文真引号仍正常抽成好奇对象（不误伤）', () => {
  const r = observe('[引用 小吉：旧话]@你 说说"贝叶斯定理"是啥');
  assert.ok(r.subjects.includes('贝叶斯定理'), '正文自己的引号词必须照抽');
});

ok('两句真实原话不新增好奇对象', () => {
  // 各用独立会话 key，避免 seenWords 去重影响断言
  for (const raw of [
    '[引用 小吉：你俩对线，我负责收瓜子钱。]@小吉 不准',
    '[引用 小吉：收瓜子钱怎么就不准了，你俩对线我收钱，天经地义。]@小吉 你这是非法经营 没有营业执照 跟我走一趟'
  ]) {
    const k = KEY + ':' + clock++;
    store.observe(k, { mcfg: mc, now: clock++, role: 'in', text: raw });
  }
  store.flush();
  const all = JSON.parse(fs.readFileSync(F, 'utf8')).conversations;
  for (const k of Object.keys(all).filter((x) => x.startsWith(KEY + ':'))) {
    assert.deepEqual(all[k].questions || [], [], `${k} 不该有好奇对象`);
  }
});

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
