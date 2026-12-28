/**
 * memory-scope 回归测试（纯离线）。
 *
 * 重点验的是**安全属性**，不是功能属性：
 *   1. qq → bili 默认不让过；显式开启才能过
 *   2. 脱敏必须抹掉手机号/邮箱/证件/密钥，但**不能**毁掉正常数字（467 分、2027 届）
 *   3. 不可注入时必须返回空文本（绝不能让原文从 reason 或 text 里漏出去）
 *   4. 圈层声明必须明说"同一个人"，否则人格会裂成两个
 *
 * 运行：node scripts/test-memory-scope.mjs
 */
import assert from 'node:assert/strict';
import {
  MEMORY_SCOPES,
  canInject,
  visibleScopes,
  redactForScope,
  suggestScope,
  memoryIdOf,
  buildScopePrompt,
  prepareForInject
} from '../src/memory/memory-scope.js';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}

console.log('memory-scope 回归测试');

// ── 1. 注入白名单 ─────────────────────────────────────────────────────────
check('shared 两边都可见', () => {
  assert.equal(canInject('shared', 'qq'), true);
  assert.equal(canInject('shared', 'bili'), true);
  assert.equal(canInject('shared', 'pet'), true);
});
check('qq 记忆默认不进 B站（核心安全属性）', () => {
  assert.equal(canInject('qq', 'bili'), false);
});
check('显式开启 includeQqInBili 后才允许 qq → bili', () => {
  assert.equal(canInject('qq', 'bili', { includeQqInBili: true }), true);
});
check('bili 记忆不回流 qq（当前策略：不自动回流）', () => {
  assert.equal(canInject('bili', 'qq'), false);
});
check('未知 scope 按 qq 处理，不进 B站', () => {
  assert.equal(canInject('weixin', 'bili'), false);
  assert.equal(canInject(undefined, 'bili'), false);
});
check('未知平台一律拒绝', () => {
  assert.equal(canInject('shared', 'weibo'), false);
  assert.equal(canInject('shared', ''), false);
});
check('visibleScopes 反映实际可见范围', () => {
  assert.deepEqual(visibleScopes('bili'), ['shared', 'bili']);
  assert.deepEqual(visibleScopes('bili', { includeQqInBili: true }), ['shared', 'qq', 'bili']);
  assert.deepEqual(visibleScopes('qq'), ['shared', 'qq', 'pet']);
});

// ── 2. 脱敏 ───────────────────────────────────────────────────────────────
check('手机号被抹掉', () => {
  const out = redactForScope('我的号是 15269346281，打给我');
  assert.ok(out.includes('[手机号已隐藏]'));
  assert.ok(!out.includes('15269346281'));
});
check('邮箱被抹掉', () => {
  const out = redactForScope('发到 <qq-id>@qq.com');
  assert.ok(out.includes('[邮箱已隐藏]'));
  assert.ok(!out.includes('<qq-id>@qq.com'));
});
check('18 位身份证被抹掉（含末位 X）', () => {
  assert.ok(redactForScope('370300200001011234').includes('[证件号已隐藏]'));
  assert.ok(redactForScope('37030020000101123X').includes('[证件号已隐藏]'));
});
check('API Key 形态被抹掉', () => {
  assert.ok(redactForScope('sk-abcdefghijklmnop123456').includes('[密钥已隐藏]'));
  assert.ok(redactForScope('token 是 a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6').includes('[密钥已隐藏]'));
});
check('带上下文的 QQ 号被抹掉', () => {
  const out = redactForScope('加我 QQ：<qq-id>');
  assert.ok(out.includes('[号码已隐藏]'));
  assert.ok(!out.includes('<qq-id>'));
  assert.ok(out.includes('QQ'));
});
check('正常数字不被误伤（467 分 / 2027 届 / 价格）', () => {
  const out = redactForScope('六级考了 467 分，2027 届毕业，这个 ¥19.9');
  assert.ok(out.includes('467'));
  assert.ok(out.includes('2027'));
  assert.ok(out.includes('19.9'));
});
check('超长文本按 maxChars 截断并加省略号', () => {
  const out = redactForScope('啊'.repeat(100), { maxChars: 10 });
  assert.equal(out.length, 11);
  assert.ok(out.endsWith('…'));
});
check('空输入不炸', () => {
  assert.equal(redactForScope(''), '');
  assert.equal(redactForScope(null), '');
  assert.equal(redactForScope(undefined), '');
});

// ── 3. 圈层建议 ───────────────────────────────────────────────────────────
check('空内容默认留在私域', () => {
  assert.equal(suggestScope('').scope, 'qq');
});
check('情绪/家庭/求职类一律私域', () => {
  for (const t of ['今天跟室友吵架了', '我妈住院了', '简历投了 20 家', '好委屈想哭']) {
    assert.equal(suggestScope(t).scope, 'qq', `「${t}」不该被判为可共享`);
  }
});
check('含手机号/邮箱一律私域', () => {
  assert.equal(suggestScope('我电话 13800138000').scope, 'qq');
  assert.equal(suggestScope('邮箱 a@b.com').scope, 'qq');
});
check('口味与见闻可提升为共享', () => {
  assert.equal(suggestScope('她喜欢吃辣，不吃香菜').scope, 'shared');
  assert.equal(suggestScope('她觉得那个视频很好看').scope, 'shared');
});
check('无特征内容按保守处理', () => {
  assert.equal(suggestScope('今天下午三点').scope, 'qq');
});
check('建议结果始终带理由', () => {
  assert.ok(suggestScope('随便').reason.length > 0);
});

// ── 4. 注入审计（顺序正确性） ─────────────────────────────────────────────
check('不可注入时 text 为空，原文不漏出', () => {
  const r = prepareForInject({ scope: 'qq', text: '老大手机号 15269346281' }, { toPlatform: 'bili' });
  assert.equal(r.inject, false);
  assert.equal(r.text, '');
  assert.ok(!JSON.stringify(r).includes('15269346281'));
});
check('可注入时先脱敏再返回', () => {
  const r = prepareForInject({ scope: 'shared', text: '她喜欢喝奶茶，联系 15269346281' }, { toPlatform: 'bili' });
  assert.equal(r.inject, true);
  assert.ok(r.text.includes('奶茶'));
  assert.ok(!r.text.includes('15269346281'));
  assert.ok(r.text.includes('[手机号已隐藏]'));
});
check('显式开启后 qq 记录可进 B站，但仍脱敏', () => {
  const r = prepareForInject(
    { scope: 'qq', text: '她喜欢 15269346281 这个号' },
    { toPlatform: 'bili', includeQqInBili: true }
  );
  assert.equal(r.inject, true);
  assert.ok(!r.text.includes('15269346281'));
});
check('缺失 scope 的记录按 qq 处理', () => {
  const r = prepareForInject({ text: 'x' }, { toPlatform: 'bili' });
  assert.equal(r.inject, false);
});
check('脱敏后为空则不注入', () => {
  const r = prepareForInject({ scope: 'shared', text: '13800138000' }, { toPlatform: 'bili' });
  assert.equal(r.inject, true); // 抹成占位符后仍有内容
  const r2 = prepareForInject({ scope: 'shared', text: '' }, { toPlatform: 'bili' });
  assert.equal(r2.inject, false);
});

// ── 5. 圈层声明 ───────────────────────────────────────────────────────────
check('B站 声明明说"同一个人"且否认"另一个号"', () => {
  const p = buildScopePrompt('bili');
  assert.ok(p.includes('同一个人'));
  assert.ok(p.includes('就是你本人'));
  assert.ok(p.includes('B站 是公开场合'));
});
check('B站 声明在开启 includeQqInBili 时给出额外警告', () => {
  assert.ok(buildScopePrompt('bili', { includeQqInBili: true }).includes('任何人都能截图'));
});
check('QQ 声明提示另一场域是同一个自己', () => {
  const p = buildScopePrompt('qq');
  assert.ok(p.includes('你自己在另一个场域'));
});
check('桌宠声明存在但最短', () => {
  const p = buildScopePrompt('pet');
  assert.ok(p.includes('同一个人'));
  assert.ok(p.length < buildScopePrompt('bili').length);
});
check('未知平台返回空串', () => {
  assert.equal(buildScopePrompt('weibo'), '');
});
check('称呼可配置', () => {
  assert.ok(buildScopePrompt('bili', { ownerName: '主人' }).includes('主人'));
});

// ── 6. 其它 ───────────────────────────────────────────────────────────────
check('memoryIdOf 稳定且区分 scope', () => {
  assert.equal(memoryIdOf('abc', 'qq'), memoryIdOf('abc', 'qq'));
  assert.notEqual(memoryIdOf('abc', 'qq'), memoryIdOf('abc', 'shared'));
  assert.equal(memoryIdOf('abc').length, 12);
});
check('MEMORY_SCOPES 含四个圈层', () => {
  assert.deepEqual([...MEMORY_SCOPES], ['shared', 'qq', 'bili', 'pet']);
});

console.log(`\n${process.exitCode ? '存在失败用例' : `全部通过（${passed} 项）`}`);
