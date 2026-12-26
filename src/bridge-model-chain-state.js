// bridge-model-chain-state.js —— 从 bridge.js main() 工厂化搬出的 2 个函数（loadModelChainState, saveModelChainState）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import fs from 'node:fs';
import { modelTierFailAt, modelTierQuarantine, modelProviderQuarantine, tierQuotaStrikes, tierHealth, modelChainCursor, modelChainDemotedAt } from './bridge-state.js';
import { providerOf } from './bridge-pure-utils-misc.js';
import { log } from './bridge-log.js';
import { streaksFromEvents } from './bridge-pure-utils-more.js';

const REQUIRED_DEPS = ["smartRegulateCfg","resolveModelChain","chainSignature","schedulePromotionExpiry","MODEL_CHAIN_STATE_PATH","isProtectedProvider","VISION_BLIND_TIERS"];

export function createModelChainState(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const smartRegulateCfg = deps.smartRegulateCfg;
  const resolveModelChain = deps.resolveModelChain;
  const chainSignature = deps.chainSignature;
  const schedulePromotionExpiry = deps.schedulePromotionExpiry;
  const MODEL_CHAIN_STATE_PATH = deps.MODEL_CHAIN_STATE_PATH;
  const isProtectedProvider = deps.isProtectedProvider;
  const VISION_BLIND_TIERS = deps.VISION_BLIND_TIERS;

function loadModelChainState() {
    try {
      if (!fs.existsSync(MODEL_CHAIN_STATE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(MODEL_CHAIN_STATE_PATH, 'utf8'));
      let restored = 0;
      let rewound = 0;
      for (const [t, at] of Object.entries(raw?.tiers || {})) modelTierFailAt.set(t, Number(at) || 0);
      for (const [t, at] of Object.entries(raw?.quarantine || {})) {
        if (Number(at) <= Date.now()) continue;
        // 受保护 provider 的历史隔离一律作废（2026-11-04）：
        // hfapi 的额度能买，旧版本按天隔离它留下的记录不该在新规则下继续生效——
        // 否则「说了别隔离，结果重启又把隔离恢复回来」。
        if (isProtectedProvider(providerOf(t))) {
          log(`[modelChain] 忽略 ${t} 的历史隔离记录（受保护 provider，不隔离；原定至 ${new Date(Number(at)).toLocaleString('zh-CN')}）`);
          continue;
        }
        modelTierQuarantine.set(t, Number(at));
      }
      // PROBE_GATE：账号级整厂隔离一并恢复（受保护 provider 同样作废，口径与档位级一致）。
      for (const [p, at] of Object.entries(raw?.providerQuarantine || {})) {
        if (Number(at) <= Date.now() || isProtectedProvider(p)) continue;
        const prev = Number(modelProviderQuarantine.get(p) || 0);
        if (Number(at) > prev) modelProviderQuarantine.set(p, Number(at));
      }
      for (const [t, n] of Object.entries(raw?.strikes || {})) {
        if (Number(n) > 0) tierQuotaStrikes.set(t, Number(n));
      }
      // 视觉盲名单恢复（2026-11-17）：这是「这一档物理上不收图片」的实证，与惩罚无关，
      // 所以不与隔离一起作废 —— 重启后不该再拿同一档去撞一次 attachment-invalid
      // （每撞一次就是用户那边少收一条回复）。只做并集，绝不删除配置里写死的项。
      if (Array.isArray(raw?.visionBlind) && raw.visionBlind.length) {
        const before = VISION_BLIND_TIERS.size;
        for (const t of raw.visionBlind) {
          const s = String(t || '').trim();
          if (s) VISION_BLIND_TIERS.add(s);
        }
        const added = VISION_BLIND_TIERS.size - before;
        if (added > 0) log(`[vision] 恢复 ${added} 个「喂图必挂」档的学习记录：${[...VISION_BLIND_TIERS].join(', ')}`);
      }
      // 健康层恢复：窗口外的旧事件丢掉（不能把昨天的失败当成今天的证据）。
      try {
        const win = smartRegulateCfg().windowMs;
        for (const [t, s] of Object.entries(raw?.health || {})) {
          if (!s || typeof s !== 'object') continue;
          const events = (Array.isArray(s.events) ? s.events : [])
            .filter((e) => e && Date.now() - Number(e.t || 0) < win);
          if (!events.length) continue;
          // 只留窗口内事件，连成/连败也必须由这批事件重算：
          // 否则磁盘里「11 小时前攒下的 streakBad=5」会在重启后原样复活继续压分。
          const streaks = streaksFromEvents(events);
          tierHealth.set(t, {
            events,
            streakOk: streaks.streakOk,
            streakBad: streaks.streakBad,
            lastAt: Number(s.lastAt) || 0,
            lastOkAt: Number(s.lastOkAt) || 0,
            ewmaMs: Number(s.ewmaMs) || 0,
          });
        }
        if (tierHealth.size) log(`[smart] 恢复 ${tierHealth.size} 档健康记录（重启不再从零学，事件窗口 ${Math.round(win / 60000)} 分钟）`);
      } catch (error) {
        log(`[smart] 健康记录恢复失败（忽略，继续运行）：${error?.message ?? error}`);
      }
      if (modelTierQuarantine.size) {
        const detail = [...modelTierQuarantine.entries()]
          .map(([t, at]) => `${t}(至${new Date(Number(at)).toLocaleDateString('zh-CN')}，第${tierQuotaStrikes.get(t) || 1}次)`)
          .join(', ');
        log(`[modelChain] 恢复 ${modelTierQuarantine.size} 个隔离档位：${detail}`);
      }
      for (const [k, v] of Object.entries(raw?.keys || {})) {
        const idx = Number(v?.index) || 0;
        const len = resolveModelChain(k).length;
        // ① 链结构变了（老状态没存 sig 也算变了）→ 下标不可信，从头开始；
        //    ② 链变短 → 夹到最后一档，别把越界值原样塞回内存。
        if (v?.sig !== chainSignature(k) || idx > len - 1) {
          rewound += 1;
          continue;
        }
        if (idx > 0) {
          modelChainCursor.set(k, idx);
          if (v?.demotedAt) modelChainDemotedAt.set(k, Number(v.demotedAt));
          restored += 1;
        }
      }
      if (restored) log(`[modelChain] 已恢复 ${restored} 个 key 的降级档位（重启不再从链头重新挨打）`);
      if (rewound) log(`[modelChain] ${rewound} 个 key 的降级档位已作废（链结构变化或档位越界），从链头重新评估`);
      // 2026-11-16：把「这个进程实际解析出的链」写进日志对账。
      // 19:27 私聊落到了 hfapi/glm-5.3-flash（chain[3]），而磁盘配置里 hfapi 已被排除、
      // 链只有 3 档 —— 事后无从判断运行态到底加载了哪一版配置，只能猜。
      for (const probe of ['private:__probe__', 'group:__probe__']) {
        try {
          const chain = resolveModelChain(probe).map((e) => `${e.provider}/${e.model}`);
          log(`[modelChain] 运行态有效链 ${probe.split(':')[0]}：${chain.join(' > ') || '(空)'}`);
        } catch (error) {
          log(`[modelChain] 有效链打印失败（${probe}）：${error?.message ?? error}`);
        }
      }
      try { schedulePromotionExpiry(); } catch {}
    } catch (error) {
      log(`[modelChain] 降级状态恢复失败（忽略，从链头开始）：${error?.message ?? error}`);
    }
  }

function saveModelChainState() {
    try {
      const keys = {};
      for (const [k, v] of modelChainCursor) {
        keys[k] = { index: Number(v) || 0, demotedAt: Number(modelChainDemotedAt.get(k) || 0), sig: chainSignature(k) };
      }
      const tiers = {};
      for (const [t, at] of modelTierFailAt) tiers[t] = Number(at) || 0;
      const quarantine = {};
      for (const [t, at] of modelTierQuarantine) if (Number(at) > Date.now()) quarantine[t] = Number(at);
      // PROBE_GATE（2026-11-11）：账号级整厂隔离以前**只存在内存里**，重启就蒸发。
      // 现场：00:15:55 「provider modelscope 整体隔离到 11/12 00:15」→ 00:32 桥接重启
      // → state 里只剩 siliconflow，modelscope 隔离全丢 → 群聊又被切回额度耗尽的死档。
      // 档位级隔离落了盘、账号级没落，等于只锁了半扇门。两級一起存，重启才算真隔离。
      const providerQuarantine = {};
      for (const [p, at] of modelProviderQuarantine) {
        if (Number(at) <= Date.now() || isProtectedProvider(p)) continue;
        providerQuarantine[p] = Number(at);
      }
      const strikes = {};
      for (const [t, n] of tierQuotaStrikes) if (Number(n) > 0) strikes[t] = Number(n);
      // 健康层落盘（2026-11-07）：以前只存内存，桥接一重启就清零 ——
      // 「刚学会哪档不行」的判断每次重启都要重学，重启当晚就清零过两次。
      const health = {};
      for (const [t, s] of tierHealth) {
        if (!s || !Array.isArray(s.events) || !s.events.length) continue;
        health[t] = {
          events: s.events.slice(-20), streakOk: Number(s.streakOk) || 0, streakBad: Number(s.streakBad) || 0,
          lastAt: Number(s.lastAt) || 0, lastOkAt: Number(s.lastOkAt) || 0, ewmaMs: Number(s.ewmaMs) || 0,
        };
      }
      fs.writeFileSync(`${MODEL_CHAIN_STATE_PATH}.${process.pid}.tmp`, JSON.stringify({ savedAt: Date.now(), keys, tiers, quarantine, providerQuarantine, strikes, health, visionBlind: [...VISION_BLIND_TIERS] }, null, 2), 'utf8');
      fs.renameSync(`${MODEL_CHAIN_STATE_PATH}.${process.pid}.tmp`, MODEL_CHAIN_STATE_PATH);
    } catch (error) {
      log(`[modelChain] 状态落盘失败（不影响运行）：${error?.message ?? error}`);
    }
  }

  return { loadModelChainState, saveModelChainState };
}
