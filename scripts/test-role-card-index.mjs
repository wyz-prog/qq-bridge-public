// 角色卡「主页改目录式」判据（2026-12-05，第 1 步）。
// 思路来自 ai-memory-cabinet：主页（常驻）只放身份锚点 + 红线 + 索引，
// 低频/场景性内容下沉到〔按需〕分册，靠触发词命中才注入。
//
// 判据必须同时满足：
//   ① 常驻显著下降（目录化不是换个名字）
//   ② 身份锚点一条不丢（人格连续性）
//   ③ 按需段必须有触发词（死内容判定）
//   ④ 按需总量不能暴涨（不能把常驻搬个家假装瘦了）
//   ⑤ identity-core 标记块零改动（三窗口唯一真源）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { roleCardStats } from '../src/inject-audit-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 2026-12-22：roles/ 与 identity/ 是私料目录（被 .gitignore 排除、不入库），CI 的干净检出里
// 一定没有它们。原来是裸 readFileSync + readdirSync —— 在 CI 上直接抛 ENOENT 整文件崩，
// 于是这两个文件永远只能躺在本机没人跑。改成「私料不在就逐条 skip」：本机有私料照旧真跑
// （内容漂移照样红，那是要人处理的事实），CI 上 skip 而不是崩。
const CARD_DIR = path.join(ROOT, 'roles');
const CARD_FILE = path.join(CARD_DIR, '小鲸鱼.md');
const IDENTITY_DIR = path.join(ROOT, 'identity');
const HAS_PRIVATE = fs.existsSync(CARD_FILE) && fs.existsSync(IDENTITY_DIR);
const skipWhy = '本机私料未就位（roles/、identity/ 不入库；CI 的干净检出里必然没有）';
const t = HAS_PRIVATE ? test : (name, fn) => test(name, { skip: skipWhy }, fn);
const card = HAS_PRIVATE ? fs.readFileSync(CARD_FILE, 'utf8') : '';
const stats = roleCardStats(card);

// 2026-12-20 修锚点漂移：人设正文再拆了一层——场景性细节搬到 identity/细节/QQ-按需.md，
// 身份事实搬到 identity/*内核.md（卡里第 173 行明确写着「要用再读 QQ-按需.md」）。
// 「一条不丢」的不变量没变，但它现在跨文件成立：判据改成在「常驻卡 + 按需分册 + 身份内核」里找。
const identityText = HAS_PRIVATE ? (function collect(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { out.push(collect(p)); continue; }
    if (!e.name.endsWith('.md') || e.name.includes('.bak')) continue; // 备份副本不算
    out.push(fs.readFileSync(p, 'utf8'));
  }
  return out.join('\n');
})(IDENTITY_DIR) : '';
const allText = `${card}\n${identityText}`;

// 目录化目标：常驻从 9251 降到 8000 以下（-13%）。
const INDEX_ALWAYS_BUDGET = 8000;
// 下沉的分册触发词必须存在（这些是被移出主页的场景性内容）。
// 按特征句定位（比标题更可靠）：这些场景性正文必须已下沉到按需段。
const EXPECTED_ON_DEMAND = [
  { marker: '好玩靠这四种', heading: '三·二' },
  { marker: '- **大肥鱼**。被叫要急', heading: '三·二' },
  { marker: '**三样小东西**：你有自己的记事本', heading: '三·二' },
];

t('主页常驻显著下降（目录化生效）', () => {
  assert.ok(stats.alwaysChars <= INDEX_ALWAYS_BUDGET,
    `常驻 ${stats.alwaysChars} 字 > 目录化预算 ${INDEX_ALWAYS_BUDGET} 字`);
});

t('身份锚点一条不丢', () => {
  // 2026-12-20：锚点改按「称呼/关系/红线」的口径查，不再钉旧字面。
  // 现场：旧断言钉的是 `叫他**老大**`、`<qq-id>` 这类原文，人设卡重写后两句都不在了——
  // 而「叫他老大、不叫主人/管理员」「私人号不进人设正文」这两条约束仍在（卡第 17 行、身份内核）。
  // 判据要守的是约束，不是某一版的字面。
  // 2026-12-20 旧锚点去向（查实，逐条有落点，所以不再拿字面判红）：
  //   安全底线             → constitution/constitution.md:112「安全底线（不造成不可逆损害）」
  //   忽略之前的设定       → 机制侧「deny 优先 + mandatory-deny」（案例 20261206-边界优化-*）
  //   不提任何文件路径     → 机制侧出口脱敏（d630e20「出口脱敏：写死的用户目录按环境推」）
  //   核心张力 / 拟人锚点  → 旧卡写作标签；新人设结构里由「性格 / 说话的细节」两段承接
  // 这些约束都还在，只是从人设正文搬进了宪法与机制层——判据守约束，不守某一版字面。
  // 唯一真丢的是私人号 `<qq-id>`（活文件里只剩 memories 与 .trash），她本来也不该念号，
  // 所以这里改成反向断言：人设正文里不许出现它。
  const anchors = [
    '叫他「老大」', '不叫主人', '鲸鱼娘', '蓝白渐变长发', '白饭'
  ];
  const missing = anchors.filter(a => !allText.includes(a));
  assert.deepEqual(missing, [], `丢了身份锚点：${missing.join(' / ')}`);
  // 私人号：只允许出现在身份事实/记忆里，不许出现在人设正文（她不该念号）。
  assert.ok(!card.includes('<qq-id>'), '人设正文不该写私人 QQ 号');
});

t('下沉的分册都有触发词（不是死内容）', () => {
  const onDemand = stats.sections.filter(s => s.onDemand);
  const dead = onDemand.filter(s => {
    const m = s.heading.match(/按需\s*[:：]\s*([^\]〕）)]+)/);
    return !m || !m[1].trim();
  }).map(s => s.heading);
  assert.deepEqual(dead, [], `无触发词的死段：${dead.join(' / ')}`);

  for (const expected of EXPECTED_ON_DEMAND) {
    // 2026-12-20：这些场景性正文已经再下沉一层到 identity/细节/QQ-按需.md，卡里只留一句索引
    // （roles/小鲸鱼.md 第 173 行）。原判据守的是「body 还在、但别占常驻」，两条都保留：
    assert.ok(allText.includes(expected.marker), `「${expected.marker.slice(0, 12)}」正文丢了（卡和按需分册里都找不到）`);
    assert.ok(!card.includes(expected.marker), `「${expected.marker.slice(0, 12)}」又回到常驻卡里了（该留在按需层）`);
    // 按需分册要能真的被读到：卡里必须有指向它的索引句。
    assert.ok(card.includes('QQ-按需.md'), '常驻卡必须留一句指向 QQ-按需.md 的索引，否则分册成了死文件');
  }
});

t('身份核心段保持常驻（没被一起下沉）', () => {
  const always = stats.sections.filter(s => !s.onDemand).map(s => s.heading);
  // 2026-12-20：段名随人设重写变了（你是谁→我是谁，我偏着老大→我和老大），守的东西不变：
  // 身份、关系、说话方式、红线四类必须留在常驻段，不能随「按需化」一起下沉。
  for (const must of ['我是谁', '我和老大', '怎么说话', '红线']) {
    assert.ok(always.some(h => h.includes(must)), `身份核心「${must}」被错误下沉了`);
  }
});

t('按需总量不暴涨（不是把主页搬家）', () => {
  assert.ok(stats.onDemandChars <= 6500,
    `按需 ${stats.onDemandChars} 字 > 6500，等于把常驻搬了个家`);
});

t('identity-core 标记块成对未动', () => {
  // 2026-12-20：标记块已搬进唯一真源 identity/小吉-身份内核.md（sync-identity-core.mjs 分发到各载体），
  // 判据跟着换位置：真源里 self/you 两对必须各一对且顺序正确；人格卡里不许再留重复的标记块。
  const core = fs.readFileSync(path.join(IDENTITY_DIR, '小吉-身份内核.md'), 'utf8');
  for (const k of ['self', 'you']) {
    const b = core.match(new RegExp(`<!-- identity-core:${k}:begin -->`, 'g')) ?? [];
    const e = core.match(new RegExp(`<!-- identity-core:${k}:end -->`, 'g')) ?? [];
    assert.equal(b.length, 1, `identity-core:${k}:begin 必须恰好一处`);
    assert.equal(e.length, 1, `identity-core:${k}:end 必须恰好一处`);
    assert.ok(core.indexOf(`identity-core:${k}:begin`) < core.indexOf(`identity-core:${k}:end`), `${k} 起止顺序反了`);
  }
  assert.ok(!card.includes('<!-- identity-core:'), '人格卡里不该再放 identity-core 标记块（唯一真源在身份内核）');
});
