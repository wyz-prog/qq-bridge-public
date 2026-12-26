/**
 * peer-emotion-state-lib.js —— 对方情绪的「余温 + 情绪动力学」状态账（2026-11-19）
 *
 * 解决问题（用户 11-19 02:25/02:52 原话）：
 *   「情绪变化太快了，不像真人，情绪没有余温」→ 02:40 加了余温账；
 *   「余温要尽量做得更好，她情绪来得慢退的也没那么快，甚至还要有人的那种情绪反扑」→ 本轮升级。
 *
 * 情绪动力学三层（纯本地、零 token、零依赖；查社区 11-19 的成熟机制）：
 *   1. **渐起 rise**（来得慢）：新读数不瞬时拉满，按 1-exp(-t/risedTau) 逼近目标；
 *      强情绪 tau 更大（保护性麻木/情感休克——大打击先愣住，回过神才真正释放）。
 *   2. **反刍慢退 decay**（退得慢）：无新信号时按半衰期退回，且**强度越高半衰期越长**
 *      （反刍 rumination 让强烈情绪退得更慢；悲伤比愤怒久，因反复回想）。
 *   3. **反扑 rebound**（人的反扑）：退到中段又来同类信号 → 反弹抬升，不是单调加温。
 *      借鉴：抑郁者与健康者初始反应相同、但**后期出现 rebound 激活**（Waugh 2010 NeuroImage）；
 *      情绪闪回——相似场景/话语重新点燃；恢复是「进两步退一步」的螺旋。
 *      **收敛保障**：每次反扑幅度按 reboundDecay 递减、峰值封顶、只在同类情绪触发——
 *      是螺旋收敛，不是反复横跳的死循环（否则注入行老说「又生气了」会显得神经质）。
 *
 * 存储：独立状态文件 state/peer-emotion-state.json（**不塞 social-v2.json**——那是显式
 * 字段白名单，未登记的新字段每次保存会被抹掉，见 QQ微信桥接/经验.md）。
 * per-QQ（认人不认窗口，与圈层 circleOf 一致）。GC：过期 QQ + 条目上限。
 *
 * 兼容：observe/current/buildResidualLine 接口签名不变，bridge 无需改动。
 * 旧账格式（{intensity,at,halfLifeMs}）能读——缺字段按新结构补全，不丢历史余温。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJsonSync } from './atomic-write-sync.js';

export const PEER_STATE_DEFAULTS = {
  file: 'peer-emotion-state.json',
  staleDays: 3,              // 3 天没互动的 QQ 清掉
  maxPeers: 200,             // 条目上限
  minShow: 4,                // 强度低于此值视为已退净，不注入（省 token；8 太高等于永不注入，11-27 调）
  defaultHalfLifeMs: 2 * 60 * 60 * 1000, // 没带 halfLifeMs 时的兜底半衰期
  floor: 0,                  // 退回基线
  // ── 情绪动力学参数 ──
  riseTauMs: 3 * 60 * 1000,  // 渐起时间常数：约 3 分钟升到目标的 63%（不是瞬时拉满）
  riseTauStrongMs: 8 * 60 * 1000, // 强情绪（≥hardAt）更慢：约 8 分钟（愣住后回过神）
  hardAt: 7,                 // ≥此强度算强情绪（rise 慢、反刍加时长）
  ruminationBoost: 0.5,      // 反刍加时：半衰期 ×(1 + level/9 * boost)，强情绪退得更慢
  reboundAt: 0.55,           // 退到低于「峰值×此比例」才算退过、之后再刺激才触发反扑
  reboundGain: 0.45,         // 反扑抬升 = 新刺激强度 × gain（比直接拉满温和）
  reboundDecay: 0.6,         // 每次反扑幅度递乘此系数（收敛：0.45→0.27→0.16…）
  reboundMax: 3,             // 单个情绪最多反扑 3 次，之后按普通刺激处理（封顶）
};

export function resolvePeerStateConfig(cfg) {
  const raw = cfg?.socialV2?.peerEmotionState ?? {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const num0 = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    file: String(raw.file || PEER_STATE_DEFAULTS.file),
    staleDays: num(raw.staleDays, PEER_STATE_DEFAULTS.staleDays),
    maxPeers: Math.max(10, Math.min(2000, num(raw.maxPeers, PEER_STATE_DEFAULTS.maxPeers))),
    minShow: Math.max(1, Math.min(30, num(raw.minShow, PEER_STATE_DEFAULTS.minShow))),
    defaultHalfLifeMs: num(raw.defaultHalfLifeMs, PEER_STATE_DEFAULTS.defaultHalfLifeMs),
    floor: Math.max(0, Math.min(50, num0(raw.floor, PEER_STATE_DEFAULTS.floor))),
    riseTauMs: num(raw.riseTauMs, PEER_STATE_DEFAULTS.riseTauMs),
    riseTauStrongMs: num(raw.riseTauStrongMs, PEER_STATE_DEFAULTS.riseTauStrongMs),
    hardAt: Math.max(1, Math.min(9, num(raw.hardAt, PEER_STATE_DEFAULTS.hardAt))),
    ruminationBoost: Math.max(0, Math.min(2, num0(raw.ruminationBoost, PEER_STATE_DEFAULTS.ruminationBoost))),
    reboundAt: Math.max(0.1, Math.min(0.95, num(raw.reboundAt, PEER_STATE_DEFAULTS.reboundAt))),
    reboundGain: Math.max(0, Math.min(1, num0(raw.reboundGain, PEER_STATE_DEFAULTS.reboundGain))),
    reboundDecay: Math.max(0.1, Math.min(0.95, num(raw.reboundDecay, PEER_STATE_DEFAULTS.reboundDecay))),
    reboundMax: Math.max(0, Math.min(10, num0(raw.reboundMax, PEER_STATE_DEFAULTS.reboundMax))),
  };
}

function peerStatePath(stateDir, pcfg) {
  return path.join(stateDir, pcfg.file || PEER_STATE_DEFAULTS.file);
}

function readJsonSafe(file) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * 纯衰减：强度从 at 时刻按半衰期退到 now（含反刍加时：当前强度越高退得越慢）。
 * 保留此导出供测试/外部复用；签名向后兼容（第5参数可选传 config）。
 */
export function decay(intensity, at, now, halfLifeMs, cfg = PEER_STATE_DEFAULTS) {
  const baseHl = Math.max(60 * 1000, Number(halfLifeMs) || PEER_STATE_DEFAULTS.defaultHalfLifeMs);
  const elapsed = Math.max(0, now - Number(at || now));
  if (elapsed === 0) return Number(intensity || 0);
  // 反刍加时：强度越高，实际半衰期越长（强情绪像口香糖一样黏着退不掉）。
  const boost = 1 + clamp(Number(intensity) || 0, 0, 9) / 9 * (cfg.ruminationBoost ?? 0);
  const hl = baseHl * boost;
  return Number(intensity || 0) * Math.pow(0.5, elapsed / hl);
}

/**
 * 渐起：从当前 level 向 target 逼近，按 1-exp(-t/riseTau)。
 * 返回经过 elapsed 时间后的 level（不含衰减，衰减单独算）。
 */
export function rise(level, target, elapsed, riseTauMs) {
  const tau = Math.max(1000, Number(riseTauMs) || PEER_STATE_DEFAULTS.riseTauMs);
  const t = Math.max(0, elapsed);
  const k = 1 - Math.exp(-t / tau); // 0→1 的逼近系数
  return Number(level) + (Number(target) - Number(level)) * k;
}

/** 把旧账条目 {intensity,at,halfLifeMs} 补成新结构 {target,level,at,halfLifeMs,peak,rebounds,risingAt} */
function normalize(e, now) {
  const at = Number(e?.at) || now;
  const level = Number.isFinite(Number(e?.level)) ? Number(e.level) : (Number(e?.intensity) || 0);
  const target = Number.isFinite(Number(e?.target)) ? Number(e.target) : level;
  return {
    target: clamp(target, 0, 9),
    level: clamp(level, 0, 9),
    at,
    halfLifeMs: Number(e?.halfLifeMs) || PEER_STATE_DEFAULTS.defaultHalfLifeMs,
    peak: Number.isFinite(Number(e?.peak)) ? Number(e.peak) : Math.max(level, target),
    rebounds: Number.isFinite(Number(e?.rebounds)) ? Number(e.rebounds) : 0,
    risingAt: Number(e?.risingAt) || 0,
    risingTauMs: Number(e?.risingTauMs) || 0,
    // 渐起起点（2026-11-27）：必须显式记下来，否则「升到一半又过了很久」时
    // 只能拿当前 level 当起点，会算出错误的上升曲线。
    riseFrom: Number.isFinite(Number(e?.riseFrom)) ? clamp(Number(e.riseFrom), 0, 9) : clamp(level, 0, 9),
    lastReboundAt: Number(e?.lastReboundAt) || 0,
  };
}

/**
 * 纯投影：把一条情绪状态推进到 now（渐起 → 升到位后按半衰期慢退），不写盘。
 *
 * 2026-11-27 修：旧实现是「先按 at→now 衰减，再从 risingAt 用整段 elapsed 渐起」，
 * 当 risingAt 停在几天前时，rise 会把已经退掉的余温重新拉回目标值——
 * 面板上就出现「几天前的一次生气，至今还显示 6.0/9.0」。现在把时间轴切成两段：
 * 渐起只跑 tau×5（≈99.3%，视为升到位），之后的时间才按半衰期退。
 */
export function projectState(e, now = Date.now(), cfg = PEER_STATE_DEFAULTS) {
  const st = normalize(e, now);
  if (now <= st.at) return st;
  if (st.risingAt && st.target > 0) {
    const tau = st.risingTauMs || (st.target >= cfg.hardAt ? cfg.riseTauStrongMs : cfg.riseTauMs);
    const tRise = Math.max(0, now - st.risingAt);
    const riseSpan = Math.max(1000, tau * 5);
    let lv;
    if (tRise > riseSpan) {
      // 早就升到位了：再往后只按半衰期退，不被旧目标拽回峰值。
      lv = decay(st.target, st.risingAt + riseSpan, now, st.halfLifeMs, cfg);
      st.risingAt = 0;
    } else {
      lv = rise(st.riseFrom, st.target, tRise, tau);
      if (lv >= st.target - 0.3) { lv = st.target; st.risingAt = 0; }
    }
    st.level = clamp(lv, 0, 9);
  } else {
    st.level = decay(st.level, st.at, now, st.halfLifeMs, cfg);
  }
  st.at = now;
  return st;
}

/** 创建余温账实例。scope 用 qq（认人不认窗口）。 */
export function createPeerEmotionState(stateDir, pcfg = PEER_STATE_DEFAULTS) {
  const file = peerStatePath(stateDir, pcfg);
  let cache = null;

  function load() {
    if (cache) return cache;
    const raw = readJsonSafe(file);
    cache = {
      version: 2,
      updatedAt: Number(raw?.updatedAt) || 0,
      peers: (raw?.peers && typeof raw.peers === 'object' && !Array.isArray(raw.peers)) ? raw.peers : {},
    };
    return cache;
  }

  function save() {
    try {
      const data = load();
      data.updatedAt = Date.now();
      atomicWriteJsonSync(file, data);
      return true;
    } catch {
      return false; // 异常降级：记不上余温也不影响消息流
    }
  }

  function gc(now) {
    const data = load();
    const staleMs = pcfg.staleDays * 24 * 60 * 60 * 1000;
    let dirty = false;
    for (const [qq, rec] of Object.entries(data.peers)) {
      if (now - (Number(rec?.lastAt) || 0) > staleMs) { delete data.peers[qq]; dirty = true; }
    }
    const entries = Object.entries(data.peers);
    if (entries.length > pcfg.maxPeers) {
      entries.sort((a, b) => (Number(a[1]?.lastAt) || 0) - (Number(b[1]?.lastAt) || 0));
      for (const [qq] of entries.slice(0, entries.length - pcfg.maxPeers)) { delete data.peers[qq]; dirty = true; }
    }
    return dirty;
  }

  /** 把某条情绪状态推进到 now（渐起分段 + 慢退），返回新状态；与只读投影同一套算法。 */
  const advance = (e, now) => projectState(e, now, pcfg);

  /**
   * 融合一条新读数进余温账（渐起 + 反刍慢退 + 反扑收敛）。
   * @returns {{key,intensity,at,residual,rebounced,risePending}|null}
   */
  function observe(qq, read, now = Date.now()) {
    if (!qq || !read || !read.key) return null;
    const data = load();
    const key = String(qq);
    const rec = data.peers[key] || { emotions: {}, lastAt: 0 };
    const signal = clamp(Number(read.intensity) || 0, 0, 9);
    const halfLifeMs = Number(read.halfLifeMs) || pcfg.defaultHalfLifeMs;

    // 先把所有旧情绪推进到 now（衰减 + 渐起）
    const states = {};
    for (const [k, e] of Object.entries(rec.emotions || {})) {
      const s = advance(e, now);
      if (s.level >= pcfg.floor + 1 || s.target > 0) states[k] = s;
    }

    const prev = states[read.key] || normalize(null, now);
    const wasDecaying = prev.peak > 0 && prev.level < prev.peak * pcfg.reboundAt; // 曾退过（低于峰值一半多）
    const canRebound = wasDecaying && prev.rebounds < pcfg.reboundMax && signal >= 4; // 同类再刺激且没超次数

    let target, level, risingAt, rebounds = prev.rebounds, rebounced = false;
    // 渐起起点：连续上升时沿用原起点，否则用「这一次抬升前的位置」。
    let riseFrom = prev.risingAt ? (prev.riseFrom ?? prev.level) : prev.level;
    if (canRebound) {
      // 反扑：从「当前退到的位置」往上抬一点，而不是回到历史峰值——
      // 真人反扑是「又难受了一下，但通常没最初那么狠」，这样才能逐次收敛。
      // 若按 peak 抬会越扑越高直到封顶 9，就成反复横跳了。
      const reboundAmp = signal * pcfg.reboundGain * Math.pow(pcfg.reboundDecay, prev.rebounds);
      target = clamp(Math.max(signal * 0.6, prev.level + reboundAmp), 0, Math.min(9, prev.peak));
      // 反扑抬升也是「渐渐上来」，不是瞬间跳（给 risingAt 让它渐起）
      level = prev.level;
      risingAt = now;
      riseFrom = prev.level;
      rebounds += 1;
      rebounced = true;
    } else {
      // 常规：目标=**本次信号**（2026-11-27 修）。以前是 max(旧目标, 新信号)，
      // 旧的 9 分目标会永远压着：之后任何轻信号都朝 9 抬，余温看起来「退不下去」。
      // 峰值 peak 仍单独保留，只用于反扑判断，不再参与普通渐起。
      target = signal;
      if (signal > prev.level) {
        // 新刺激比当前强 → 先跳到目标的 30%（当场就该读到「他在生气」，只是没那么满），
        // 剩下 70% 慢慢升（强情绪 tau 大=愣住后回过神）。若从 0 起步会导致首轮注入为空，不对。
        const start = prev.level + (signal - prev.level) * 0.3;
        level = clamp(start, 0, 9);
        risingAt = now;
        riseFrom = level;
      } else if (signal >= prev.level - 1 && prev.level > pcfg.floor) {
        // 同类持续信号（不比当前弱太多）→ 小幅加温，封顶 9
        level = clamp(prev.level + 0.5, 0, 9);
        risingAt = prev.risingAt || 0;
      } else {
        level = prev.level;
        risingAt = 0; // 信号已经弱于当前，停止朝旧目标升
        riseFrom = level;
      }
    }

    // tau 用目标强度判定（强情绪 rise 慢）：把 choice 存进 risingTauMs 字段供 advance 用
    const tauMs = target >= pcfg.hardAt ? pcfg.riseTauStrongMs : pcfg.riseTauMs;
    states[read.key] = {
      target, level, at: now, halfLifeMs,
      peak: Math.max(prev.peak, target),
      rebounds, risingAt, riseFrom,
      risingTauMs: tauMs, // 目标强度对应的渐起 tau（advance 用它，避免用 halfLifeMs 误判）
      lastReboundAt: rebounced ? now : (prev.lastReboundAt || 0),
    };

    // 常规分支也要存目标强度对应的 tau，否则强情绪的「慢慢升」失效。
    if (!states[read.key].risingTauMs) states[read.key].risingTauMs = tauMs;

    rec.emotions = states;
    rec.lastAt = now;
    data.peers[key] = rec;
    gc(now);
    save();

    // 当前主导情绪（注入用）：推进后的 level 取最高且 ≥ minShow
    let top = null;
    for (const [k, e] of Object.entries(states)) {
      const s = advance(e, now);
      if (s.level >= pcfg.minShow && (!top || s.level > top.intensity)) {
        top = { key: k, intensity: s.level, at: s.at, residual: k !== read.key, rebounced: rebounced && k === read.key, risePending: !!s.risingAt };
      }
    }
    return top;
  }

  /**
   * 查询当前情绪状态（推进到 now），**并把推进结果写回**。
   * 为什么必须写回：渐起(risingAt)若只算不写，每次查询都从起点重算、rise 把 level
   * 反复拉回 target，衰减被抵消→「升满后永不退」（测试抓到的真 bug）。
   * 写成懒求值：读时推进并固化，渐起完成即清 risingAt，之后纯衰减。
   */
  function current(qq, now = Date.now()) {
    const data = load();
    const rec = data.peers[String(qq)];
    if (!rec) return null;
    let top = null;
    let dirty = false;
    for (const [k, e] of Object.entries(rec.emotions || {})) {
      const s = advance(e, now);
      // 写回推进后的状态（含清 risingAt）。at 已由 advance 推进到 now。
      rec.emotions[k] = s;
      dirty = true;
      // 反扑窗口内（刚反扑后 2 分钟）才算「正在反扑」，避免一直标着。
      const reboundWindowMs = 2 * 60 * 1000;
      const justRebounded = s.lastReboundAt > 0 && (now - s.lastReboundAt) <= reboundWindowMs;
      if (s.level >= pcfg.minShow && (!top || s.level > top.intensity)) {
        top = { key: k, intensity: s.level, rebounced: justRebounded };
      }
    }
    if (dirty) save();
    return top;
  }

  function clear(qq) {
    const data = load();
    if (qq) delete data.peers[String(qq)];
    else data.peers = {};
    save();
  }

  const RESIDUAL_LABELS = {
    anger: '还在气头上', irritated: '还带着烦躁', disgust: '还端着反感',
    fear: '还悬着心', sadness: '情绪还没缓过来', disappointment: '还透着失望',
    lonely: '还觉得孤单', fatigue: '还没缓过劲', affection: '还浸在亲近里',
    joy: '兴头还没过', pride: '还得意着', content: '心情还稳着',
    gratitude: '还记着这份谢意', anticipation: '还惦记着', curiosity: '还好奇着',
    shyness: '还害着羞', surprise: '还没缓过神',
  };

  /** 生成余温注入行：区分「余温未散」「情绪反扑」「正在上来」三种，不暴露内部 key。 */
  function buildResidualLine(qq, read, now = Date.now()) {
    const cur = current(qq, now);
    if (!cur) return '';
    const label = RESIDUAL_LABELS[cur.key] || '情绪还没散';
    // 反扑是重要信号，即便本句已读到同一情绪也值得单独说（「又上头了」不是重复）。
    if (cur.rebounced) {
      return `情绪反扑：${label}——刚才像是要过去了，这句又把他拉回去了；别当成没事，但也别跟着一起炸。`;
    }
    if (read && read.key === cur.key) return ''; // 普通余温：本句已说同一情绪就不重复
    return `对方情绪余温：${label}（尚存 ${Math.round(cur.intensity)}/9）——别当没事，也别过度放大。`;
  }

  return { observe, current, clear, buildResidualLine, gc: () => gc(Date.now()), save, decay: (i, at, now, hl) => decay(i, at, now, hl, pcfg), get file() { return file; } };
}
