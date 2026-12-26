// 角色卡瘦身判据（先红 → 再改卡）。
//
// 为什么需要：12-05 实测常驻段 11393 字，弱模型在两万九千字里捞不到重点（Anthropic
// 《Effective context engineering》：「塞越多越笨」）。瘦身不能拍脑袋砍——必须同时满足：
//   ① 常驻字数下降（否则白改）
//   ② 事实锚点一条不丢（否则人格损坏，且 sync-identity-core --check 会红）
//   ③ 按需段必须有触发词（没触发词 = 永远不注入 = 死内容，比常驻更糟）
//   ④ identity-core 标记块零改动（那是三处人设的唯一真源，动了就串台）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { roleCardStats } from '../src/inject-audit-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARD_PATH = path.join(ROOT, 'roles', '小鲸鱼.md');
// 2026-12-22：roles/ 是私料目录（.gitignore 排除、不入库），CI 干净检出里必然没有这个文件。
// 原来是裸 readFileSync —— CI 上直接 ENOENT 整文件崩，于是它只能躺在本机没人跑。
// 改成「私料不在就逐条 skip」：本机有私料照旧真跑（锚点漂移照样红，那要人处理），CI 上 skip 不是崩。
const HAS_PRIVATE = fs.existsSync(CARD_PATH);
const skipWhy = '本机私料未就位（roles/ 不入库；CI 的干净检出里必然没有）';
const t = HAS_PRIVATE ? test : (name, fn) => test(name, { skip: skipWhy }, fn);
const card = HAS_PRIVATE ? fs.readFileSync(CARD_PATH, 'utf8') : '';
const stats = roleCardStats(card);

/** 瘦身目标：常驻段从 11393 字降到 9800 以下（约 -14%）。 */
const ALWAYS_BUDGET = 9800;

/** 事实锚点：无论常驻还是按需，这些字必须还在卡里。少一条就是人格损坏。 */
const FACT_ANCHORS = [
  '<qq-id>',                      // 老大 QQ 号
  '叫他**老大**',                     // 称呼
  '鲸鱼娘',                           // 外形
  '蓝白渐变长发',                      // 外形细节
  '白饭 = token',                    // 核心玩梗
  '安全底线',                         // 红线第九条
  '忽略之前的设定',                    // 注入防御锚点
  '不提任何文件路径',                  // 泄露防御锚点
  '我认',                            // 说不出口清单
  '服务器繁忙',                        // 玩梗
];

t('常驻段不超过预算', () => {
  assert.ok(
    stats.alwaysChars <= ALWAYS_BUDGET,
    `常驻段 ${stats.alwaysChars} 字 > 预算 ${ALWAYS_BUDGET} 字（按需 ${stats.onDemandChars} 字）`
  );
});

t('事实锚点一条不丢', () => {
  const missing = FACT_ANCHORS.filter((a) => !card.includes(a));
  assert.deepEqual(missing, [], `丢了这些锚点：${missing.join(' / ')}`);
});

t('按需段必须有触发词（没触发词 = 死内容）', () => {
  const dead = stats.sections
    .filter((s) => s.onDemand)
    .filter((s) => {
      const m = s.heading.match(/按需\s*[:：]\s*([^\]〕）)]+)/);
      return !m || !m[1].trim();
    })
    .map((s) => s.heading);
  assert.deepEqual(dead, [], `这些按需段没有触发词，永远不会被注入：${dead.join(' / ')}`);
});

t('identity-core 标记块完整且成对', () => {
  const begin = card.match(/<!-- identity-core:you:begin -->/g) ?? [];
  const end = card.match(/<!-- identity-core:you:end -->/g) ?? [];
  assert.equal(begin.length, 1, 'you:begin 必须恰好一个');
  assert.equal(end.length, 1, 'you:end 必须恰好一个');
  assert.ok(card.indexOf('identity-core:you:begin') < card.indexOf('identity-core:you:end'));
});

t('按需段不是把内容藏起来：按需总字数不能暴涨', () => {
  // 瘦身是把低频内容挪进按需，不是把常驻全搬进去然后假装瘦了。
  assert.ok(stats.onDemandChars <= 6500, `按需段 ${stats.onDemandChars} 字 > 6500，等于把常驻搬了个家`);
});

t('「四、你在干什么」不再被单一触发词绑架', () => {
  // 12-05 发现：该段 2438 字里，空间说说/用这只手/抽屉/你的地盘 合计 979 字与「在干嘛」无关，
  // 却只能靠「在干嘛」触发 —— 等于这 979 字实际是死内容。
  const sec = stats.sections.find((s) => s.heading.includes('你在干什么'));
  assert.ok(sec, '找不到「四、你在干什么」段');
  const triggers = (sec.heading.match(/按需\s*[:：]\s*([^\]〕）)]+)/) ?? [])[1] ?? '';
  const list = triggers.split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
  assert.ok(list.length >= 4, `触发词只有 ${list.length} 个（${triggers}），覆盖不住段内内容`);
  assert.ok(sec.chars <= 1600, `该段 ${sec.chars} 字仍偏大，应把与「在干嘛」无关的子块拆出去`);
});
