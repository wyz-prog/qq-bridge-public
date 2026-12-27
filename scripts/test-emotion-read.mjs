// emotion-read-lib.js 测试（2026-11-19）
// 对方情绪识别：纯本地、零 token。守三类约束：
//   ① 命中分类正确 + 强度/极性/效价唤醒
//   ② 否定翻转（不开心=负而非正）、程度副词（特别/有点）
//   ③ 零命中返回 null（不注入任何东西，不浪费 token）
import assert from 'node:assert/strict';
import { readEmotion, buildEmotionReadLine } from '../src/emotion/emotion-read-lib.js';

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log(`  ✓ ${label}`);
}
function eq(actual, expected, label) {
  assert.deepStrictEqual(actual, expected);
  passed++;
  console.log(`  ✓ ${label}`);
}

console.log('── 基本分类 ──');
eq(readEmotion('太好了，我通过了！')?.key, 'joy', '开心→joy');
eq(readEmotion('气死我了！')?.key, 'anger', '生气→anger');
eq(readEmotion('我好难过...')?.key, 'sadness', '难过→sadness');
eq(readEmotion('我好担心他')?.key, 'fear', '担心→fear');
eq(readEmotion('想你了，抱抱')?.key, 'affection', '撒娇→affection');
eq(readEmotion('卧槽真的假的')?.key, 'surprise', '惊讶→surprise');
eq(readEmotion('') , null, '空文本→null');
eq(readEmotion('今天天气不错'), null, '平静无信号→null');

console.log('── 极性 / 效价唤醒 / 强度 ──');
eq(readEmotion('太好了')?.polarity, 'positive', '开心是正面');
ok(readEmotion('太好了')?.valence > 0, '正面效价>0');
eq(readEmotion('气死我了')?.polarity, 'negative', '生气是负面');
ok(readEmotion('气死我了')?.valence < 0, '负面效价<0');
ok(readEmotion('气死我了')?.arousal > readEmotion('有点难过')?.arousal, '强度高唤醒更高');
ok(readEmotion('特别开心')?.intensity > readEmotion('有点开心')?.intensity, '程度副词调强度');

console.log('── 否定翻转 / 程度副词 ──');
eq(readEmotion('我不开心')?.polarity, 'negative', '不开心→负面（不是开心）');
ok(readEmotion('我不开心')?.negated, '否定标记为真');
ok(readEmotion('我不开心')?.label.includes('不'), '标签带否定前缀');
eq(readEmotion('一点都不生气')?.key, 'anger', '否定后仍定位到 anger 词根');
ok(readEmotion('一点都不生气')?.polarity !== 'negative', '不生气→非负面');

// 2026-11-28：「就这」必须独立成句才算失望，否则「就这一次机会」会被读成失望。
eq(readEmotion('就这一次机会'), null, '「就这一次机会」不读成失望');
eq(readEmotion('就这？')?.key, 'disappointment', '独立「就这？」→失望');

console.log('── 优先级（具体 > 泛化）──');
eq(readEmotion('气死了，烦死了')?.key, 'anger', '怒优先于低落');
eq(readEmotion('我喜欢你，太开心了')?.key, 'joy', '开心优先于亲近（词表顺序）');

console.log('── prompt 注入行 + 置信度分级 ──');
const strongLine = buildEmotionReadLine('气死我了！'); // 感叹号=强信号
ok(strongLine.includes('对方此刻情绪'), '强信号→断言式前缀');
ok(strongLine.includes('生气'), '强信号注入行含情绪标签');
const weakLine = buildEmotionReadLine('我好像有点难过？'); // 疑问=弱信号
ok(weakLine.includes('仅供参考'), '弱信号→仅供参考，不让模型硬套');
ok(weakLine.includes('低落'), '弱信号仍给线索标签（统一类别名）');
eq(buildEmotionReadLine('今天开会'), '', '无情绪→空串，不占 token');
ok(readEmotion('气死我了！').uncertain === false, '强信号 uncertain=false');
ok(readEmotion('我好像有点难过？').uncertain === true, '弱信号 uncertain=true');

console.log('── 兼容层 ──');
ok(readEmotion('气死我了')?.toneTag, 'toneTag 兼容旧 detectTone.tag');
eq(readEmotion('气死我了')?.toneTag, readEmotion('气死我了')?.label, 'toneTag=label');

console.log(`\n✓ emotion-read-lib 全部通过：${passed} 项断言`);
