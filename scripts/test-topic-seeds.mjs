// 旧事素材挑选：真实生活线条目 → 一句可提的旧事；重复讲过的要排掉
import { pickLifeSeed } from '../src/topic-freshness.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => { if (c) { pass += 1; console.log(`✓ ${n}`); } else { fail += 1; console.log(`✗ ${n} ${e}`); } };

const nowIso = new Date().toISOString();
const fake = (episodes) => (stateDir) => ({ episodes });

// 1) 有素材就挑得出来，且带日期、标注别当今天的事
const seed = pickLifeSeed({
  stateDir: 'x',
  recentTexts: [],
  loadLife: fake([
    { id: 'ep-1', what: '我说我不知道你长什么样，瞎编怕画不像。', weight: 3, when: '2026-10-25' },
    { id: 'ep-2', what: '嗯。', weight: 3, when: '2026-11-01' }
  ])
});
ok('挑出旧事素材', !!seed && seed.id === 'ep-1', JSON.stringify(seed));
ok('带日期且不许假装是今天', !!seed && seed.text.includes('2026-10-25') && seed.text.includes('别假装是今天刚发生的'));

// 2) 她最近就在讲这件事 → 不许再挑（等于逼她复述）
const seed2 = pickLifeSeed({
  stateDir: 'x',
  recentTexts: ['我不知道你长什么样，瞎编怕画不像'],
  loadLife: fake([{ id: 'ep-1', what: '我说我不知道你长什么样，瞎编怕画不像。', weight: 3, when: '2026-10-25' }])
});
ok('刚讲过的事不挑', seed2 === null);

// 3) 权重太低 / 太旧 / 最近刚被提到过，都排除
ok('权重低不挑', pickLifeSeed({ stateDir: 'x', loadLife: fake([{ id: 'a', what: '我说了句很长的话在这里', weight: 1, when: '2026-12-01' }]) }) === null);
ok('太旧不挑', pickLifeSeed({ stateDir: 'x', loadLife: fake([{ id: 'b', what: '我说了句很长的话在这里', weight: 3, when: '2024-01-01' }]) }) === null);
ok('刚被提到过不挑', pickLifeSeed({ stateDir: 'x', loadLife: fake([{ id: 'c', what: '我说了句很长的话在这里', weight: 3, when: '2026-12-01', lastHit: nowIso }]) }) === null);

// 4) 读不到生活线不炸、返回 null（回落泛角度）
ok('无 store 返回 null', pickLifeSeed({ stateDir: 'x', loadLife: () => { throw new Error('boom'); } }) === null);
ok('空 episodes 返回 null', pickLifeSeed({ stateDir: 'x', loadLife: fake([]) }) === null);

// 5) 真跑一次本地 store，确认字段对得上（不对就说明库里结构变了）
try {
  const lib = await import('../src/life/life-line-lib.js');
  const real = pickLifeSeed({ stateDir: 'state', loadLife: lib.loadLife });
  ok('真实生活线能取到素材', !!real && !!real.text, JSON.stringify(real && { id: real.id, when: real.when }).slice(0, 120));
  console.log('   样例：', real ? real.text.slice(0, 90) : '(无，全部被过滤)');
} catch (e) {
  ok('真实生活线能取到素材', false, e.message);
}

console.log(`\n旧事素材：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);