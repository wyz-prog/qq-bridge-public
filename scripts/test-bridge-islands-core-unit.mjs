#!/usr/bin/env node
// bridge-islands-core.js 纯函数簇行为直测（搬家切片后覆盖回落的补账）。
// 只测零外部状态、可在 mkdtemp 隔离根下复现的函数：
//   readJsonSafe / atomicWriteJson / allowed / canonicalV2Key / dshHomeDir /
//   redactKnownTokensOnly / readFeedbackEntries + 几条分层正则样例。
// 不写生产 state/；readFeedbackEntries 只读生产反馈文件，不断言其内容。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readJsonSafe,
  atomicWriteJson,
  allowed,
  canonicalV2Key,
  dshHomeDir,
  redactKnownTokensOnly,
  readFeedbackEntries,
  TIER_QUOTA_RE,
  TIER_CONTENT_REFUSAL_RE,
  TIER_HARD_RE,
} from '../src/bridge-islands-core.js';

let pass = 0;
let fail = 0;
function eq(name, got, want) {
  if (got === want) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isl-core-'));

// ── readJsonSafe ──────────────────────────────────────────────
const jsonFile = path.join(tmp, 'a.json');
fs.writeFileSync(jsonFile, '{"k": 1}', 'utf8');
eq('readJsonSafe 解析合法 JSON', readJsonSafe(jsonFile, { fallback: true }).k, 1);

const bomFile = path.join(tmp, 'bom.json');
fs.writeFileSync(bomFile, String.fromCharCode(0xFEFF) + '{"v": "ok"}', 'utf8');
eq('readJsonSafe 去掉 BOM 再解析', readJsonSafe(bomFile, null).v, 'ok');

const badFile = path.join(tmp, 'bad.json');
fs.writeFileSync(badFile, '{不是 JSON', 'utf8');
eq('readJsonSafe 坏 JSON 回落 fallback', readJsonSafe(badFile, 'FB'), 'FB');
eq('readJsonSafe 缺文件回落 fallback', readJsonSafe(path.join(tmp, 'nope.json'), 'FB2'), 'FB2');

let requiredThrew = false;
try { readJsonSafe(badFile, 'x', true); } catch { requiredThrew = true; }
eq('readJsonSafe required=true 坏文件抛错', requiredThrew, true);

// ── atomicWriteJson ────────────────────────────────────────────
const nested = path.join(tmp, 'nested', 'dir', 'b.json');
const payload = { hello: '世界', n: [1, 2, 3] };
atomicWriteJson(nested, payload);
eq('atomicWriteJson 回读一致', JSON.stringify(readJsonSafe(nested, null)), JSON.stringify(payload));
eq('atomicWriteJson 自动建嵌套目录', fs.existsSync(nested), true);

// ── allowed ───────────────────────────────────────────────────
eq('deny 命中（数字 id）拒绝', allowed('private', 123456, { deny: { private: ['123456'] }, allow: {}, allowAllWhenEmpty: true }), false);
eq('allow 命中（字符串 id）放行', allowed('group', '777', { deny: {}, allow: { group: ['777'] }, allowAllWhenEmpty: false }), true);
eq('allow 空清单 + 允许空 → 放行', allowed('private', 1, { deny: {}, allow: {}, allowAllWhenEmpty: true }), true);
eq('allow 空清单 + 不允许空 → 拒绝', allowed('private', 1, { deny: {}, allow: {}, allowAllWhenEmpty: false }), false);
eq('复数字段 groups 命中', allowed('group', 888, { deny: {}, allow: { groups: ['888'] }, allowAllWhenEmpty: false }), true);
eq('复数字段 privates 拒绝', allowed('private', 999, { deny: { privates: ['999'] }, allow: {}, allowAllWhenEmpty: true }), false);

// ── canonicalV2Key ─────────────────────────────────────────────
eq('group 号归一', canonicalV2Key('group:123'), 'group:123');
eq('private 号原样', canonicalV2Key('private:456'), 'private:456');
eq('非法前缀返 null', canonicalV2Key('channel:123'), null);
eq('非数字返 null', canonicalV2Key('group:abc'), null);
eq('0 返 null', canonicalV2Key('private:0'), null);
eq('负数返 null', canonicalV2Key('group:-5'), null);
eq('不安全大整数返 null', canonicalV2Key('group:9007199254740993'), null);
eq('undefined 返 null', canonicalV2Key(undefined), null);
eq('空白返 null', canonicalV2Key('   '), null);

// ── dshHomeDir（env 覆盖，用完还原）─────────────────────────────
const origHome = process.env.DSH_HOME;
process.env.DSH_HOME = path.join(tmp, 'dsh-home');
eq('dshHomeDir 取 DSH_HOME 环境变量', dshHomeDir(), path.join(tmp, 'dsh-home'));
if (origHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = origHome;
eq('dshHomeDir 默认路径指向 .dsh', dshHomeDir().endsWith('.dsh'), true);

// ── redactKnownTokensOnly ─────────────────────────────────────
eq('空 token 集原样返回', redactKnownTokensOnly('hello world'), 'hello world');
eq('undefined 转空串', redactKnownTokensOnly(undefined), '');

// ── readFeedbackEntries ───────────────────────────────────────
eq('readFeedbackEntries 返回数组', Array.isArray(readFeedbackEntries()), true);

// ── 分层正则样例 ───────────────────────────────────────────────
eq('额度档正则命中余额不足', TIER_QUOTA_RE.test('余额不足'), true);
eq('内容审核档正则命中敏感内容', TIER_CONTENT_REFUSAL_RE.test('涉嫌违规'), true);
eq('硬失败档正则命中 401', TIER_HARD_RE.test('invalid api key'), true);
eq('额度正则不误伤普通闲聊', TIER_QUOTA_RE.test('今天天气怎么样'), false);

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${pass} 条全绿${fail ? `，${fail} 条失败` : ''}`);
if (fail > 0) process.exit(1);
