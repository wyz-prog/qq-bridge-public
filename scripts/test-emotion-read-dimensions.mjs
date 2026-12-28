// emotion-read-lib 维度升级测试（2026-11-19）：多标签 + PAD 三维 + 细分 + 半衰期
import assert from 'node:assert/strict';
import { readEmotion, readEmotions, buildEmotionReadLine } from '../src/emotion/emotion-read-lib.js';

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log(`  ✓ ${label}`);
}
function eq(a, b, label) {
  assert.deepStrictEqual(a, b);
  passed++;
  console.log(`  ✓ ${label}`);
}

console.log('── 多标签（一句话多种情绪）──');
const multi = readEmotions('哈哈我好担心你');
ok(multi.length >= 2, '「哈哈我好担心你」命中 ≥2 种情绪');
ok(multi.some((r) => r.key === 'joy'), '含 joy');
ok(multi.some((r) => r.key === 'fear'), '含 fear（担忧）');
eq(readEmotion('哈哈我好担心你').key, 'joy', '主情绪仍按优先级取 joy（兼容）');
ok(readEmotion('哈哈我好担心你').secondaryLabels.includes('担忧'), '次情绪列在 secondaryLabels');
ok(buildEmotionReadLine('哈哈我好担心你').includes('同时还有'), '注入行带次情绪简述');

console.log('── 细分新类（17 类）──');
eq(readEmotion('我太让人失望了')?.key, 'disappointment', '失望→disappointment');
eq(readEmotion('就我一个人，好孤独')?.key, 'lonely', '孤独→lonely');
eq(readEmotion('谢谢你了')?.key, 'gratitude', '道谢→gratitude');
eq(readEmotion('我厉害吧')?.key, 'pride', '显摆→pride');
eq(readEmotion('我好害羞')?.key, 'shyness', '害羞→shyness');
eq(readEmotion('好期待明天')?.key, 'anticipation', '期待→anticipation');
eq(readEmotion('这怎么回事')?.key, 'curiosity', '好奇→curiosity');
eq(readEmotion('挺好的，踏实')?.key, 'content', '满足→content');
eq(readEmotion('烦死了我')?.key, 'anger', '烦死→anger(怒优先于烦躁)');
eq(readEmotion('真烦人')?.key, 'irritated', '烦人→irritated');
eq(readEmotion('累死了困')?.key, 'fatigue', '疲惫→fatigue');

console.log('── PAD 三维 ──');
const anger = readEmotion('气死我了！');
const fear = readEmotion('我好害怕');
const sad = readEmotion('我好难过');
ok(anger.dominance > 0, '愤怒=高支配（向外攻击）');
ok(fear.dominance < 0, '担忧=低支配（无力被动）');
ok(sad.dominance < 0, '低落=低支配');
ok(anger.arousal > sad.arousal, '愤怒唤醒高于低落');
ok(fear.valence < 0 && anger.valence < 0, '愤怒/担忧效价都为负');
ok(readEmotion('我厉害吧').dominance > readEmotion('人家害羞嘛').dominance, '得意的支配 > 害羞');
ok('pad' in readEmotion('气死我了'), '返回含 pad 三维对象');
eq(readEmotion('气死我了').pad.dominance, anger.dominance, 'pad.D 与顶层 dominance 一致');

console.log('── 半衰期提示（供余温账用）──');
ok(anger.halfLifeMs > readEmotion('太好了').halfLifeMs, '愤怒半衰期 > 开心（负面余温长）');
ok(readEmotion('就我一个人').halfLifeMs > readEmotion('太好了').halfLifeMs, '孤独半衰期 > 开心');
ok(readEmotion('太好了').emotions[0].halfLifeMs > 0, '每个读数带 halfLifeMs');

console.log('── 零命中 / 兼容 ──');
eq(readEmotions('今天天气不错'), [], '平静→多标签空数组');
eq(readEmotion('今天天气不错'), null, '平静→主读数 null');
ok(readEmotion('气死我了').toneTag, 'toneTag 兼容层仍在');

console.log(`\n✓ emotion-read 维度升级全部通过：${passed} 项断言`);
