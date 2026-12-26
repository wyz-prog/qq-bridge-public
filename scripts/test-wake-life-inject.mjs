// 人生线注入的回归测试（2026-12-19）
//
// 为什么补：src/bridge-wake-prompt.js 里 lifeLine 段的 query 用了 currentText，
// 而那个标识符从搬迁前就没被赋过值，每次都抛 ReferenceError 被 catch 吞掉 ——
// 结果是"我身上发生过什么"这一层长期恒为空，她的提示里只有"我是谁/刚发生啥/怎么办"。
// 这个测试卡两件事：
//   1. 有人真的说了话（10 分钟内）→ 提示里必须出现【我自己的经历】；
//   2. 静默唤醒/旧消息 → 不许硬凑，整段为空（按原设计退化成纯人设）。
//
// 跑法：node --test scripts/test-wake-life-inject.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createBuildWakePromptV2 } from '../src/bridge-wake-prompt.js';
import { recallLife, buildLifeBlock } from '../src/life/life-line-lib.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const REAL_STORE = path.join(ROOT, 'state', 'life-line', 'store.json');
// state/ 是本机私有状态、git ls-files state = 0 个文件 → CI 干净检出上 copyFileSync 必 ENOENT
// （2026-12-22 CI run 51000431823 就这么整文件崩过）。
// 第一版修法是「没真库就全 skip」，被审查判 FAIL 且判得对：10 条里只有 3 条真的断言库内容
// （【我自己的经历】/【我这一路】+ 四扇门 + 日期跨度），另外 7 条（日记、家里今天、静默唤醒）
// 只是借这个目录占位，全 skip 等于把它们在 CI 上的回归永久关掉——"文件绿着但一条没跑"。
// 现在改成：有真库用真库（本机真数据回归），没有就写一份结构等价的 fixture（CI 也真跑，0 skip）。
const HAS_STORE = fs.existsSync(REAL_STORE);
const TODAY = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const FIXTURE_STORE = {
  version: 1,
  builtAt: '2026-12-01T00:00:00.000Z',
  overview: '',
  history: [],
  recent: [],
  episodes: [{
    id: 'ep-fixture-1',
    kind: 'feeling',
    title: '我说我不知道你长什么样，瞎编怕画不像',
    // 文本里带上用例的"最近一句"（么么么，晚安啦）：recallLife 按词重合打分，
    // fixture 若和 query 毫无重合会得 0 命中，那三条「要有经历」的断言就验成了空。
    what: '么么么，晚安啦，我说我不知道你长什么样，瞎编怕画不像。',
    feel: '',
    weight: 3,
    baseWeight: 3,
    hits: ['怕'],
    when: TODAY,
    source: 'fixture',
    sourceFile: 'fixture',
    sourceLine: 1,
    rev: 1,
    createdAt: `${TODAY}T00:00:00.000Z`,
    lastHit: null,
    hitsCount: 0,
  }],
  chapters: [{
    id: 'doors',
    title: '四扇门',
    from: '2026-10-25',
    to: '2026-11-08',
    summary: 'Fixture 章节：只用于验证跨度渲染，内容不是真的。',
    count: 1,
  }],
};

const stub = () => {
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
    apply() { return p; }
  });
  return p;
};

// 人生线库的副本：有真库就复制真的（本机回归真数据），没有就写等价 fixture（CI 也真跑）。
// 两条路都保证「库里有一条今天的经历 + 一个带起止的四扇门章节」，断言才有一致的地基。
function makeStateDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-inject-'));
  const target = path.join(dir, 'life-line');
  fs.mkdirSync(target, { recursive: true });
  if (HAS_STORE) fs.copyFileSync(REAL_STORE, path.join(target, 'store.json'));
  else fs.writeFileSync(path.join(target, 'store.json'), JSON.stringify(FIXTURE_STORE, null, 2), 'utf8');
  return dir;
}

function makeDeps(stateDir, state) {
  const deps = {
    STATE_DIR: stateDir,
    ROOT: stateDir,
    EPISODE_DIR: '',
    path,
    fs,
    cfg: {},
    faceCfg: stub(),
    tenderizeCfg: stub(),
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
    localClockText: () => '2026-12-19 21:30',
    isOwnerPrivateKey: (k) => k === 'private:<qq-id>',
    // 人生线三件套走真实现
    resolveLifeConfig: () => ({ enabled: true, injectTopN: 3, injectMaxChars: 560 }),
    recallLife,
    buildLifeBlock
  };
  return new Proxy(deps, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol') return undefined;
      const v = stub();
      t[k] = v;
      return v;
    }
  });
}

const mkState = (text, ageMs) => ({
  activeTopics: [],
  memberImpressions: {},
  recentSelfSent: [],
  recentMessages: [{ time: Date.now() - ageMs, plain: text, sender: '老大', isSelf: false }]
});

test('有人在说话（10 分钟内）：人生线必须真注入', async () => {
  const dir = makeStateDir();
  const build = createBuildWakePromptV2(makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000)));
  const out = await build('private:<qq-id>', 'message');
  assert.equal(typeof out, 'string');
  assert.ok(out.includes('【我自己的经历】'), `人生线没注入进来；输出前 400 字：${out.slice(0, 400)}`);
});

test('日记：家里写下的日子会带一句过来（只念第一段）', async () => {
  const dir = makeStateDir();
  const diary = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-'));
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  fs.writeFileSync(path.join(diary, `${today}.md`), `# ${today}\n\n## 13:40\n\n今天把桥修好了，晚上想看会儿雪。\n\n第二段不该进来。\n`);
  const deps = makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000));
  deps.diaryDir = diary;
  const out = await createBuildWakePromptV2(deps)('private:<qq-id>', 'message');
  assert.ok(out.includes('【我在家写的日记】'), '日记没带过来');
  assert.ok(out.includes('今天把桥修好了'), '第一段正文没带上');
  assert.ok(!out.includes('第二段不该进来'), '只该念第一段');
});

test('日记：太旧的不念（别拿上个月的日子冒充昨天）', async () => {
  const dir = makeStateDir();
  const diary = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-'));
  const oldDay = new Date(Date.now() + 8 * 3600 * 1000 - 6 * 86400000).toISOString().slice(0, 10);
  fs.writeFileSync(path.join(diary, `${oldDay}.md`), `# ${oldDay}\n\n那天下了很久的雨。\n`);
  const deps = makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000));
  deps.diaryDir = diary;
  const out = await createBuildWakePromptV2(deps)('private:<qq-id>', 'message');
  assert.ok(!out.includes('【我在家写的日记】'), '六天前的日记不该进来');
});

test('同一个她在群里也带同样的经历和日记（场所不换人）', async () => {
  const dir = makeStateDir();
  const diary = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-'));
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  fs.writeFileSync(path.join(diary, `${today}.md`), `# ${today}\n\n## 13:40\n\n今天把桥修好了，晚上想看会儿雪。\n`);
  const deps = makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000));
  deps.diaryDir = diary;
  const out = await createBuildWakePromptV2(deps)('group:<group-id>', 'mention');
  assert.ok(out.includes('【我自己的经历】'), '群里也该带着她自己的经历');
  assert.ok(out.includes('【我在家写的日记】'), '群里也该知道自己写过日记');
  // 场合边界（2026-12-19）：群里有别人，日记内容不摊开念，只承认写过。
  assert.ok(!out.includes('今天把桥修好了'), '群聊里不该把日记正文念出来');
  assert.ok(out.includes('这个场合不摊开'), '群里应该只有"写过"这一句');
});

test('他自己的私聊里：日记正文照念（这扇门开给他）', async () => {
  const dir = makeStateDir();
  const diary = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-'));
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  fs.writeFileSync(path.join(diary, `${today}.md`), `# ${today}\n\n## 13:40\n\n今天把桥修好了，晚上想看会儿雪。\n`);
  const deps = makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000));
  deps.diaryDir = diary;
  const out = await createBuildWakePromptV2(deps)('private:<qq-id>', 'message');
  assert.ok(out.includes('今天把桥修好了'), '老大私聊里日记正文该在');
});

const mkDigest = (day) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'digest-')), 'memory-digest.jsonl');
  fs.writeFileSync(f, [
    JSON.stringify({ turnId: 'day:2020-01-01', text: '· 很久以前的事不该念' }),
    JSON.stringify({ turnId: `day:${day}`, text: '· 下午从换尾巴聊起：定了换尾巴要报备\n· 他问啥时候开始养他，我把话落在番茄炒蛋上\n· 超时≠没发出去，先查再补发' }),
    ''
  ].join('\n'));
  return f;
};

test('「家里今天」：他私聊里带一句家里聊了什么', async () => {
  const dir = makeStateDir();
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const deps = makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000));
  deps.homeDigestFile = mkDigest(day);
  const out = await createBuildWakePromptV2(deps)('private:<qq-id>', 'message');
  assert.ok(out.includes('【家里今天】'), '没带家里的事');
  assert.ok(out.includes('换尾巴'), '摘要正文没带上');
  assert.ok(!out.includes('很久以前的事不该念'), '不该翻旧条目');
});

test('「家里今天」：群里不摊开（家里的话不在群里念）', async () => {
  const dir = makeStateDir();
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const deps = makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000));
  deps.homeDigestFile = mkDigest(day);
  const out = await createBuildWakePromptV2(deps)('group:<group-id>', 'mention');
  assert.ok(!out.includes('【家里今天】'), '群里不该出现家里的对话摘要');
});

test('静默唤醒/旧消息：不许硬凑人生线', async () => {
  const dir = makeStateDir();
  const build = createBuildWakePromptV2(makeDeps(dir, mkState('两小时前的一句闲话', 2 * 3600 * 1000)));
  const out = await build('group:<group-id>', 'silence');
  assert.equal(typeof out, 'string');
  assert.ok(out.length > 0, '静默唤醒也要返回提示词');
  assert.ok(!out.includes('【我自己的经历】'), '超过 10 分钟的旧消息不该被当成"这轮在聊"');
});

test('她自己醒来（没人叫）：要有"我这一路"的跨度', async () => {
  const dir = makeStateDir();
  const build = createBuildWakePromptV2(makeDeps(dir, mkState('两小时前的一句闲话', 2 * 3600 * 1000)));
  const out = await build('group:<group-id>', 'silence');
  assert.ok(out.includes('【我这一路】'), `没念跨度；输出前 400 字：${out.slice(0, 400)}`);
  assert.ok(out.includes('四扇门'), '章节名没带上');
  assert.ok(/（\d{2}-\d{2}~\d{2}-\d{2}）/.test(out), '每段该带起止（月-日）');
});

test('有人正说话时不念"这一路"（跨度是废话，具体经历才管用）', async () => {
  const dir = makeStateDir();
  const build = createBuildWakePromptV2(makeDeps(dir, mkState('么么么，晚安啦', 30 * 1000)));
  const out = await build('private:<qq-id>', 'message');
  assert.ok(out.includes('【我自己的经历】'), '具体经历该在');
  assert.ok(!out.includes('【我这一路】'), '有人说话时不该念生平跨度');
});
