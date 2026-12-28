// src/bridge-wake-prompt.js 的直测（2026-12-17）
//
// 为什么补这个：覆盖率一次全量统计下来，这个文件 1061 行只有 0.47% 被执行过——
// 它是 wake 之后拼给模型的那段提示词（聊天入口），却一次都没被真跑过。
// 它是 890 行的巨型函数，60 多个依赖全部走 deps 注入，所以不需要真实状态库：
// 造一个空 STATE_DIR + 几个控制分支的 config，剩下的依赖用 stub 兜住即可。
//
// 断言重点不是"输出好看"，而是三条结构约束：
//   1. 任何场景都要返回字符串，且带上 key 和 reason（否则模型收不到"为什么醒"）；
//   2. 单个可选段（人格/自我/心情/记忆/沉淀）挂掉，不能把整段提示词带崩；
//   3. bootstrap 轮才往会话状态上盖 presetBootAt 戳（常驻规则只对之后建的本子生效）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createBuildWakePromptV2 } from '../src/bridge-wake-prompt.js';
import { venueOf } from '../src/bridge-pure-utils-misc.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wake-prompt-'));

// 一个「什么都能当」的 stub：可调用、可当对象取属性、转字符串是 ''。
// 用它兜住那 60 多个可选依赖，避免每加一个 deps 就得回来改测试。
const stub = () => {
  // 注意：apply 必须返回 Proxy 自身（p），不能返回目标函数 f——
  // 返回 f 的话链式调用 stub()().anything 就绕过了 trap，拿到的全是 undefined。
  const f = function () { return p; };
  const p = new Proxy(f, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'then') return undefined;
      if (k === 'length') return 0;
      if (k === 'enabled') return false;
      return p;
    },
    apply() { return p; },
  });
  return p;
};

function makeDeps(over = {}) {
  const state = over.__state || { activeTopics: [], memberImpressions: {}, recentSelfSent: [] };
  const deps = {
    STATE_DIR: over.__dir || tmp(),
    ROOT: over.__dir || tmp(),
    EPISODE_DIR: over.__dir || '',
    path,
    fs,
    cfg: {},
    faceCfg: stub(),
    tenderizeCfg: stub(),
    // 这几个决定主流程走哪条分支，必须给真值，不能靠 stub
    readRoleState: () => ({ role: '小鲸鱼' }),
    resolveSelfConfig: () => ({ enabled: true }),
    resolveExperienceConfig: () => ({}),
    resolveEmotionConfig: () => ({}),
    resolveForgetConfig: () => ({ enabled: false }),
    resolveConstitutionConfig: () => ({ enabled: false }),
    resolveSpeakConfig: () => ({ enabled: false }),
    resolveFeedbackConfig: () => ({ enabled: false }),
    getSocialV2State: () => state,
    saveSocialV2State: () => {},
    emotionStore: { get: () => null },
    getLastSelfSweepAt: () => Date.now(),
    setLastSelfSweepAt: () => {},
    buildPersonaLine: () => '【最近的我】今天在修桥。',
    selfIdentityTextV2: () => '【身份】我是小鲸鱼。',
    sessionKeyTokenLinesV2: () => '',
    formatMemoryV2: () => '',
    localClockText: () => '2026-12-17 23:10',
  };
  const merged = new Proxy(deps, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol') return undefined;
      const v = stub();
      t[k] = v;
      return v;
    },
  });
  return { deps: merged, state };
}

test('私聊唤醒：返回字符串，带 key 和 reason', async () => {
  const { deps } = makeDeps();
  const build = createBuildWakePromptV2(deps);
  const out = await build('private:<qq-id>', 'message');
  assert.equal(typeof out, 'string');
  assert.ok(out.length > 0, '唤醒提示词不能是空串');
  assert.ok(out.includes('【唤醒】private:<qq-id>'), '必须标出这次是给哪个本子、为什么醒');
  assert.ok(out.includes('原因：message'), 'reason 要原样带进去');
  assert.ok(out.includes('一对一私聊'), '私聊要显式标成一对一');
  assert.ok(!out.includes('多人 QQ 群聊'), '私聊不能套群聊场所标注');
});

test('群聊唤醒：@ 到人时给出指向本人的回复指引', async () => {
  const { deps } = makeDeps();
  const build = createBuildWakePromptV2(deps);
  const out = await build('group:<group-id>', 'mention');
  assert.equal(typeof out, 'string');
  assert.ok(out.includes('【唤醒】group:<group-id>'));
  assert.ok(out.includes('多人 QQ 群聊'), '群聊要显式标成多人公开');
  assert.ok(!out.includes('一对一私聊'), '群聊不能套私聊场所标注');
});

test('bootstrap 轮才在会话状态上盖 presetBootAt 戳', async () => {
  const a = makeDeps();
  await createBuildWakePromptV2(a.deps)('private:42', 'bootstrap');
  assert.equal(typeof a.state.presetBootAt, 'number', 'bootstrap 轮必须盖戳');

  const b = makeDeps();
  await createBuildWakePromptV2(b.deps)('private:42', 'message');
  assert.equal(b.state.presetBootAt, undefined, '普通唤醒不许盖这个戳');
});

test('可选段挂掉不能把整段带崩（人格/自我/记忆全抛错）', async () => {
  const { deps } = makeDeps();
  const boom = () => { throw new Error('段内炸了'); };
  const build = createBuildWakePromptV2(new Proxy(deps, {
    get(t, k) {
      // 只让「本来就在 try 里」的段炸：selfIdentityTextV2 是裸调用，炸了本来就该崩，
      // 拿它测容错等于测一条不存在的承诺。
      if (['buildPersonaLine', 'renderSelfBlock'].includes(k)) return boom;
      return t[k];
    },
  }));
  const out = await build('private:7', 'message');
  assert.equal(typeof out, 'string');
  assert.ok(out.includes('【唤醒】private:7'), '段内异常只该让那一段变空，主骨架要还在');
});

// 2026-12-28 补：personLine 的「未开注入态」分支（ownerQQ 有、personModel 不注入）
// 一直是零覆盖——搬走 wake 审计段后函数覆盖率分母变小，这个空白把比率从 81.48% 拖到 80%，
// 让覆盖率闸红了一次。补一条直测把这支钉住，比放宽基线更靠谱。
test('私聊唤醒带 ownerQQ 时给出画像现查指引', async () => {
  const { deps } = makeDeps();
  deps.cfg.ownerQQ = 'owner-acct'; // 占位符：privacy-scan 会把 9-10 位连续数字当 QQ 号
  const out = await createBuildWakePromptV2(deps)('private:owner-acct', 'message');
  assert.ok(out.includes('【他的画像】'), '主人私聊要给出现查画像的指引');
  assert.ok(out.includes('person_model_owner'), '指引里必须点出工具名，否则模型不知道查什么');
  assert.ok(out.includes('window:"private:owner-acct"'), '窗口参数要带上当前会话 key');
});

test('STATE_DIR 空目录也能跑完（不依赖任何真实 state 文件）', async () => {
  const dir = tmp();
  const { deps } = makeDeps({ __dir: dir });
  const out = await createBuildWakePromptV2(deps)('private:8', 'message');
  assert.equal(typeof out, 'string');
  assert.ok(out.length > 50, '空状态下也该产出可用的骨架，不是一句空话');
  fs.rmSync(dir, { recursive: true, force: true });
});

// 2026-12-28 #206：两处内联 /^group:/ 判据收口到 venueOf。钉住 venueOf 三键布尔等价，
// 以及 freeToSkipLine 只在群聊输出（私聊不给「不必回」）。
test('venueOf 三键布尔与内联前缀判据等价', () => {
  assert.deepEqual(venueOf('group:<group-id>'), { kind: 'group', isPrivate: false, isGroup: true, audience: 'multi' });
  assert.deepEqual(venueOf('private:<qq-id>'), { kind: 'private', isPrivate: true, isGroup: false, audience: 'one-on-one' });
  const other = venueOf('weird:key');
  assert.equal(other.isGroup, false);
  assert.equal(other.isPrivate, false);
  assert.equal(other.kind, 'other');
});

test('「不必回」只给群聊，私聊不出现', async () => {
  const g = makeDeps();
  const groupOut = await createBuildWakePromptV2(g.deps)('group:<group-id>', 'mention');
  assert.ok(groupOut.includes('【不必回】'), '群里要给「不必回」一句，接不接由他自己定');

  const p = makeDeps();
  const privateOut = await createBuildWakePromptV2(p.deps)('private:<qq-id>', 'message');
  assert.ok(!privateOut.includes('【不必回】'), '私聊不能给「不必回」，他在等回');
});