// 整函数搬出：officeAceSessionValue（29 行，原 src/bridge.js L12130~L12158）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
//
// 2026-12-19 修两类：①本文件是 ESM（package.json type=module），却用 require() 取 child_process
// → 语法合法、跑到这一句才炸（check-all 的「ESM 里用 require」体检报的就是这里）；
// ②里面 spawn 的是裸名 'powershell.exe'，PATH 被裁就会 ENOENT。改成顶层 import + EXE()。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EXE } from './lib-exe.mjs';

export function createOfficeAceSessionValue(deps) {
  const path = deps.path;
  const os = deps.os;
  const fs = deps.fs;
  const setOaSessionCache = deps.setOaSessionCache;
  const OA_SESSION_MARKER = deps.OA_SESSION_MARKER;
  const OA_DECRYPT_B64 = deps.OA_DECRYPT_B64;
  const getOaSessionCache = deps.getOaSessionCache;

  async function officeAceSessionValue() {
    const now = Date.now();
    if (getOaSessionCache().value && getOaSessionCache().expiresAt > now) return getOaSessionCache().value;
    const home = String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh');
    const file = path.join(home, '..', '.office-claw', 'session.cookie');
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return ''; }
    if (!raw.trimStart().startsWith(OA_SESSION_MARKER)) return '';
    let out = '';
    try {
      const { stdout } = await promisify(execFile)(
        EXE('powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', OA_DECRYPT_B64],
        { env: { ...process.env, DSH_HUAWEI_COOKIE_FILE: file }, windowsHide: true, timeout: 20000 },
      );
      out = String(stdout).trim();
    } catch { return ''; }
    if (!out || out === 'MISSING') return '';
    try {
      const doc = JSON.parse(Buffer.from(out, 'base64').toString('utf8'));
      const value = typeof doc.value === 'string' ? doc.value : '';
      if (!value) return '';
      const exp = typeof doc.expires === 'number' && doc.expires > 0 ? doc.expires * 1000 - 60_000 : now + 60_000;
      setOaSessionCache({ value, expiresAt: exp });
      return value;
    } catch { return ''; }
  }

  return officeAceSessionValue;
}
