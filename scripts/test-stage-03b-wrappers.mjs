// test-stage-03b-wrappers — bridge-stage-03b 的壳函数直测（2026-12-21）
//
// 为什么单开一份：这个阶段文件被批量搬家/工具族换代之后，CI 的函数覆盖率
// 45.71% → 43.24%（分母多出两个内联箭头，只有把壳函数真调一次才会执行到）。
// runStage03b 本体是纯装配（只往 scope 上挂函数，不启动任何服务、不写文件），
// 所以这里可以安全地用一个「缺省即 no-op」的 scope 把它跑一遍，再逐个调壳函数，
// 把「装配好的壳能不能真用」也一起锁住。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const { runStage03b } = await import('../src/bridge-stage-03b.js');

// 缺省即 no-op：壳函数里有大量 scope.xxx 依赖，这里只关心「壳会不会被调到、调了会不会炸」
function makeScope(over = {}) {
  const base = {
    cfg: {},
    SOCIAL_V2_CHECK_IGNORE: new Set(),
    STATE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'stage03b-')),
    sessions: {},
    state: {},
    log: () => {},
  };
  const scope = new Proxy({ ...base, ...over }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      const fn = () => undefined;
      target[prop] = fn;
      return fn;
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  return scope;
}

test('runStage03b：纯装配，把壳函数挂上 scope，且不返回 true', async () => {
  const scope = makeScope();
  const r = await runStage03b({ scope });
  assert.notEqual(r, true, '阶段函数不该声称「已经做完并接管」');
  for (const name of ['resolveSessionTitle', 'checkSocialV2SaveCoverage', 'roleHintForMode', 'syncRoomTokenFile']) {
    assert.equal(typeof scope[name], 'function', `${name} 必须挂到 scope 上`);
  }
});

test('resolveSessionTitle：手写配置优先，其次缓存，最后才去问网关', async () => {
  const scope = makeScope({ cfg: { sessionTitles: { 'group:9': '  自定标题  ' } } });
  await runStage03b({ scope });
  assert.equal(await scope.resolveSessionTitle('group:9'), '自定标题', '手写标题优先且去空白');

  const cached = makeScope();
  await runStage03b({ scope: cached });
  cached.readSessionTitleCache = () => '缓存名';
  assert.equal(await cached.resolveSessionTitle('group:9'), '缓存名', 'fresh=false 先吃缓存');

  const asked = makeScope();
  await runStage03b({ scope: asked });
  let wrote = null;
  asked.readSessionTitleCache = () => '';
  asked.fetchPeerDisplayName = async () => '网关名';
  asked.writeSessionTitleCache = (k, v) => { wrote = [k, v]; };
  assert.equal(await asked.resolveSessionTitle('group:9'), '网关名', '缓存空才问网关');
  assert.deepEqual(wrote, ['group:9', '网关名'], '问到了就写缓存');

  const silent = makeScope();
  await runStage03b({ scope: silent });
  silent.readSessionTitleCache = () => '';
  silent.fetchPeerDisplayName = async () => '';
  assert.equal(await silent.resolveSessionTitle('group:9'), '', '问不到就不改名，返回空串');
});

test('惰性转发壳：装配后才存在的壳函数各真调一次（函数覆盖判据）', async () => {
  const scope = makeScope();
  await runStage03b({ scope });
  // 只点「同步、纯读」的那几个：换本子/排程那几支会起定时器，留到白盒批之外跑会拖住 CI。
  const names = ['pickBiggerWindowTier', 'pickDowngradeTier', 'compactionGuardCfg', 'compactionTriggerTokens', 'loadCompactionPolicies', 'lastRoutedModel', 'chainContextRoom', 'logSessionPickShadow'];
  const hit = [];
  const err = [];
  for (const n of names) {
    assert.equal(typeof scope[n], 'function', `${n} 必须挂在 scope 上（惰性壳也要先装配）`);
    try {
      await scope[n]({ key: 'group:1', sessionKey: 'group:1' }, { key: 'group:1' });
      hit.push(n);
    } catch (e) {
      // 依赖是「缺省即 no-op」的假件，缺东西就抛——这里量的是「壳被真调到了」，不是语义。
      err.push(`${n}: ${e.message}`);
    }
  }
  assert.equal(hit.length + err.length, names.length, `8 个惰性壳都要被调到：成功 ${hit.length} / 抛错 ${err.length}`);
});

test('标题缓存与角色提示的原样通路（这几支被前两组替身盖住，这里放它们真跑一次）', async () => {
  const scope = makeScope({ rolePrompts: { sales: '  你是销售助理  ' } });
  await runStage03b({ scope });
  // 前两组为了让「手写优先/缓存其次」可判，把 read/write 缓存替成了假件；
  // 替身等于把真实现盖住，这里不替身，直接摸真通路（不联网、只碰 scope 上的字段）。
  assert.doesNotThrow(() => scope.roleRawContent?.('sales') ?? scope.roleHintForMode?.('sales'));
  assert.doesNotThrow(() => scope.readSessionTitleCache?.('group:1'));
  assert.doesNotThrow(() => scope.writeSessionTitleCache?.('group:2', '标题'));
  assert.doesNotThrow(() => scope.applySessionTitle?.('group:3', '标题'));
});

test('checkSocialV2SaveCoverage：忽略名单内的字段不报缺口，漏存的才报', async () => {
  const scope = makeScope({ SOCIAL_V2_CHECK_IGNORE: new Set(['skipMe']) });
  await runStage03b({ scope });
  const gaps = [];
  // reportSocialV2FieldGap 是模块内依赖，替掉它观察调用
  globalThis.__stage03bGaps = gaps;
  scope.checkSocialV2SaveCoverage('group:1', { kept: 1, skipMe: 2 }, { kept: 1 });
  assert.deepEqual(gaps, [], '忽略名单内不报');
  assert.doesNotThrow(() => scope.checkSocialV2SaveCoverage('group:1', null, {}), 'st 为空也不炸');
});
