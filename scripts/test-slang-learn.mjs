// 黑话学习模块新增功能自检：sources 字段、深度研究 prompt、解析。
import assert from 'node:assert/strict';
import {
  normalizeSlangEntry,
  createSlangEntry,
  upsertSlangEntry,
  selectStaleSlangCandidates,
  parseResearchJson,
  buildResearchPrompt,
  buildSlangContext,
  SLANG_STATUS,
} from '../src/slang/slang-learner.js';

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`✅ ${name}`);
}

// 1. normalize 保留合法 sources，过滤空串并限长
{
  const e = normalizeSlangEntry({
    content: 'yyds',
    sources: ['https://example.com/a', '', ' https://example.com/b '],
  });
  assert.deepEqual(e.sources, ['https://example.com/a', 'https://example.com/b']);
  ok('normalizeSlangEntry 保留/清洗 sources');
}

// 2. createSlangEntry 支持 sources
{
  const e = createSlangEntry({ content: 'xswl', sources: ['https://example.com'] });
  assert.deepEqual(e.sources, ['https://example.com']);
  ok('createSlangEntry 支持 sources');
}

// 3. parseResearchJson 解析 sources
{
  const out = parseResearchJson('[{"content":"yyds","meaning":"永远的神","sources":["https://a",""]}]');
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].sources, ['https://a']);
  ok('parseResearchJson 解析 sources');
}

// 4. buildResearchPrompt 要求联网考究与 sources，且**给联网次数设了硬上限**
//    （2026-10-30：原先要求「每个候选都 web_search + 1~2 次 web_fetch」，
//     而 web_fetch 单次回传 5 万字符 —— 一批十几个词就把上下文撑爆成 turn error，
//     或串行十几轮联网撞 120 秒超时。现在必须约束用量。）
{
  const prompt = buildResearchPrompt([{ content: 'yyds', evidence: [{ text: '这波 yyds' }] }]);
  assert.ok(prompt.includes('web_fetch'), 'prompt 应允许 web_fetch 抓正文');
  assert.ok(prompt.includes('"sources"'), 'prompt 应要求输出 sources');
  assert.ok(/最多 1 次搜索/.test(prompt), 'prompt 必须给搜索次数设上限（否则整批撞超时）');
  assert.ok(/最多 1 次 fetch/.test(prompt), 'prompt 必须给 fetch 次数设上限（回传正文高达 5 万字符）');
  assert.ok(prompt.includes('黑话研究员'), 'prompt 仍以黑话研究员身份起手（session-summary 靠它识别研究轮）');
  ok('buildResearchPrompt 联网考究指令与用量上限');
}

// 5. buildSlangContext 只注入已确认且有含义的词条
{
  const ctx = buildSlangContext([
    { content: 'a', meaning: '甲', status: SLANG_STATUS.CONFIRMED, count: 2 },
    { content: 'b', meaning: '', status: SLANG_STATUS.CONFIRMED, count: 1 },
    { content: 'c', meaning: '丙', status: SLANG_STATUS.CANDIDATE, count: 9 },
  ], 8);
  assert.ok(ctx.includes('a：甲'));
  assert.ok(!ctx.includes('b：'));
  assert.ok(!ctx.includes('c：丙'));
  ok('buildSlangContext 只注入已确认且有含义词条');
}

// 6. 准入闸（2026-11-20）：首次入库时把累计出现次数一起写进去，
//    这样面板上的「次数」等于真实出现次数，而不是恒为 1。
{
  const entries = [];
  const r1 = upsertSlangEntry(entries, '绝绝子', { count: 3 });
  assert.equal(r1.created, true);
  assert.equal(r1.entry.count, 3);
  const r2 = upsertSlangEntry(entries, '绝绝子', { countIncrement: 1 });
  assert.equal(r2.entry.count, 4);
  ok('准入闸：新词带累计次数入库，后续按次累加');
}

// 7. 僵尸候选筛选（2026-11-20）：候选 / 无释义 / 出现 ≤1 次 / 超过阈值天数 才清；
//    已确认、有释义、出现多的、刚更新的都留着。
{
  const now = Date.now();
  const old = new Date(now - 10 * 24 * 3600 * 1000).toISOString();
  const fresh = new Date(now - 1 * 24 * 3600 * 1000).toISOString();
  const list = [
    { id: 'a', content: '僵尸', status: SLANG_STATUS.CANDIDATE, meaning: '', count: 1, updatedAt: old },
    { id: 'b', content: '刚来的', status: SLANG_STATUS.CANDIDATE, meaning: '', count: 1, updatedAt: fresh },
    { id: 'c', content: '反复出现', status: SLANG_STATUS.CANDIDATE, meaning: '', count: 5, updatedAt: old },
    { id: 'd', content: '有释义', status: SLANG_STATUS.CANDIDATE, meaning: '有', count: 1, updatedAt: old },
    { id: 'e', content: '已确认', status: SLANG_STATUS.CONFIRMED, meaning: '', count: 1, updatedAt: old },
  ];
  const stale = selectStaleSlangCandidates(list, { maxCount: 1, olderThan: now - 7 * 24 * 3600 * 1000, now });
  assert.deepEqual(stale.map((e) => e.id), ['a']);
  const off = selectStaleSlangCandidates(list, { maxCount: 1, olderThan: 0, now });
  assert.equal(off.length, 0, 'olderThan=0 时不应清任何条目（等同关闭）');
  ok('僵尸候选筛选：只清「老 + 无释义 + 只出现一次」的候选');
}

console.log(`\n🎉 黑话学习新增逻辑测试通过（${passed} 项）`);
