// 备份包上云（2026-11-17）
//
// ── 要解决的问题 ───────────────────────────────────────────────────────────
// 本地备份只防"手滑删了/代码改坏了"，不防"硬盘挂了/电脑丢了/进水了"。
// 真正防灾必须让包离开这台机器。但各家网盘没有统一接口，硬编一家就等于
// 把自己锁死在它身上，所以这里做成四通道可插拔，配置改一行就能换。
//
// ── 四条通道 ───────────────────────────────────────────────────────────────
// onedrive  把包写进本机 OneDrive 同步目录，剩下的交给客户端。
//           零 token、零依赖、零费用——机器上装了 OneDrive 就能用。
//           代价：本质是"文件夹同步"，不是 API，所以看不到上传进度和错误码，
//           只能靠包在不在目录里判断（客户端会在几秒到几分钟内传完）。
// webdav    直接 HTTP PUT。坚果云 / Nextcloud / 群晖 / alist 都吃这套。
//           用 Node 22 原生 fetch，不需要任何依赖。
// rclone    支持 70+ 后端（OneDrive / Google Drive / 阿里云盘 / 115 / S3 / B2…），
//           一条 rclone copy 通吃；要加密就用 rclone crypt 远端。
//           代价：得先装 rclone（单 exe，免安装）并 rclone config 授权一次。
// command   给一条自定义命令，{file} 会被替换成包路径。用于任何上面没覆盖的方案。
//
// ── 纪律 ───────────────────────────────────────────────────────────────────
// 1) 上传失败**绝不影响**本地备份：包已经落盘且校验过，这里只负责"多一份异地"。
// 2) 上传失败不抛异常，只返回 { ok:false, error }，由调用方记一行日志。
// 3) 云端清理只删本目录下匹配 bridge-*.zip / daily-*.zip 的文件——不碰任何别的东西。
// 4) 先写 .part 再改名：OneDrive 这类目录同步器会盯着文件变化，直接写正式名
//    有概率把半个包传上去，改名是原子操作，客户端只会看到成品。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { waitForCloudAccept, checkCloudAccept } from './cloud-verify.mjs';

const RE_HOT = /^bridge-hot-\d{8}-\d{6}\.zip$/;
const RE_FULL = /^bridge-full-\d{8}-\d{6}\.zip$/;
const RE_DAILY = /^daily-\d{8}\.zip$/;

/** 展开 ${ENV} 与 ~，方便配置里写 ${OneDrive}/qq-bridge-backup */
export function expandPath(p, home = process.env.USERPROFILE || process.env.HOME || '') {
  if (!p) return '';
  let s = String(p).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => process.env[k] ?? m);
  s = s.replace(/^~(?=$|[\\/])/, home);
  return s;
}

/** 读取并归一化上传配置；enabled 为假时返回 null。
 *  入参既可以是整个 config.json，也可以只是它里面的 backup 段——
 *  backup.mjs 的 readCfg() 返回的就是 backup 段本身，别在这里写死层级。 */
export function resolveUploadConfig(cfg) {
  const u = cfg?.upload ?? cfg?.backup?.upload;
  if (!u || u.enabled === false) return null;
  const channel = String(u.channel || 'onedrive').toLowerCase();
  if (!['onedrive', 'webdav', 'rclone', 'command'].includes(channel)) {
    return { channel, error: `未知通道 "${channel}"（只支持 onedrive / webdav / rclone / command）` };
  }
  const only = Array.isArray(u.only) && u.only.length ? u.only.map((x) => String(x)) : null;
  const timeoutMs = Math.max(5000, Number(u.timeoutSec || 180) * 1000);
  return { channel, only, timeoutMs, raw: u };
}

function shouldUpload(cfgU, mode) {
  if (!cfgU) return false;
  return !cfgU.only || cfgU.only.includes(mode);
}

/** 目录里符合本系统命名规则的包（用于云端保留策略，绝不误删别的文件） */
function listCloudZips(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const kind = RE_HOT.test(n) ? 'hot' : RE_DAILY.test(n) ? 'daily' : RE_FULL.test(n) ? 'full' : '';
    if (!kind) continue;
    const f = path.join(dir, n);
    try {
      const st = fs.statSync(f);
      if (st.isFile()) out.push({ name: n, kind, at: st.mtimeMs, bytes: st.size });
    } catch { /* 读不到就跳过 */ }
  }
  return out.sort((a, b) => b.at - a.at); // 新的在前
}

function pruneCloud(dir, keepHot, keepDaily) {
  const all = listCloudZips(dir);
  const keep = new Set();
  const buckets = [
    { kinds: ['hot'], limit: keepHot },
    { kinds: ['daily', 'full'], limit: keepDaily }
  ];
  for (const b of buckets) {
    all.filter((x) => b.kinds.includes(x.kind)).slice(0, Math.max(0, b.limit)).forEach((x) => keep.add(x.name));
  }
  const removed = [];
  for (const x of all) {
    if (keep.has(x.name)) continue;
    try { fs.rmSync(path.join(dir, x.name), { force: true }); removed.push(x.name); } catch { /* 删不掉不算错 */ }
  }
  return removed;
}

/** onedrive：写到本机同步目录（.part → rename），再按策略清旧包。
 *  写完后做「接手确认」：等 OneDrive 把包转成云占位符（ReparsePoint）。
 *  这一步把"包在目录里"升级成"客户端已确认接管"，消除 fire-and-forget 盲区。
 *  验证失败只记在返回的 verify 字段里，绝不翻 ok=false——本地包已经成功落盘。 */
async function upOneDrive(file, cfgU) {
  const c = cfgU.raw?.onedrive || {};
  const dir = expandPath(c.dir || '${OneDrive}/qq-bridge-backup');
  if (!dir) return { ok: false, channel: 'onedrive', error: '没有配 onedrive.dir，也没找到 %OneDrive% 环境变量' };
  fs.mkdirSync(dir, { recursive: true });

  const name = path.basename(file);
  const finalPath = path.join(dir, name);
  const partPath = finalPath + '.part';
  fs.writeFileSync(partPath, fs.readFileSync(file)); // 先落 .part
  fs.renameSync(partPath, finalPath);                // 原子改名，同步器只会看见成品

  const pruned = pruneCloud(dir, Number(c.keepHot || 12), Number(c.keepDaily || 14));
  const result = { ok: true, channel: 'onedrive', target: dir, bytes: fs.statSync(finalPath).size, pruned };

  // 接手确认（2026-11-18）：verify !== false 时才跑；验证结果并入 verify 字段。
  // Windows 之外的平台跑不了 PowerShell 探测，自然降级为 state:unknown，不影响主流程。
  if (c.verify !== false) {
    const timeoutMs = Math.max(2000, Number(c.verifyTimeoutSec || 30) * 1000);
    const v = await waitForCloudAccept(finalPath, { timeoutMs });
    result.verify = v;
  }
  return result;
}

/** webdav：PUT 到 <url>/<name>，Basic 认证 */
async function upWebdav(file, cfgU, timeoutMs) {
  const c = cfgU.raw?.webdav || {};
  const base = String(c.url || '').trim();
  if (!base) return { ok: false, channel: 'webdav', error: '缺 webdav.url' };

  // 密码优先从环境变量取，避免明文躺在 config.json 里被一起备份上云（等于把钥匙放箱子里）
  const passEnv = c.passEnv || 'QQ_BRIDGE_WEBDAV_PASS';
  const pass = c.pass != null ? String(c.pass) : (process.env[passEnv] ?? '');
  if (!pass) return { ok: false, channel: 'webdav', error: `没有密码：设环境变量 ${passEnv}，或直接把 webdav.pass 写进 config` };

  const name = path.basename(file);
  const url = base.replace(/\/+$/, '') + '/' + encodeURIComponent(name);
  const auth = 'Basic ' + Buffer.from(`${c.user || ''}:${pass}`).toString('base64');
  let res;
  try {
    res = await fetch(url, {
      method: 'PUT',
      headers: { Authorization: auth, 'Content-Type': 'application/zip' },
      body: fs.readFileSync(file),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    return { ok: false, channel: 'webdav', error: `请求失败：${e?.message || e}` };
  }
  if (!res.ok && res.status !== 201 && res.status !== 204 && res.status !== 200) {
    const body = await res.text().catch(() => '');
    return { ok: false, channel: 'webdav', status: res.status, error: `HTTP ${res.status} ${body.slice(0, 200)}` };
  }
  return { ok: true, channel: 'webdav', target: url, status: res.status };
}

/** 起一个子进程并等它结束，带超时；输出只留尾部用于报错 */
function runChild(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, error: `起不来 ${cmd}：${e?.message || e}` });
    }
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 已经退了 */ }
      finish({ ok: false, error: `超时（${Math.round(timeoutMs / 1000)}s）`, out: out.slice(-400) });
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (b) => { out = (out + b).slice(-4000); });
    child.stderr?.on('data', (b) => { err = (err + b).slice(-4000); });
    child.on('error', (e) => finish({ ok: false, error: `执行失败：${e?.message || e}` }));
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true, out: out.slice(-400) });
      else finish({ ok: false, code, error: (err || out || `退出码 ${code}`).slice(-600) });
    });
  });
}

/** rclone copy <file> <remote> */
async function upRclone(file, cfgU, timeoutMs) {
  const c = cfgU.raw?.rclone || {};
  const remote = String(c.remote || '').trim();
  if (!remote) return { ok: false, channel: 'rclone', error: '缺 rclone.remote（形如 gdrive:qq-bridge）' };
  const exe = c.exe || 'rclone';
  const extra = Array.isArray(c.flags) ? c.flags.map(String) : ['--transfers', '1', '--no-traverse'];
  const r = await runChild(exe, ['copy', file, remote, ...extra], timeoutMs);
  if (!r.ok && /ENOENT|起不来/.test(String(r.error))) {
    return { ok: false, channel: 'rclone', error: `找不到 rclone：${r.error}（去 https://rclone.org/downloads/ 下单个 exe 放 PATH 即可）` };
  }
  return r.ok ? { ok: true, channel: 'rclone', target: remote } : { ok: false, channel: 'rclone', error: r.error };
}

/** 自定义命令：{file} {name} {dir} 会被替换 */
async function upCommand(file, cfgU, timeoutMs) {
  const c = cfgU.raw?.command || {};
  const cmd = String(c.cmd || '').trim();
  if (!cmd) return { ok: false, channel: 'command', error: '缺 command.cmd' };
  const vars = { file, name: path.basename(file), dir: path.dirname(file) };
  const sub = (s) => String(s).replace(/\{(file|name|dir)\}/g, (m, k) => vars[k]);
  const args = (Array.isArray(c.args) ? c.args : []).map(sub);
  const r = await runChild(sub(cmd), args, timeoutMs);
  return r.ok ? { ok: true, channel: 'command', target: cmd } : { ok: false, channel: 'command', error: r.error };
}

/**
 * 上传一个备份包。永不大抛——返回 { ok, channel, target?, error?, pruned?, skipped? }
 * @param {string} file 本地 zip 绝对路径
 * @param {string} mode hot | full | assets
 * @param {object} cfg  整个 config.json（读 cfg.backup.upload）
 */
export async function uploadBackup(file, mode, cfg) {
  const cfgU = resolveUploadConfig(cfg);
  if (!cfgU) return { skipped: 'upload 未开启' };
  if (cfgU.error) return { ok: false, channel: cfgU.channel, error: cfgU.error };
  if (!shouldUpload(cfgU, mode)) return { skipped: `only 不含 ${mode}` };
  if (!fs.existsSync(file)) return { ok: false, channel: cfgU.channel, error: `本地包不存在：${file}` };

  const t0 = Date.now();
  try {
    let r;
    if (cfgU.channel === 'onedrive') r = await upOneDrive(file, cfgU);
    else if (cfgU.channel === 'webdav') r = await upWebdav(file, cfgU, cfgU.timeoutMs);
    else if (cfgU.channel === 'rclone') r = await upRclone(file, cfgU, cfgU.timeoutMs);
    else r = await upCommand(file, cfgU, cfgU.timeoutMs);
    return { ...r, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, channel: cfgU.channel, error: String(e?.message || e), ms: Date.now() - t0 };
  }
}

export { listCloudZips, pruneCloud, checkCloudAccept };
