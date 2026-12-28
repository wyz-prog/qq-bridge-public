// 每日反思回写（autonomous-reflect-lib）的判据。
// 目标：读「她的一天」+ 经历账 → 2~3 条第一人称自我观察；影子期只落盘不注入。
// 跑法：node scripts/test-reflect.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  REFLECT_DEFAULTS, resolveReflectConfig, reflectPaths, sanitizeReflectionLine,
  collectReflectSource, generateReflection, runDailyReflection, recentReflections
} from '../src/autonomous/autonomous-reflect-lib.js';

const AT = new Date(2026, 11, 8, 22, 30, 0).getTime(); // 本地 2026-12-08 22:30

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'reflect-')); }

function seedSources(root, at = AT) {
  const state = path.join(root, 'state');
  const playground = path.join(root, 'playground');
  fs.mkdirSync(playground, { recursive: true });
  fs.mkdirSync(path.join(state, 'autonomous'), { recursive: true });
  const day = '2026-12-08';
  fs.writeFileSync(path.join(playground, `her-day-${day}.md`),
    `# 她的一天 · ${day}\n\n- 21:30 写了一张小纸条：我在窗边坐到天黑了，心里挺静的\n- 22:10 数了数屏幕上的窗口：开着四个窗口，有点挤\n`, 'utf8');
  const rows = [
    { ts: new Date(at - 3600000).toISOString(), theme: '锅局记账', outcome: 'ok' },
    { ts: new Date(at - 40 * 86400000).toISOString(), theme: '很久以前的主题', outcome: 'ok' }
  ];
  fs.writeFileSync(path.join(state, 'autonomous', 'episodic.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return { state, playground };
}

test('resolveReflectConfig：默认（影子开）/ clamp / false 关闭', () => {
  const d = resolveReflectConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.shadow, true, '默认影子：只落盘不注入');
  assert.equal(d.intervalDays, REFLECT_DEFAULTS.intervalDays);
  const c = resolveReflectConfig({ autonomous: { reflect: {
    intervalDays: 99, hour: -5, maxItems: 9, maxChars: 1, sourceDays: 0, keep: 1
  } } });
  assert.equal(c.intervalDays, 7);
  assert.equal(c.hour, 0);
  assert.equal(c.maxItems, 5);
  assert.equal(c.maxChars, 40);
  assert.equal(c.sourceDays, 1);
  assert.equal(c.keep, 50);
  assert.equal(resolveReflectConfig({ autonomous: { reflect: false } }).enabled, false);
  assert.equal(resolveReflectConfig({ autonomous: { reflect: { shadow: false } } }).shadow, false);
});

test('collectReflectSource：只取窗口内的「她的一天」正文与经历主题，路径不进素材', () => {
  const root = tmp();
  const { state, playground } = seedSources(root);
  const src = collectReflectSource({ playground, stateDir: state, at: AT, days: 7 });
  assert.equal(src.journalLines.length, 2, '当天两条都读到');
  assert.ok(src.journalLines[0].includes('窗边'), '冒号后的正文保留');
  assert.ok(!src.journalLines.join('').includes('21:30'), '时间戳不进正文');
  assert.deepEqual(src.themes, ['锅局记账'], '40 天前的主题不进窗口');
  assert.ok(src.text.includes('这几天做过的小事'));
  assert.ok(!src.text.includes('/srv/\'), '素材不带路径');
});

test('sanitizeReflectionLine：必须第一人称、去列表符号、污染/过短丢弃', () => {
  assert.equal(sanitizeReflectionLine('- 我发现自己越来越习惯一个人待着').ok, true);
  assert.equal(sanitizeReflectionLine('1. 我发现自己其实很在意老大的评价').text, '我发现自己其实很在意老大的评价');
  assert.equal(sanitizeReflectionLine('我喜欢安静地待着，不急着说话').ok, true);
  assert.equal(sanitizeReflectionLine('她发现自己喜欢安静').ok, false, '不是第一人称');
  assert.equal(sanitizeReflectionLine('我发现自己作为AI很累').ok, false, '模型自指污染');
  assert.equal(sanitizeReflectionLine('我发现自己看了 /srv/\qq-bridge\\state').ok, false, '路径污染');
  assert.equal(sanitizeReflectionLine('我发现').ok, false, '过短');
});

test('generateReflection：只留合格行，坏行丢弃并留痕；全坏 → ok=false', async () => {
  const cfg = { autonomous: { reflect: { maxItems: 3, maxChars: 90 } } };
  const source = { text: '这几天做过的小事：\n- 在窗边坐到天黑', journalLines: ['在窗边坐到天黑'], themes: [] };
  const okChat = async () => ({
    text: '1. 我发现自己越来越能一个人待着了\n她发现自己不太想说话\n- 我发现自己做完小事会想记一笔\n我发现自己开始留意窗外的天色',
    model: 'fake'
  });
  const r = await generateReflection({ source, at: AT, cfg, chat: okChat });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 3, '最多 maxItems 条');
  assert.ok(r.items.every((t) => t.startsWith('我')), '全是第一人称');
  assert.equal(r.dropped.length, 1, '不合格行留痕');

  const badChat = async () => ({ text: '她发现自己很累\n作为AI我没有感受', model: 'fake' });
  const bad = await generateReflection({ source, at: AT, cfg, chat: badChat });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'no-valid-line');

  const noSrc = await generateReflection({ source: { text: '' }, at: AT, cfg, chat: okChat });
  assert.equal(noSrc.ok, false);
  assert.equal(noSrc.reason, 'no-source');
});

test('runDailyReflection 影子：写 ledger 不进 self.md；同日第二次跳过；太早不跑', async () => {
  const root = tmp();
  const { state, playground } = seedSources(root);
  const cfg = { self: {}, autonomous: { reflect: { shadow: true } } };
  const chat = async () => ({ text: '我发现自己喜欢安静地整理东西\n我发现自己做完一件小事会松一口气', model: 'fake' });

  const early = await runDailyReflection({ root, stateDir: state, playground, cfg, at: new Date(2026, 11, 8, 10, 0).getTime(), chat });
  assert.equal(early.ran, false);
  assert.equal(early.reason, 'too-early');

  const r = await runDailyReflection({ root, stateDir: state, playground, cfg, at: AT, chat });
  assert.equal(r.ran, true);
  assert.equal(r.shadow, true);
  assert.equal(r.items.length, 2);
  assert.equal(r.applied, false);
  const ledger = recentReflections(state, { limit: 5 });
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].shadow, true);
  assert.ok(!fs.existsSync(path.join(state, 'self', 'self.md')), '影子期不写 self.md');

  const again = await runDailyReflection({ root, stateDir: state, playground, cfg, at: AT + 60000, chat });
  assert.equal(again.ran, false);
  assert.equal(again.reason, 'already-today');

  // intervalDays=3：隔天也不跑
  const st = JSON.parse(fs.readFileSync(reflectPaths(state).state, 'utf8'));
  fs.writeFileSync(reflectPaths(state).state, JSON.stringify({ ...st, lastRunDay: '2026-12-06' }), 'utf8');
  const gap = await runDailyReflection({ root, stateDir: state, playground, cfg: { ...cfg, autonomous: { reflect: { shadow: true, intervalDays: 3 } } }, at: AT, chat });
  assert.equal(gap.ran, false);
  assert.equal(gap.reason, 'interval');
});

test('runDailyReflection：凌晨 0–5 点也算夜里，不被 hour=22 挡掉', async () => {
  const root = tmp();
  const { state, playground } = seedSources(root);
  const cfg = { self: {}, autonomous: { reflect: { shadow: true } } };
  const chat = async () => ({ text: '我发现自己凌晨更容易安静下来', model: 'fake' });
  const r = await runDailyReflection({
    root, stateDir: state, playground, cfg,
    at: new Date(2026, 11, 8, 1, 30).getTime(), chat
  });
  assert.equal(r.ran, true);
  assert.equal(r.shadow, true);
});

test('runDailyReflection 关影子：写入 self.md「我怎么看自己」，带来源/有效期', async () => {
  const root = tmp();
  const { state, playground } = seedSources(root);
  const cfg = { self: {}, autonomous: { reflect: { shadow: false, intervalDays: 1 } }, experience: { validity: { reflectTtlDays: 120 } } };
  const chat = async () => ({ text: '我发现自己喜欢安静地整理东西', model: 'fake' });
  const r = await runDailyReflection({ root, stateDir: state, playground, cfg, at: AT, chat });
  assert.equal(r.ran, true);
  assert.equal(r.shadow, false);
  assert.equal(r.applied, true);
  const md = fs.readFileSync(path.join(state, 'self', 'self.md'), 'utf8');
  assert.match(md, /## 六、我怎么看自己/, '写进第六段');
  assert.match(md, /我发现自己喜欢安静地整理东西/);
  assert.match(md, /｜s=reflect/, '带来源');
  assert.match(md, /｜v=\d{4}-\d{2}-\d{2}/, '带有效期');
});

test('runDailyReflection：没素材不烧 token、不写日期戳（等有素材那天再跑）', async () => {
  const root = tmp();
  const state = path.join(root, 'state');
  fs.mkdirSync(state, { recursive: true });
  let called = 0;
  const chat = async () => { called += 1; return { text: '我发现自己……' }; };
  const r = await runDailyReflection({
    root, stateDir: state, playground: path.join(root, 'playground'),
    cfg: { autonomous: { reflect: { shadow: true } } }, at: AT, chat
  });
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'no-source');
  assert.equal(called, 0, '没素材不调模型');
  assert.ok(!fs.existsSync(reflectPaths(state).state), '不写日期戳，不阻断以后重试');
});
