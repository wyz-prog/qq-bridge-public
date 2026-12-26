// DSH 首次从就绪跌落不可用时的现场快照（B2，2026-12-12）
//
// 为什么抽出来：这段本来写在 bridge.js 里（12 行），把 41907 的硬上限顶穿了 12 行。
// bridge 只该留接线，采集细节放模块里——和 disposer-registry / state-tx 同一套处置。
//
// 行为与原来等价：只读采集（错误、连续失败次数、端口听感、会话数）落一行 jsonl，
// 不探测 DSH 的配置、不改任何状态；任何异常都吞掉，绝不影响主探测流程。
// 唯一例外（2026-12-13）：掉线收尾会顺手清一次可证明失效的账本锁，见文件末尾。
import fs from 'node:fs';
import path from 'node:path';
import { healLedgerLock } from './dsh-ledger-lock-heal.js';
import { healCredentialsLock } from './dsh-credentials-lock-heal.js';

export function recordDshUnavailable({ stateDir, errMsg, failStreak, probe, apiBase, convs }) {
  const line = {
    ts: new Date().toISOString(),
    err: errMsg,
    failStreak,
  };
  try {
    line.host = new URL(apiBase || '').host;
  } catch {
    line.host = '';
  }
  // probe 是 bridge 自己的端口听感函数，可能 reject；失败就留空，不让快照把主流程带死
  return Promise.resolve()
    .then(() => (typeof probe === 'function' ? probe() : null))
    .then((pp) => {
      line.portKind = pp?.kind ?? '';
      line.portDetail = pp?.detail ?? '';
    })
    .catch(() => {
      line.portKind = '';
      line.portDetail = '';
    })
    .then(() => {
      line.convs = convs ?? -1;
      fs.appendFileSync(path.join(stateDir, 'dsh-unavailable-snapshot.jsonl'), `${JSON.stringify(line)}\n`);
    })
    // 掉线这一刻顺手清账本锁（2026-12-13）：DSH 已被判定不可用，正是「进程不在、
    // 下次启动还没发生」的窗口。判定交给 heal-ledger-lock.mjs（与 dsh-cost-meter
    // 同一套 staleLedgerLockOwner），活写入者不会被误伤；清锁失败不影响快照。
    .then(() => { try { healLedgerLock('DSH 掉线'); } catch { /* 忽略 */ } })
    // 同一窗口清 credentials 锁（2026-12-16）：残锁是「connection 插件没激活 → 黑窗口」的直接原因。
    .then(() => { try { healCredentialsLock('DSH 掉线'); } catch { /* 忽略 */ } });
}