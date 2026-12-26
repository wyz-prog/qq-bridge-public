#!/usr/bin/env node
// reapply-raccoon-guard-v3.mjs — 小浣熊 200109 四类防风补丁（适配 our-free-model 3.0.1+）。
//
// 背景：3.0.1 的 pack.js 结构与 2.8.3 不同（LlmError11→12、错误分支多 retryAfterMs），
// 原 reapply-raccoon-guard.mjs 的 4 个锚点匹配不上，且它的 discoverPack() 优先命中
// .pnpm_patches/2.8.3 旧文件，导致 --check 假绿、实际运行实例无补丁。本脚本修正两点：
//   ① 优先打真实运行实例 node_modules/dsh-our-free-model/.../pack.js（不是 .pnpm_patches 残留）
//   ② 用 3.0.1 的锚点；锚点不符则报错退出，不盲改。
//
// 四类措施（都落在 RaccoonAdapter 真正发请求的链路）：
//   ① 稳定会话 id X-Raccoon-Session-Id（账号身份派生 sess-0- 形态）
//   ② 官方头三件套 User-Agent / X-Client-Version / X-Client-Device-ID
//   ③ isQuotaError 扩认 200109/异常调用/非官方客户端
//   ④ 200109 走 RACCOON_LOCKED 账号级长冷却、不重试、不写次日冷却

import fs from 'node:fs';
import path from 'node:path';

const MARK = 'RACCOON_GUARD_V1';
const NM = 'D:/agent-data/.dsh/profiles/desktop/node_modules';

// 优先真实运行实例；兼容老布局（.pnpm_patches）作为兜底
function discoverPack() {
  const live = path.join(NM, 'dsh-our-free-model', 'vendor', 'channel-pack', 'pack.js');
  if (fs.existsSync(live)) return live;
  const patchRoot = path.join(NM, '.pnpm_patches', '@ebony-vinyl');
  try {
    const vers = fs.readdirSync(patchRoot).filter((d) => /^dsh-our-free-model@/.test(d)).sort().reverse();
    for (const v of vers) {
      const p = path.join(patchRoot, v, 'vendor', 'channel-pack', 'pack.js');
      if (fs.existsSync(p)) return p;
    }
  } catch {}
  return null;
}

const targetArg = process.argv.find((a) => a.startsWith('--target='));
let TARGET = targetArg ? targetArg.slice('--target='.length) : discoverPack();
const checkOnly = process.argv.includes('--check');
if (!TARGET || !fs.existsSync(TARGET)) {
  if (checkOnly) { console.log('MISSING'); process.exit(0); }
  console.error('未找到运行中的 channel-pack pack.js');
  process.exit(2);
}
let src = fs.readFileSync(TARGET, 'utf8');
if (checkOnly) {
  console.log(src.includes(MARK) ? 'PRESENT' : 'MISSING');
  process.exit(0);
}
if (src.includes(MARK)) { console.log('补丁已在位，无需重放（幂等）'); process.exit(0); }

// ---- ①+③ helpers：会话 id 派生 + 200109 识别，插在 isQuotaError 之前 ----
const QUOTA_OLD = `function isQuotaError(data) {
  const error = typeof data.error === "object" && data.error !== null ? data.error : data;
  return String(error.code ?? data.code) === "402" || /积分不足|余额不足|insufficient[_\\s]+(?:points|balance|credits)/i.test(
    String(error.message ?? error.msg ?? "")
  );
}`;
const HELPERS = `// ${MARK} — 小浣熊 200109 防风 v3（自动重放，勿手改；改 scripts/reapply-raccoon-guard-v3.mjs）
function raccoonGuardSessionId(credential) {
  const raw = String(credential?.access_token ?? credential?.device_id ?? 'raccoon-anon');
  let h = 0;
  for (let i = 0; i < raw.length; i++) { h = (h * 31 + raw.charCodeAt(i)) | 0; }
  return 'sess-0-' + (h >>> 0).toString(16).padStart(8, '0');
}
function isRaccoonAccountLocked(data) {
  const error = typeof data.error === "object" && data.error !== null ? data.error : data;
  const flat = String(error.code ?? data.code ?? '') + ' ' + String(error.message ?? error.msg ?? error.detail ?? '');
  return /200109|异常调用|非官方客户端|临时限制/.test(flat);
}
${QUOTA_OLD}`;

// ---- ② headers 三件套 + 会话 id ----
const HEADERS_OLD = `      "X-Raccoon-Language": "zh",
      "X-Client-Platform": this.product.clientPlatform
    });
    const send = async () => {`;
const HEADERS_NEW = `      "X-Raccoon-Language": "zh",
      "X-Client-Platform": this.product.clientPlatform,
      // ${MARK}: 稳定会话 id（每请求新建会被判"几分钟开上百会话"）
      "X-Raccoon-Session-Id": raccoonGuardSessionId(credential),
      // ${MARK}: 官方头三件套（精简 headers 原本没发）
      ...(this.product.userAgent ? { "User-Agent": this.product.userAgent } : {}),
      ...(this.product.clientVersion ? { "X-Client-Version": this.product.clientVersion } : {}),
      ...(credential?.device_id ? { "X-Client-Device-ID": credential.device_id } : {})
    });
    const send = async () => {`;

// ---- ④ 错误分支：200109 → RACCOON_LOCKED，不重试不写次日冷却（3.0.1 带 retryAfterMs）----
const ERR_OLD = `          const errorText = await response.text().catch(() => "");
          let quota = response.status === 402;
          try {
            quota ||= isQuotaError(JSON.parse(errorText));
          } catch {
          }
          const retryAfterMs = !quota && response.status === 429 ? rateLimitCooldownFromHeaders(response.headers) : void 0;
          throw new LlmError12(
            \`raccoon: \${errorDetail2(errorText)}\`,
            quota ? "QUOTA_EXCEEDED" : httpErrorCode2(response.status),
            {
              status: response.status,
              ...retryAfterMs === void 0 ? {} : { providerRetryAfterMs: retryAfterMs }
            }
          );`;
const ERR_NEW = `          const errorText = await response.text().catch(() => "");
          let quota = response.status === 402;
          let locked = false;
          try {
            const parsedErr = JSON.parse(errorText);
            quota ||= isQuotaError(parsedErr);
            // ${MARK}: 200109 账号级临时限制，几小时自动恢复、不支持提前恢复，重放只会更慢
            locked = isRaccoonAccountLocked(parsedErr);
          } catch {
            locked = isRaccoonAccountLocked({ message: errorText });
          }
          if (locked) {
            throw new LlmError12(
              \`raccoon: 账号被临时限制（200109，几小时后自动恢复，不支持提前恢复）：\${errorDetail2(errorText)}\`,
              "RACCOON_LOCKED",
              { status: response.status }
            );
          }
          const retryAfterMs = !quota && response.status === 429 ? rateLimitCooldownFromHeaders(response.headers) : void 0;
          throw new LlmError12(
            \`raccoon: \${errorDetail2(errorText)}\`,
            quota ? "QUOTA_EXCEEDED" : httpErrorCode2(response.status),
            {
              status: response.status,
              ...retryAfterMs === void 0 ? {} : { providerRetryAfterMs: retryAfterMs }
            }
          );`;

let changed = 0;
if (!src.includes('isRaccoonAccountLocked')) {
  if (!src.includes(QUOTA_OLD)) { console.error('锚点③未匹配：isQuotaError 实现变了'); process.exit(3); }
  src = src.replace(QUOTA_OLD, HELPERS); changed++;
}
if (!src.includes('X-Raccoon-Session-Id')) {
  if (!src.includes(HEADERS_OLD)) { console.error('锚点②未匹配：RaccoonAdapter headers 变了'); process.exit(4); }
  src = src.replace(HEADERS_OLD, HEADERS_NEW); changed++;
}
if (!src.includes('RACCOON_LOCKED')) {
  if (!src.includes(ERR_OLD)) { console.error('锚点④未匹配：错误分支变了（LlmError 编号或 retryAfterMs）'); process.exit(5); }
  src = src.replace(ERR_OLD, ERR_NEW); changed++;
}
if (changed === 0) { console.log('标记部分在位但主标记缺失，退出以免重复注入'); process.exit(6); }
fs.writeFileSync(TARGET, src, 'utf8');
console.log(`补丁已打到 ${TARGET}（${changed} 处）`);
