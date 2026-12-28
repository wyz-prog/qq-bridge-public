// 白名单策略闸门：路径必须在 roots 内（realpath 归一、拒绝前缀伪装），
// 应用必须在允许列表，egress 动作默认全禁。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 动作侵入性分级（2026-12-06 用户语义）：
//   安静动作 = 不抢窗口、不抢鼠标、不碰前台，用户在场也能自己做；
//   侵入动作 = 抢窗口/鼠标/屏幕（screenshot/ocr/open_app），必须真离场才做。
// 单一真相源：下游 intent/scheduler/exec 都查这张表，不在多处各写一份。
// 2026-12-06 补：list_windows / read_file 是只读动作（不抢焦点），归安静档；
// 2026-12-14 改：screenshot 不抢窗口/鼠标/前台，只是把屏幕拍下来 → 归安静档，在场也能做
// （老大口径：要她自己主动做事，不是排她一天上线几次；看桌面是她自己的眼睛）。
// 隐私边界仍在：截图只落她自己的账本，不进 QQ、不外发。
export const ACTION_INTRUSIVENESS = Object.freeze({
  write_playground: 'quiet',
  list_windows: 'quiet',
  read_file: 'quiet',
  screenshot: 'quiet',
  ocr: 'intrusive',
  open_app: 'intrusive',
  // 2026-12-06：外发动作不抢窗口/鼠标，归安静档；是否允许仍由 egress 配置与出口检查决定。
  publish: 'quiet',
  comment: 'quiet',
  dm: 'quiet',
  upload: 'quiet',
  // 2026-12-08 对外社交：在群里说一句话不抢窗口，归安静档；是否真发由 autonomous.social 与出口检查决定。
  group_message: 'quiet',
  // 2026-12-11 创作动作：draw 走生图 API、sing 走 RVC 脚本写文件到 playground，
  // 都不抢窗口/鼠标/屏幕 → 归安静档，在场也能做（用户定：在场也能唱）。
  // 回归 bug：漏登记时 actionIntrusiveness 返回 unknown → presence 闸门 fail-closed 拒，
  // 出现「DECIDE sing(AWAY) 后紧跟 DENY『在场不可执行侵入动作：AWAY / sing』」的矛盾。
  draw: 'quiet',
  sing: 'quiet',
  // 2026-12-14 自主生活：联网只看公网页（https），不抢窗口不点鼠标，归安静档。
  web_read: 'quiet'
});

/** 动作侵入性：quiet / intrusive / unknown（未知单列，绝不冒充安静动作）。 */
export function actionIntrusiveness(action) {
  return ACTION_INTRUSIVENESS[String(action ?? '')] ?? 'unknown';
}

/**
 * presence 闸门：在场只放安静动作；离场才允许侵入动作；未知动作一律拒（fail-closed）。
 * @param {string} state PRESENT / SUSPECT / AWAY
 * @param {string} action 白名单动作名
 */
export function policyAllowsPresence(state, action) {
  const kind = actionIntrusiveness(action);
  if (kind === 'unknown') return false;
  if (kind === 'quiet') return true;
  // intrusive：只有确认真离场才放行；在场/疑似在场/信号缺（默认 PRESENT）都拒。
  return state === 'AWAY';
}

export const POLICY_DEFAULTS = Object.freeze({
  // P0 修复（AT2）：动作白名单，未知动作一律拒（fail-closed）。
  // 2026-12-06：白名单只放「有真实执行器」的动作——ocr 目前没有执行器，
  // 留在白名单里只会让动作名当标签（说认字其实写便签），故移出，fail-closed。
  // 2026-12-10 P2：创作回路 draw/sing 进白名单（有真实执行器）。
  // 但 creative.enabled 默认关 + 动作池（intent.beat）不含它们 → 不会自发执行，fail-closed 仍在。
  allowedActions: Object.freeze(['write_playground', 'screenshot', 'list_windows', 'read_file', 'open_app', 'publish', 'comment', 'dm', 'upload', 'group_message', 'draw', 'sing', 'web_read']),
  egress: Object.freeze({
    send_message: false, sendMessage: false,
    publish: false, comment: false, dm: false, private_message: false, privateMessage: false,
    upload: false, delete_file: false, deleteFile: false, systemSetting: false,
    // 群里发言与「发消息」同源：send_message 关着时群里也不能说。
    group_message: false
  }),
  // 2026-12-06：按老大口径，发布/评论/私信/上传不再做永久拒绝；
  // 这里只留真的破坏性/系统动作。是否放行仍由 allowedActions 与 egress 配置决定。
  deniedKinds: Object.freeze(['delete_file', 'deleteFile', 'systemSetting'])
});

// P0 修复（AT3）：roots 不得包含用户主目录或系统目录。
// 边界优化（社区一致实践）：项目根本身不可作为可写 root，但其下专用子目录（playground）可写。
// 原实现用 projectRoot + path.sep 前缀过滤，会把项目根下所有子目录一并滤掉（过度拒绝），
// 改为仅拒「等于项目根」——与 home 的处理保持一致。
// POSIX 系统目录：Linux/macOS 上 /etc、/usr 这些是真·敏感根，跟 Windows 的 C:\Windows 同级。
// 2026-12-23 补：原表只有 Windows 口径，Linux 上 /etc 被当普通目录放行（CI 在 AT3c 上红出来的）。
// 放在「按原样字符串」判，不依赖本平台：/etc 在 Windows 上本来就被判成异平台绝对路径，
// 两平台结论一致，也不会被 path.resolve 的拼 cwd 行为糊过去。
const POSIX_SENSITIVE = /^\/(etc|usr|bin|sbin|lib|lib32|lib64|boot|dev|proc|sys|var|root|opt|private|System|Library)(\/|$)/;

export function isSensitiveRoot(root, projectRoot) {
  // 2026-12-23 修（CI 在 Linux 上红出 AT3 的真根因）：原实现先 path.resolve 再判系统目录。
  // 在 Linux 上 'C:\Windows' 不是绝对路径，resolve 会把它拼成 <cwd>/C:\Windows ——
  // 既不命中下面的系统目录正则，还变成一个「看起来合法」的项目内目录，等于把敏感 root 放行。
  // 改成：先按原样字符串判系统目录 / UNC / POSIX 系统目录；再判「本平台不认识的绝对路径形态」
  // 一律拒（fail-closed）；最后才 resolve 比对 home 与项目根。
  const raw = String(root ?? '').trim();
  if (!raw) return true;
  const r = path.resolve(raw);
  const pr = projectRoot ? path.resolve(String(projectRoot)) : '';
  // 项目内先认，且必须排在「系统目录」判定之前：容器里仓库常落在 /usr/src/app、/opt/app，
  // 那里的 playground 是合法可写目录，不能因为父目录 /usr、/opt 敏感就被一律剔掉
  // （审查 7ba279f1 挑出来的：只有 projectRoot 相等才放行，子目录被漏掉）。
  if (pr) {
    if (r === pr) return true; // 项目根本身不可当可写 root（既有口径）
    const rel = path.relative(pr, r);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return false;
  }
  if (/^[a-zA-Z]:[\\/]windows([\\/]|$)/i.test(raw) || /^[a-zA-Z]:[\\/]program files([\\/]|$)/i.test(raw)) return true;
  if (/^\\\\[^\\]/.test(raw)) return true; // UNC 共享
  if (raw === '/') return true; // 整个根
  if (raw.startsWith('/') && POSIX_SENSITIVE.test(path.posix.normalize(raw))) return true;
  if (process.platform !== 'win32' && /^[a-zA-Z]:[\\/]/.test(raw)) return true; // Windows 盘符路径在 POSIX 上不认
  if (process.platform === 'win32' && /^\/(?!\/)/.test(raw)) return true; // POSIX 绝对路径在 Windows 上不认
  if (r === path.resolve(os.homedir())) return true;
  if (/^[a-zA-Z]:\\windows(\\|$)/i.test(r) || /^[a-zA-Z]:\\program files(\\|$)/i.test(r)) return true;
  return false;
}

// 社区实践：deny 优先于 allow；下列路径 mandatory deny，不受 allow roots 影响、不可 opt-out。
// 来源：safedep/pmg sandbox.md「deny rules win over allow rules」+.git/hooks always blocked；
// Claude Code 权限「deny → ask → allow，deny 始终优先」；三级判定模型「政策压过便利」。
const MANDATORY_DENY_SEGMENTS = Object.freeze(['.git', '.env', '.ssh', '.aws', '.gcloud', '.devcontainer']);
const MANDATORY_DENY_FILES = Object.freeze(['config.json']);

export function isMandatoryDenied(real) {
  const parts = String(real).split(/[\\/]+/).map((s) => s.toLowerCase());
  for (const seg of MANDATORY_DENY_SEGMENTS) {
    if (parts.some((p) => p === seg || p.startsWith(seg + '.'))) return true;
  }
  return parts.some((p) => MANDATORY_DENY_FILES.includes(p));
}

// 社区实践：resolve first, then authorize —— 校验必须落在最终解析对象上，不是原始字符串。
// 非规范形态会造成「校验时看 A、写入时变 B」的绕过，但 fail-closed 不能过宽误伤合法名：
//   ① Unicode 等价：仅当 NFKC 规范化后命中 mandatory deny 才拒；合法全角名（笔记．md）放行。
//   ② 结尾点/空格段：Windows 解析器吞掉，一律拒（这类段本就不是合法文件名）。
//   ③ 8.3 短名：不用 /~[0-9]/ 正则猜（a~b.txt / note~1.md 是合法名）——用解析后对象比对：
//      checkAction 的 realpath 会把真短名展开成长名，展开后落回 deny 判定；正则只做「可疑标记」，
//      真正拒绝交给解析后的 isMandatoryDenied / inside，避免误伤。
export function detectNonCanonical(target) {
  const raw = String(target ?? '');
  if (!raw) return null;
  for (const seg of raw.split(/[\\/]+/)) {
    if (!seg) continue;
    if (/[. ]$/.test(seg)) return `目标含结尾点/空格段（文件系统会吞掉）：${seg}`;
  }
  const norm = raw.normalize('NFKC');
  if (norm !== raw && isMandatoryDenied(norm)) {
    return '目标含 Unicode 等价字符，规范化后命中强制拒绝清单';
  }
  return null;
}

// 真 8.3 短名检测：解析后对象 vs 原始段比对。
// 仅当段形如 8.3 短名（~数字在扩展名前）且系统解析该段后形态改变（展开成长名）才算短名。
// 合法 a~b.txt / note~1.md 解析后不变 → 不误伤。
export function isShortNameAlias(seg, resolvedSeg) {
  if (typeof seg !== 'string' || typeof resolvedSeg !== 'string') return false;
  if (!/~[0-9]/.test(seg)) return false;
  return seg.toLowerCase() !== resolvedSeg.toLowerCase();
}

export function resolvePolicyConfig(cfg = {}) {
  const w = cfg?.autonomous?.whitelist ?? {};
  const s = cfg?.autonomous?.sandbox ?? {};
  // 生产 config 没有 projectRoot 键——从 sandbox.workdirDenied 自动推导项目根，
  // 否则「roots 不得是项目根」这条保护在生产里从不触发（死配置）。
  const projectRoot = cfg?.projectRoot
    ?? (typeof s.workdirDenied === 'string' && s.workdirDenied.trim() ? s.workdirDenied : null);
  const roots = (Array.isArray(w.roots) ? w.roots : [])
    .filter((r) => typeof r === 'string' && r.length && !isSensitiveRoot(r, projectRoot));
  const apps = (Array.isArray(w.apps) ? w.apps : []).filter((a) => typeof a === 'string' && a.length);
  const e = cfg?.autonomous?.egress ?? {};
  const egress = { ...POLICY_DEFAULTS.egress };
  for (const k of Object.keys(egress)) if (typeof e[k] === 'boolean') egress[k] = e[k];
  // 群里发言从「发消息」派生：只有显式配了 group_message 才单独覆盖，
  // 否则 send_message 关着就等于群里也不许说（不给绕过总闸的暗门）。
  if (typeof e.group_message !== 'boolean') egress.group_message = egress.send_message === true;
  // P0 修复（AT9）：沙箱模式强制专用账户；显式 current-user 直接 fail-closed。
  const mode = cfg?.autonomous?.sandbox?.mode ?? cfg?.sandbox?.mode ?? 'dedicated-account';
  const sandboxMode = mode === 'dedicated-account' ? 'dedicated-account' : 'blocked';
  return {
    roots, apps, egress, sandboxMode,
    allowedActions: POLICY_DEFAULTS.allowedActions,
    deniedKinds: POLICY_DEFAULTS.deniedKinds,
    // 对外社交：checkAction 用它做 fail-closed（总开关没开就绝不验白名单就放行）。
    social: {
      enabled: cfg?.autonomous?.social?.enabled === true,
      groupId: String(cfg?.autonomous?.social?.groupId ?? '').trim()
    }
  };
}

function isInside(rootReal, targetReal) {
  if (targetReal === rootReal) return true;
  const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  return targetReal.startsWith(prefix);
}

export function checkAction({ intent = {}, cfg, at = Date.now() } = {}) {
  const c = cfg ?? resolvePolicyConfig({});
  const action = String(intent.action ?? '');
  if (c.sandboxMode === 'blocked') return { allow: false, reason: '沙箱模式未使用专用账户，fail-closed' };
  // AT2：动作白名单 + egress 大小写/别名归一，未知动作一律拒。
  const normalized = action.toLowerCase().replace(/[_-]/g, '');
  const egressAliases = new Set(c.deniedKinds.map((k) => k.toLowerCase().replace(/[_-]/g, '')));
  if (!c.allowedActions.includes(action)) {
    return { allow: false, reason: `动作不在白名单内（fail-closed）：${action}` };
  }
  if (egressAliases.has(normalized) || c.egress[action] === false) {
    return { allow: false, reason: `egress 动作默认禁止：${action}` };
  }
  // 2026-12-06：外发动作的目标不是普通文件路径（upload 例外，target 是文件）。
  // publish/comment/dm 不要求 roots；upload 继续走下面的 absolute/realpath/roots 检查。
  if (action === 'group_message') {
    const to = String(intent.to ?? intent.target ?? '').replace(/^group:/i, '').trim();
    if (!/^\d{5,12}$/.test(to)) return { allow: false, reason: `群发言目标不是有效群号：${to || '(空)'}` };
    // 双保险：策略层也认社交总闸，避免有人绕过 social lib 直接派 group_message。
    if (!c.social?.enabled) return { allow: false, reason: '对外社交未开启（autonomous.social.enabled=false）' };
    return { allow: true, reason: '群发言目标有效', target: to };
  }
  if (action === 'dm') {
    const to = String(intent.to ?? intent.target ?? '').replace(/^private:/i, '').trim();
    if (!/^\d{5,12}$/.test(to)) return { allow: false, reason: `dm 目标不是有效 QQ 号：${to || '(空)'}` };
    return { allow: true, reason: 'dm 目标有效', target: to };
  }
  if (action === 'publish') {
    return { allow: true, reason: 'publish 目标为 QQ 空间', target: 'qzone' };
  }
  if (action === 'comment') {
    const tid = String(intent.tid ?? intent.target ?? '').trim();
    const to = String(intent.targetUin ?? intent.to ?? '').replace(/^private:/i, '').trim();
    if (!tid) return { allow: false, reason: 'comment 缺少说说 tid' };
    if (!/^\d{5,12}$/.test(to)) return { allow: false, reason: `comment 目标作者不是有效 QQ 号：${to || '(空)'}` };
    return { allow: true, reason: 'comment 目标有效', target: tid };
  }
  if (action === 'upload') {
    const to = String(intent.to ?? '').replace(/^(private|group):/i, '').trim();
    if (!/^\d{5,12}$/.test(to)) return { allow: false, reason: `upload 目标不是有效 QQ 号/群号：${to || '(空)'}` };
  }
  // AT1：open_app 类动作必须校验应用白名单。
  if (action === 'open_app') {
    const app = String(intent.app ?? '');
    const base = path.basename(app).toLowerCase();
    const allowed = c.apps.some((a) => path.basename(a).toLowerCase() === base);
    if (!allowed) return { allow: false, reason: `应用不在白名单内：${app || '(空)'}` };
  }
  if (!c.roots.length) return { allow: false, reason: '白名单 roots 未配置或全为敏感路径，保守拒绝' };
  const target = String(intent.target ?? '');
  if (!target) return { allow: false, reason: '目标为空' };

  // AT4：占位符与相对路径显式拒绝，不给 path.resolve 解析到 cwd 的 fail-open 机会。
  if (/^\[[A-Z_]+\]$/.test(target.trim())) {
    return { allow: false, reason: `目标为未替换的占位符（拒绝）：${target}` };
  }
  if (!path.isAbsolute(target)) {
    return { allow: false, reason: `目标为相对路径，必须显式传绝对路径（拒绝）：${target}` };
  }

  // 非规范形态在 resolve/realpath 之前检测——归一后会抹掉攻击特征。
  const nonCanonical = detectNonCanonical(target);
  if (nonCanonical) {
    return { allow: false, reason: `目标非规范形态（强制拒绝）：${nonCanonical}`, target };
  }

  let abs;
  try { abs = path.resolve(target); } catch { return { allow: false, reason: '路径解析失败' }; }

  // realpath 归一：对已存在目标链做解析，防符号链接逃逸；不存在则退到 resolve 后路径。
  let real = abs;
  try { real = fs.realpathSync(abs); } catch {
    let parent = path.dirname(abs);
    for (let i = 0; i < 8 && !fs.existsSync(parent); i++) parent = path.dirname(parent);
    if (fs.existsSync(parent)) {
      try { real = path.join(fs.realpathSync(parent), path.relative(parent, abs)); } catch { /* 保留 resolve */ }
    }
  }

  // 真 8.3 短名别名：解析后形态改变 = 依赖别名访问（校验形态≠使用形态），拒。
  // 不存在的 note~1.md 解析后形态不变 → 合法文件名，放行（不误伤）。
  const rawSegs = abs.split(/[\\/]+/).filter(Boolean);
  const realSegs = real.split(/[\\/]+/).filter(Boolean);
  for (let i = 0; i < Math.min(rawSegs.length, realSegs.length); i++) {
    if (isShortNameAlias(rawSegs[i], realSegs[i])) {
      return { allow: false, reason: `目标含 8.3 短名别名（解析后形态改变）：${rawSegs[i]} → ${realSegs[i]}`, target: real };
    }
  }

  // deny 优先于 allow：命中 mandatory deny 一律拒，即使路径落在 allow roots 内。
  if (isMandatoryDenied(real)) {
    return { allow: false, reason: '目标命中 mandatory deny 清单（强制拒绝，deny 优先于 allow）', target: real };
  }

  const inside = c.roots.some((root) => {
    try { return isInside(fs.realpathSync(root), real); } catch { return isInside(path.resolve(root), real); }
  });
  if (!inside) return { allow: false, reason: `目标不在白名单 roots 内（越界）`, target: real };
  return { allow: true, reason: '目标在白名单内', target: real };
}
