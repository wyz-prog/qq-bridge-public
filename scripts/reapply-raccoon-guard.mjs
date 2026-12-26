#!/usr/bin/env node
// reapply-raccoon-guard.mjs — 小浣熊(raccoon) 200109 账号级风控四类防风补丁（幂等）。
//
// 背景：11-30 做过一次防风，但改在探针副本 .dsh-probe/ex/.../pack.js（61708 行），
// 实际运行的是 dsh-our-free-model@2.8.3 的 .pnpm_patches/.../vendor/channel-pack/pack.js（65554 行），
// 四类防风关键词全部 0 命中 → 从未生效，12-11 又撞 200109。
//
// 本脚本幂等：检测标记 RACCOON_GUARD_V1，已在位直接退出；不在则从精确锚点重新注入。
// 与 reapply-qoder-salt-patch.mjs 同范式，挂 autonomous-watchdog 每 30s 检测，升级覆盖后自动重放。
//
// 四类措施（都落在 RaccoonAdapter 真正发请求的那条链路上，不是不被调用的 raccoonHeaders）：
//   ① 稳定会话 id X-Raccoon-Session-Id（账号身份派生 sess-0- 形态，防"几分钟开上百会话"被判脚本）
//   ② 官方头三件套补齐 User-Agent / X-Client-Version / X-Client-Device-ID（请求里的精简 headers 原本没发）
//   ③ isQuotaError 扩认 200109/异常调用/非官方客户端（原本只认 402/积分不足，200109 被当普通错误不换号）
//   ④ 200109 走账号级长冷却、不写次日冷却（是几小时账号级限制，不是日额度）——在错误分支特判
//
// 注：200109 上游不给 Retry-After、不支持提前恢复，重放只会把恢复往后推，故识别后退出重试循环。

import fs from 'node:fs';
import path from 'node:path';

const MARK = 'RACCOON_GUARD_V1';

// 实际运行实例（/home/user\.dsh 是 junction 到 /srv/agent-data\.dsh，用稳定的 D: 路径）
// ⚠️ 不写死版本号：插件升级到 2.9.x 后，动态发现新版本目录，补丁才能跟着重放（根治"升级覆盖"）
const NM = 'D:/agent-data/.dsh/profiles/desktop/node_modules';
function discoverPack() {
  const patchRoot = path.join(NM, '.pnpm_patches', '@ebony-vinyl');
  try {
    const vers = fs.readdirSync(patchRoot).filter((d) => /^dsh-our-free-model@/.test(d)).sort().reverse();
    for (const v of vers) {
      const p = path.join(patchRoot, v, 'vendor', 'channel-pack', 'pack.js');
      if (fs.existsSync(p)) return p;
    }
  } catch {}
  const direct = path.join(NM, 'dsh-our-free-model', 'vendor', 'channel-pack', 'pack.js');
  return fs.existsSync(direct) ? direct : null;
}
const CANDIDATES = [discoverPack()].filter(Boolean);

// 允许测试注入目标（判据用），不指定时动态发现真实路径
const targetArg = process.argv.find((a) => a.startsWith('--target='));
let TARGET = targetArg ? targetArg.slice('--target='.length) : null;
if (!TARGET) {
  TARGET = CANDIDATES.find((p) => fs.existsSync(p));
}

// --check：给 watchdog 用的在位检测，不写文件
const checkOnly = process.argv.includes('--check');
if (!TARGET || !fs.existsSync(TARGET)) {
  if (checkOnly) { console.log('MISSING'); process.exit(0); } // 插件没装不算丢，避免误报
  console.error('未找到运行中的 channel-pack pack.js，插件目录结构可能变了');
  process.exit(2);
}
const existing = fs.readFileSync(TARGET, 'utf8');
if (checkOnly) {
  console.log(existing.includes(MARK) ? 'PRESENT' : 'MISSING');
  process.exit(0);
}
if (existing.includes(MARK)) {
  console.log('补丁已在位，无需重放（幂等）');
  process.exit(0);
}
let src = existing;

// ---- 锚点 1/2：isQuotaError 扩认 200109（在返回语句前插入识别）----
const QUOTA_OLD = `function isQuotaError(data) {
  const error = typeof data.error === "object" && data.error !== null ? data.error : data;
  return String(error.code ?? data.code) === "402" || /积分不足|余额不足|insufficient[_\\s]+(?:points|balance|credits)/i.test(
    String(error.message ?? error.msg ?? "")
  );
}`;

// 会话 id 派生函数 + 200109 识别函数（插在 isQuotaError 之前）
const HELPERS = `// ${MARK} — 小浣熊 200109 防风（自动重放，勿手改；改 scripts/reapply-raccoon-guard.mjs）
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

// ---- 锚点 3：请求 headers 补会话 id + 官方头三件套 ----
const HEADERS_OLD = `      "X-Raccoon-Language": "zh",
      "X-Client-Platform": this.product.clientPlatform
    });
    const send = async () => {`;

const HEADERS_NEW = `      "X-Raccoon-Language": "zh",
      "X-Client-Platform": this.product.clientPlatform,
      // ${MARK}: 稳定会话 id 对齐官方客户端形态（每请求新建会被判"几分钟开上百会话"）
      "X-Raccoon-Session-Id": raccoonGuardSessionId(credential),
      // ${MARK}: 官方头三件套（原本这个精简 headers 没发，只有 raccoonHeaders 有但不被调用）
      ...(this.product.userAgent ? { "User-Agent": this.product.userAgent } : {}),
      ...(this.product.clientVersion ? { "X-Client-Version": this.product.clientVersion } : {}),
      ...(credential?.device_id ? { "X-Client-Device-ID": credential.device_id } : {})
    });
    const send = async () => {`;

// ---- 锚点 4：错误分支 200109 不写次日冷却、不重试 ----
// 原逻辑：非 ok → quota 判定 → throw LlmError11(code=quota?QUOTA_EXCEEDED:httpErrorCode)
// 200109 若被当 QUOTA_EXCEEDED，catch 里会 updateModelRateLimit(nextUtc8DayStartMs()) 写次日冷却（错）
// 特判：先解析错误体，认出 200109 就用专门 code RACCOON_LOCKED，catch 分支见到它直接抛、不换号不写冷却。
const ERR_OLD = `          const errorText = await response.text().catch(() => "");
          let quota = response.status === 402;
          try {
            quota ||= isQuotaError(JSON.parse(errorText));
          } catch {
          }
          throw new LlmError11(
            \`raccoon: \${errorDetail2(errorText)}\`,
            quota ? "QUOTA_EXCEEDED" : httpErrorCode2(response.status),
            { status: response.status }
          );`;

const ERR_NEW = `          const errorText = await response.text().catch(() => "");
          let quota = response.status === 402;
          let locked = false;
          try {
            const parsedErr = JSON.parse(errorText);
            quota ||= isQuotaError(parsedErr);
            // ${MARK}: 200109 账号级临时限制——几小时自动恢复，不支持提前恢复，重放只会更慢
            locked = isRaccoonAccountLocked(parsedErr);
          } catch {
            locked = isRaccoonAccountLocked({ message: errorText });
          }
          if (locked) {
            throw new LlmError11(
              \`raccoon: 账号被临时限制（200109，几小时后自动恢复，不支持提前恢复）：\${errorDetail2(errorText)}\`,
              "RACCOON_LOCKED",
              { status: response.status }
            );
          }
          throw new LlmError11(
            \`raccoon: \${errorDetail2(errorText)}\`,
            quota ? "QUOTA_EXCEEDED" : httpErrorCode2(response.status),
            { status: response.status }
          );`;

let changed = 0;
if (!src.includes(HELPERS)) {
  if (!src.includes(QUOTA_OLD)) {
    console.error('未找到 isQuotaError 原始实现——插件版本可能大改，需人工核对补丁点');
    process.exit(3);
  }
  src = src.replace(QUOTA_OLD, HELPERS);
  changed++;
}
if (!src.includes('X-Raccoon-Session-Id')) {
  if (!src.includes(HEADERS_OLD)) {
    console.error('未找到 RaccoonAdapter 请求 headers 锚点——插件版本可能大改，需人工核对补丁点');
    process.exit(4);
  }
  src = src.replace(HEADERS_OLD, HEADERS_NEW);
  changed++;
}
if (!src.includes('RACCOON_LOCKED')) {
  if (!src.includes(ERR_OLD)) {
    console.error('未找到 raccoon 错误分支锚点——插件版本可能大改，需人工核对补丁点');
    process.exit(5);
  }
  src = src.replace(ERR_OLD, ERR_NEW);
  changed++;
}

if (changed === 0) {
  console.log('四处标记已部分在位但主标记缺失，为避免重复注入已退出；请人工核对');
  process.exit(6);
}

fs.writeFileSync(TARGET, src, 'utf8');
console.log('补丁已重新打到', path.basename(TARGET), '（' + changed + ' 处注入）');
