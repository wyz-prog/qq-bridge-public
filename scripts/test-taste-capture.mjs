// W1 好恶自动抓取单测：extractTasteMentions 召回 + 精确率 + 边界 + 截断
// 运行：node scripts/test-taste-capture.mjs
// 铁律：纯函数、不碰 state/；任一断言失败进程退出码非 0。
import assert from 'node:assert/strict';
import { extractTasteMentions } from '../src/taste/taste-lib.js';

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`✗ ${name}\n  ${err.message}`);
  }
}

const run = (text, cfg = {}) => extractTasteMentions(text, cfg);
const has = (text, want, cfg = {}) => run(text, cfg).some((x) => x.thing.includes(want));
const first = (text, want, cfg = {}) => run(text, cfg).find((x) => x.thing.includes(want));

// ── ① 前置「我喜欢/讨厌/兴趣」回归保护（旧正则不许改坏）──
check('①1 我最喜欢吃重庆火锅 → 重庆火锅，正向强', () => {
  const r = run('我最喜欢吃重庆火锅');
  assert.ok(has('我最喜欢吃重庆火锅', '重庆火锅'));
  assert.ok(first('我最喜欢吃重庆火锅', '重庆火锅').sentiment > 0.7);
});
check('①2 我讨厌香菜 → 香菜，负向', () => {
  const r = run('我讨厌香菜');
  assert.ok(has('我讨厌香菜', '香菜'));
  assert.ok(first('我讨厌香菜', '香菜').sentiment < 0);
});
check('①3 我不喜欢韭菜 → 韭菜，弱否定（不得被"喜欢"翻转）', () => {
  const r = run('我不喜欢韭菜');
  assert.ok(has('我不喜欢韭菜', '韭菜'));
  assert.ok(first('我不喜欢韭菜', '韭菜').sentiment < 0);
});
check('①4 我最近在玩星露谷物语 → interest 类', () => {
  const r = run('我最近在玩星露谷物语');
  const x = first('我最近在玩星露谷物语', '星露谷物语');
  assert.equal(x.category, 'interest');
});
check('①5 我最近在学水彩 → 水彩', () => assert.ok(has('我最近在学水彩', '水彩')));
check('①6 我一直在追咒术回战 → 咒术回战，interest', () => {
  const x = first('我一直在追咒术回战', '咒术回战');
  assert.equal(x.category, 'interest');
});
check('①7 我最近迷上围棋 → 围棋（最近槽补洞）', () => assert.ok(has('我最近迷上围棋', '围棋')));
check('①8 我最近迷上了排球少年 → 排球少年（迷上后带"了"也抓）', () => {
  assert.ok(has('我最近迷上了排球少年', '排球少年'));
});

// ── ② 后置评价正例（本次补的主类）──
check('②1 这家火锅太上头了 → 火锅（剥指示词，正向）', () => {
  const x = first('这家火锅太上头了', '火锅');
  assert.ok(x.sentiment > 0);
});
check('②2 下雨天最舒服 → 下雨天，最强正向', () => {
  const x = first('下雨天最舒服', '下雨天');
  assert.ok(x.sentiment >= 0.9);
});
check('②3 香菜真受不了 → 香菜，负向（"受不了"的了不被剥）', () => {
  const x = first('香菜真受不了', '香菜');
  assert.ok(x.sentiment < 0);
});
check('②4 这家烧烤真好吃 → 烧烤，正向', () => assert.ok(has('这家烧烤真好吃', '烧烤')));
check('②5 那家面馆超难吃 → 面馆，负向', () => {
  const x = first('那家面馆超难吃', '面馆');
  assert.ok(x.sentiment < 0);
});
check('②6 这部纪录片特别好看 → 纪录片，正向', () => assert.ok(has('这部纪录片特别好看', '纪录片')));
check('②7 那首民谣超好听 → 民谣，正向', () => assert.ok(has('那首民谣超好听', '民谣')));
check('②8 这个游戏好玩 → 游戏，正向', () => assert.ok(has('这个游戏好玩', '游戏')));
check('②9 苦瓜有点烦 → 苦瓜，弱负向', () => {
  const x = first('苦瓜有点烦', '苦瓜');
  assert.ok(x.sentiment < 0 && x.sentiment > -0.7);
});
check('②10 奶茶我可以一天两杯 → 奶茶，频率热情', () => assert.ok(has('奶茶我可以一天两杯', '奶茶')));

// ── ③ 弱否定正例 ──
check('③1 我对榴莲没感觉 → 榴莲，-0.3 弱负', () => {
  const x = first('我对榴莲没感觉', '榴莲');
  assert.ok(x.sentiment < 0 && x.sentiment > -0.5);
});
check('③2 奶茶我无感 → 奶茶，弱负', () => assert.ok(has('奶茶我无感', '奶茶')));
check('③3 我不太吃内脏 → 内脏，弱负', () => assert.ok(has('我不太吃内脏', '内脏')));
check('③4 鱼腥草不是我的菜 → 鱼腥草，弱负', () => assert.ok(has('鱼腥草不是我的菜', '鱼腥草')));

// ── ④ 反例：精确率优先，一律空手 ──
check('④1 代词你开头：你最近在忙什么呀 → 空手', () => assert.deepEqual(run('你最近在忙什么呀'), []));
check('④2 第三人称：他说他很喜欢那家店 → 空手', () => assert.deepEqual(run('他说他很喜欢那家店'), []));
check('④3 纯语气：哈哈哈今天天气真不错 → 空手', () => assert.deepEqual(run('哈哈哈今天天气真不错'), []));
check('④4 链接应剥掉：看看这个链接 https://example.com/foo 没啥意思 → 空手', () => {
  assert.deepEqual(run('看看这个链接 https://example.com/foo 没啥意思'), []);
});
check('④5 @人应剥掉：@张三 你好呀有空约饭 → 空手', () => {
  assert.deepEqual(run('@张三 你好呀有空约饭'), []);
});
check('④6 否定反转：我不讨厌香菜 → 空手（不讨厌≠讨厌，不抓）', () => {
  assert.deepEqual(run('我不讨厌香菜'), []);
});
check('④7 喜欢后无对象：我喜欢 → 空手', () => assert.deepEqual(run('我喜欢'), []));
check('④8 纯指代词：那个 → 空手', () => assert.deepEqual(run('那个'), []));
check('④9 STOP 词：我喜欢这件事 → 空手（事情不收）', () => assert.deepEqual(run('我喜欢这件事'), []));
check('④10 疑问代词：这是什么东西 → 空手', () => assert.deepEqual(run('这是什么东西'), []));
check('④11 非评价词：我今天吃了一碗面，味道一般 → 空手', () => {
  assert.deepEqual(run('我今天吃了一碗面，味道一般'), []);
});
check('④12 第三人称+代词宾语：她很讨厌你 → 空手', () => assert.deepEqual(run('她很讨厌你'), []));
check('④13 代词宾语：我对你没感觉 → 空手', () => assert.deepEqual(run('我对你没感觉'), []));
check('④14 超60字长句直接跳过 → 空手', () => {
  const long = '我昨天帮你搬了三个箱子，又把文件整理好了，顺路去超市买了牛奶和鸡蛋，回家还喂了猫，忙到现在才坐下歇一口气，还把阳台的花浇了一遍';
  assert.ok(long.length > 60);
  assert.deepEqual(run(long), []);
});

// ── ⑤ 边界：长度 / 否定 / 配置 ──
check('⑤1 2 字对象：我喜欢火锅 → 火锅（下限 2 字收）', () => {
  const x = first('我喜欢火锅', '火锅');
  assert.equal(x.thing, '火锅');
});
check('⑤2 12 字对象：我最近在追日式深夜食堂治愈系短剧集 → 整串收（上限 12 字）', () => {
  const r = run('我最近在追日式深夜食堂治愈系短剧集');
  const x = r.find((y) => y.thing.length === 12);
  assert.ok(x, '应收到恰好 12 字的对象');
});
check('⑤3 超 12 字短语：不得出现 >12 字的对象', () => {
  const r = run('我最近在追日式深夜食堂治愈系短剧集番外篇和特别篇');
  assert.ok(r.every((y) => y.thing.length <= 12), `最长对象 ${Math.max(...r.map((y) => y.thing.length))} 字`);
});
check('⑤4 空输入 / 空串 → 空手', () => {
  assert.deepEqual(run(''), []);
  assert.deepEqual(run(null), []);
});
check('⑤5 enabled=false 总闸 → 空手', () => {
  assert.deepEqual(run('我最喜欢重庆火锅', { enabled: false }), []);
});
check('⑤6 同对象双表态（跨句）：只保留一条且强度更大', () => {
  const r = run('我有点喜欢火锅。火锅超好吃。');
  const hits = r.filter((x) => x.thing.includes('火锅'));
  assert.equal(hits.length, 1, '同一对象只留一条');
  assert.ok(hits[0].sentiment >= 0.9, '保留更强的一条');
});

// ── ⑥ maxPerText 截断：一句多条时最多 3 条 ──
check('⑥1 一句四个表态 → 截断到 3 条', () => {
  const r = run('我喜欢火锅，我讨厌香菜，我最近在玩网球，我迷上围棋');
  assert.ok(r.length >= 3, '至少收到 3 条');
  assert.ok(r.length <= 3, '不得超过 maxPerText=3');
});
check('⑥2 自定义 maxPerText=1 → 只留 1 条', () => {
  const r = run('我喜欢火锅，我讨厌香菜，我最近在玩网球', { maxPerText: 1 });
  assert.equal(r.length, 1);
});

// ── ⑦ 盘上指纹失效（2026-12-14）：外部进程写了账本，她这边要读得到 ──
// 根因：load() 早先读一次就永不再看盘，外部写入会被她下一次 save() 整份覆盖回去。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTasteStore } from '../src/taste/taste-lib.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-fp-'));
const file = path.join(dir, 'taste.json');
const book = (things) => JSON.stringify({ version: 1, things, meme: {}, updatedAt: Date.now() });

check('⑦1 外部新建账本 → 只读读得到', () => {
  fs.writeFileSync(file, book({ 火锅: { sentiment: 0.8, why: '辣', hits: 1, lastTouch: Date.now() } }), 'utf8');
  const store = createTasteStore(file, {});
  assert.ok(store.get('火锅'), '外部写的条目应当可读');
  assert.equal(store.get('火锅').sentiment, 0.8);
  store.snapshot(); // 先把它缓存起来
});

check('⑦2 外部追加条目 → 同一实例能读到（核心：不被旧缓存盖住）', () => {
  const store = createTasteStore(file, {});
  store.get('火锅');                                   // 触发首次加载
  const t = Date.now() + 1000;
  fs.utimesSync(file, new Date(t), new Date(t));       // 模拟 mtime 变化
  fs.writeFileSync(file, book({
    火锅: { sentiment: 0.8, why: '辣', hits: 1, lastTouch: Date.now() },
    香菜: { sentiment: -0.7, why: '冲', hits: 2, lastTouch: Date.now() }
  }), 'utf8');
  assert.ok(store.get('香菜'), '外部新加的条目必须读得到');
});

check('⑦3 自己 record 落盘后条目还在（指纹同步，不被当成外部变更白解析）', () => {
  const store = createTasteStore(file, {});
  store.record({ thing: '雨天', sentiment: 0.7, why: '安静' });
  assert.ok(store.get('雨天'), '自己写的要能读到');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(disk.things['雨天'], '盘上也必须有');
});

check('⑦4 外部追加后自己 record → 外部条目不被覆盖（丢数据的本 bug）', () => {
  const store = createTasteStore(file, {});
  store.get('火锅');
  const t = Date.now() + 2000;
  fs.utimesSync(file, new Date(t), new Date(t));
  const disk0 = JSON.parse(fs.readFileSync(file, 'utf8'));
  disk0.things['奶茶'] = { sentiment: 0.6, why: '一天两杯', hits: 1, lastTouch: Date.now() };
  fs.writeFileSync(file, JSON.stringify(disk0), 'utf8');
  store.record({ thing: '饺子', sentiment: 0.5, why: '馅大' });
  const disk1 = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(disk1.things['奶茶'], '外部条目必须还在');
  assert.ok(disk1.things['饺子'], '自己的新条目也在');
});

check('⑦5 外部写坏 JSON → 降级只读，且不覆盖坏文件', () => {
  fs.writeFileSync(file, '{ this is not json', 'utf8');
  const store = createTasteStore(file, {});
  store.list();                                        // 先触发一次加载，degraded 才有值
  assert.equal(store.degraded, true, '坏文件必须降级');
  store.record({ thing: '坏测试', sentiment: 0.5 });
  assert.equal(fs.readFileSync(file, 'utf8'), '{ this is not json', '降级时不许覆盖原文件');
});

check('⑦6 坏文件被修好后自动恢复写入', () => {
  const store = createTasteStore(file, {});
  store.list();
  assert.equal(store.degraded, true);
  fs.writeFileSync(file, book({ 火锅: { sentiment: 0.8, hits: 1, lastTouch: Date.now() } }), 'utf8');
  assert.ok(store.get('火锅'), '修好后能读到');
  assert.equal(store.degraded, false, '解析成功即恢复写入');
});

check('⑦7 账本被删 → 不抛错，内存里的口味先留着（下次写入重建文件）', () => {
  const store = createTasteStore(file, {});
  store.get('火锅');
  fs.rmSync(file, { force: true });
  // 取舍：删文件当"外部清空"太危险（一次误删就把攒了几个月的口味抹了），
  // 所以这里保留内存账本，等下一次 record 落盘时自然重建文件。
  assert.doesNotThrow(() => store.list(), '删文件不许抛错');
  assert.ok(store.get('火锅'), '内存账本仍然可读');
  store.record({ thing: '重建', sentiment: 0.4 });
  assert.ok(fs.existsSync(file), '下次写入把文件重建出来');
});

check('⑦8 指纹不变的重复读 → 数据一致', () => {
  fs.writeFileSync(file, book({ 火锅: { sentiment: 0.8, hits: 1, lastTouch: Date.now() } }), 'utf8');
  const store = createTasteStore(file, {});
  const a = JSON.stringify(store.snapshot());
  const b = JSON.stringify(store.snapshot());
  assert.equal(a, b);
});

fs.rmSync(dir, { recursive: true, force: true });

console.log('─'.repeat(60));
console.log(`通过 ${passed}，失败 ${failed}`);
if (failed > 0) process.exit(1);
