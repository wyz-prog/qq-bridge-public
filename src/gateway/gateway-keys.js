// 网关用途 key：读 / 首次生成（2026-12-12 从 bridge.js 的 startConsoleServer 里搬出来）
//
// 为什么单独成文件：这段逻辑短，但它守的是一条**不可逆**的安全线——
// `gateway-keys.json` 存在但解析不了时，绝不能"自动重建"：重建会轮换全部 key，
// 把所有调用方（群、私聊、脚本）瞬间踢成 401，而且旧 key 无法恢复。
// 这种规则必须能被测试单独钉住，不能埋在 10873 行的控制台函数里靠人记得。
//
// 依赖全由调用方注入（fs / crypto / log / 路径），所以测试可以拿临时目录跑，不碰真实 state。

import fsDefault from 'node:fs';
import cryptoDefault from 'node:crypto';

/**
 * @param {object} opts
 * @param {string} opts.keysFile  gateway-keys.json 的绝对路径
 * @param {string} opts.stateDir  state 目录（首次生成时确保存在）
 * @param {object} [opts.fs]      fs 实现，默认 node:fs
 * @param {object} [opts.crypto]  crypto 实现，默认 node:crypto
 * @param {(msg: string) => void} [opts.log] 日志函数，默认 console.log
 * @returns {{version: number, keys: Record<string, object>}}
 */
export function ensureGatewayKeys({ keysFile, stateDir, fs = fsDefault, crypto = cryptoDefault, log = () => {} }) {
  let doc = null;
  let exists = false;
  try {
    exists = fs.existsSync(keysFile);
    doc = JSON.parse(fs.readFileSync(keysFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch { doc = null; }
  if (doc && doc.keys && typeof doc.keys === 'object') return doc;

  if (exists) {
    // 文件存在但读坏了，绝不自动重建：重建会轮换全部 key，把所有调用方瞬间踢成 401。
    log('[gateway] gateway-keys.json 存在但无法解析，拒绝自动重建；请手工修正后重启');
    return { version: 1, keys: {} };
  }

  // 首次使用自动生成三把用途 key；auto 继续沿用 HOUSEKEEPING_API_KEY，不重复落盘。
  doc = { version: 1, keys: {} };
  for (const name of ['group', 'private', 'scripts']) {
    const key = crypto.randomBytes(24).toString('hex');
    doc.keys[key] = {
      name,
      aliases: name === 'scripts' ? ['scripts', 'private'] : [name],
      dailyRequestLimit: 0,
      dailyTokenLimit: 0,
    };
  }
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(keysFile, JSON.stringify(doc, null, 2), 'utf8');
    log(`[gateway] 已生成用途 key（${keysFile}）：group / private / scripts 各一把；dailyRequestLimit=0 表示不限`);
  } catch (e) {
    log(`[gateway] 用途 key 落盘失败：${String(e?.message || e).slice(0, 120)}`);
  }
  return doc;
}