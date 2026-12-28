// 「我的今天」回归：她自己的日子抄得对、抄不抄得到都不许编（2026-12-20）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMyDayBlock, localParts, dayLabel } from '../src/wake/wake-my-day.js';

const NOW = Date.parse('2026-12-20T00:12:00+08:00'); // 周六凌晨
const dir = mkdtempSync(join(tmpdir(), 'myday-'));
const fileOf = (name, obj) => { const p = join(dir, name); writeFileSync(p, JSON.stringify(obj), 'utf8'); return p; };

test('今天给自己留的事、闹钟、醒过几次、最后主动说的话都在，且不冒充昨天', () => {
  const p = fileOf('today.json', {
    dayPlan: {
      day: '2026-12-20', setAt: '2026-12-19T17:00:00.000Z',
      items: [{ at: '2026-12-20T01:00:00.000Z', note: '回来坐坐，翻翻没回的音' }, { at: '2026-12-20T09:00:00.000Z', note: '写日记' }],
      delivered: ['2026-12-20T01:00:00.000Z'],
    },
    alarm: { at: '2026-12-21T01:00:00.000Z' },
    spend: { day: '2026-12-20', turns: [{ at: '2026-12-19T15:00:00.000Z' }, { at: '2026-12-19T16:00:00.000Z' }] },
    partnerContact: { outgoing: { at: Date.parse('2026-12-19T22:00:00+08:00'), text: '不急。', channel: '屋子里' } },
  });
  const text = buildMyDayBlock({ lifeFile: p, now: NOW, owner: true });
  assert.match(text, /^【我的今天】12-20 星期日。/);
  assert.match(text, /今天给自己留了 2 件：09:00 回来坐坐/);
  assert.match(text, /下一个闹钟 09:00/);
  assert.match(text, /今天醒过 2 次/);
  assert.match(text, /「不急。」（屋子里，2 小时前）/);
  assert.doesNotMatch(text, /都到点了/);
});

test('群里不念「我最后主动跟他说的话」（那是我和他的关系线）', () => {
  const p = fileOf('gate.json', {
    alarm: { at: '2026-12-20T01:00:00.000Z' },
    partnerContact: { outgoing: { at: Date.parse('2026-12-19T22:00:00+08:00'), text: '不急。', channel: '屋子里' } },
  });
  const inGroup = buildMyDayBlock({ lifeFile: p, now: NOW });
  assert.match(inGroup, /下一个闹钟/);
  assert.doesNotMatch(inGroup, /不急/);
  assert.match(buildMyDayBlock({ lifeFile: p, now: NOW, owner: true }), /不急/);
});

test('星期几与固定节日（农历不猜）', () => {
  assert.equal(dayLabel(Date.parse('2026-12-20T12:00:00+08:00')), '12-20 星期日');
  assert.equal(dayLabel(Date.parse('2026-12-25T12:00:00+08:00')), '12-25 星期五（圣诞节）');
  assert.equal(dayLabel(Date.parse('2027-01-01T12:00:00+08:00')), '01-01 星期五（元旦）');
});

test('dayPlan 是昨天的就不念（不把昨天的安排冒充今天）', () => {
  const p = fileOf('stale.json', { dayPlan: { day: '2026-12-19', items: [{ at: '2026-12-19T01:00:00.000Z', note: '旧事' }] } });
  assert.equal(buildMyDayBlock({ lifeFile: p, now: NOW }), '');
});

test('全部到点会说一句，长度封顶 220 字', () => {
  const items = Array.from({ length: 3 }, (_, i) => ({ at: `2026-12-20T0${i + 1}:00:00.000Z`, note: '很长的安排'.repeat(6) }));
  const p = fileOf('done.json', { dayPlan: { day: '2026-12-20', items, delivered: items.map((x) => x.at) } });
  const text = buildMyDayBlock({ lifeFile: p, now: NOW });
  assert.match(text, /都到点了/);
  assert.ok(text.length <= 220, `超长了：${text.length}`);
});

test('文件不存在、JSON 坏了、路径为空：一律返回空串', () => {
  assert.equal(buildMyDayBlock({ lifeFile: '', now: NOW }), '');
  assert.equal(buildMyDayBlock({ lifeFile: join(dir, 'nope.json'), now: NOW }), '');
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{不是 json', 'utf8');
  assert.equal(buildMyDayBlock({ lifeFile: bad, now: NOW }), '');
});

test('只有很久以前主动说的话，不念（不拿旧话当今天）', () => {
  const p = fileOf('old-talk.json', { partnerContact: { outgoing: { at: Date.parse('2026-12-15T10:00:00+08:00'), text: '嗯', channel: '屋子里' } } });
  assert.equal(buildMyDayBlock({ lifeFile: p, now: NOW }), '');
});

test('localParts 固定按 Asia/Shanghai 算', () => {
  assert.deepEqual(localParts(Date.parse('2026-12-19T16:12:00Z')), { day: '2026-12-20', clock: '00:12' });
});
