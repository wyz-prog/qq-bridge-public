// 生活弧线判据：弧只从真实 theme 派生，双门槛防"刷成人生线"。
// 用临时目录做夹具，绝不碰真实 state；断言形状与数量，不断言排序之外的实现细节。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ARC_DEFAULTS, resolveArcConfig, arcIdForTitle, deriveArcs,
  writeArcs, readArcs, activeArc, attachArc
} from '../src/autonomous/autonomous-arc-lib.js';

// 本地日期构造：用 new Date(y, m, d) 而不是 ISO，保证"同一天"判据跟时区走。
const at = (y, m, d, h = 10) => new Date(y, m - 1, d, h, 0, 0).getTime();

function ep({ id, ts, theme }) {
  // 形状必须能过 validateEpisode（ep-<8hex> + 有决策原因），否则会被当成坏账过滤。
  return {
    id,
    ts: new Date(ts).toISOString(),
    kind: 'autonomous',
    action: 'write_playground',
    target: 'note.md',
    decision_reason: '自主探索',
    outcome: 'ok',
    theme,
    interest_delta: {},
    consolidated: false
  };
}

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auto-arc-'));
}

test('A① 同主题 3 条跨 3 天才成一条弧，单条主题与无 theme 都不成弧', () => {
  const root = tmpRoot();
  const now = at(2026, 12, 8, 12);
  const episodes = [
    ep({ id: 'ep-00000001', ts: at(2026, 12, 4), theme: '摄影' }),
    ep({ id: 'ep-00000002', ts: at(2026, 12, 5, 21), theme: '摄影' }),
    ep({ id: 'ep-00000003', ts: at(2026, 12, 6), theme: '摄影' }),
    ep({ id: 'ep-00000004', ts: at(2026, 12, 7), theme: '园艺' }), // 只有 1 条
    ep({ id: 'ep-00000005', ts: at(2026, 12, 7, 11), theme: '' })  // 无主题
  ];

  const { arcs, written } = deriveArcs({ root, cfg: {}, episodes, at: now });
  assert.equal(arcs.length, 1, '只应派生 1 条弧');
  const arc = arcs[0];
  assert.equal(arc.title, '摄影');
  assert.equal(arc.count, 3, 'count = 条目数');
  assert.equal(arc.days, 3, 'days = 不同本地日期数');
  assert.equal(arc.id, arcIdForTitle('摄影'), 'id 与 arcIdForTitle 一致');
  assert.equal(arc.active, true, '最近一次在 activeDays 内 → 活跃');
  assert.equal(arc.firstAt, at(2026, 12, 4));
  assert.equal(arc.lastAt, at(2026, 12, 6));
  assert.equal(arc.episodeIds.length, 3, '带上来源 episode id');
  assert.equal(written.ok, true, '派生后写盘成功');

  // 同一条主题一天内重复 3 次：天数不够，不成弧（防刷线）。
  const sameDay = deriveArcs({
    root: tmpRoot(),
    cfg: {},
    at: now,
    episodes: [
      ep({ id: 'ep-00000011', ts: at(2026, 12, 4, 9), theme: '散步' }),
      ep({ id: 'ep-00000012', ts: at(2026, 12, 4, 15), theme: '散步' }),
      ep({ id: 'ep-00000013', ts: at(2026, 12, 4, 20), theme: '散步' })
    ]
  });
  assert.equal(sameDay.arcs.length, 0, '同一天重复不算一条生活线');
});

test('A② arcIdForTitle 稳定、可复现，空标题返回 null', () => {
  assert.equal(arcIdForTitle('摄影'), arcIdForTitle(' 摄影 '), '去空白后同 id');
  assert.match(arcIdForTitle('摄影'), /^arc-[0-9a-f]{8}$/, 'id 形状 arc-<8hex>');
  assert.notEqual(arcIdForTitle('摄影'), arcIdForTitle('园艺'), '不同标题不同 id');
  assert.equal(arcIdForTitle(''), null);
  assert.equal(arcIdForTitle('   '), null);
  assert.equal(arcIdForTitle(null), null);
});

test('A③ attachArc 返回新对象、不改原 episode', () => {
  const arcs = [{ id: 'arc-abc12345', title: '摄影', active: true, lastAt: at(2026, 12, 6) }];
  const original = ep({ id: 'ep-00000021', ts: at(2026, 12, 6), theme: '摄影' });
  const attached = attachArc(original, arcs);
  assert.notEqual(attached, original, '必须是新对象');
  assert.equal(attached.arc, 'arc-abc12345', '匹配同 theme 的弧 id');
  assert.equal(Object.prototype.hasOwnProperty.call(original, 'arc'), false, '原对象没被加字段');
  assert.equal(attached.theme, '摄影', '其余字段原样带过来');

  const miss = attachArc(ep({ id: 'ep-00000022', ts: at(2026, 12, 6), theme: '园艺' }), arcs);
  assert.equal(miss.arc, null, '无匹配 → null');
});

test('A④ readArcs / writeArcs 往返 + 坏文件容错 + activeArc 只认活跃', () => {
  const root = tmpRoot();
  const now = at(2026, 12, 8, 12);
  const arcs = [
    { id: 'arc-old00001', title: '旧线', count: 2, days: 2, firstAt: now - 30 * 86400000, lastAt: now - 20 * 86400000, active: false, episodeIds: [] },
    { id: 'arc-new00002', title: '新线', count: 3, days: 3, firstAt: now - 3 * 86400000, lastAt: now - 86400000, active: true, episodeIds: [] }
  ];
  assert.equal(writeArcs({ root, cfg: {}, arcs, at: now }).ok, true);
  const back = readArcs({ root, cfg: {} });
  assert.equal(back.derivedAt, now);
  assert.equal(back.arcs.length, 2);
  assert.equal(activeArc(back.arcs, now).id, 'arc-new00002', '活跃的最近那条');

  // 坏文件：不抛，回空账。
  fs.writeFileSync(path.join(root, ARC_DEFAULTS.file), '{ 不是 json', 'utf8');
  assert.deepEqual(readArcs({ root, cfg: {} }), { derivedAt: 0, arcs: [] });
  assert.equal(activeArc([], now), null);
});

test('A⑤ 配置 clamp + 关掉时不写盘', () => {
  const d = resolveArcConfig({});
  assert.equal(d.enabled, true, '弧线默认开（只读派生，无外发风险）');
  assert.equal(d.minEpisodes, ARC_DEFAULTS.minEpisodes);

  const c = resolveArcConfig({ autonomous: { arcs: { minEpisodes: 999, maxArcs: 0, activeDays: -5 } } });
  assert.equal(c.minEpisodes, 20, 'clamp 到上限');
  assert.equal(c.maxArcs, 1, 'clamp 到下限');
  assert.equal(c.activeDays, 1);

  const root = tmpRoot();
  const r = deriveArcs({ root, cfg: { autonomous: { arcs: { enabled: false } } }, episodes: [], at: Date.now() });
  assert.deepEqual(r.arcs, []);
  assert.equal(r.written.ok, false);
  assert.equal(fs.existsSync(path.join(root, ARC_DEFAULTS.file)), false, '关掉时一个文件都不建');
});
