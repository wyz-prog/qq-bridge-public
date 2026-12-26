// 控制台情绪聚合端点（GET /api/console/emotion）的依赖替身（2026-12-14，第四十三刀）
//
// 为什么单独放一份：这个端点有 30 个依赖，两个测试文件（核心行为 / 边界与变异）
// 都要用同一套桩。桩写两遍不只是啰嗦——jscpd 会把 40 行重复报出来，clone-gate 就得抬基线。
//
// 桩的两条原则：
//   ① 默认全部"空但合法"：不给数据就返回空表，让"账本全坏"这条用例天然能跑；
//   ② 每个依赖都能用 over 覆盖：测试只写自己关心的那一个字段，不搬整份 deps。
import { createEmotionConsoleRoutes } from '../src/console-routes/console-routes-emotion-console.js';

export function mk(over = {}) {
  const sent = [];
  const last = () => sent[sent.length - 1];
  let cache = over.cache ?? { at: 0, data: [] };
  const reads = [];
  const deps = {
    AFFINITY_HISTORY_FILE: 'affinity-history.jsonl',
    AXIS_META: { trust: { label: '信任' } },
    EMOTION_FILE: 'emotion.json',
    SHARED_EMOTION_KEY: 'self',
    STATE_DIR: '/state',
    cfg: over.cfg ?? {},
    path: { join: (...p) => p.join('/') },
    fs: {
      readFileSync: (p) => {
        reads.push(String(p));
        const key = Object.keys(over.files || {}).find((k) => String(p).includes(k));
        if (key) return over.files[key];
        throw new Error(`ENOENT ${p}`);
      },
      existsSync: (p) => Object.keys(over.files || {}).some((k) => String(p).includes(k)),
    },
    socialV2: over.conversations ? { conversations: over.conversations } : { conversations: new Map() },
    legacyDb: { loadLegacy: () => (over.self !== undefined ? over.self : null) },
    peopleEmotion: {
      selfQuery: (q) => {
        if (over.peopleThrows) throw new Error('db 锁了');
        if (over.selfQuery) return over.selfQuery(q) || {};
        if (q.action === 'mood') return over.mood || {};
        if (q.action === 'events') return { events: (q.type === 'peer_emotion' ? over.peerEvents : over.events) || [] };
        if (q.action === 'people') return { people: over.people || [] };
        return {};
      },
    },
    affinityStore: {
      snapshot: () => ({ people: over.affinityPeople || {} }),
      displayOf: (k, s) => (over.displayOf ? over.displayOf(k, s) : 0),
    },
    affinityShadow: { stats: () => null },
    axesStore: { snapshot: () => [], read: () => (over.axes || null) },
    tierStore: { snapshot: () => [] },
    tierVerifier: { snapshot: () => null },
    axisSelfEval: { stats: () => null },
    emotionShadow: { stats: () => null },
    composeAttitudeScore: () => over.attitude || { score: 0, source: 'fix', reason: '' },
    rankAffinityRows: (rows, n) => (over.rankRows ? over.rankRows(rows, n) : { top: rows.slice(0, n) }),
    resolveAffinityConfig: () => ({ tiers: [], hostile: 0, wary: 0, base: 0 }),
    resolveIntimacyEmotionConfig: () => over.intimacyTiers || { tiers: [] },
    resolvePeerStateConfig: () => ({}),
    resolveSemanticConfig: () => ({ enabled: false, shadow: false }),
    projectPeerEmotion: (e, now, cfg) => ({ level: over.projectLevel ? over.projectLevel(e, now, cfg) : 0 }),
    intimacyCurrentOfV2: () => over.intimacyCurrent ?? 0,
    intimacyDetailOfV2: () => over.intimacyDetail ?? ({ score: 0 }),
    sendJson: (b, st) => sent.push({ body: b, status: st ?? 200 }),
    get __peerResidualCache() { return cache; },
    set __peerResidualCache(v) { cache = v; over.cacheAfter = v; },
    get legacyBackendReady() { return over.backendReady !== false; },
  };
  const routes = createEmotionConsoleRoutes(deps);
  const run = () => routes['GET /api/console/emotion']({ req: { method: 'GET' }, url: new URL('http://x/api/console/emotion') });
  return { sent, last, run, reads, cacheNow: () => cache };
}