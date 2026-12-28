// tool-slimmer 单测：验证「只换白名单里的 description、parameters 一个字不动、坏表 fail-open」。
// 跑法：node scripts/test-tool-slimmer.mjs
//
// 为什么要有这条测试：瘦身是直接改动发给模型的请求体，一旦改错，
// 模型会开始「不知道工具怎么用」。这里的断言就是防这个的底线。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createToolSlimmer } from '../src/gateway/tool-slimmer.js';

let pass = 0;
const fails = [];
function t(name, fn) {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { fails.push([name, e]); console.log(`  ✗ ${name} — ${e?.message ?? e}`); }
}

const tmpDirs = [];
function tmpFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slimmer-'));
  tmpDirs.push(dir);
  const p = path.join(dir, 'overrides.json');
  if (content !== undefined) fs.writeFileSync(p, content, 'utf8');
  return p;
}

/** 造一份假 payload：2 个工具，一个有覆盖、一个没有，parameters 都是可深比较的对象 */
function fakePayload() {
  return {
    model: 'private',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [
      {
        name: 'diagram_apply',
        description: 'A'.repeat(5000),
        parameters: { type: 'object', properties: { ops: { type: 'array' }, path: { type: 'string' } }, required: ['path'] },
      },
      {
        name: 'qq_send',
        description: '发一条 QQ 消息',
        parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      },
    ],
  };
}

console.log('tool-slimmer');

t('命中白名单：description 被替换，未命中的原样', () => {
  const p = tmpFile(JSON.stringify({ overrides: { diagram_apply: '精简版描述' } }));
  const slim = createToolSlimmer({ overridesPath: p });
  const payload = fakePayload();
  const r = slim(payload);
  assert.ok(r, '应返回统计');
  assert.deepEqual(r.hit, ['diagram_apply']);
  assert.equal(payload.tools[0].description, '精简版描述');
  assert.equal(payload.tools[1].description, '发一条 QQ 消息', '未命中的工具描述不许动');
  assert.equal(r.before, 5000);
  assert.equal(r.after, 5);
  assert.equal(r.saved, 4995);
});

t('parameters 一个字不动（深比较）', () => {
  const p = tmpFile(JSON.stringify({ overrides: { diagram_apply: 'x' } }));
  const slim = createToolSlimmer({ overridesPath: p });
  const payload = fakePayload();
  const before = JSON.parse(JSON.stringify(payload.tools.map((x) => x.parameters)));
  slim(payload);
  assert.deepEqual(payload.tools.map((x) => x.parameters), before);
});

t('表不存在 → 返回 null，原样放行', () => {
  const slim = createToolSlimmer({ overridesPath: tmpFile(undefined) });
  const payload = fakePayload();
  const orig = payload.tools[0].description;
  assert.equal(slim(payload), null);
  assert.equal(payload.tools[0].description, orig);
});

t('表是坏 JSON → 返回 null，原样放行（不抛）', () => {
  const slim = createToolSlimmer({ overridesPath: tmpFile('{ not json') });
  const payload = fakePayload();
  const orig = payload.tools[0].description;
  assert.equal(slim(payload), null);
  assert.equal(payload.tools[0].description, orig);
});

t('表里值为空串 / 对象 / null → 跳过，不当成描述', () => {
  const p = tmpFile(JSON.stringify({ overrides: { diagram_apply: '   ', qq_send: { note: 'x' } } }));
  const slim = createToolSlimmer({ overridesPath: p });
  const payload = fakePayload();
  assert.equal(slim(payload), null);
  assert.equal(payload.tools[0].description.length, 5000);
});

t('payload 没有 tools / tools 为空 → 返回 null', () => {
  const p = tmpFile(JSON.stringify({ overrides: { diagram_apply: 'x' } }));
  const slim = createToolSlimmer({ overridesPath: p });
  assert.equal(slim({ messages: [] }), null);
  assert.equal(slim({ tools: [] }), null);
  assert.equal(slim(null), null);
});

t('顶层直接是 map（不带 overrides 包裹）也能认', () => {
  const p = tmpFile(JSON.stringify({ diagram_apply: '直接写' }));
  const slim = createToolSlimmer({ overridesPath: p });
  const payload = fakePayload();
  assert.ok(slim(payload));
  assert.equal(payload.tools[0].description, '直接写');
});

t('真实覆盖表能被解析，且只含字符串值', () => {
  const real = path.resolve('config/tool-description-overrides.json');
  if (!fs.existsSync(real)) { console.log('    （跳过：仓库里没有 config/tool-description-overrides.json）'); return; }
  const doc = JSON.parse(fs.readFileSync(real, 'utf8'));
  const map = doc.overrides ?? doc;
  const names = Object.keys(map).filter((k) => !k.startsWith('_'));
  assert.ok(names.length > 0, '真实表里至少要有一条（下划线开头的是说明字段）');
  for (const n of names) assert.equal(typeof map[n], 'string');
  console.log(`    真实表覆盖 ${names.length} 个工具：${names.join(', ')}`);
});

console.log(`\n${pass}/${pass + fails.length} 通过`);

// 统一清理本用例造出来的临时目录（每次 mkdtempSync 一个，跑一遍不删就会在 tmp 里越堆越多）
for (const d of tmpDirs) {
  try { fs.rmSync(d, { recursive: true, force: true }); } catch {
    // 删不掉（被占用/已删）不影响测试结论：这是清理，不是断言
  }
}

if (fails.length) {
  for (const [name, e] of fails) console.error(`\n[FAIL] ${name}\n${e?.stack ?? e}`);
  process.exit(1);
}