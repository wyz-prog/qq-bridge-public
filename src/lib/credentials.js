/**
 * DSH 凭据读取：统一一处，别再手写正则。
 *
 * 【为什么要有它】2026-12-28 实测踩到：凭据文件里的长 key 被写成 YAML 折叠块
 *
 *     refs:
 *       BAILIAN_API_KEY: >-
 *         sk-xxxx
 *
 * 而桥接里当时有 5 处各自手写的 `^\s*KEY\s*:\s*['"]?([^'"\s#]+)` 正则，匹配到的
 * 是折叠标记 `>-` 本身 —— 于是拿字符串 ">-" 当 key 发给阿里，每轮都是
 * `HTTP 401: Incorrect API key provided`，语音识别／文生图／性情沉淀全部静默失效，
 * 而日志里看不出"key 没读到"，只看到"key 不对"，很容易误判成 key 过期去换号。
 *
 * 【真实布局】凭据文件是 `{ version, refs: { KEY: '<值>' }, records }`，
 * 直接取 `doc[KEY]` 也会取不到（见 src/bridge-read-raccoon-credential.js 里
 * 2026-12-15 的同一条坑）。所以这里 refs 优先、顶层兜底。
 *
 * 【约定】只返字符串；读不到返 ''；折叠标记本身当"没读到"；不打印、不落日志、不缓存。
 */

import fsDefault from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';

/** YAML 块标量标记（`>`、`>-`、`|`、`|-`…）：它是语法，不是值。 */
const BLOCK_MARKER = /^[>|][+-]?$/;

/**
 * 从 YAML 文本里取一个凭据值（纯函数，便于离线用例）。
 * @param {string} txt 凭据文件全文
 * @param {string} name 键名，如 BAILIAN_API_KEY
 * @returns {string} 取到的值；取不到返 ''
 */
export function readCredentialFromText(txt, name) {
  const keyName = String(name ?? '').trim();
  if (!keyName || typeof txt !== 'string' || !txt.trim()) return '';
  let doc;
  try { doc = yaml.load(txt); } catch { return ''; }
  if (!doc || typeof doc !== 'object') return '';
  for (const box of [doc.refs, doc]) {
    if (!box || typeof box !== 'object') continue;
    const raw = box[keyName];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (value && !BLOCK_MARKER.test(value)) return value;
  }
  return '';
}

/**
 * 取一把凭据：环境变量优先（便于测试与临时覆盖），否则读 ~/.dsh/.credentials.yaml。
 * @param {string} name 键名
 * @param {{env?:object, fs?:object, homeDir?:string}} [opts]
 * @returns {string}
 */
export function readCredential(name, { env = process.env, fs: fsImpl = fsDefault, homeDir = os.homedir() } = {}) {
  const keyName = String(name ?? '').trim();
  if (!keyName) return '';
  const fromEnv = env?.[keyName];
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  try {
    const file = path.join(homeDir, '.dsh', '.credentials.yaml');
    return readCredentialFromText(fsImpl.readFileSync(file, 'utf8'), keyName);
  } catch {
    return '';
  }
}
