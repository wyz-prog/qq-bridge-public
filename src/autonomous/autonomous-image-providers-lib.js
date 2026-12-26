// 自主创作 · 生图 provider 路由（2026-12-10）：把多条生图路线做成可插拔、可降级的一层。
//
// 设计意图（为什么要这一层）：
//   任何单一免费生图 API 都是外部额度边界——pollinations 从免费变 402、HuggingFace 免费额度归零，
//   都是前车之鉴。所以不把 draw 绑死在一家，而是声明一组 provider，按优先级 + 健康度自动降级。
//
// 分层（免费优先，循环额度型 > 一次性额度型）：
//   agnes       本机账号池，与 QQ 生图同源，当前 $0（唯一已实装、默认启用）
//   cloudflare  Workers AI，每天 10,000 neurons ≈ flux-schnell 230 张/512²（需 CF Token，待接入）
//   modelscope  每日免费 Magicube ≈ Qwen-Image-2.1 250 张/天（需实名阿里云，异步任务制，待接入）
//   zhipu       CogView-3-Flash 免费模型（复用桥接 ZHIPU_API_KEY，2026-12-10 接入）
//
// 铁律：
//   1. 顶层零副作用、零网络、零读盘：import 不碰任何文件；密钥只在执行时按 provider 读取。
//   2. 失败隔离：单个 provider 失败（额度/网络/格式）只记原因并降级，不抛出打断主链路。
//   3. 不打印密钥：错误里只带 provider 名 + 状态码 + 短消息，绝不回显 key。
//   4. 可注入：fetchImpl / fsImpl / homeDir 全部参数化，测试用内存 fs + 假 fetch。

export const IMAGE_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'agnes', label: '本机 Agnes 账号池', free: true, recurring: true, needsKey: '账号池(已配)', status: 'active', note: '与 QQ 生图同源，当前 $0' }),
  Object.freeze({ id: 'cloudflare', label: 'Cloudflare Workers AI', free: true, recurring: true, needsKey: 'CF account_id + API Token', status: 'declared', note: '每天 10000 neurons ≈ flux-schnell 230 张/512²' }),
  Object.freeze({ id: 'modelscope', label: '魔搭 ModelScope', free: true, recurring: true, needsKey: 'ms-pool 三账号（已配）', status: 'active', note: '每天约 250 张，异步任务制，限非商用，2026-12-10 接入' }),
  Object.freeze({ id: 'zhipu', label: '智谱 CogView-3-Flash', free: true, recurring: true, needsKey: '桥接 ZHIPU_API_KEY（已配）', status: 'active', note: '免费模型 cogview-3-flash，同步协议，图链非永久需当场下载，2026-12-10 接入' }),
  // 2026-12-24 加的两档：计费路线，定位是免费额度全挂时的保底（用户不设日预算，按需出图）。
  Object.freeze({ id: 'bailian-turbo', label: '阿里百炼 通义万相 turbo（快档）', free: false, recurring: false, needsKey: '桥接 BAILIAN_API_KEY（已配）', status: 'active', note: 'wanx2.1-t2i-turbo，异步任务制，约 10s 出图，按张计费走阿里云余额，2026-12-24 接入' }),
  Object.freeze({ id: 'bailian-plus', label: '阿里百炼 通义万相 plus（精档）', free: false, recurring: false, needsKey: '桥接 BAILIAN_API_KEY（已配）', status: 'active', note: 'wanx2.1-t2i-plus，细节更好、更慢，按张计费，2026-12-24 接入' })
]);

export function listProviders() {
  return IMAGE_PROVIDERS.map((p) => ({ ...p }));
}

/** 只保留可部署的 provider：显式启用 + 已实装；声明态的不会被派活。 */
export function resolveRouting(cfg = {}) {
  const raw = cfg?.autonomous?.creative?.draw?.imageRouting ?? cfg?.autonomous?.creative?.imageRouting;
  const r = raw && typeof raw === 'object' ? raw : {};
  const order = Array.isArray(r.order) && r.order.length ? r.order.map(String) : ['agnes'];
  const enabled = r.enabled !== false;
  const fallbackOnError = r.fallbackOnError !== false;
  const known = new Set(IMAGE_PROVIDERS.map((p) => p.id));
  // 实装白名单：只有真正实现了生成函数并注入的 provider 才进部署表。
  // 2026-12-10：modelscope（ms-pool 三账号 + 异步任务制）、zhipu（复用桥接 ZHIPU_API_KEY + 同步协议）接入。
  // 2026-12-24：bailian-turbo / bailian-plus（通义万相两档，异步任务制）接入。
  const impl = new Set(['agnes', 'modelscope', 'zhipu', 'bailian-turbo', 'bailian-plus']);
  const orderFiltered = order.filter((id) => known.has(id));
  return {
    enabled,
    fallbackOnError,
    order: orderFiltered.length ? orderFiltered : ['agnes'],
    deployed: orderFiltered.filter((id) => impl.has(id)),
    cooldownMs: Number.isFinite(r.cooldownMs) && r.cooldownMs > 0 ? r.cooldownMs : 15 * 60 * 1000,
    maxAttempts: Number.isFinite(r.maxAttempts) && r.maxAttempts > 0 ? Math.min(10, Math.floor(r.maxAttempts)) : 4
  };
}

/** 路由判据：给定当前部署表，返回第一个可用 provider 及降级链。 */
export function planRoute(cfg = {}, { at = Date.now(), failures = {} } = {}) {
  const routing = resolveRouting(cfg);
  const now = Number(at) || Date.now();
  const healthy = routing.order.filter((id) => {
    if (!routing.deployed.includes(id)) return false;
    const f = failures && failures[id];
    if (!f) return true;
    return !f.until || Number(f.until) <= now;
  });
  return {
    ok: healthy.length > 0,
    provider: healthy[0] ?? null,
    chain: healthy.slice(0, routing.maxAttempts),
    skipped: routing.order.filter((id) => !healthy.includes(id)),
    reason: healthy.length ? 'ok' : 'no-deployed-provider'
  };
}

/** 生成 provider 接入说明（给人看，不含密钥），方便逐条补齐 KEY。 */
export function renderProviderGuide() {
  const lines = ['# 生图 provider 路线（免费优先）', ''];
  for (const p of IMAGE_PROVIDERS) {
    lines.push(`## ${p.id} · ${p.label}`);
    lines.push(`- 状态：${p.status === 'active' ? '已实装' : '声明态（配 KEY 后接入）'}`);
    lines.push(`- 免费：${p.free ? '是' : '否'} · 循环额度：${p.recurring ? '是' : '否'}`);
    lines.push(`- 凭据：${p.needsKey}`);
    lines.push(`- 说明：${p.note}`);
    lines.push('');
  }
  lines.push('> 路由顺序在 config.json → autonomous.creative.imageRouting.order；');
  lines.push('> 只有实装且未冷却的 provider 会被派活，声明态自动跳过，不会误用未配 KEY 的路线。');
  return lines.join('\n') + '\n';
}

export const DEFAULTS = Object.freeze({ order: ['agnes'], cooldownMs: 15 * 60 * 1000, maxAttempts: 4 });
