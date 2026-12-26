// 情景卡测试（2026-11-19）：命中才注入、上限 2 条、空消息不误触发。
import { pickSceneHints, DEFAULT_SCENE_CARDS } from '../src/scene-cards-lib.js';

let passed = 0;
const ok = (cond, name) => { if (!cond) { console.error('FAIL:', name); process.exit(1); } passed++; };

ok(DEFAULT_SCENE_CARDS.length >= 5, '卡片数量');
ok(pickSceneHints({ text: '对不起，是我不好' }).some((s) => s.includes('他道歉了')), '道歉命中');
ok(pickSceneHints({ text: '我感冒了' }).some((s) => s.includes('他生病了')), '生病命中');
ok(pickSceneHints({ text: '今晚又得加班' }).some((s) => s.includes('他在忙')), '加班命中');
ok(pickSceneHints({ text: '那个女生今天穿得挺好看' }).some((s) => s.includes('吃醋')), '吃醋命中');
ok(pickSceneHints({ text: '在吗', hour: 3 }).some((s) => s.includes('困了')), '深夜命中');
ok(pickSceneHints({ text: '今天吃了面' }).length === 0, '普通消息不注入');
ok(pickSceneHints({ text: '', hour: 14 }).length === 0, '空消息非深夜不注入');
ok(pickSceneHints({ text: '我感冒了还要加班', hour: 3 }).length === 2, '最多 2 条，防膨胀');
ok(pickSceneHints({ text: '我感冒了', limit: 1 }).length === 1, 'limit 生效');
ok(pickSceneHints({ text: '[图片]' }).some((s) => s.includes('qq_slang_query')), '图片占位符命中语境卡');
ok(pickSceneHints({ text: '你看这个表情包' }).some((s) => s.includes('qq_slang_query')), '表情包命中语境卡');
ok(pickSceneHints({ text: '图上写的是什么' }).some((s) => s.includes('qq_slang_query')), '图上命中语境卡');
ok(pickSceneHints({ text: '今天吃了面' }).length === 0, '语境卡不误触发普通消息');

console.log(`\n情景卡测试全部通过（${passed} 项）。`);
