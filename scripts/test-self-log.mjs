#!/usr/bin/env node
/**
 * 账本 + 投影的验收测试。全部本地、确定性，不调模型。
 * 跑法：node scripts/test-self-log.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync as _execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { appendSelfEvent, readSelfEvents, reduceSelf, selfLogPaths } from '../src/self/self-log.js';
import { projectSelf, readSelfBrief } from '../src/self/self-project.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
}

const dir = path.join(path.resolve(import.meta.dirname, '..'), 'state', `_selftest-log-${process.pid}`);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

try {
  console.log('1) 并发写：4 个进程各写 60 条，一条都不能丢');
  {
    const libUrl = pathToFileURL(path.resolve(import.meta.dirname, '..', 'src', 'self', 'self-log.js')).href;
    const code = `import('${libUrl}').then(m=>{for(let i=0;i<60;i++) m.appendSelfEvent(process.argv[1],{event:'turn.in',place:process.argv[2],who:'并发',text:'第'+i+'条'});});`;
    const ps = [];
    for (let i = 0; i < 4; i += 1) {
      ps.push(new Promise((resolve, reject) => {
        import('node:child_process').then(({ spawn }) => {
          const c = spawn(process.execPath, ['-e', code, dir, `group:test-${i}`], { stdio: 'inherit' });
          c.on('exit', (code2) => (code2 === 0 ? resolve() : reject(new Error(`child ${i} exit ${code2}`))));
          c.on('error', reject);
        });
      }));
    }
    await Promise.all(ps);
    const rows = readSelfEvents(dir, { limit: 0 });
    ok(rows.length === 240, '240 条全在', `实际 ${rows.length}`);
    const bad = rows.filter((r) => !r.id || !r.event || !r.ts);
    ok(bad.length === 0, '没有坏行/半行', `坏 ${bad.length}`);
  }

  console.log('2) 去重：同一条重写两次只算一次');
  {
    appendSelfEvent(dir, { id: 'dup-1', at: 1000, event: 'turn.in', place: 'group:a', text: '同一条' });
    appendSelfEvent(dir, { id: 'dup-1', at: 1000, event: 'turn.in', place: 'group:a', text: '同一条' });
    const n = readSelfEvents(dir, { limit: 0 }).filter((r) => r.id === 'dup-1').length;
    ok(n === 1, '重复 id 只留一条', `实际 ${n}`);
  }

  console.log('3) 折叠：答应了 → 做完了');
  {
    const evs = [
      { id: 'e1', ts: 2000, event: 'commitment.made', place: 'group:a', text: '明天给他发图' },
      { id: 'e2', ts: 3000, event: 'commitment.done', place: 'group:a', ref: 'e1' }
    ];
    const st = reduceSelf(evs);
    const c = st.commitments[0];
    ok(st.commitments.length === 1 && c.doneAt === 3000, '销账后 doneAt 落上', JSON.stringify(c));
    const st2 = reduceSelf([evs[0]]);
    ok(st2.commitments.filter((x) => !x.doneAt).length === 1, '没销账时算欠着');
  }

  console.log('4) 长文本截断，不撑爆一行');
  {
    appendSelfEvent(dir, { event: 'turn.in', place: 'group:long', text: 'x'.repeat(5000) });
    const row = readSelfEvents(dir, { limit: 0 }).filter((r) => r.place === 'group:long').pop();
    ok(row.text.length <= 800 && row.text.endsWith('…'), '截到 800 以内且带省略号', `长度 ${row.text.length}`);
  }

  console.log('5) 不认识的事件只计数、不炸');
  {
    const st = reduceSelf([{ id: 'u1', ts: 4000, event: 'whatever.new', place: 'x', text: 'y' }]);
    ok(st.counts['whatever.new'] === 1, '计数里有它');
    ok(st.recent.length === 0, '不污染最近记录');
  }

  console.log('6) 投影幂等：同样的日志算两次逐字一致');
  {
    const a = projectSelf(dir);
    const first = fs.readFileSync(selfLogPaths(dir).stateMd, 'utf8');
    const b = projectSelf(dir, { now: 1 });
    const second = fs.readFileSync(selfLogPaths(dir).stateMd, 'utf8');
    ok(a.ok && b.ok && a.hash === b.hash && first === second, '两次投影一致', `${a.hash} vs ${b.hash}`);
  }

  console.log('7) 投影可重建：删掉 state.md 重算，内容一模一样');
  {
    const p = selfLogPaths(dir);
    const before = fs.readFileSync(p.stateMd, 'utf8');
    fs.unlinkSync(p.stateMd);
    const r = projectSelf(dir);
    const after = fs.readFileSync(p.stateMd, 'utf8');
    ok(r.ok && before === after, '删了能长回来且逐字一致');
  }

  console.log('8) 写锁：有人正在投影时，第二个人不许插队');
  {
    const p = selfLogPaths(dir);
    fs.writeFileSync(p.projectLock, JSON.stringify({ pid: 999, at: Date.now() }));
    const r = projectSelf(dir);
    ok(r.ok === false && r.reason === 'locked', '被锁挡住', JSON.stringify(r));
    fs.unlinkSync(p.projectLock);
    ok(projectSelf(dir).ok === true, '锁释放后能继续算');
  }

  console.log('9) 给唤醒的 brief：短、带欠账数');
  {
    appendSelfEvent(dir, { event: 'commitment.made', place: 'group:a', text: '帮他问一嘴锅巴价格' });
    projectSelf(dir);
    const brief = readSelfBrief(dir);
    ok(brief.length > 0 && brief.length <= 620, 'brief 非空且不超 620 字', `长度 ${brief.length}`);
    ok(brief.includes('欠着') || brief.includes('没做完'), 'brief 里提到欠着的事', brief);
  }
  console.log('10) 唤醒注入：自我层那行里真的带上了外面的账');
  {
    const { createWakeSelfLines } = await import('../src/wake/wake-prompt-self.js');
    const wakeSelf = createWakeSelfLines({
      resolveSelfConfig: () => ({ enabled: true }),
      renderSelfBlock: () => '',
      promoteHabits: () => {}, checkDrift: () => {}, readUsage: () => ({}),
      loadExperiences: () => [], resolveExperienceConfig: () => ({}),
      getLastSelfSweepAt: () => Date.now(), setLastSelfSweepAt: () => {},
      resolveEmotionConfig: () => ({}), noteMoodSample: () => {},
      moodBaseline: () => ({ clause: '' }),
      emotionStore: { get: () => null }, emotionKeyOf: () => 'k',
      buildSelfSaidNudge: () => null,
      STATE_DIR: dir, cfg: {}
    });
    const line = wakeSelf.buildSelfMoodLine('private:1');
    ok(line.includes('我自己的账（会话外面记的）'), '注入了「我自己的账」', line);
    ok(line.length < 700, '这行不会太长（不挤预算）', `长度 ${line.length}`);
  }
  console.log('11) 重要度：落库、越界夹紧、没有就不写字段');
  {
    appendSelfEvent(dir, { id: 'w-9', at: 9000, event: 'turn.in', place: 'group:w', text: '很重要', w: 9 });
    appendSelfEvent(dir, { id: 'w-0', at: 9001, event: 'turn.in', place: 'group:w', text: '普通', w: 0 });
    const rows = readSelfEvents(dir, { limit: 0 });
    const a = rows.find((r) => r.id === 'w-9');
    const b = rows.find((r) => r.id === 'w-0');
    ok(a?.w === 5, 'w=9 夹到 5', JSON.stringify(a));
    ok(b && !('w' in b), 'w=0 不写这个字段', JSON.stringify(b));
  }

  console.log('12) 翻账：只回命中的，重要度高的排前面');
  {
    appendSelfEvent(dir, { id: 'q-1', at: 10000, event: 'turn.in', place: 'group:q', text: '锅巴多少钱', w: 1 });
    appendSelfEvent(dir, { id: 'q-2', at: 10001, event: 'turn.in', place: 'private:9', text: '锅巴多少钱，你别忘了', w: 5 });
    appendSelfEvent(dir, { id: 'q-3', at: 10002, event: 'turn.in', place: 'group:q', text: '今天吃鱼' });
    const { searchSelfEvents } = await import('../src/self/self-log.js');
    const hits = searchSelfEvents(dir, { query: '锅巴', limit: 5, now: 10002 });
    const noise = hits.filter((h) => !String(h.text).includes('锅巴'));
    ok(hits.length >= 2 && noise.length === 0, '只回命中的（第 9 组那条也含锅巴，一并回）', hits.map((h) => h.id).join(','));
    ok(hits[0].id === 'q-2', '重要度高的排第一', hits.map((h) => `${h.id}:${h._score}`).join(','));
  }

  console.log('13) 分片滚动：涨过头就滚进 archive，账一条不少');
  {
    const rot = path.join(path.resolve(import.meta.dirname, '..'), 'state', `_selftest-rot-${process.pid}`);
    fs.rmSync(rot, { recursive: true, force: true });
    const cfg = { selfLog: { maxShardBytes: 200 } };
    for (let i = 0; i < 5; i += 1) {
      appendSelfEvent(rot, { id: `r-${i}`, at: 20000 + i, event: 'turn.in', place: 'group:rot', text: '滚动测试'.repeat(5) }, { cfg });
    }
    const p = selfLogPaths(rot);
    const arch = path.join(p.activityDir, 'archive');
    const archFiles = fs.existsSync(arch) ? fs.readdirSync(arch).filter((f) => f.endsWith('.jsonl')) : [];
    const all = readSelfEvents(rot, { limit: 0 });
    ok(archFiles.length >= 1, 'archive 里有滚过去的文件', `实际 ${archFiles.length} 个`);
    ok(all.length === 5, '滚动后读全量仍是 5 条', `实际 ${all.length}`);
    fs.rmSync(rot, { recursive: true, force: true });
  }

  console.log('14) 拖太久的账：brief 里点出来，但 state.md 不掺相对时间');
  {
    const evs = [
      { id: 's-1', ts: 1000, event: 'commitment.made', place: 'group:a', text: '给他发图' }
    ];
    const st = reduceSelf(evs, { now: 1000 + 30 * 3600 * 1000 });
    ok(st.stale.length === 1 && st.stale[0].hours === 30, '30 小时没销算拖着', JSON.stringify(st.stale));
    const stFresh = reduceSelf(evs, { now: 1000 + 3600 * 1000 });
    ok(stFresh.stale.length === 0, '才 1 小时不算拖');
  }
} finally {
  // 留证据，不自动删：让失败现场还能看
  const kept = path.join(path.resolve(import.meta.dirname, '..'), 'state', `_selftest-log-${process.pid}`);
  console.log(`\n临时目录：${kept}`);
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
