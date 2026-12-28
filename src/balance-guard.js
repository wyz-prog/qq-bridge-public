/**
 * 账本余额熔断（balance guard）。
 *
 * 为什么需要它：`groupBudget` 管的是「今天群聊花多少」，但它有个盲区——日预算是**每天重置**
 * 的，而 DSH 账本里的真金白银（百炼抵扣券 + 官方现金余额）是**不会重置**的。券烧完了日预算
 * 照样每天归零、AI 照样满血复活，只是每次复活都在烧现金。这个模块补的就是这层：
 * **余额低于阈值 → 整个群聊静默**，直到充值为止。
 *
 * 数据源：`~/.dsh/dsh-accounting/state.json`，由 `record-usage.mjs`（桥接 spawn-hidden 定期拉起）
 * 从百炼/官方 API 拉真实余额后写入。字段：
 *   { day, voucher: 269.2, official: 13.19, updatedAt: "2026-10-25 19:54:31" }
 *
 * 两个刻意的取舍：
 *
 * 1. **读不到账本一律放行**（ok:false 不熔断）。护栏的纪律是「宁可漏拦，不可误杀」——
 *    record-usage.mjs 偶尔拉取失败、或 state.json 被清掉重建时，不能把群聊永久搞哑。
 *    代价是：账本持续不可用时熔断会失效，这由日预算（groupBudget）兜底，两层护栏互补。
 *
 * 2. **30 秒 TTL 缓存**。余额从「花掉」到「写进 state.json」本来就有 record-usage 的拉取
 *    间隔，桥接侧再实时读文件也只是自欺；30 秒足够新鲜，又不会在唤醒风暴里反复读盘。
 */

import fs from 'node:fs';

const DEFAULT_STATE_FILE = '/home/user/.dsh/dsh-accounting/state.json';

/**
 * 解析 state.json，返回归一化的账本状态。
 * 返回 { ok, voucher, official, updatedAt, error? }；voucher/official 只在 ok:true 且字段合法时为数字。
 */
export function readAccountState(file = DEFAULT_STATE_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { ok: false, voucher: null, official: null, updatedAt: null, error: `读取余额账本失败：${error?.message ?? error}` };
  }
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (error) {
    return { ok: false, voucher: null, official: null, updatedAt: null, error: `余额账本不是合法 JSON：${error?.message ?? error}` };
  }
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const voucher = num(obj?.voucher);
  const official = num(obj?.official);
  // 两个字段都缺失视为数据不可用（账本被清空/格式变更），而不是「余额为 0」——
  // 把「读不到」误判成「没钱了」会把群聊永久静默，这个方向的错误必须避免。
  if (voucher == null && official == null) {
    return { ok: false, voucher: null, official: null, updatedAt: obj?.updatedAt ?? null, error: '余额账本缺少 voucher/official 字段' };
  }
  return {
    ok: true,
    voucher,
    official,
    updatedAt: obj?.updatedAt ?? null,
    error: null
  };
}

/**
 * 按「哪些余额算数」折算有效余额。
 * 默认 voucher + official 都计入：百炼券和官方现金都能抵扣 DeepSeek 开销，都是钱。
 * 若某一通道已经弃用（比如只走百炼券），把它关掉即可让熔断只看另一边。
 */
export function effectiveBalance(state, { useVoucher = true, useOfficial = true } = {}) {
  if (!state?.ok) return null;
  let total = 0;
  let any = false;
  if (useVoucher && state.voucher != null) { total += state.voucher; any = true; }
  if (useOfficial && state.official != null) { total += state.official; any = true; }
  return any ? total : null;
}

/**
 * 带 TTL 的余额读取器。桥接的唤醒闸门、发送闸门、提示词注入都会问「现在还有钱吗」，
 * reader 保证一轮里最多读一次盘。
 */
export function createBalanceGuardReader({
  file = DEFAULT_STATE_FILE,
  useVoucher = true,
  useOfficial = true,
  cacheMs = 30000,
  now = () => Date.now()
} = {}) {
  let cached = null;
  let cachedAt = 0;

  return function read() {
    const at = now();
    if (cached && at - cachedAt < cacheMs) return cached;
    const state = readAccountState(file);
    const balanceYuan = effectiveBalance(state, { useVoucher, useOfficial });
    cached = {
      ok: state.ok,
      balanceYuan,
      voucher: state.voucher,
      official: state.official,
      updatedAt: state.updatedAt,
      error: state.error
    };
    cachedAt = at;
    return cached;
  };
}

/**
 * 熔断线解析：支持三种写法——
 *   'daily' / null / undefined → 跟随日预算（dailyYuan），语义是"余额连今天都撑不完就停"；
 *   正数 → 固定阈值；
 *   其他非法值 → null（上层 shouldStopForBalance 对 null 一律放行，安全兜底）。
 *
 * 跟随 dailyYuan 而不是写死数字的原因：日预算改了熔断线必须同步变，两处分开配迟早漂移。
 */
export function resolveStopThreshold(stopBelowYuan, dailyYuan = 3) {
  if (stopBelowYuan == null || stopBelowYuan === 'daily') {
    const d = Number(dailyYuan);
    return Number.isFinite(d) && d > 0 ? d : 3;
  }
  const n = Number(stopBelowYuan);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 熔断判定：余额低于阈值返回 true。
 * 余额不可用（null）永远返回 false——见文件头「宁可漏拦，不可误杀」。
 */
export function shouldStopForBalance(balanceYuan, stopBelowYuan) {
  const threshold = Number(stopBelowYuan);
  if (!Number.isFinite(threshold) || threshold <= 0) return false;
  // 必须显式判 null/undefined：Number(null) 是 0，会把"账本读不到"误判成"余额 0 元"，
  // 朝着误杀的方向错（群聊被永久静默）。方向反了就是事故，所以不能靠 Number 的隐式转换。
  if (balanceYuan == null) return false;
  const b = Number(balanceYuan);
  if (!Number.isFinite(b)) return false;
  return b < threshold;
}
