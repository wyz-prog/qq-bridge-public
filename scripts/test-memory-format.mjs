// formatMemoryV2 从 main 闭包工厂化后（第 58 刀，2026-12-15）的装配契约。
// 它在 main 内只依赖两个状态：MEMORY_TOPIC_FRESH_MS（数值）和 memoryAffect（模块对象）。
// 后者被用到 pickTopics / pickImpressions 两个方法，注入面就这两处。
import assert from 'node:assert/strict';
import { createMemoryFormat } from '../src/bridge-memory-format.js';

const memoryAffect = {
  pickTopics: (topics, idx) => idx.map((i) => topics[i]),
  pickImpressions: (imps) => imps
};

const f = createMemoryFormat({
  MEMORY_TOPIC_FRESH_MS: 6 * 3600 * 1000,
  memoryAffect
});

assert.equal(typeof f.formatMemoryV2, 'function', '必须导出 formatMemoryV2');

// 空状态不能炸：她第一次启动、记忆库还空的时候每天都走这条路
const empty = f.formatMemoryV2({});
assert.equal(typeof empty, 'string', '空状态必须返回字符串');

// 长期档案（称呼）必须渲染进来：这是"认人"的底线
const withProfile = f.formatMemoryV2({ profile: { nickname: '老大' } });
assert.ok(withProfile.includes('怎么称呼：老大'), '长期档案必须包含称呼');

// 话题必须渲染：state 里的字段名是 activeTopics（不是 topics），条目正文是 text
const withTopic = f.formatMemoryV2({
  activeTopics: [{ text: '桥接拆分', lastMentionAt: Date.now() }]
});
assert.ok(withTopic.includes('桥接拆分'), '话题正文必须出现在记忆块里');

console.log('✓ test-memory-format：5 条断言通过');