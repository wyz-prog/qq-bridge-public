// taste-scene-lib 纯函数回归测试（不依赖 sqlite / 文件系统 / 桥接）。
// 用法：node scripts/test-taste-scene.mjs
import {
  tasteFromPhoto,
  tasteFromDiary,
  aggregateTagTaste,
  planAlbumRecords,
  resolveFeeling,
  filterPhotoTags
} from '../src/taste/taste-scene-lib.js';

let failed = 0;
const assert = (name, cond, extra = '') => {
  if (!cond) failed += 1;
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
};

// ── tasteFromPhoto：like ──────────────────────────────────────────────────
const likeRec = tasteFromPhoto({
  tags: ['feeling:like', '咖啡'],
  description: '这家的拿铁奶香很足，上午喝一杯整个人都醒了',
  savedAt: '2026-12-14T04:01:08.534Z'
});
assert('like 产出 1 条', likeRec.length === 1, `got ${likeRec.length}`);
assert('like → sentiment +0.7', likeRec[0]?.sentiment === 0.7);
assert('category 固定 image', likeRec[0]?.category === 'image');
assert('source 固定 self（她亲手收的）', likeRec[0]?.source === 'self');
assert('thing 取合法 tag「咖啡」', likeRec[0]?.thing === '咖啡');
assert('why 用她写的 description', likeRec[0]?.why === '这家的拿铁奶香很足，上午喝一杯整个人都醒了');
assert('savedAt 透传给 CLI 记时间戳', likeRec[0]?.savedAt === '2026-12-14T04:01:08.534Z');

// ── tasteFromPhoto：dislike ──────────────────────────────────────────────
const hateRec = tasteFromPhoto({ tags: ['feeling:dislike', '香菜'], description: '味道冲得受不了' });
assert('dislike 产出 1 条', hateRec.length === 1);
assert('dislike → sentiment -0.7', hateRec[0]?.sentiment === -0.7);
assert('dislike thing 正确', hateRec[0]?.thing === '香菜');
assert('dislike why 取 description', hateRec[0]?.why === '味道冲得受不了');

// ── tasteFromPhoto：meh / 无标记 → 不记（噪声）─────────────────────────────
assert('meh 直接返回 []', tasteFromPhoto({ tags: ['feeling:meh', '咖啡'], description: '一般般' }).length === 0);
assert('无 feeling 参数也无标签 → []', tasteFromPhoto({ tags: [], description: '随手存的' }).length === 0);
assert('非法 feeling 词 → []', tasteFromPhoto({ feeling: 'ok', tags: ['咖啡'] }).length === 0);
assert('resolveFeeling 从标签串里认出 dislike', resolveFeeling({ tags: ['feeling:dislike'] }) === 'dislike');
assert('resolveFeeling 显式参数优先于标签', resolveFeeling({ feeling: 'like', tags: ['feeling:dislike'] }) === 'like');

// ── tag 过滤 ──────────────────────────────────────────────────────────────
assert('feeling: 前缀标签不进对象', !tasteFromPhoto({ tags: ['feeling:like'], description: 'x' }).length);
assert('泛词「照片」被过滤', !filterPhotoTags(['照片']).includes('照片'));
assert('泛词「截图/图片/手机/自拍/风景」被过滤',
  ['截图', '图片', '手机', '自拍', '风景'].every((w) => !filterPhotoTags([w]).includes(w)));
assert('单字标签被过滤（<2 字）', !filterPhotoTags(['猫']).includes('猫'));
assert('超 12 字标签被过滤', !filterPhotoTags(['这是一个十三个字的超长标签名']).includes('这是一个十三个字的超长标签名'));
const many = filterPhotoTags(['咖啡', '奶茶', '蛋糕']);
assert('合法标签最多取 2 个', many.length === 2 && many[0] === '咖啡' && many[1] === '奶茶');
assert('重复标签去重', filterPhotoTags(['咖啡', '咖啡']).length === 1);
assert('2~12 字合法标签保留', filterPhotoTags(['珍珠奶茶']).includes('珍珠奶茶'));
assert('tags 为 JSON 字符串也能解析',
  tasteFromPhoto({ tags: '["feeling:like","可可"]', description: 'd' })[0]?.thing === '可可');
assert('坏 JSON 字符串不抛错 → []', tasteFromPhoto({ tags: '{nope', feeling: 'like' }).length === 0);

// ── description 截断 ─────────────────────────────────────────────────────
const longDesc = '一二三四五六七八九十'.repeat(8); // 80 字
const longRec = tasteFromPhoto({ tags: ['feeling:like', '音乐'], description: longDesc });
assert('description 截断到前 40 字', longRec[0]?.why.length === 40, `len=${longRec[0]?.why.length}`);
assert('空 description → why 为空串', tasteFromPhoto({ tags: ['feeling:like', '音乐'] })[0]?.why === '');

// ── tasteFromDiary ───────────────────────────────────────────────────────
const diary = tasteFromDiary('我喜欢下雨天，听着雨声睡觉特别舒服。');
assert('日记「我喜欢X」抽出 1 条', diary.length === 1, `got ${diary.length}`);
assert('日记条目 sentiment 0.7', diary[0]?.sentiment === 0.7);
assert('日记条目 source=auto（自动抓取）', diary[0]?.source === 'auto');
assert('日记条目带 thing 与 why', diary[0]?.thing === '下雨天' && typeof diary[0]?.why === 'string');
const hateDiary = tasteFromDiary('我讨厌香菜，吃到就皱眉。');
assert('日记「我讨厌X」负向映射', hateDiary[0]?.sentiment === -0.7 && hateDiary[0]?.thing === '香菜');
const interest = tasteFromDiary('我最近在玩原神，下班就开一把。');
assert('日记兴趣类保留 category=interest', interest[0]?.category === 'interest');
assert('空文本 → []', tasteFromDiary('').length === 0);
assert('null → [] 不抛错', tasteFromDiary(null).length === 0);
assert('坏输入（数字）→ []', tasteFromDiary(123).length === 0);

// ── aggregateTagTaste：阈值 2/3 ──────────────────────────────────────────
const threeLikes = [
  { thing: '日落', sentiment: 0.7 },
  { thing: '日落', sentiment: 0.7 },
  { thing: '日落', sentiment: 0.7 }
];
const agg3 = aggregateTagTaste(threeLikes);
assert('默认阈值 3：3 次 like 升成稳态', agg3.length === 1);
assert('稳态 sentiment 取均值 0.7', agg3[0]?.sentiment === 0.7);
assert('稳态 why 写「3 张照片都对味」', agg3[0]?.why === '3 张照片都对味');
assert('稳态 category=image source=self', agg3[0]?.category === 'image' && agg3[0]?.source === 'self');
assert('默认阈值 3：2 次 like 不达标 → []',
  aggregateTagTaste(threeLikes.slice(0, 1)).length === 0);
const agg2 = aggregateTagTaste(threeLikes.slice(0, 2), { minLikes: 2 });
assert('minLikes=2 时 2 次达标', agg2.length === 1 && agg2[0]?.why === '2 张照片都对味');
assert('负向条目不参与聚合',
  aggregateTagTaste([{ thing: '香菜', sentiment: -0.7 }, { thing: '香菜', sentiment: -0.7 }]).length === 0);
assert('混合正负只统计正向',
  aggregateTagTaste([...threeLikes, { thing: '香菜', sentiment: -0.7 }]).length === 1);
assert('null 输入 → [] 不抛错', aggregateTagTaste(null).length === 0);
assert('空数组 → []', aggregateTagTaste([]).length === 0);

// ── planAlbumRecords：纯管道（替代造 sqlite）──────────────────────────────
const rows = [
  { id: 'a', savedAt: '2026-12-14T01:00:00.000Z', description: '拿铁奶香足', tags: ['feeling:like', '咖啡'] },
  { id: 'b', savedAt: '2026-12-14T02:00:00.000Z', description: '一般', tags: ['feeling:meh'] },
  { id: 'c', savedAt: '2026-12-14T03:00:00.000Z', description: '很对味', tags: ['feeling:like', '奶茶'] }
];
const p1 = planAlbumRecords(rows, null, {});
assert('首扫产出 2 条（跳过 meh 行）', p1.records.length === 2, `got ${p1.records.length}`);
assert('noFeelingCount 记 1 张无标记', p1.noFeelingCount === 1);
assert('nextCursor 推进到最后一行 c（含无标记行也越过）', p1.nextCursor?.id === 'c');
assert('条目带 photoId 供 key 留痕', p1.records.every((r) => r.photoId));

// 幂等：带上 nextCursor 重扫，不应重复入账
const p2 = planAlbumRecords(rows, p1.nextCursor, {});
assert('游标重跑 → 0 条（幂等）', p2.records.length === 0);

// --since 回溯
const oldRows = [{ id: 'x', savedAt: '2026-12-01T00:00:00.000Z', description: 'd', tags: ['feeling:like', '咖啡'] }];
assert('--since=2026-12-14 把旧行滤掉', planAlbumRecords(oldRows, null, { since: '2026-12-14' }).records.length === 0);
assert('--since 早于该行则保留', planAlbumRecords(oldRows, null, { since: '2026-12-01' }).records.length === 1);

// 坏行不抛错
assert('缺 id/savedAt 的坏行被跳过',
  planAlbumRecords([{ id: '', savedAt: '', tags: [] }, null, 'x'], null, {}).records.length === 0);
assert('rows=null → 空结果不抛错', planAlbumRecords(null, null, {}).records.length === 0);

if (failed > 0) {
  console.log(`\n❌ ${failed} 项失败`);
  process.exit(1);
}
console.log('\n🎉 taste-scene 全部通过');
