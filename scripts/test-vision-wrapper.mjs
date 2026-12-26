// 「✓ 识图」按钮联动回归测试（2026-11-05 晚 · 用户澄清后重做）
//
// 守的是什么：用户要的是 DSH 桌面版 dsh-vision-router 输入框旁那个「👁 识图 ✓」
// 开关，在模型链切到看不见图的档时自动勾上 —— 不是换模型、也不是 Agnes 转述。
// 插件给每个 live provider 注册 `<provider>-vision` twin route，selectModel 过去
// 就等于勾上按钮。最容易坏的地方：白名单档被误切、twin 不存在时没回退、
// 归因被记成 `<x>-vision` 这个假档（模型链隔离会统计到一个根本不存在的档）。
//
// 做法照本仓库惯例：从 bridge.js 按行原样切函数段 + new Function 注入 stub，
// 跑的是线上同一份实现，不手抄逻辑。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { readBridgeSource } from './lib/bridge-source.mjs';
import { createVisionWrapperApplier } from '../src/bridge-vision-wrapper.js';
import { createModelApplier } from '../src/bridge-model-applier.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = readBridgeSource();

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  // 函数体左括号必须取「参数表之后」那个：2026-11-17 ensureChatModel 多了 `opts = {}`，
  // 直接找第一个 `{` 会命中默认参数里的空对象，depth 立刻配平 → 切出一个半截函数。
  const bodyBrace = source.indexOf(') {', start);
  let depth = 0;
  let end = -1;
  for (let i = bodyBrace > 0 ? bodyBrace + 2 : source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  assert.ok(end > 0, `${signature} 大括号不配对`);
  return source.slice(start, end);
}

// VISION_WRAPPER 是 IIFE，大括号配平会在 `})();` 前收尾，用下一个 const 当边界。
// 【2026-12-19】拆分后这行在 src/bridge-stage-08.js 里是 `scope.VISION_WRAPPER = (() => {`，
// 原来写死 `const VISION_WRAPPER = ...` → 永远找不到。只锚名字，前缀随拆分变。
const wStart = src.indexOf('VISION_WRAPPER = (() => {');
assert.ok(wStart > 0, '源码里找不到 VISION_WRAPPER');
const wEnd = src.indexOf('VISION_MODEL_FALLBACK =', wStart);
assert.ok(wEnd > wStart, '源码里找不到 VISION_MODEL_FALLBACK');
// 【2026-12-19】拆分后这两行在 src/bridge-stage-08.js 的 wiring 里，前缀是 `scope.`；
// 沙箱没有 scope 对象，切片时剥掉前缀，语义不变（scope 只是外层闭包载体）。
const deScope = (s) => s.replace(/\bscope\./g, '');
const wrapperConstSrc = deScope(src.slice(wStart, wEnd));
const fallbackLine = deScope(src.slice(wEnd, src.indexOf('\n', wEnd)));
// 否定缓存（2026-11-15）：visionWrapperFor 现在会读这个 Set，注入时必须一起带上，
// 否则每个用例都会 ReferenceError。取整行就够了（一行一个声明）。
// 2026-12-15 修：状态搬进了 APP_STATE.media（app-state.js），bridge.js 里只剩别名。
// 沙箱里没有 APP_STATE，所以按「新声明一个空 Set」注入 —— 语义等价（都是空的否定缓存）。
// 【2026-12-19】拆分后别名不再写 `APP_STATE.media.…`，而是各模块 `deps.VISION_TWIN_MISSING` 注入
// （真身是 src/app-state.js 的 `VISION_TWIN_MISSING: new Set()`）。两种写法都认。
const missingIdx = Math.max(
  src.indexOf('VISION_TWIN_MISSING = deps.VISION_TWIN_MISSING'),
  src.indexOf('VISION_TWIN_MISSING = APP_STATE.media.VISION_TWIN_MISSING'),
);
assert.ok(missingIdx > 0, '源码里找不到 VISION_TWIN_MISSING 别名声明（应经 deps / APP_STATE.media 指向共享 Set）');
const twinMissingSrc = 'const VISION_TWIN_MISSING = new Set();';
const wrapperFnSrc = sliceFunction(src, 'function visionWrapperFor(picked) {');
// 2026-11-17：ensureChatModel 多了 opts（needVision：本轮要真看图时改用 pickVisionTier 挑的档）。
// 沙箱里 pickVisionTier 只在这个分支被调用，给个桩即可；用例都不传 opts，走原路径。
const chatModelSrc = sliceFunction(src, 'async function ensureChatModel(sessionId, key = null, opts = {}) {');

const WHITELIST = ['bailian/deepseek-v4.1-flash'];
const modelSeesImages = (provider, model) => WHITELIST.includes(`${provider}/${model}`) || WHITELIST.includes(String(model));

/** 造线上同一份判定函数（cfg 可换，用来测安全阀）。 */
function makeJudge(cfg) {
  // 2026-12-03 源码 visionWrapperFor 新增引用 VISION_BLIND_TIERS（失明档黑名单）。
  // 本组用例不涉及失明档，注入空 Set；如需测失明档可在此传具体集合。
  const f = new Function('cfg', 'modelSeesImages', 'VISION_BLIND_TIERS',
    `${wrapperConstSrc}\n${fallbackLine}\n${twinMissingSrc}\n${wrapperFnSrc}\nreturn { VISION_WRAPPER, VISION_MODEL_FALLBACK, VISION_TWIN_MISSING, visionWrapperFor };`);
  return f(cfg, modelSeesImages, new Set());
}

const cfgOn = (extra = {}) => ({
  socialV2: { media: { visionWrapper: { enabled: true, routeSuffix: '-vision', ...extra } } },
});

console.log('\n[1] 判定：看不见图的档才切 twin，看得见的档不切');
{
  const j = makeJudge(cfgOn());
  check('zhipu/glm-4.5-flash → zhipu-vision', () => {
    assert.strictEqual(j.visionWrapperFor({ provider: 'zhipu', model: 'glm-4.5-flash' }), 'zhipu-vision');
  });
  check('hfapi/hy3 → hfapi-vision', () => {
    assert.strictEqual(j.visionWrapperFor({ provider: 'hfapi', model: 'hy3' }), 'hfapi-vision');
  });
  check('modelscope 模型名自带斜杠不受影响', () => {
    assert.strictEqual(j.visionWrapperFor({ provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' }), 'modelscope-vision');
  });
  check('白名单档 bailian/deepseek-v4.1-flash → null（能直读图，别多此一举）', () => {
    assert.strictEqual(j.visionWrapperFor({ provider: 'bailian', model: 'deepseek-v4.1-flash' }), null);
  });
  check('inherit → null（模型由 DSH 决定，桥接不插手）', () => {
    assert.strictEqual(j.visionWrapperFor({ inherit: true }), null);
  });
  check('target=null → null', () => {
    assert.strictEqual(j.visionWrapperFor(null), null);
  });
  check('已经是 zhipu-vision → null（不二次加后缀）', () => {
    assert.strictEqual(j.visionWrapperFor({ provider: 'zhipu-vision', model: 'glm-4.5-flash' }), null);
  });
  check('否定缓存按 provider/model 精确生效，不误伤同一 provider 的其它档', () => {
    const j2 = makeJudge(cfgOn());
    j2.VISION_TWIN_MISSING.add('router/loomy-glm');
    assert.strictEqual(j2.visionWrapperFor({ provider: 'router', model: 'loomy-glm' }), null);
    assert.strictEqual(j2.visionWrapperFor({ provider: 'router', model: 'other-glm' }), 'router-vision',
      'wrappedProviders 支持只包某几个模型，键必须是 provider/model 而不是 provider');
  });
}

console.log('\n[2] 安全阀：配置缺字段/没开一律不切，回退只需改配置');
{
  check('media 里没写 visionWrapper → enabled=false', () => {
    const j = makeJudge({ socialV2: { media: {} } });
    assert.strictEqual(j.VISION_WRAPPER.enabled, false);
    assert.strictEqual(j.visionWrapperFor({ provider: 'zhipu', model: 'glm-4.5-flash' }), null);
  });
  check('enabled 写成字符串 "true" 不生效（只认布尔 true）', () => {
    const j = makeJudge(cfgOn({ enabled: 'true' }));
    assert.strictEqual(j.visionWrapperFor({ provider: 'zhipu', model: 'glm-4.5-flash' }), null);
  });
  check('enabled=false → 全档不切', () => {
    const j = makeJudge(cfgOn({ enabled: false }));
    assert.strictEqual(j.visionWrapperFor({ provider: 'hfapi', model: 'hy3' }), null);
  });
  check('自定义 routeSuffix 生效', () => {
    const j = makeJudge(cfgOn({ routeSuffix: '-eye' }));
    assert.strictEqual(j.visionWrapperFor({ provider: 'zhipu', model: 'glm-4.5-flash' }), 'zhipu-eye');
  });
  check('visionModelFallback 缺省 false（用户明令不换模型）', () => {
    assert.strictEqual(makeJudge(cfgOn()).VISION_MODEL_FALLBACK, false);
  });
}

console.log('\n[3] 行为：ensureChatModel 真的会切 twin，且归因记原档');
{
  function makeChat({ picked = { provider: 'zhipu', model: 'glm-4.5-flash', effort: 'low', source: 'chain[0]' }, wrapperFails = false, wrapperError = null, wrapperEffortFails = false, wrapperFor = null, twinMissing = null } = {}) {
    const calls = [];
    const logs = [];
    const throttled = [];
    const api = {
      sessions: {
        selectModel: async (args) => {
          calls.push(args);
          if (wrapperFails && args.provider.endsWith('-vision')) throw new Error(wrapperError || 'session/model-unavailable: zhipu-vision');
          // 2026-11-05 23:06 线上实录：modelscope-vision 的 twin 不吃 reasoningEffort。
          if (wrapperEffortFails && args.provider.endsWith('-vision') && args.reasoningEffort != null) {
            throw new Error('session.selectModel failed: session/model-unavailable: provider "zhipu-vision" does not support reasoning effort "low"');
          }
          return { result: { ok: true, value: { selected: { provider: args.provider, model: args.model, reasoningEffort: args.reasoningEffort } } } };
        },
      },
    };
    const unwrap = (p, what) => {
      if (p && p.result && p.result.ok === false) throw new Error(`${what}: ${p.result.error?.message ?? 'failed'}`);
      return p.result ? p.result.value : p;
    };
    const modelAppliedSessions = new Map();
    const sessionModelCache = new Map();
    const sessionOnVisionModel = new Map();
    const VISION_TWIN_MISSING = twinMissing || new Set();
    const wrapperForFn = wrapperFor || ((p) => {
      if (!p || p.inherit) return null;
      const prov = String(p.provider || '');
      return prov.endsWith('-vision') ? null : `${prov}-vision`;
    });
    // 【2026-12-19】切 twin 与主循环已分别搬进 src/bridge-vision-wrapper.js / bridge-model-applier.js。
    // 直接装配线上工厂（而不是给 ensureChatModel 补无穷桩），行为口径与搬迁前完全一致。
    const stubLog = (m) => logs.push(m);
    const stubThrottled = (k, ms, m) => throttled.push(m);
    const stubWriteBaseline = () => {};
    const stubReadCache = new Map();
    const stubSleep = async () => {};
    const applyVisionWrapper = createVisionWrapperApplier({
      visionWrapperFor: wrapperForFn, unwrap, api, modelAppliedSessions, modelSelectionEpoch: 1,
      sessionModelCache, writeAppliedBaseline: stubWriteBaseline, sessionModelReadCache: stubReadCache,
      sessionOnVisionModel, sessionStickyVision: new Map(), log: stubLog, logThrottled: stubThrottled, VISION_TWIN_MISSING,
    });
    const applyModel = createModelApplier({
      unwrap, api, modelAppliedSessions, modelSelectionEpoch: 1, sessionModelCache,
      writeAppliedBaseline: stubWriteBaseline, sessionModelReadCache: stubReadCache, sessionOnVisionModel,
      sessionStickyVision: new Map(), resolveModelChain: () => [{ ...picked }], log: stubLog, logThrottled: stubThrottled, sleep: stubSleep,
    });
    const f = new Function(
      'resolveSessionModel', 'modelAppliedSessions', 'modelSelectionEpoch', 'api', 'unwrap',
      'sessionModelCache', 'sessionOnVisionModel', 'log', 'logThrottled', 'sleep', 'visionWrapperFor',
      'VISION_TWIN_MISSING', 'pickVisionTier', 'kindOfKey',
      // 2026-12-01：ensureChatModel 还会先看有没有手钉档（manualPinOf，bridge 内部函数，
      // 读 state/manual-pins.json）。本文件只抽 ensureChatModel 一块，这个自由变量要显式给桩：
      // 桩成「没钉档」，让用例继续测自动切 twin 那条路，不碰真实 pin 文件。
      'manualPinOf', 'sessionStickyVision', 'VISION_WRAPPER', 'VISION_PROVEN_TWINS', 'VISION_PREWARM_MAX_CTX', 'STICKY_VISION_MAX_MS', 'recentBadCount', 'writeAppliedBaseline', 'sessionModelReadCache', 'detectManualModelChange', 'currentContextTokens', 'tierHealth', 'HEALTH_UPGRADE_BLOCK_MS',
      // 【2026-12-19】ensureChatModel 搬进 src/bridge-chat-model-ensure.js 后新增
      // getPickVisionForTurn()(...) 取「这一轮用哪档」；这里桩成「就用 resolveSessionModel 的结果」，
      // 与搬出前的行为等价（本用例只验 twin 包装，不验手钉/粘滞选档）。
      'getPickVisionForTurn', 'getApplyVisionWrapper', 'getApplyModel', 'getModelSelectionEpoch', 'reconcileDynamicTier',
      // 同一文件里同批注入：预发预检 smartRegulate（桩成空操作）与 getCfg（读会话配置，桩成空配置）。
      'smartRegulate', 'getCfg',
      // 2026-12-01：ensureChatModel 切 twin 成功后会调 writeAppliedBaseline / 清 sessionModelReadCache。
      // 这两个是 bridge 顶层的东西，单函数截取时不存在 → try 里抛 ReferenceError 被当成「孪生不可用」，
      // 于是每条用例都掉进「twin 失败退回普通档」分支（10 条断言连锁红，日志里却一条都不打）。
      // 桩：基线不落盘、读缓存不真删，只验证「成功路径真的走通了」。
      `${chatModelSrc}\nreturn { ensureChatModel };`
    );
    const mod = f(
      () => ({ ...picked }), modelAppliedSessions, 1, api, unwrap,
      sessionModelCache, sessionOnVisionModel,
      (m) => logs.push(m), (k, ms, m) => throttled.push(m), async () => {},
      // 2026-12-01：桩要跟真 visionWrapperFor 同语义 —— 已经是 `<x>-vision` 的不再包一层，
      // 否则预切路径（12-29 起读 visionWrapperFor 直接拿孪生名）会得到 zhipu-vision-vision，
      // 一路 selectModel 失败。原来桩无条件拼后缀，是 12-01 起 12 条断言连锁红的根。
      wrapperFor || ((p) => {
        if (!p || p.inherit) return null;
        const prov = String(p.provider || '');
        return prov.endsWith('-vision') ? null : `${prov}-vision`;
      }),
      VISION_TWIN_MISSING,
      () => null, // needVision 分支才调用，本文件不传 opts
      // 2026-11-20：ensureChatModel 用 kindOfKey(key) 判断群聊不切 twin，沙箱要跟着注入
      (k) => (String(k || '').startsWith('group:') ? 'group' : 'private'),
      () => null,
      new Map(), // sessionStickyVision：会话粘的视图片位表（顶层 const，单函数截取时缺失）
      { enabled: true, suffix: '-vision' }, // VISION_WRAPPER（依赖 cfg 的 IIFE，桩成默认后缀）
      // VISION_PROVEN_TWINS：源码默认只有 router-vision/loomy-glm，真实白名单（config）现在换成了
      // 免费聚合档（our-free-model-vision / qoder-vision，2026-11-29 起）。本文件测的是「切 twin 的机制」，
      // 不该被某一天的配置绑死 → 桩里同时放逻辑默认值和用例要用的档，配置是否合理由 [config] 那条单独看。
      ['router-vision/loomy-glm', 'zhipu-vision/glm-4.5-flash', 'our-free-model-vision/kilo-auto/free'],
      // 2026-12-01：这里必须给 -1，不能给 0。源码判据是 `preCtx <= VISION_PREWARM_MAX_CTX`，
      // 而 preCtx 兜底就是 0 —— 桩成 0 等于「永远预切」，于是首例不再走「首次带图才切」的老路径，
      // 12 条断言连锁红。给 -1 才是真的关掉预切（本文件测的是那条老路径；预切另有用例）。
      -1,
      6 * 3600 * 1000, // STICKY_VISION_MAX_MS：粘住时长给足，测试里不因超时松手
      () => 0, // recentBadCount：近期坏档计数（bridge 内部函数），桩成 0 = 没有坏档要跳过
      () => {}, // writeAppliedBaseline：成功切档后的基线落盘（不写盘）
      new Map(), // sessionModelReadCache：会话模型读缓存（顶层 Map，成功切档后要 delete）
      async () => {}, // detectManualModelChange：手动换模型检测（不碰 state/manual-pins.json）
      () => 0, // currentContextTokens：当前上下文 token 数，桩 0（预切已用 -1 关掉）
      new Map(), // tierHealth：档位健康账本（顶层 Map）
      30 * 60_000, // HEALTH_UPGRADE_BLOCK_MS：同源码默认
      () => (o) => o.picked, // getPickVisionForTurn：桩成「沿用 resolveSessionModel 的选档」（见形参注释）
      () => applyVisionWrapper,
      () => applyModel,
      () => 1, // getModelSelectionEpoch：本用例只验切档路径
      async (p) => p, // reconcileDynamicTier：动态目录对账（不动真目录）
      () => {}, // smartRegulate：发送前预检，本用例不验
      () => ({}) // getCfg：只用于把 cfg 传给上面的选档器桩
    );
    return { ...mod, calls, logs, throttled, modelAppliedSessions, sessionModelCache, sessionOnVisionModel, VISION_TWIN_MISSING };
  }

  const h = makeChat();
  const r1 = await h.ensureChatModel('s1', 'private:user');
  check('首次应用：selectModel 打到 zhipu-vision（= 勾上「✓ 识图」）', () => {
    assert.strictEqual(r1, 'applied');
    assert.strictEqual(h.calls.length, 1, `实际 ${h.calls.length} 次`);
    assert.strictEqual(h.calls[0].provider, 'zhipu-vision');
    assert.strictEqual(h.calls[0].model, 'glm-4.5-flash', '模型不变，只是加了识图包装，没换模型');
  });
  check('归因缓存记的是原档 zhipu，不是假档 zhipu-vision', () => {
    const c = h.sessionModelCache.get('s1');
    assert.strictEqual(c?.provider, 'zhipu');
    assert.strictEqual(c?.model, 'glm-4.5-flash');
  });
  check('日志里写明「已打开 ✓ 识图」', () => {
    assert.ok(h.logs.some((l) => l.includes('已打开「✓ 识图」')), h.logs.join(' | '));
  });
  const r2 = await h.ensureChatModel('s1', 'private:user');
  check('同一档第二次唤醒不重复 selectModel（判重仍按原档签名）', () => {
    assert.strictEqual(r2, 'applied');
    assert.strictEqual(h.calls.length, 1);
  });

  const f = makeChat({ wrapperFails: true });
  const r3 = await f.ensureChatModel('s2', 'private:user');
  check('twin route 不存在 → 自动退回普通档，会话不挂', () => {
    assert.strictEqual(r3, 'applied');
    assert.ok(f.calls.length >= 2, `实际 ${f.calls.length} 次`);
    assert.strictEqual(f.calls[0].provider, 'zhipu-vision');
    assert.strictEqual(f.calls[1].provider, 'zhipu', '第二发必须回到原档');
    assert.ok(f.throttled.some((l) => l.includes('识图 route')), '失败要节流记录，别刷屏');
  });

  const d = makeChat({ wrapperFor: () => null });
  await d.ensureChatModel('s3', 'private:user');
  check('直读档（visionWrapperFor 返回 null）→ 只发普通档一次', () => {
    assert.strictEqual(d.calls.length, 1);
    assert.strictEqual(d.calls[0].provider, 'zhipu');
  });

  const e = makeChat({ wrapperEffortFails: true });
  const r4 = await e.ensureChatModel('s4', 'private:user');
  check('twin 不吃 reasoningEffort → 去掉参数再试一次，识图照样打开', () => {
    assert.strictEqual(r4, 'applied');
    assert.strictEqual(e.calls.length, 2, `实际 ${e.calls.length} 次`);
    assert.strictEqual(e.calls[0].provider, 'zhipu-vision');
    assert.strictEqual(e.calls[0].reasoningEffort, 'low');
    assert.strictEqual(e.calls[1].provider, 'zhipu-vision', '不许直接退回普通档');
    assert.strictEqual(e.calls[1].reasoningEffort, undefined, '第二次必须去掉 effort');
    assert.strictEqual(e.sessionModelCache.get('s4')?.provider, 'zhipu', '归因仍记原档');
    assert.ok(!e.throttled.some((l) => l.includes('识图 route')), '最终成功就不该打失败日志');
  });

  // 2026-11-15：codearts 不在 vision-router.wrappedProviders 里，`codearts-vision`
  // 这个 route 根本不存在，旧实现每轮唤醒都白试一次再退回（bridge.log 00:55:37 实录）。
  check('结构性缺失（route 没注册）要记进否定缓存', () => {
    assert.ok(f.VISION_TWIN_MISSING.has('zhipu/glm-4.5-flash'),
      '没记下来 → 下一轮还会白试，正是要修的那个噪音');
    assert.ok(f.logs.some((l) => l.includes('没有 zhipu-vision 孪生 route')), f.logs.join(' | '));
  });
  const transient = makeChat({ wrapperFails: true, wrapperError: 'session/busy: 会话正忙' });
  await transient.ensureChatModel('s5', 'private:user');
  check('一次性故障（会话忙）不许污染缓存，否则一次抖动就永久丢掉识图', () => {
    assert.strictEqual(transient.VISION_TWIN_MISSING.size, 0, JSON.stringify([...transient.VISION_TWIN_MISSING]));
  });

  // 端到端对照：把**真实的** visionWrapperFor 与**真实的** ensureChatModel 接到同一个
  // VISION_TWIN_MISSING 上。上面两个用例各自绿了也只说明「读侧会读」「写侧会写」，
  // 而这个 bug 的一半正是「写了读、没人写」那种接不上的半截修复 —— 所以必须有一条
  // 用例真串起来：第一轮白试一次并记下，第二轮必须直接跳过。
  const jE2E = makeJudge(cfgOn());
  const e2e = makeChat({
    wrapperFails: true,
    wrapperFor: jE2E.visionWrapperFor,
    twinMissing: jE2E.VISION_TWIN_MISSING,
  });
  await e2e.ensureChatModel('e1', 'private:user');
  const round1 = e2e.calls.map((c) => c.provider);
  await e2e.ensureChatModel('e2', 'private:user'); // 换个会话，避免命中 sessionModelCache 的判重
  const round2 = e2e.calls.slice(round1.length).map((c) => c.provider);
  check('端到端：第一轮白试一次，第二轮直接跳过（不再发 -vision）', () => {
    assert.deepStrictEqual(round1, ['zhipu-vision', 'zhipu'], `第一轮实际 ${JSON.stringify(round1)}`);
    assert.deepStrictEqual(round2, ['zhipu'], `第二轮实际 ${JSON.stringify(round2)}`);
    assert.ok(jE2E.VISION_TWIN_MISSING.has('zhipu/glm-4.5-flash'), '判定器看到的和自己的 Set 不是同一个');
    assert.strictEqual(e2e.logs.filter((l) => l.includes('孪生 route')).length, 1,
      `诊断只该报一次，实际 ${e2e.logs.filter((l) => l.includes('孪生 route')).length} 次`);
  });
  // 2026-11-29 改口径（源码注释留痕）：群聊也勾识图 —— 群聊链首 kilo 的孪生 probe-vision 实测
  // 答对颜色且会调工具，原来「群聊不切」的依据（孪生看不见像素）已不成立。
  // 2026-12-01：这条断言还停在 11-20 的老口径，与现行为恒相反 → 按现状改钉「群聊也切」。
  const gchat = makeChat();
  await gchat.ensureChatModel('g1', 'group:<group-id>');
  check('群聊也切 -vision twin（2026-11-29 口径）', () => {
    assert.ok(gchat.calls.some((c) => String(c.provider).endsWith('-vision')),
      `实际 ${JSON.stringify(gchat.calls.map((c) => c.provider))}`);
  });
}

console.log('\n[4] 源码不变量 + 线上配置');
check('ensureChatModel 收口点确实调用了 visionWrapperFor', () => {
  // 【2026-12-19】切 twin 那段已搬进 src/bridge-vision-wrapper.js（工厂内部调用 visionWrapperFor），
  // 所以这句不变量要读「收口点 + 包装器」两份源码。
  const appliedSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-vision-wrapper.js'), 'utf8');
  const both = `${chatModelSrc}\n${appliedSrc}`;
  assert.ok(/visionWrapperFor\(picked\)/.test(both), '联动收口被删，识图按钮不会再跟着模型链自动开');
  assert.ok(/provider: wrapperProvider/.test(both), '没有把 twin route 传给 selectModel');
  // 2026-12-01：归因缓存多了 actualProvider / actualModel 两个字段，旧正则整串匹配失败。
  // 守的原意不变：记的必须是**原档** provider/model，不能记成 <x>-vision 假档。
  assert.ok(/sessionModelCache\.set\(sessionId, \{ provider, model, at: Date\.now\(\), actualProvider/.test(both),
    'wrapper 成功时归因必须记原档，否则模型链隔离会多出 <x>-vision 假档');
  assert.ok(/logThrottled\(`vision-wrapper:/.test(both), 'twin 失败必须节流记录并回退');
  assert.ok(/VISION_TWIN_MISSING\.add\(/.test(both), 'twin 结构性缺失必须写进否定缓存，否则每轮白试');
  assert.ok(/model-unavailable\|model\\s\*not\\s\*found/.test(both), '只有结构性缺失才许记缓存，一次性故障不许');
  assert.ok(/does not support reasoning effort/i.test(both) && /wrapperEffort = undefined/.test(both),
    'twin 带 effort 被拒时必须有去参数重试，否则 modelscope 两档的识图会打不开（23:06 线上实录）');
});
check('ensureTurnModel 有「不换模型」短路', () => {
  const turn = sliceFunction(src, 'async function ensureTurnModel(sessionId, key, hasImages) {');
  assert.ok(/if \(!VISION_MODEL_FALLBACK\) return false;/.test(turn), '短路删了就会偷偷切视觉模型');
});
check('config：联动状态显式登记、后缀正确、兜底视觉模型已回退且停用', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const media = cfg.socialV2.media;
  // 【2026-12-19 口径更新】2026-12-16 已按现场证据主动关闭（gwchat 是桥接动态 provider，
  // 孪生从未注册成功；切过去只会 selectModel failed 后整轮零发送）。原断言写死 true 已过时。
  // 守「状态必须显式 + 关掉必须留说明」。
  assert.strictEqual(typeof media.visionWrapper?.enabled, 'boolean', 'visionWrapper.enabled 必须显式布尔');
  if (media.visionWrapper?.enabled === false) {
    const why = Object.entries(media.visionWrapper)
      .filter(([k]) => /^_disabled/i.test(k)).map(([, v]) => String(v)).join('\n');
    assert.ok(why.length > 40, '关掉联动必须写 _disabled* 说明（现场 + 根因 + 回退法）');
    assert.match(why, /回退/, '说明里必须写清怎么开回来');
  }
  assert.strictEqual(media.visionWrapper?.routeSuffix, '-vision');
  assert.strictEqual(media.visionModelFallback, false);
  // 2026-12-01：visionModel 现在指向免费识图档（11-29 起 our-free-model-vision/kilo-auto/free）。
  // 它只在 visionModelFallback=true 时才被用到；兜底已按老大 11-05 令关掉，这条只做现状登记。
  assert.strictEqual(media.visionModel?.provider, 'our-free-model-vision');
  assert.strictEqual(media.visionModel?.model, 'kilo-auto/free');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
