// 兴趣 → 动作亲和（2026-12-14）：她想着什么，就该先做什么。
//
// 背景：原来 chooseAction 纯按时间散列挑，审计里能看到她正琢磨青花瓷，转头去写记账便签。
// 现在传了 theme 就先按亲和词打分取最高分组，组内仍用散列（可复算），全不沾边才回退旧行为。
import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseAction, scoreActionForTheme } from '../src/autonomous/autonomous-intent-lib.js';

const T0 = 1734200000000;

test('T1 主题命中画面词 → 优先画画', () => {
  const pool = ['write_playground', 'list_windows', 'draw'];
  for (let i = 0; i < 8; i++) {
    const a = chooseAction({ actions: pool, at: T0 + i * 600000, theme: { text: '青花瓷的花纹到底怎么画' } });
    assert.equal(a, 'draw', `第 ${i} 次应选 draw，实际 ${a}`);
  }
});

test('T2 主题命中唱歌词 → 优先唱歌', () => {
  const pool = ['write_playground', 'draw', 'sing'];
  for (let i = 0; i < 8; i++) {
    const a = chooseAction({ actions: pool, at: T0 + i * 600000, theme: '想听歌，嗓子有点痒' });
    assert.equal(a, 'sing');
  }
});

test('T3 主题不沾边 → 退回散列，可复算且不越池', () => {
  const pool = ['write_playground', 'list_windows'];
  const a1 = chooseAction({ actions: pool, at: 12345, theme: { text: '今天什么都没想' } });
  const a2 = chooseAction({ actions: pool, at: 12345, theme: { text: '今天什么都没想' } });
  assert.equal(a1, a2);
  assert.ok(pool.includes(a1));
});

test('T4 想让做的动作不在池里 → 不越池', () => {
  const pool = ['write_playground', 'list_windows'];
  for (let i = 0; i < 5; i++) {
    const a = chooseAction({ actions: pool, at: T0 + i * 111, theme: { text: '想唱歌想画画' } });
    assert.ok(pool.includes(a), `越池了：${a}`);
  }
});

test('T5 不传 theme 时行为与旧版一致（纯散列）', () => {
  const pool = ['write_playground', 'list_windows', 'draw'];
  const legacy = chooseAction({ actions: pool, at: T0 });
  assert.ok(pool.includes(legacy));
  // 同一个 at 传空 theme 与不传必须同一结果，否则回退路径被改了
  assert.equal(chooseAction({ actions: pool, at: T0, theme: '' }), legacy);
});

test('T6 计分：命中越多分越高，空文本为 0', () => {
  assert.ok(scoreActionForTheme('draw', '青花瓷 花纹 图案') > scoreActionForTheme('draw', '青花瓷'));
  assert.equal(scoreActionForTheme('draw', ''), 0);
  assert.equal(scoreActionForTheme('不存在的动作', '青花瓷'), 0);
});

test('T7 同分并列时组内散列，不会死锁在一个动作', () => {
  // 「画」命中 draw 1 分、「歌」命中 sing 1 分 → 真并列，该由 at 散列决定
  const pool = ['draw', 'sing'];
  const seen = new Set();
  for (let i = 0; i < 20; i++) seen.add(chooseAction({ actions: pool, at: T0 + i * 600000, theme: '画 歌' }));
  assert.equal(seen.size, 2, '并列时应在两者间轮换');
});
