// 管家 P0 告警的对外通知（2026-12-18 从 scripts/butler.mjs 整段搬出，便于直测 + 瘦身主文件）。
//
// 两条通道，互相独立、各有 24h 去重账本：
//   · QQ（butler.qqNotifyP0）：只写 state/butler/notify-pending.json，等桥在线时由
//     src/bridge-flush-butler-notification.js 统一发，避免「桥挂了」那次发丢。
//   · 桌面弹窗（butler.desktopNotifyP0）：管家进程直接调 scripts/remind-toast.ps1
//     （Windows Toast，失败回落托盘气泡），不依赖桥在线——2026-12-18 老大定：
//     「别发我 QQ 上，就在电脑上的弹窗提醒吧」。弹窗失败不记已发，下一轮重试。
import { spawnSync } from 'node:child_process';
import { EXE } from '../src/lib-exe.mjs';

/** 真弹一次 Windows 通知；返回是否成功。抽成导出函数方便测试里换桩。 */
export function showDesktopToast(toastScript, title, body) {
  try {
    const r = spawnSync(EXE('powershell.exe'), [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', toastScript, '-Title', title, '-Body', body,
    ], { timeout: 30_000, windowsHide: true });
    return r.status === 0;
  } catch { return false; }
}

/**
 * @param {object} deps
 * @param {string} deps.pendingPath      QQ 待发标记（桥侧消费）
 * @param {string} deps.sentPath         QQ 已发账本（桥侧写，管家只读）
 * @param {string} deps.desktopSentPath  桌面弹窗已提醒账本（管家自己读写）
 * @param {string} deps.toastScript      scripts/remind-toast.ps1 路径
 * @param {(title:string, body:string)=>boolean} [deps.toast] 测试注入
 */
export function createButlerNotify(deps = {}) {
  const { pendingPath, sentPath, desktopSentPath, toastScript } = deps;
  const readJson = deps.readJson ?? (() => null);
  const writeJson = deps.writeJson ?? (() => {});
  const iso = deps.iso ?? (() => new Date().toISOString());
  const now = deps.now ?? (() => Date.now());
  const dryRun = deps.dryRun === true;
  const toast = deps.toast ?? ((title, body) => showDesktopToast(toastScript, title, body));
  const DAY_MS = 24 * 3600 * 1000;

  function prepareNotification(butler, l3 = []) {
    const qq = butler?.qqNotifyP0 === true;
    const desktop = butler?.desktopNotifyP0 === true;
    if (!qq && !desktop) return { enabled: false, reason: '默认关闭' };
    if (dryRun) return { enabled: false, reason: 'dry-run' };
    const p0 = (Array.isArray(l3) ? l3 : []).filter((x) => x && x.severity === 'P0');
    if (!p0.length) return { enabled: true, reason: '无 P0 项，不推送' };
    const lines = p0.slice(0, 3).map((x, i) => `${i + 1}. ${x.title} → ${x.impact}`);
    const text = `⚠️【管家】${p0.length} 项急需处理\n${lines.join('\n')}\n明细：state/butler/latest.md`;
    const out = { enabled: true };
    const reasons = [];

    if (qq) {
      const sent = readJson(sentPath, {}) || {};
      const fresh = p0.filter((x) => now() - (sent[x.id] || 0) > DAY_MS);
      if (!fresh.length) reasons.push('QQ：同类 P0 24h 内已推送过');
      else {
        writeJson(pendingPath, { at: iso(), text, ids: fresh.map((x) => x.id), sentAt: null });
        out.qq = { queued: fresh.map((x) => x.id) };
        reasons.push(`已写待发标记，${fresh.length} 项 P0（桥在线后发送）`);
      }
    }

    if (desktop) {
      const dSent = readJson(desktopSentPath, {}) || {};
      const fresh = p0.filter((x) => now() - (dSent[x.id] || 0) > DAY_MS);
      if (!fresh.length) reasons.push('桌面：同类 P0 24h 内已提醒过');
      else {
        const body = `${fresh.length} 项急需处理：${fresh.map((x) => x.title).join('；')}`.slice(0, 200);
        let shown = false;
        try { shown = toast('管家 P0 告警', body) === true; } catch { shown = false; }
        if (shown) {
          const t = now();
          for (const x of fresh) dSent[x.id] = t;
          writeJson(desktopSentPath, dSent);
          out.desktop = { shown: fresh.map((x) => x.id) };
          reasons.push(`已弹桌面提醒，${fresh.length} 项 P0`);
        } else {
          out.desktop = { failed: fresh.map((x) => x.id) };
          reasons.push('桌面弹窗失败（不记已发，下次重试）');
        }
      }
    }

    out.reason = reasons.join('；');
    return out;
  }

  return { prepareNotification };
}