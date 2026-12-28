// 整函数搬出：pollSnowlumaStatus（42 行，原 src/bridge.js L8865~L8906）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { readLastInbound, decideSilenceCatchup } from './inbound/inbound-silence.js';
export function createPollSnowlumaStatus(deps) {
  const noteReceiveHealth = deps.noteReceiveHealth;
  const reportSnowlumaHealth = deps.reportSnowlumaHealth;
  const cfg = deps.cfg;
  const snowlumaHealth = deps.snowlumaHealth;
  const setHistoryCatchupBootDone = deps.setHistoryCatchupBootDone;
  const catchUpLostHistory = deps.catchUpLostHistory;
  const getHistoryCatchupBootDone = deps.getHistoryCatchupBootDone;
  // 2026-12-27：入站基准读取改成可注入（默认仍是 inbound-silence 那个实现）。
  // 原来直调 import，下面的 try/catch 兜底分支永远走不到 —— 覆盖率棘轮把它记成未覆盖代码，
  // 而「看门狗自己炸了不许连坐心跳」这条恰恰只在异常时才有意义，必须能被测。
  const readLastInboundOf = deps.readLastInbound || readLastInbound;

  // 2026-12-24：睡眠/挂起后补历史。
  // 现场（12-24 11:50）：他 11:50 发「刚醒」+ 一张图，她到 11:57 都没动静；
  // social-v2 里 `lastIncomingAt` 还是 02:04，`get_friend_msg_history` 里消息明明在。
  // 真因：这台机器 09:04~11:57 睡了近三小时，桥接进程（pid 33444）从头到尾没退，
  // 所以「上线补历史」那次开机一次性触发（getHistoryCatchupBootDone）永远不会再跑，
  // OneBot 在睡眠期间也不会把消息重推 —— 消息只留在 QQ 历史里，谁都不去取。
  // 判据：本函数由 5 秒心跳调用，相邻两次的正常间隔是秒级；若墙钟跳了 RESUME_GAP_MS 以上，
  // 只能是进程被挂起（睡眠/休眠/被冻结）。此时补一次历史，catchUpLostHistory 自带
  // 60s 节流 + 运行中互斥 + 水位去重，重复调用安全。
  const RESUME_GAP_MS = 90_000;
  let lastPollAtMs = 0;
  // 入站静默看门狗（2026-12-25）：hook 哑掉时靠自己捞消息，见 src/inbound/inbound-silence.js 顶部。
  let lastSilenceCatchupAt = 0;

  async function pollSnowlumaStatus() {
    const nowMs = Date.now();
    const gapMs = lastPollAtMs > 0 ? nowMs - lastPollAtMs : 0;
    lastPollAtMs = nowMs;
    if (gapMs > RESUME_GAP_MS) {
      console.log(`[桥接] 检测到挂起恢复：上一轮心跳在 ${Math.round(gapMs / 1000)}s 前（睡眠/冻结）→ 补一次聊天历史`);
      void catchUpLostHistory('挂起恢复');
    }
    // 静默看门狗：桥接活着、但入站事件久不到 → 说明 hook 可能哑了，主动去历史里捞一次。
    // 判据与阈值在 src/inbound/inbound-silence.js，纯函数，单测覆盖；这里只负责按拍执行。
    // 整段独立兜底：看门狗自身异常（读盘偶发等）只记一笔，不冒泡跳过后面的健康上报。
    try {
      const lastInbound = readLastInboundOf();
      const lastInboundAt = lastInbound?.at || 0;
      const silence = decideSilenceCatchup({
        now: nowMs,
        lastInboundAt,
        lastAttemptAt: lastSilenceCatchupAt,
      });
      if (silence.due) {
        lastSilenceCatchupAt = nowMs;
        console.log(`[桥接] 入站静默看门狗：${silence.reason}（最后一条在 ${new Date(lastInboundAt).toLocaleString('zh-CN')}）→ 主动补一次聊天历史`);
        void catchUpLostHistory('静默巡检');
      }
    } catch (error) {
      console.error('[桥接] 静默看门狗异常（不影响本轮健康上报）：', error?.message ?? error);
    }
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    try {
      const res = await fetch(`${httpUrl}/get_status`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}),
        },
        body: '{}',
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok') {
        snowlumaHealth.goodError = `HTTP ${res.status}${body?.wording ? ` ${body.wording}` : ''}`;
        // 401 = 配置里的 token 和 SnowLuma 内存里的对不上：99% 是「改了 token 但 SnowLuma 没重读配置」。
        // 2026-11-20 事故：轮换只改了文件没重启 SnowLuma，桥接热重载后发送全 unauthorized。只提示一次。
        if (res.status === 401 && !snowlumaHealth.tokenMismatchLogged) {
          snowlumaHealth.tokenMismatchLogged = true;
          console.error('[SnowLuma] 401：SnowLuma 不认当前 token —— 多半是轮换后没重启 SnowLuma。'
            + '修法：node scripts/rotate-snowluma-token.mjs（自动重启并验证），或手动重开 launcher.bat。');
        }
      } else {
        snowlumaHealth.tokenMismatchLogged = false;
        noteReceiveHealth(body.data?.good, 'get_status');
        if (typeof body.data?.online === 'boolean') {
          snowlumaHealth.accountOnline = body.data.online;
          // 首次观测到在线就补一次，**不判边沿**：心跳（@16122 附近）会先把 accountOnline
          // 刷成 true，等这里轮询回来时「离线→在线」边沿早被吃掉，边沿判定必然失效（v1 踩过）。
          // catchUpLostHistory 自带 60s 节流 + 运行中互斥 + 水位去重，重复调用安全。
          if (body.data.online === true && !getHistoryCatchupBootDone()) {
            setHistoryCatchupBootDone(true);
            void catchUpLostHistory('上线');
          }
        }
      }
    } catch (error) {
      snowlumaHealth.goodError = error?.message ?? String(error);
    }
    snowlumaHealth.goodCheckedAt = Date.now();
    reportSnowlumaHealth();
  }

  return pollSnowlumaStatus;
}
