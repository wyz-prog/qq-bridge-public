#!/usr/bin/env node
// raccoon 直连与风险守卫的纯函数直测（不联网、不写状态）。
//
// 为什么只测纯的那部分：这两个模块的真身要打上游、要落盘 state，直测会碰真实账号与
// 真实封禁窗口。能在这里钉住的是「指纹头长得对不对」「会话 id 稳不稳」「token 估算是否
// 单调」——这几样恰恰是最容易被后人"顺手重构"改坏、一改就被上游判非官方客户端的地方。
import assert from 'node:assert/strict';
import path from 'node:path';
import { raccoonClientHeaders, sessionIdFor, raccoonDirectStateFile } from '../src/raccoon/raccoon-direct-chat.js';
import { estimateTokens } from '../src/raccoon/raccoon-risk-guard.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✗ ${name}\n    ${e.message}`);
  }
}

t('Authorization 去掉重复的 Bearer 前缀', () => {
  assert.equal(raccoonClientHeaders('abc').Authorization, 'Bearer abc');
  assert.equal(raccoonClientHeaders('Bearer abc').Authorization, 'Bearer abc');
});

t('指纹头齐：X-Client-Name / Platform / Version / Channel 都在', () => {
  const h = raccoonClientHeaders('t');
  for (const k of ['X-Client-Name', 'X-Client-Platform', 'X-Client-Version', 'X-Client-Channel']) {
    assert.ok(h[k], `缺 ${k}`);
  }
});

t('Stainless 伪装头齐（上游按这套头判官方 SDK）', () => {
  const h = raccoonClientHeaders('t');
  assert.equal(h['X-Stainless-Lang'], 'python');
  assert.equal(h['X-Stainless-Runtime'], 'CPython');
  assert.ok(h['X-Stainless-OS']);
  assert.ok(h['X-Stainless-Arch']);
});

t('UA 保持 AsyncOpenAI/Python（改成 Raccoon Work 会被判非官方客户端，见模块头注释）', () => {
  const ua = raccoonClientHeaders('t')['User-Agent'];
  assert.equal(ua, 'AsyncOpenAI/Python 2.8.0');
  assert.ok(!/Raccoon\s*Work/i.test(ua));
});

t('sessionIdFor 对同一个会话稳定', () => {
  assert.equal(sessionIdFor('grp:123'), sessionIdFor('grp:123'));
});

t('sessionIdFor 对不同会话不同，且形如 UUID', () => {
  const a = sessionIdFor('grp:123');
  const b = sessionIdFor('grp:456');
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

t('状态文件是绝对路径（不允许相对路径，否则 cwd 一变就写到别处）', () => {
  assert.ok(path.isAbsolute(raccoonDirectStateFile()), raccoonDirectStateFile());
});

t('estimateTokens 单调：文本越长估得越多', () => {
  const short = estimateTokens('你好');
  const long = estimateTokens('你好'.repeat(50));
  assert.ok(long > short, `${short} → ${long}`);
});

t('estimateTokens 对空串返回 0 或极小值', () => {
  assert.ok(estimateTokens('') <= 1);
});

t('estimateTokens 中文按字估，既不虚高到字符数也不压到 0', () => {
  const s = '今天天气不错我们去散步吧';
  const est = estimateTokens(s);
  assert.ok(est >= Math.ceil(s.length / 4), `${est} 太低，${s.length} 字`);
  assert.ok(est <= s.length, `${est} 超过字符数 ${s.length}`);
});

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);