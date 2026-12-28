// tool-scoper 单测：拿真实 191 个工具 + 她的真实对话句子跑，人眼可核。
// 跑法：node scripts/test-tool-scoper.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createToolScoper, DEFAULT_PATH } from '../src/gateway/tool-scoper.js';
import { KNOWN_RETIRED_SET } from './lib/tool-ledger-retired.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TOOLS_PATH = path.join(ROOT, 'state/_tools_all.json');
const FIXTURE_PATH = path.join(ROOT, 'scripts/fixtures/tool-scope-sample.json');
// 工具池：优先用真实快照（state/ 不入库，只在本机有）；没有就退到入库的 49 个样本。
// 不能「文件缺失就 exit(0) 跳过」——那会让整个文件静默全绿，回归发现不了（审查指出过一次）。
// 样本里含全部常驻工具 + motion/undo/desktop/video/diagram 等代表项，够验证收窄、常驻、顺序、多轮四条断言。
let TOOLS;
let poolSource;
if (fs.existsSync(TOOLS_PATH)) {
  const raw = JSON.parse(fs.readFileSync(TOOLS_PATH, 'utf8'));
  TOOLS = Array.isArray(raw) ? raw : raw.tools || [];
  poolSource = 'state/_tools_all.json';
} else {
  TOOLS = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  poolSource = 'scripts/fixtures/tool-scope-sample.json';
}
console.log(`\n工具池来源：${poolSource}（${TOOLS.length} 个）`);

// 规则表：config/ 整个目录在 .gitignore 里（运行期配置不入库），干净检出 / CI 上必然没有。
// 所以优先用本机真实规则，缺了退到入库的同一份副本（scripts/fixtures/tool-scope-rules.json）。
// 不能「缺了就不测」——那等于 CI 上这个文件静默全绿（同一类问题本文件第 14 行已经踩过一次）。
const RULES_LOCAL = path.join(ROOT, 'config/tool-scope-rules.json');
const RULES_FIXTURE = path.join(ROOT, 'scripts/fixtures/tool-scope-rules.json');
const RULES = fs.existsSync(RULES_LOCAL) ? RULES_LOCAL : RULES_FIXTURE;
console.log(`规则表来源：${path.relative(ROOT, RULES).replace(/\\/g, '/')}`);
const alwaysOn = new Set(JSON.parse(fs.readFileSync(RULES, 'utf8')).alwaysOn);

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail++;
    console.log(`  FAIL ${name}\n       ${e.message}`);
  }
}

function scopeWith(text, opts = {}) {
  const scoper = createToolScoper({ rulesPath: RULES, log: () => {}, ...opts });
  const payload = { tools: TOOLS.map((t) => ({ ...t })), messages: text == null ? [] : [{ role: 'user', content: text }] };
  const r = scoper(payload);
  return { r, payload };
}

console.log(`\n[1] 基线：常驻是否全在、总数是否落区间（工具池 ${TOOLS.length} 个）`);
const base = scopeWith('在吗');
const nameOf = (t) => String(t?.function?.name ?? t?.name ?? '');
const poolNames = new Set(TOOLS.map(nameOf));
const inPool = [...alwaysOn].filter((n) => poolNames.has(n));
check('真的收窄了', () => assert.ok(base.r));
check(`常驻里在本池内的 ${inPool.length} 个全在`, () => {
  const kept = new Set(base.payload.tools.map(nameOf));
  const missing = inPool.filter((n) => !kept.has(n));
  assert.equal(missing.length, 0, `缺: ${missing.join(', ')}`);
});
check('常驻名单没有已退役的旧前缀（2026-12-26 空转根因：名单 39 条全是死名）', () => {
  const dead = [...alwaysOn].filter((n) => /^mcp__snowluma__/.test(n));
  assert.equal(dead.length, 0, `还有退役名: ${dead.join(', ')}`);
});
check('常驻名单不含台账已确认退役的工具（名单在 scripts/lib/tool-ledger-retired.mjs）', () => {
  // 名单抽成共享常量：台账闸和这条断言读同一份，不再两边各抄一份。
  const bad = [...alwaysOn].filter((n) => KNOWN_RETIRED_SET.has(n));
  assert.equal(bad.length, 0, `还有已退役的: ${bad.join(', ')}`);
});
check('常驻名单在本池命中率 ≥ 60%（名单没大面积过期）', () => {
  // 阈值不是 100%：同一份名单要服务 QQ 会话（没有文件/浏览器/桌面部分工具）与家会话，
  // 池子本来就窄一截。这条防的是「整张名单全是退役死名」（那时命中率是 0），退役前缀另有专门断言。
  const rate = inPool.length / alwaysOn.size;
  assert.ok(rate >= 0.6, `只命中 ${inPool.length}/${alwaysOn.size} = ${(rate * 100).toFixed(0)}%`);
});
check('总数不少于常驻、不超过 maxTools', () => {
  const n = base.payload.tools.length;
  const max = JSON.parse(fs.readFileSync(RULES, 'utf8')).maxTools ?? 72;
  assert.ok(n >= inPool.length && n <= max, `实际 ${n}，上限 ${max}`);
});
check('保持了原顺序', () => {
  const idx = new Map(TOOLS.map((t, i) => [t.name, i]));
  const kept = base.payload.tools.map((t) => idx.get(t.name));
  for (let i = 1; i < kept.length; i++) assert.ok(kept[i] > kept[i - 1], '顺序被打乱');
});
check('多轮：第 2 轮短句不掉第 1 轮的工具', () => {
  const scoper = createToolScoper({ rulesPath: RULES, log: () => {} });
  const t1 = { tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '帮我把桌面截个图发我看看' }] };
  scoper(t1);
  const first = t1.tools.map((t) => t.name);
  const t2 = {
    tools: TOOLS.map((t) => ({ ...t })),
    messages: [
      { role: 'user', content: '帮我把桌面截个图发我看看' },
      { role: 'assistant', content: '好了' },
      { role: 'user', content: '再截一次' },
    ],
  };
  scoper(t2);
  const second = t2.tools.map((t) => t.name);
  const lost = first.filter((n) => !second.includes(n));
  assert.equal(lost.length, 0, `第 2 轮丢了: ${lost.join(', ')}`);
});

console.log('\n[2] 真实句子 → 看检索捞出了什么（常驻之外的）');
const samples = [
  '帮我看看这张图里写了啥',
  '你还记得上周我们聊的那个视频剪辑的事吗',
  '帮我把桌面截个图发我看看',
  '你会剪视频吗，帮我剪个30秒的',
  '发个表情包',
  '给我查查肥鱼社区有没有新东西',
  '你还剩多少记忆',
];
for (const s of samples) {
  const { payload } = scopeWith(s);
  const extra = payload.tools.map((t) => t.name).filter((n) => !alwaysOn.has(n));
  console.log(`  「${s}」\n     → 常驻 ${alwaysOn.size} + 补 ${extra.length}: ${extra.join(', ') || '(无)'}`);
}

console.log('\n[3] fail-open 与边界');
check('凑不满下限时不收窄、但必须留痕（2026-12-26 空转就是这里一声不响）', () => {
  const tmp = path.join(os.tmpdir(), `scoper-rules-floor-${process.pid}.json`);
  // 39 个池里不存在的常驻名 + minTools 999 → floor=min(999,39)=39，检索最多补几条，必然凑不满
  fs.writeFileSync(tmp, JSON.stringify({
    enabled: true,
    alwaysOn: Array.from({ length: 39 }, (_, i) => `__ghost_tool_${i}`),
    relatedTopN: 3,
    minTools: 999,
    maxTools: 72,
  }));
  const msgs = [];
  try {
    const scoper = createToolScoper({ rulesPath: tmp, log: (m) => msgs.push(m) });
    const payload = { tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '帮我看看这张图' }] };
    const r = scoper(payload);
    assert.equal(r, null, '凑不满下限应当原样放行');
    assert.ok(msgs.some((m) => m.includes('没敢收窄')), `没留痕：${JSON.stringify(msgs)}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});
check(`空消息 → 退到只发常驻（本池 ${inPool.length} 个，不退回全量）`, () => {
  const { r, payload } = scopeWith('');
  assert.ok(r, '应当收窄');
  assert.equal(payload.tools.length, inPool.length, `实际 ${payload.tools.length}`);
});
check('没有 messages 字段 → 退到只发常驻', () => {
  const scoper = createToolScoper({ rulesPath: RULES, log: () => {} });
  const payload = { tools: TOOLS.map((t) => ({ ...t })) };
  const r = scoper(payload);
  assert.ok(r, '应当收窄');
  assert.equal(payload.tools.length, inPool.length);
});
check('工具本来就少（<30）→ 不筛', () => {
  const scoper = createToolScoper({ rulesPath: RULES, log: () => {} });
  const payload = { tools: TOOLS.slice(0, 10).map((t) => ({ ...t })), messages: [{ role: 'user', content: '在吗' }] };
  assert.equal(scoper(payload), null);
});
check('规则文件不存在 → 不筛', () => {
  const scoper = createToolScoper({ rulesPath: 'config/__nope__.json', log: () => {} });
  const payload = { tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '在吗' }] };
  assert.equal(scoper(payload), null);
});
check('规则文件坏掉 → 不筛', () => {
  const tmp = path.join(os.tmpdir(), `scope-bad-${process.pid}.json`);
  fs.writeFileSync(tmp, '{ this is not json');
  try {
    const scoper = createToolScoper({ rulesPath: tmp, log: () => {} });
    const payload = { tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '在吗' }] };
    assert.equal(scoper(payload), null);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});
check('enabled=false → 不筛', () => {
  const tmp = path.join(os.tmpdir(), `scope-off-${process.pid}.json`);
  const rules = JSON.parse(fs.readFileSync(RULES, 'utf8'));
  fs.writeFileSync(tmp, JSON.stringify({ ...rules, enabled: false }));
  try {
    const scoper = createToolScoper({ rulesPath: tmp, log: () => {} });
    const payload = { tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '在吗' }] };
    assert.equal(scoper(payload), null);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});
check('上限截断：relatedTopN 撑爆时不超过 maxTools（但常驻一律保留）', () => {
  const tmp = path.join(os.tmpdir(), `scope-max-${process.pid}.json`);
  const rules = JSON.parse(fs.readFileSync(RULES, 'utf8'));
  // maxTools 压到 5（远低于本池常驻数）验两件事：检索补的那一堆被截掉、常驻一个不少。
  fs.writeFileSync(tmp, JSON.stringify({ ...rules, relatedTopN: 200, maxTools: 5 }));
  try {
    const scoper = createToolScoper({ rulesPath: tmp, log: () => {} });
    const payload = { tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '帮我剪个视频然后发群里' }] };
    scoper(payload);
    const cap = Math.max(5, inPool.length);
    assert.ok(payload.tools.length <= cap, `实际 ${payload.tools.length}，上限 ${cap}`);
    const kept = new Set(payload.tools.map(nameOf));
    const missingAlways = inPool.filter((n) => !kept.has(n));
    assert.equal(missingAlways.length, 0, `常驻被截断了: ${missingAlways.join(', ')}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

// 默认路径必须能从模块位置反推仓库根读到规则，不能依赖进程 cwd——
// 网关是守护进程拉起的，cwd 不等于仓库根时相对路径会 stat 失败，整套收窄静默失效（线上踩过）。
// 这条只在本机成立：干净检出没有 config/（整个目录被 .gitignore 忽略），跳过而不是伪造通过。
if (fs.existsSync(RULES_LOCAL)) {
  check('默认路径指向的正是本机真实规则表（不是别处同名文件）', () => {
    assert.equal(path.resolve(DEFAULT_PATH), path.resolve(RULES_LOCAL),
      `DEFAULT_PATH=${DEFAULT_PATH} 与 RULES_LOCAL=${RULES_LOCAL} 不是同一个文件`);
  });
  check('不传 rulesPath（走默认路径）也能读到规则表并收窄', () => {
    // 关键：先把 cwd 搬到临时目录，模拟网关这种「cwd 不等于仓库根」的守护进程，
    // 否则在仓库根跑这条永远是绿的，测不出相对路径那个 bug（审查指出）。
    const back = process.cwd();
    const logs = [];
    let r;
    try {
      process.chdir(os.tmpdir());
      const scoper = createToolScoper({ log: (m) => logs.push(String(m)) });
      r = scoper({ tools: TOOLS.map((t) => ({ ...t })), messages: [{ role: 'user', content: '在吗' }] });
    } finally {
      process.chdir(back);
    }
    assert.ok(!logs.some((m) => m.includes('规则表读不到')), `默认路径读不到规则：${logs.join(' | ')}`);
    assert.ok(r, '默认路径下应当收窄，实际原样放行');
    assert.ok(r.after < r.before, `应该有收窄：${r.before} -> ${r.after}`);
  });
} else {
  console.log('  skip 默认路径断言（干净检出没有 config/，整目录不入库）');
}

// 线上网关收到的是 OpenAI 格式 {type:'function', function:{name,...}}，快照是扁平 {name,...}。
// 只认扁平那种会让常驻集合全部匹配不上 → keep.size=0 → 触发下限保护整轮全发（线上实际踩过）。
check('OpenAI 格式（type/function 嵌套）也能正常收窄', () => {
  const wrapped = TOOLS.map((t) => ({ type: 'function', function: { ...t } }));
  const scoper = createToolScoper({ rulesPath: RULES, log: () => {} });
  const payload = { tools: wrapped, messages: [{ role: 'user', content: '在吗' }] };
  const r = scoper(payload);
  assert.ok(r, '嵌套格式下应当收窄，实际原样放行（多半是取名字没兼容 function.name）');
  assert.ok(r.after < r.before, `应该有收窄：${r.before} -> ${r.after}`);
  // 收窄后结构不能被压平：还是 {type,function:{...}}，否则发给上游的 schema 就坏了
  assert.equal(payload.tools[0]?.type, 'function', '收窄后应保留 type:function 结构');
  assert.ok(payload.tools[0]?.function?.name, '收窄后应保留 function.name');
});

// 「以后新挂一个工具会不会自动走按需」——这是这套机制唯一要长期保证的性质：
// 不改任何配置，只要新工具的描述写得准，说到相关的话就该被捞回来，不相关就不该占位。
check('新挂的工具自动走按需：说到相关的话捞得回来，不相关不占位', () => {
  const fresh = {
    type: 'function',
    function: {
      name: 'zzz_fresh_capability_probe',
      description: '把一根香蕉瞬间传送到指定坐标',
      parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
    },
  };
  const pool = [...TOOLS.map((t) => ({ type: 'function', function: { ...t } })), fresh];
  const scoper = createToolScoper({ rulesPath: RULES, log: () => {} });
  const run = (q) => {
    const p = { tools: pool.map((t) => ({ ...t })), messages: [{ role: 'user', content: q }] };
    const r = scoper(p);
    // kept：收窄后真正留下的工具数（审查 71c12d6 收中）。只断言「命中/未命中」证明不了收窄发生过——
    // 全部原样放行时，命中判据也可能因为 pool 本来就小而为真，加这个数才看得出「确实剔掉了」。
    return { r, hit: p.tools.some((t) => t.function?.name === 'zzz_fresh_capability_probe'), kept: p.tools.length };
  };
  const related = run('帮我瞬移一根香蕉到坐标 3,5');
  assert.ok(related.r, '关联问句下应当收窄');
  assert.ok(related.kept < pool.length, `关联问句下应当确实剔除工具：pool=${pool.length} kept=${related.kept}`);
  assert.ok(related.hit, '说到「瞬移一根香蕉」时，新工具应当被检索捞回（描述没进索引就会漏）');
  const unrelated = run('你还记得上周那个视频吗');
  assert.ok(unrelated.r, '无关问句下应当收窄');
  assert.ok(!unrelated.hit, '无关问句下新工具不该占位');
});

console.log(`\n结果：${pass} 通过 / ${pass + fail} 条\n`);
process.exit(fail ? 1 : 0);