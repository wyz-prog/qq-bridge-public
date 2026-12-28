#!/usr/bin/env node
/** test-viewed-image-memory.mjs —— 看图记忆落盘判据（含反向用例），2026-12-11 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  hashText, scopeOfKey, themeFromDescribe, readViewed, recordViewedImage, cleanDescribeText,
} from '../src/viewed-image-memory-lib.js';

const NOW = Date.parse('2026-12-11T00:00:00Z');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('PASS ' + name); pass++; }
  catch (e) { console.error('FAIL ' + name + ' :: ' + e.message); fail++; }
}
function tmpFile() { return path.join(os.tmpdir(), 'viewed-test-' + process.pid + '-' + Math.random().toString(16).slice(2) + '.jsonl'); }

// ---- ① 哈希稳定 ----
t('hashText：同文本稳定、不同文本不同', () => {
  assert.equal(hashText('一张图'), hashText('一张图'));
  assert.notEqual(hashText('一张图'), hashText('另一张图'));
  assert.equal(hashText(), hashText(''));
});

// ---- ② 作用域 ----
t('scopeOfKey：private/group/home 三类', () => {
  assert.equal(scopeOfKey('private:<qq-id>'), 'owner-private');
  assert.equal(scopeOfKey('group:123456'), 'group');
  assert.equal(scopeOfKey(''), 'home');
  assert.equal(scopeOfKey('session-xyz'), 'home');
});

// ---- ③ 主题抽取 ----
t('themeFromDescribe：取首句、限 40 字', () => {
  assert.equal(themeFromDescribe('画面里有两个人。他们坐在沙发上。'), '画面里有两个人');
  assert.equal(themeFromDescribe('   '), '');
  assert.ok(themeFromDescribe('字'.repeat(100)).length <= 40);
});

// ---- ④ 落盘 + 去重 ----
t('落盘：写一条，readViewed 读回', () => {
  const f = tmpFile();
  const r = recordViewedImage({ text: '画面里有两个人在沙发上看电视', key: 'private:1', via: '专职视觉档', at: NOW, file: f });
  assert.equal(r.ok, true);
  const rows = readViewed({ file: f });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].scope, 'owner-private');
  assert.equal(rows[0].kind, 'viewed-image');
  assert.ok(rows[0].describe.includes('两个人'));
  fs.unlinkSync(f);
});

t('去重：同 key + 同描述不重复记', () => {
  const f = tmpFile();
  recordViewedImage({ text: '同样的画面描述内容', key: 'private:1', at: NOW, file: f });
  const r2 = recordViewedImage({ text: '同样的画面描述内容', key: 'private:1', at: NOW + 1000, file: f });
  assert.equal(r2.dedup, true);
  assert.equal(readViewed({ file: f }).length, 1);
  fs.unlinkSync(f);
});

t('不去重：同描述不同 key 各记一条（不同会话各算）', () => {
  const f = tmpFile();
  recordViewedImage({ text: '同样的画面描述内容', key: 'private:1', at: NOW, file: f });
  recordViewedImage({ text: '同样的画面描述内容', key: 'group:2', at: NOW, file: f });
  assert.equal(readViewed({ file: f }).length, 2);
  fs.unlinkSync(f);
});

// ---- ⑤ 反向：开关/空/坏行/落盘失败不影响主流程 ----
t('反向：enabled=false 完全不写', () => {
  const f = tmpFile();
  const r = recordViewedImage({ text: '不该被记的描述', key: 'private:1', at: NOW, file: f, enabled: false });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'disabled');
  assert.equal(readViewed({ file: f }).length, 0);
  assert.ok(!fs.existsSync(f), '开关关时不创建文件');
});

t('反向：空描述不写', () => {
  const f = tmpFile();
  const r = recordViewedImage({ text: '   ', key: 'private:1', at: NOW, file: f });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty');
  assert.equal(readViewed({ file: f }).length, 0);
  assert.ok(!fs.existsSync(f), '空描述不创建文件');
});

t('反向：坏行跳过，不影响好行', () => {
  const f = tmpFile();
  fs.writeFileSync(f, '坏行\n{not json}\n' + JSON.stringify({ id: 'ok', hash: 'x', key: 'k' }) + '\n', 'utf8');
  const rows = readViewed({ file: f });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'ok');
  fs.unlinkSync(f);
});

t('反向：落盘失败吞掉、返回 ok:false，不抛错（看图主流程不受影响）', () => {
  const badFs = {
    readFileSync() { return ''; },
    mkdirSync() { throw new Error('no permission'); },
    writeFileSync() { throw new Error('disk full'); },
  };
  let threw = false;
  let r;
  try { r = recordViewedImage({ text: '任意描述内容', key: 'private:1', at: NOW, file: 'X:/nope/f.jsonl', fsImpl: badFs }); }
  catch { threw = true; }
  assert.equal(threw, false, '绝不抛错给调用方');
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).startsWith('error:'));
});

t('反向：readViewed 缺文件返回空数组，不抛错', () => {
  assert.deepEqual(readViewed({ file: 'Z:/nonexistent/nope.jsonl' }), []);
});

// ---- 推理档思维链清洗（2026-12-11 真图验证发现）----
t('cleanDescribeText：无明显思维链的正常描述原样返回', () => {
  const s = '一张四人滑板图，两男两女站在滑板车上，背景是灰色水泥地，右侧有黄色标识。';
  assert.equal(cleanDescribeText(s), s);
});
t('cleanDescribeText：思维链+编号答案→只留编号段', () => {
  const raw = '用户要求我客观描述一张图片。让我仔细分析图片内容：\n'
    + '1. 画面里有几个人：一位女性，戴米白色宽檐帽，帽子上有紫色羽毛。\n'
    + '2. 场景与主要物体：暖橙色调室内，背景是木质梁柱。\n'
    + '3. 文字：图中无可见文字。\n'
    + '让我再仔细看：帽子颜色是米色。\n检查要求：不要重复。';
  const out = cleanDescribeText(raw);
  assert.ok(out.startsWith('1.'), '应从编号段开头');
  assert.ok(out.includes('紫色羽毛') && out.includes('木质梁柱'), '正文保留');
  assert.ok(!/让我|检查要求|用户要求/.test(out), '思维链必须剥离');
});
t('cleanDescribeText：recordViewedImage 落盘即清洗（theme/hash 基于干净文本）', () => {
  const file = tmpFile();
  const raw = '让我仔细看这张图。\n1) 画面一名男子在跑步。\n2) 公园草地背景。\n3) 无文字。\n检查要求：逐字抄。';
  const r = recordViewedImage({ text: raw, key: 'private:9', at: NOW, file });
  assert.equal(r.ok, true);
  const row = readViewed({ file })[0];
  assert.equal(row.describe.startsWith('1)'), true);
  assert.ok(!/让我|检查/.test(row.describe));
  assert.equal(row.hash, hashText(cleanDescribeText(raw)));
  assert.equal(row.theme, '1) 画面一名男子在跑步');
});

console.log(`\n=== 看图记忆落盘：${pass}/${pass + fail} PASS ===`);
process.exit(fail ? 1 : 0);
