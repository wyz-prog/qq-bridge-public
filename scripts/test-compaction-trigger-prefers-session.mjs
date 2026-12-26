// 回归：压缩触发点必须按「会话声明的档」算，不能被账本里最近一次真实路由的小档带偏。
// 2026-12-24 事故：私聊声明 gwchat/private（262144×0.7629=200K），但某一轮落到 zhipu/glm-4.5-flash
// （131072×0.75=98K），触发点被算成 98K，桥接在 97K 就拆本子 → 压缩点 200K 永远到不了，
// state/compactions.jsonl 至今不存在（压缩一次都没跑过）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCompactionTriggerTokens } from '../src/bridge-compaction-trigger-tokens.js';
import { createLoadCompactionPolicies } from '../src/bridge-load-compaction-policies.js';

let pass = 0;
let fail = 0;
function eq(name, actual, expect) {
  if (actual === expect) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}（期望 ${expect}，实际 ${actual}）`); }
}

const RATIOS = new Map([['gwchat/private', 0.7629], ['zhipu/glm-4.5-flash', 0.75]]);
const WINDOWS = { 'gwchat/private': 262144, 'zhipu/glm-4.5-flash': 131072 };
const modelWindowOf = (p, m) => WINDOWS[`${p}/${m}`] || 0;

function build({ sessionSel = null, ledgerSel = null, cacheSel = null } = {}) {
  return createCompactionTriggerTokens({
    loadCompactionPolicies: () => RATIOS,
    lastRoutedModel: () => ledgerSel,
    modelWindowOf,
    sessionModels: new Map(sessionSel ? [['sid-1', sessionSel]] : []),
    sessionModelCache: new Map(cacheSel ? [['sid-1', cacheSel]] : []),
  });
}

const declared = { provider: 'gwchat', model: 'private' };
const small = { provider: 'zhipu', model: 'glm-4.5-flash' };

// 1. 核心回归：声明档优先，不被小档带偏
eq('声明 gwchat/private + 账本小档 → 199990（不被带偏）',
  build({ sessionSel: declared, ledgerSel: small })('sid-1', 'private:1'), 199990);

// 1b. 2026-12-25 实测事故复现：sessionModels 里是**实际路由的后端小档**，缓存里才是声明档
eq('缓存声明档 优先于 sessionModels 里的后端小档 → 199990',
  build({ cacheSel: declared, sessionSel: small, ledgerSel: small })('sid-1', 'private:1'), 199990);

// 2. 老行为对照：只有账本时才用它（重启后 sessionModels 为空的兜底不能丢）
eq('只有账本小档 → 98K（兜底仍生效）',
  build({ ledgerSel: small })('sid-1', 'private:1'), 98304);

// 3. 声明档与账本一致时不出意外
eq('声明档=账本档 → 199990',
  build({ sessionSel: declared, ledgerSel: declared })('sid-1', 'private:1'), 199990);

// 3b. 桥接重启后 sessionModels 为空：用 sessionModelCache（自己 selectModel 的回报）也不被小档带偏
eq('sessionModels 空 + 缓存声明档 + 账本小档 → 199990',
  build({ cacheSel: declared, ledgerSel: small })('sid-1', 'private:1'), 199990);

// 3c. 三层都空才回到 0，不许瞎猜
eq('只有账本 → 兜底仍按账本',
  build({ ledgerSel: declared })('sid-1', 'private:1'), 199990);

// 4. 两边都没有 → 0（不猜）
eq('都拿不到 → 0',
  build({})('sid-1', 'private:1'), 0);

// 5. 端到端：用真配置解析（C 盘 cordis）算出来的私聊触发点必须 >= 196K
const realRatios = createLoadCompactionPolicies({
  path, os, fs,
  getCompactionPolicyCache: () => null,
  setCompactionPolicyCache: () => {},
})();
const realWin = { 'gwchat/private': 262144, 'gwchat/group': 262144 };
const realTrigger = createCompactionTriggerTokens({
  loadCompactionPolicies: () => realRatios,
  lastRoutedModel: () => small,
  modelWindowOf: (p, m) => realWin[`${p}/${m}`] || 0,
  sessionModels: new Map([['sid-1', declared]]),
})('sid-1', 'private:1');
eq(`真配置解析出的私聊触发点 ≥196K（实测 ${Math.round(realTrigger / 1000)}K）`,
  realTrigger >= 196000, true);
eq('真配置里 gwchat/private 比例 = 0.7629', realRatios.get('gwchat/private'), 0.7629);

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
