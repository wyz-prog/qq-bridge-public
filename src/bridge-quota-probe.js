// bridge-quota-probe.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（applyProbeResult）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { logThrottled, log } from './bridge-log.js';
import { nextMidnightTs } from './bridge-pure-utils-misc.js';
import { modelTierQuarantine, modelProviderQuarantine } from './bridge-state.js';

const REQUIRED_DEPS = ["quarantineTier","quarantineTierUntil","releaseTierQuarantine","releaseDailyPause","QUOTA_USAGE_BLOCK_RATIO","QUOTA_POOL_BACKED_PROVIDERS","QUOTA_REQ_HARDCAP_RATIO","isProtectedProvider","QUOTA_USAGE_WARN_RATIO"];

export function createQuotaProbe(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const quarantineTier = deps.quarantineTier;
  const quarantineTierUntil = deps.quarantineTierUntil;
  const releaseTierQuarantine = deps.releaseTierQuarantine;
  const releaseDailyPause = deps.releaseDailyPause;
  const QUOTA_USAGE_BLOCK_RATIO = deps.QUOTA_USAGE_BLOCK_RATIO;
  const QUOTA_POOL_BACKED_PROVIDERS = deps.QUOTA_POOL_BACKED_PROVIDERS;
  const QUOTA_REQ_HARDCAP_RATIO = deps.QUOTA_REQ_HARDCAP_RATIO;
  const isProtectedProvider = deps.isProtectedProvider;
  const QUOTA_USAGE_WARN_RATIO = deps.QUOTA_USAGE_WARN_RATIO;

function applyProbeResult(target, r, probe = 'usage') {
    const tier = target.tier;
    const provider = target.provider;
    if (!tier) return;
    if (r.kind === 'usage') {
      const pct = (r.ratio * 100).toFixed(1);
      const reqLimit = Number(r.reqLimit || 0);
      const reqRatio = Number(r.reqRatio || 0);
      const reqPct = (reqRatio * 100).toFixed(1);
      const reqTxt = reqLimit ? `${Number(r.reqUsed || 0)}/${reqLimit} 次` : '';
      // ① 请求次数优先判，它是硬墙：token 有累计池兜底，请求数没有。
      //    阈值取 0.98，和 token 一致；一旦触顶就按「日级」处理而不是分钟级冷却，
      //    否则就是 11-03 晚的现场：19 点打满，之后一路 2~15 分钟一轮地撞，
      //    一晚上白撞近 600 次（日志里 596 条 daily request quota exceeded）。
      //
      // 2026-11-09 修：**有累计池兜底的 provider 不能按请求数比例直接判死**。
      // 实测（当天 19:1x，站点计数 755/700 = 107.9%）：
      //   hy3 / qwen3.8-flash / glm-5.3-flash 三档真实 1-token 调用**全部 200**，
      //   说明 hfapi 的请求数上限只是记账口径，并没有硬阻断。
      // 旧行为是把它按「日级硬墙」冷却 30 分钟，结果群聊链里 3 个 hfapi 档同时下线，
      // 只剩智谱两个同账号档 → 账号级 2 路并发打满 → 1305，表现就是「又换不动了」。
      // 现在：这类 provider 请求数超额只告警、不冷却，真被挡由真实回合失败触发
      // handleModelFailure → isDailyQuotaError → 30 分钟冷却，同样不会白撞一晚上。
      if (reqLimit && reqRatio >= QUOTA_USAGE_BLOCK_RATIO && !QUOTA_POOL_BACKED_PROVIDERS.has(provider)) {
        logThrottled(`quota-req:${provider}`, 30 * 60_000,
          `[quota] ⛔ ${provider} 今日请求数已用 ${reqPct}%（${reqTxt}）——请求数没有累计池，当天就是不能用；已按日级冷却到次日 00:05，探针一旦确认恢复会立刻放行`);
        quarantineTier(tier, `今日请求数已用 ${reqPct}%（${reqTxt}）`);
        return;
      }
      if (reqLimit && reqRatio >= QUOTA_USAGE_BLOCK_RATIO) {
        // 2026-11-13：先过绝对上限。累计池豁免只覆盖「轻微超额」，
        // 超过 QUOTA_REQ_HARDCAP_RATIO 就是真把当天资源打穿了，按日级硬墙处理。
        if (reqRatio >= QUOTA_REQ_HARDCAP_RATIO) {
          logThrottled(`quota-req-cap:${provider}`, 30 * 60_000,
            `[quota] ⛔ ${provider} 今日请求数已用 ${reqPct}%（${reqTxt}），超过绝对上限 ${QUOTA_REQ_HARDCAP_RATIO * 100}%——累计池豁免不再适用，按日级冷却到次日 00:05，探针确认恢复后自动放行`);
          quarantineTierUntil(tier, nextMidnightTs(), `请求数已用 ${reqPct}%（超绝对上限）`);
          return;
        }
        logThrottled(`quota-req-pool:${provider}`, 30 * 60_000,
          `[quota] ${provider} 今日请求数已用 ${reqPct}%（${reqTxt}）——它在累计池名单里，实测超额仍返回 200，不冷却、继续用；真被挡时由真实回合失败自动触发冷却`);
      }
      if (r.ratio >= QUOTA_USAGE_BLOCK_RATIO) {
        if (QUOTA_POOL_BACKED_PROVIDERS.has(provider)) {
          // 日额度超额但有累计池兜底：不隔离、不降级，只提示「在烧池」并限频日志。
          logThrottled(`quota-pool:${provider}`, 30 * 60_000,
            `[quota] ${provider} 今日已用 ${pct}% 日额度（${(r.used / 1e4).toFixed(0)}/${(r.limit / 1e4).toFixed(0)} 万），超出部分从累计池扣——仍可用，不隔离`);
          releaseTierQuarantine(tier, '日额度超额但有累计池兜底');
          releaseDailyPause(provider, `日额度超额但累计池兜底`);
          return;
        }
        if (isProtectedProvider(provider)) {
          // 能买的额度不隔离：只压一段短冷却，并在日志里明确提示去充值。
          logThrottled(`quota-full:${provider}`, 30 * 60_000,
            `[quota] ⚠️ ${provider} 日额度已用 ${pct}%（${(r.used / 1e4).toFixed(0)}/${(r.limit / 1e4).toFixed(0)} 万）——它在保护名单里，不隔离；建议充值/加额度，恢复后自动放行`);
          quarantineTierUntil(tier, nextMidnightTs(), `日额度已用 ${pct}%`);
        } else {
          const until = nextMidnightTs();
          quarantineTierUntil(tier, until, `日额度已用 ${pct}%`);
          log(`[quota] ${provider} 日额度已用 ${pct}%（${(r.used / 1e4).toFixed(0)}/${(r.limit / 1e4).toFixed(0)} 万），已隔离到 ${new Date(until).toLocaleString('zh-CN')} 自动恢复`);
        }
        return;
      }
      if (r.ratio >= QUOTA_USAGE_WARN_RATIO) {
        logThrottled(`quota-warn:${provider}`, 2 * 3600_000, `[quota] ${provider} 日额度已用 ${pct}%（剩 ${(100 - r.ratio * 100).toFixed(1)}%），超过 ${QUOTA_USAGE_BLOCK_RATIO * 100}% 将自动降级`);
      }
      // 请求数 85% 就提醒：它是硬墙，而且比 token 先耗尽（hfapi 700 次/天，一次长对话 4~8 次请求）。
      if (reqLimit && reqRatio >= 0.85) {
        logThrottled(`quota-reqwarn:${provider}`, 2 * 3600_000,
          `[quota] ⚠️ ${provider} 今日请求数已用 ${reqPct}%（${reqTxt}），剩 ${reqLimit - Number(r.reqUsed || 0)} 次——请求数用完当天就断，token 还有池也没用`);
      }
      // 额度还有 → 之前那条「日配额熔断到明天」的全局闸门可以提前解除了。
      releaseDailyPause(provider, `日额度仅用 ${pct}%`);
      // PROBE_GATE：usage 探针读到真实额度且未触顶 = 账号额度确实恢复了。
      // 旧版这里只解全局日闸门，档位隔离/冷却/安静期还挂着，于是 hf 停站恢复后
      // 还要等冷却自然到期（2~30 分钟）才接回。补一次带 usage 凭据的解禁，
      // 让「hf 恢复后自动接回」真正即时生效。
      releaseTierQuarantine(tier, `usage 额度仅用 ${pct}%`, { probe: 'usage' });
      return;
    }
    if (r.kind === 'ok') {
      releaseTierQuarantine(tier, '探针通过', { probe });
      // 日配额熔断是全局闸门：只要有一家确认能用就该放行，
      // 否则换了 key / 充了值也得干等到明天零点（那正是「明明充钱了还是没反应」）。
      releaseDailyPause(provider, '探针通过');
      return;
    }
    if (r.kind === 'quota') {
      // 关键：探针每轮都跑，而已隔离的档位**每次探都会失败**（就是还没充值）。
      // 如果每次都走 quarantineTier，strikes 每轮 +1，一天就能把隔离堆到 30 天封顶——
      // 用户一充钱反而要等到一个月后才自动回来。所以分三种情况：
      const now = Date.now();
      const until = Number(modelTierQuarantine.get(tier) || 0);
      const provUntil = Number(modelProviderQuarantine.get(provider) || 0);
      if (until > now || provUntil > now) {
        // ① 已在隔离中且离到期还早 → 预期内的失败，什么都不做（不刷日志、不加罚）。
        const left = Math.max(until, provUntil) - now;
        if (left > 2 * 3600_000) return;
        // ② 快到期了（<2h）但确认仍不可用 → 把隔离续上，别等它到期后拿真实对话去撞墙。
        // 2026-11-06 修：续期**不是新的失败证据**，必须带 renew，否则每轮复测都 +1 strike，
        // 阶梯 24h→3d→7d→30d 一路顶上去。日志实证 22:39:50 longcat 因探针
        // code=too_many_requests（分钟级限流被判成 quota）连续第 3 次被关 7 天，
        // 而它 failAt 为空、同一时段探针一直 fetch failed —— 1000K 大窗口档就此消失，
        // 群聊 132K 上下文只剩 197K/200K 两档，连爆 1261。
        quarantineTier(tier, `隔离到期前复测仍不可用：${r.detail}`, { renew: true });
        return;
      }
      // ③ 之前没隔离，探针发现没额度 → 提前隔离，这就是「不等撞墙」的核心价值。
      quarantineTier(tier, r.detail);
      return;
    }
    if (r.kind === 'hard') {
      // 与 quota 同理：已在隔离中就不要每轮加罚一次。
      const now = Date.now();
      if (Number(modelTierQuarantine.get(tier) || 0) > now) return;
      if (Number(modelProviderQuarantine.get(provider) || 0) > now) return;
      quarantineTier(tier, r.detail);
      return;
    }
    if (r.kind === 'throttle') {
      // 限流 ≠ 没额度。智谱免费档 1 并发，探针撞上真实对话也会 1305，绝不能因此隔离。
      logThrottled(`quota-throttle:${provider}`, 6 * 3600_000, `[quota] ${provider} 探针被限流（不算额度问题，不隔离）：${r.detail}`);
      return;
    }
    if (r.kind === 'fail') {
      logThrottled(`quota-fail:${provider}`, 6 * 3600_000, `[quota] ${provider} 探针异常（不影响判定）：${r.detail}`);
    }
  }

  return { applyProbeResult };
}
