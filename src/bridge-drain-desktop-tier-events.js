// 2026-12-18 增（老大令「某档失败就别反复撞，装到每个档位」）：
// 内核回传的失败事件以前只进健康账（recordTierOutcome），不给冷却 → isTierBlocked() 永远 false
// → 内核下一发立刻又撞同一档。现在同一批事件同时进统一短闸（src/tier/tier-fail-breaker.js），跨会话生效。
import { noteTierFailure } from './tier/tier-fail-breaker.js';

// 整函数搬出：drainDesktopTierEvents（59 行，原 src/bridge.js L18136~L18194）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDrainDesktopTierEvents(deps) {
  const fs = deps.fs;
  const desktopEventSeen = deps.desktopEventSeen;
  const logThrottled = deps.logThrottled;
  const log = deps.log;
  const recordTierOutcome = deps.recordTierOutcome;
  const DESKTOP_EVENTS_FILE = deps.DESKTOP_EVENTS_FILE;
  const setDesktopEventsOffset = deps.setDesktopEventsOffset;
  const DESKTOP_EVENT_KINDS = deps.DESKTOP_EVENT_KINDS;

  const getDesktopEventsOffset = deps.getDesktopEventsOffset;
  function drainDesktopTierEvents() {
    let applied = 0;
    try {
      let st;
      try {
        st = fs.statSync(DESKTOP_EVENTS_FILE);
      } catch {
        setDesktopEventsOffset(-1); // 文件被删/还没生成 → 等下次
        return 0;
      }
      if (getDesktopEventsOffset() < 0 || st.size < getDesktopEventsOffset()) setDesktopEventsOffset(st.size);
      if (st.size === getDesktopEventsOffset()) return 0;
      const len = Math.min(st.size - getDesktopEventsOffset(), 256 * 1024);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(DESKTOP_EVENTS_FILE, 'r');
      let read = 0;
      try {
        read = fs.readSync(fd, buf, 0, len, getDesktopEventsOffset());
      } finally {
        fs.closeSync(fd);
      }
      let text = buf.subarray(0, read).toString('utf8');
      let consumed = read;
      // 尾部可能是半行（插件正在写）→ 丢掉这半行，下次从它开头重读
      const cut = text.lastIndexOf('\n');
      if (cut < 0) {
        setDesktopEventsOffset(getDesktopEventsOffset() + (read)); // 一整屏都没有换行 → 异常文件，跳过，别卡死
        return 0;
      }
      text = text.slice(0, cut);
      consumed = Buffer.byteLength(text, 'utf8') + 1;
      setDesktopEventsOffset(getDesktopEventsOffset() + (consumed));
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue; // 半行/坏行：跳过，不因一条脏数据停掉整条回传
        }
        const tier = String(rec?.tier || '');
        const kind = String(rec?.kind || '');
        if (!tier.includes('/') || !DESKTOP_EVENT_KINDS.has(kind)) continue;
        const key = `${Number(rec.at) || 0}|${tier}|${kind}`;
        if (desktopEventSeen.has(key)) continue;
        desktopEventSeen.add(key);
        if (desktopEventSeen.size > 800) desktopEventSeen.delete(desktopEventSeen.values().next().value);
        const msCost = Number(rec.ms) || 0;
        recordTierOutcome(tier, kind, msCost, 1);
        // 同一事件也上短闸：桥接不再只是「记账」，而是真的会拦住下一次撞。
        // 2026-12-22 补（假熔断）：耗时 <50ms 的 fail 不是「模型回了但失败」，是请求根本没发出去——
        // 端点表里没有这个 provider 时当场判 no-endpoint 返回，实测 6~9ms。
        // 这种失败记健康账有用（说明这档配置是坏的、该摘），但不能累加成熔断 strikes：
        // qqbridge-qoder/qfmodel 就是这样被桌面侧每 5 分钟一条累到 239 次，假熔断占着链位，
        // 每轮回绕都白撞一次，还会把「链可用档数」算高。
        if (kind === 'fail' && msCost > 0 && msCost < 50) {
          logThrottled(`desktop-tier-nofail-${tier}`, 10 * 60_000,
            `[health] ${tier} 的失败只用了 ${msCost}ms（没到端点就返回），记健康账但不进熔断闸`);
        } else {
          try { noteTierFailure(tier, kind, String(rec.code || '')); } catch { /* 闸失败不影响记账 */ }
        }
        applied++;
      }
      if (applied) {
        logThrottled('desktop-tier-events', 5 * 60_000, `[health] 桌面侧回传 ${applied} 条失败事件已入健康账（累计读到 ${getDesktopEventsOffset()} 字节）`);
      }
      return applied;
    } catch (e) {
      log(`⚠️ 桌面失败回传读取异常（不影响发送）：${e?.message ?? e}`);
      return applied;
    }
  }

  return drainDesktopTierEvents;
}
