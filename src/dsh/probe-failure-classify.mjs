// DSH 探活失败分类（纯函数，无副作用）。
//
// 背景（2026-12-20 摸底）：旧探活把「探测失败」一律等同「DSH 真掉线」——超时、
// 端口关闭、鉴权失败、瞬断混在同一失败计数，第一轮失败就记断档起点、翻 ready 标志。
// 现场 09:00:22 端口=alive(HTTP 404) 仍被记成 outage；11:06 一条 126.6 分钟断档，
// 很可能就是把超时/瞬断误记成真离线拉长的。
//
// 分类口径（与 probeDshPort 的 kind 对齐）：
//   offline  进程不在 / 端口拒绝（ECONNREFUSED/RESET/UNREACHABLE/ENOTFOUND，kind=closed）→ 真离线，记断档。
//   alive    端口在听且 HTTP 有应答（含 404/5xx/鉴权）→ 服务层在，本轮是 RPC 瞬断/初始化/鉴权 → 噪声，不记断档。
//   silent   TCP 连上但不答（kind=silent）→ 临界卡死，单轮不记断档，由主链路连续阈值升级。
//
// 只做归类与「是否记真断档」的建议；streak 阈值、ready 翻转、断档落账仍在主链路。

const OFFLINE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOTFOUND', 'EPIPE']);
const AUTH_RE = /\b(401|403)\b|unauthorized|forbidden|鉴权|未授权|invalid token|unauthenticated/i;
const TIMEOUT_RE = /timeout|timed?\s*out|aborted|无响应|超时|abort/i;

/**
 * @param {'closed'|'alive'|'silent'|string} kind probeDshPort 返回的 kind
 * @param {string} errMsg 主探测 api.settings.describe 抛出的 message
 * @returns {{category:'offline'|'alive'|'silent', recordOutage:boolean, reason:string}}
 */
export function classifyProbeFailure(kind, errMsg = '') {
  const msg = String(errMsg || '');
  const codeMatch = msg.match(/\b(E[A-Z0-9]{3,})\b/);
  const code = codeMatch ? codeMatch[1] : '';

  // 端口层拒绝：进程不在，判真离线。
  if (kind === 'closed' || OFFLINE_CODES.has(code)) {
    return { category: 'offline', recordOutage: true, reason: `端口拒绝/进程不在（${kind}${code ? ' ' + code : ''}）` };
  }
  // 端口在听、HTTP 有应答：服务没挂，失败是 RPC 层瞬断/鉴权/初始化。
  if (kind === 'alive') {
    return { category: 'alive', recordOutage: false, reason: AUTH_RE.test(msg) ? '鉴权/未授权，服务层在' : '端口应答但 RPC 瞬断/初始化（非离线）' };
  }
  // 鉴权类报错也归噪声：不是掉线，是凭证/会话态问题。
  if (AUTH_RE.test(msg)) {
    return { category: 'alive', recordOutage: false, reason: '鉴权报错，服务层在' };
  }
  // 临界：TCP 连上不答，或只有超时/中断信号。按掉线处理（翻可用标志、入队等待）；
  // 断档起点照记，与旧行为一致——本轮只把确定在听的 alive 剔出离线路径。
  if (kind === 'silent' || TIMEOUT_RE.test(msg)) {
    return { category: 'silent', recordOutage: true, reason: TIMEOUT_RE.test(msg) ? '单轮超时/中断，临界待连续阈值' : 'TCP 连上不答，临界存疑' };
  }
  // 未知类型：保守归 silent（按掉线处理），等连续失败再升级。
  return { category: 'silent', recordOutage: true, reason: `未知失败类型，按临界处理：${msg.slice(0, 60)}` };
}
