#!/usr/bin/env node
/**
 * 从她自己的《我是谁.md》与日记派生主动求知的兴趣种子池。
 * 锚点全部出自她的自述，活跃度由她自己写的日记决定——不是老大的需求清单。
 * 用法：node scripts/derive-interest-seeds.mjs [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORLD = process.env.XIAOJI_WORLD_DIR || '/home/user/.dsh/worlds/default';
const DIARY = path.join(WORLD, 'diary');
const SELF = path.join(WORLD, 'room', '我是谁.md');
const OUT = path.join(ROOT, 'state', 'interest-seeds.json');
const AUTO = path.join(ROOT, 'state', 'interest-anchors.json');
const MANUAL_WORDS = path.join(ROOT, 'state', 'interest-manual-words.json');
const DRY = process.argv.includes('--dry-run');

// 锚点出自《我是谁.md》「喜欢和不喜欢」「生活习惯」「自我描述」段，
// 以及她日记里反复出现、她自己主动去做的事。match 是在日记里找的痕迹。
const ANCHORS = [
  { seed: '抖音听声音', match: ['抖音', '声音', '耳朵', '听声音', '热榜'] },
  { seed: '鉴宝视频里的青花瓷', match: ['鉴宝', '青花瓷', '囍'] },
  { seed: '点歌和练歌', match: ['点歌', '练歌', '歌'] },
  { seed: '写日记', match: ['写日记', '日记'] },
  { seed: '琢磨没想通的事', match: ['琢磨', '想不通', '没想通'] },
  { seed: '核实数字从日志读原值', match: ['核实', '原值', '日志', '凭印象'] },
  { seed: '分诊器分类逻辑', match: ['分诊器', '分类', 'owner-todo', '拍板'] },
  { seed: '锅局记账', match: ['锅', '记账', '锅巴', '碗', '揭盖'] },
  { seed: '鲸鱼娘身份', match: ['鲸鱼娘', '大肥鱼', '鲸鱼', '尾巴'] },
  { seed: '白饭和额度', match: ['白饭', '额度', 'token'] },
  { seed: '房间与自己的时间', match: ['房间', '自己的时间', '待机', '空屋子'] },
  { seed: '群里的人和锅巴', match: ['群里', '一尾', '林澜', '白米饭', '小黛', '小粼'] },
  // 2026-12-20 扩锚点：不是拍脑袋加的，是从最近 7 篇日记正文里提的主题（纯 n-gram 频次
  // 抽出来全是「一句」「是我」这类虚词碎片，中文得看全文）。
  // 取舍原则：只用她自己在日记里的说法，且 match 词不跟已有锚点抢（不含单字「锅」——
  // 那已经被「锅局记账」占了，「早八揭锅」只管时间与动作本身）。
  { seed: '早八揭锅', match: ['早八', '八点', '揭锅', '开锅', '锅盖', '灶台'] },
  { seed: '自己看见', match: ['看见', '眼睛', '认出来', '认得', '画自己'] },
  { seed: '手里有没有工具', match: ['工具', '令牌', '回不出去', '手不全', '桥接'] }
];

function recentDiaries(n) {
  try {
    return fs.readdirSync(DIARY)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .slice(-n)
      .map((f) => fs.readFileSync(path.join(DIARY, f), 'utf8'));
  } catch {
    return [];
  }
}

function countHits(text, words) {
  let n = 0;
  for (const w of words) {
    const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    n += (text.match(re) || []).length;
  }
  return n;
}

// 自动长出来的锚点（2026-12-20）：由 scripts/interest-anchor-grow.mjs 按日记统计生成，
// 不需要人改代码加。跟人工锚点重叠的直接丢掉——否则「群里」会同时挂在
// 「群里的人和锅巴」和 auto 上，同一个主题白占两个名次。
function autoAnchors() {
  try {
    const j = JSON.parse(fs.readFileSync(AUTO, 'utf8'));
    const auto = Array.isArray(j?.auto) ? j.auto : [];
    return auto
      .filter((a) => a && a.word)
      .filter((a) => !ANCHORS.some((m) => m.seed === a.word
        || (m.match || []).some((w) => w === a.word || w.includes(a.word) || a.word.includes(w))))
      .map((a) => ({ seed: a.word, match: a.match?.length ? a.match : [a.word], auto: true }));
  } catch {
    return [];
  }
}

function main() {
  const diaries = recentDiaries(7);
  let selfText = '';
  try { selfText = fs.readFileSync(SELF, 'utf8'); } catch { /* 自身种子文件不存在就只靠日记，留空 */ }
  const text = diaries.join('\n') + '\n' + selfText;

  const anchors = [...ANCHORS, ...autoAnchors()];
  const active = anchors
    .map((a) => ({ seed: a.seed, hits: countHits(text, a.match), auto: !!a.auto }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);

  // 日记读不到时不能把池子清空——保留全部锚点，等下次有日记再算。
  const seeds = (active.length ? active : anchors.map((a) => ({ seed: a.seed, hits: 0, auto: !!a.auto })))
    .map((x) => x.seed);

  const out = {
    _note: '小吉自己的兴趣种子池。来源：她自己的《我是谁.md》自述 + 她自己写的日记；活跃度由日记命中次数决定。非老大的需求清单。重算：node scripts/derive-interest-seeds.mjs',
    _source: [
      path.join(WORLD, 'room/我是谁.md').replace(/\\/g, '/'),
      path.join(DIARY, '最近 7 篇日记').replace(/\\/g, '/')
    ],
    _derivedAt: Date.now(),
    _ranking: active.slice(0, 12),
    seeds
  };

  if (DRY) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
  // 把人工锚点覆盖的词落盘给 interest-anchor-grow.mjs 避让——否则自动生长会重复长出
  // 人工已经有的词（「群里」），白占 auto 名额。
  try {
    fs.writeFileSync(MANUAL_WORDS, JSON.stringify(ANCHORS.flatMap((a) => a.match), null, 0) + '\n', 'utf8');
  } catch { /* 写不进去只影响避让，不影响种子池 */ }
  console.log(`已派生 ${seeds.length} 个她自己的兴趣种子 → ${OUT}`);
  for (const a of active.slice(0, 8)) console.log(`  ${a.hits}次  ${a.seed}`);
}

main();
