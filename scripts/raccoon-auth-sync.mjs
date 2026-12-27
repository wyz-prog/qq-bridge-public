// 小浣熊登录态「续命」同步器：两个来源，都灌回账号池 ~/.dsh/channel-pack/state.json
//
// 背景：她（小吉）的模型通道 raccoon 只认账号池里的 access_token，token 一过 exp 整轮就
// 报「本轮运行失败 raccoon: 登录态已过期」，以前只能人工重新登录再灌一遍。
//
//   来源 A 桌面端登录态：<桌面端数据根>\<昵称>\agent\config\auth.json
//                 （只有 {access_token, office_identity}，约 490 B；旧的用户目录
//                  .office-raccoon 形态在 2026-12 已不存在，现改为桌面端数据根下按账号分目录）
//   来源 B 刷新接口：POST https://xiaohuanxiong.com/api/web/auth/v1/refresh
//                 {refresh_token} → 200 且带新 access_token（2026-12-24 实测，但不延长 exp）
//
// 判据（都踩过坑才写进来）：
//   1. 桌面端 token 不能只看 exp 更晚就覆盖——实测存在「签发更晚、但已被吊销」的旧登录态
//      （桌面端 401 AUTH_AUTHORIZATION_VERIFY_FAILED，池里同账号 200）。所以要求
//      「签发更晚 且 到期更晚」，写入前还要过 setting_info 200。
//   2. 刷新只在「快到期」时才做（默认剩 < 3 天），避免无谓轮换 refresh_token。
//   3. 任何写盘前先备份 cred/state；行内替换必须恰好命中 1 行，否则整体不写。
//
// 用法：
//   node scripts/raccoon-auth-sync.mjs                    # 只看：桌面端差异 + 谁该刷新（不写、不调刷新）
//   node scripts/raccoon-auth-sync.mjs --apply            # 真写（备份后）
//   node scripts/raccoon-auth-sync.mjs --apply --force     # 快到期也强制刷新一次
//   node scripts/raccoon-auth-sync.mjs --apply --quiet     # 定时任务用：只一行结论
//   node scripts/raccoon-auth-sync.mjs --no-verify         # 免网络（单测用）
//
// 退出码：0 正常；1 出错；3 既没桌面端登录态、也没有可刷新的账号
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeFileAtomic } from '../src/atomic-write.js';

// 桌面端把每个登录过的账号放在数据根下的同名子目录里；数据根随安装位置变（可能不在系统盘），
// 所以这里不写死本机路径：先看 RACCOON_PROFILE_ROOT，再按盘符找同名目录。
const PROFILE_DIR_NAME = 'RaccoonWork-profiles';
export function resolveProfileRoot(explicit, fsImpl = fs) {
  if (explicit) return explicit;
  const env = process.env.RACCOON_PROFILE_ROOT;
  if (env) return env;
  // 2026-12-24 改（审查建议 e38647d，收中）：先探「这台机器真在用的盘」——系统盘与家目录所在盘，
  // 再退回固定顺序。否则装在 C 盘/E 盘的机器要白 stat 好几轮才轮到。
  const letters = [];
  const seen = new Set();
  const pushLetter = (v) => {
    const m = String(v || '').match(/^([A-Za-z]):/);
    if (!m) return;
    const L = m[1].toUpperCase();
    if (seen.has(L)) return;
    seen.add(L);
    letters.push(L);
  };
  pushLetter(process.env.SYSTEMDRIVE || '');
  pushLetter(os.homedir());
  for (const letter of ['D', 'E', 'F', 'G', 'H']) pushLetter(`${letter}:\\`);
  for (const letter of letters) {
    const p = path.join(`${letter}:\\`, PROFILE_DIR_NAME);
    try { if (fsImpl.statSync(p).isDirectory()) return p; } catch { /* 没这个盘就下一个 */ }
  }
  return path.join(`${'D'}:\\`, PROFILE_DIR_NAME);
}

const DEFAULTS = {
  profileRoot: resolveProfileRoot(),
  state: process.env.RACCOON_STATE_FILE || path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json'),
  cred: process.env.RACCOON_CRED_FILE || path.join(os.homedir(), '.dsh', '.credentials.yaml'),
};
const SKIP_DIRS = new Set(['auth']); // auth/ 是历史快照目录，不是活 profile
const SETTING_INFO = 'https://xiaohuanxiong.com/api/web/office/v3/setting_info';
const REFRESH_URL = 'https://xiaohuanxiong.com/api/web/auth/v1/refresh';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_DESKTOP = 'Raccoon Work/1.0.35 (Windows)';
const DAY = 86400_000;

function parseArgs(argv) {
  const o = { apply: false, verify: true, json: false, quiet: false, force: false, minDays: 3, ...DEFAULTS };
  for (const a of argv) {
    if (a === '--apply') o.apply = true;
    else if (a === '--verify') o.verify = true;
    else if (a === '--no-verify') o.verify = false;
    else if (a === '--force') o.force = true;
    else if (a === '--json') o.json = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a.startsWith('--min-days=')) o.minDays = Number(a.slice(11)) || 3;
    else if (a.startsWith('--profile-root=')) o.profileRoot = a.slice(15);
    else if (a.startsWith('--state=')) o.state = a.slice(8);
    else if (a.startsWith('--cred=')) o.cred = a.slice(7);
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return o;
}

export function fingerprint(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12);
}

// 只读载荷里的 exp/iat；解不出按 0（无效）处理
export function tokenClaims(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return { exp: 0, iat: 0 };
    const p = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return {
      exp: Number.isFinite(p?.exp) ? p.exp * 1000 : 0,
      iat: Number.isFinite(p?.iat) ? p.iat * 1000 : 0,
    };
  } catch {
    return { exp: 0, iat: 0 };
  }
}

function stamp() {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

// <root>/<昵称>/agent/config/auth.json
export function scanProfiles(root, fsImpl = fs) {
  const out = [];
  let names = [];
  try {
    names = fsImpl.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !SKIP_DIRS.has(d.name))
      .map((d) => d.name);
  } catch {
    return out;
  }
  for (const name of names) {
    const file = path.join(root, name, 'agent', 'config', 'auth.json');
    try {
      const j = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
      const token = typeof j?.access_token === 'string' ? j.access_token.trim() : '';
      if (!token) continue;
      let mtime = 0;
      try { mtime = fsImpl.statSync(file).mtimeMs; } catch { /* 无 mtime 不致命 */ }
      const c = tokenClaims(token);
      out.push({ name, file, token, exp: c.exp, iat: c.iat, mtime });
    } catch { /* 没有 auth.json 的 profile 跳过 */ }
  }
  return out;
}

function normName(s) {
  return String(s || '').replace(/[（(].*?[)）]/g, '').replace(/\s+/g, '').toLowerCase();
}

export function matchAccount(accounts, profileName) {
  const want = normName(profileName);
  if (!want) return null;
  return accounts.find((a) => normName(a.nickname || a.label || a.name) === want)
    || accounts.find((a) => normName(a.nickname || a.label || a.name).startsWith(want))
    || null;
}

// refs 下那条单引号 JSON 串：命中 0 行 / 多行都算失败（不写）
export function replaceRefLine(text, ref, payloadJson) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  const re = new RegExp(`^(\\s*)${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*'.*'\\s*$`);
  for (let i = 0; i < lines.length; i += 1) if (re.test(lines[i])) hits.push(i);
  if (hits.length !== 1) return { ok: false, reason: `refs 里 ${ref} 命中 ${hits.length} 行（需恰好 1 行）` };
  const indent = lines[hits[0]].match(/^(\s*)/)[1];
  lines[hits[0]] = `${indent}${ref} : '${String(payloadJson).replace(/'/g, "''")}'`;
  return { ok: true, text: lines.join('\n') };
}

export function readRefJson(text, ref) {
  const line = text.split(/\r?\n/).find((l) => new RegExp(`^\\s*${ref}\\s*:\\s*'`).test(l));
  if (!line) return null;
  const m = line.match(/:\s*'(.*)'\s*$/);
  if (!m) return null;
  try { return JSON.parse(m[1].replace(/''/g, "'")); } catch { return null; }
}

async function verifyToken(token) {
  const r = await fetch(SETTING_INFO, {
    headers: { authorization: `Bearer ${token}`, 'user-agent': UA_WEB, accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => null);
  const d = j?.data || {};
  return {
    status: r.status,
    nick: d?.user?.nickname || d?.user?.name || d?.nickname || '?',
    phone: String(d?.user?.mobile || d?.user?.phone || '').replace(/(\d{3})\d{4}(\d{4})/, '$1****$2'),
  };
}

async function refreshToken(refresh) {
  const r = await fetch(REFRESH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA_DESKTOP },
    body: JSON.stringify({ refresh_token: refresh }),
    signal: AbortSignal.timeout(25000),
  });
  const j = await r.json().catch(() => null);
  const d = j?.data || {};
  return {
    status: r.status,
    code: j?.code,
    access: typeof d.access_token === 'string' ? d.access_token : '',
    refresh: typeof d.refresh_token === 'string' ? d.refresh_token : '',
  };
}

function fmtTime(ms) {
  if (!ms) return '?';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
}

function daysLeft(ms) {
  return ms ? (ms - Date.now()) / DAY : 0;
}

function fmtLeft(ms) {
  if (!ms) return '?';
  const h = (ms - Date.now()) / 3600000;
  if (h <= 0) return `已过期 ${Math.abs(h).toFixed(1)}h`;
  if (h < 48) return `剩 ${h.toFixed(1)}h`;
  return `剩 ${(h / 24).toFixed(1)}天`;
}

export async function main(argv = process.argv.slice(2)) {
  const opt = parseArgs(argv);
  if (opt.help) {
    console.log('用法: raccoon-auth-sync.mjs [--apply] [--force] [--quiet] [--json] [--no-verify] [--min-days=3] [--profile-root=DIR] [--state=FILE] [--cred=FILE]');
    return 0;
  }

  let credText;
  let stateText;
  try {
    credText = fs.readFileSync(opt.cred, 'utf8');
    stateText = fs.readFileSync(opt.state, 'utf8');
  } catch (e) {
    console.error(`读不到账号池/凭据文件：${e.message}`);
    return 1;
  }
  let state;
  try { state = JSON.parse(stateText); } catch (e) {
    console.error(`账号池 JSON 解析失败：${e.message}`);
    return 1;
  }
  const accounts = (state.accounts || []).filter((a) => (a.provider || '') === 'raccoon');
  if (!accounts.length) {
    console.error('账号池里没有 raccoon 账号');
    return 3;
  }

  const profiles = scanProfiles(opt.profileRoot);
  const rows = [];
  const planned = []; // { ref, acc, payload, from, token, note }

  const pushPlan = (ref, acc, payload, from, token, note) => {
    const idx = planned.findIndex((p) => p.ref === ref);
    const item = { ref, acc, payload, from, token, note };
    if (idx >= 0) planned[idx] = item; else planned.push(item);
  };

  // ── 来源 A：桌面端登录态 ────────────────────────────────────────────────
  for (const p of profiles) {
    const acc = matchAccount(accounts, p.name);
    if (!acc) {
      rows.push({ from: 'desktop', name: p.name, account: '(未匹配)', action: 'skip', why: '账号池里没有这个昵称' });
      continue;
    }
    const ref = String(acc.credentialRef || '');
    const refJson = ref ? readRefJson(credText, ref) : null;
    const poolExp = Number(refJson?.expires_at || acc.expiresAt || 0);
    const poolClaims = tokenClaims(refJson?.access_token || '');
    const laterExp = p.exp > poolExp + 60_000;
    const laterIat = p.iat > poolClaims.iat;
    if (!laterExp || !laterIat) {
      rows.push({
        from: 'desktop', name: p.name, account: acc.nickname || acc.id, action: 'keep',
        why: laterExp
          ? `桌面端到期更晚但签发更早（${fmtTime(p.iat)} ≤ ${fmtTime(poolClaims.iat)}），疑为已吊销的旧登录态，不动`
          : `池里不旧（桌面端 ${fmtLeft(p.exp)}，池里 ${fmtLeft(poolExp)}）`,
      });
      continue;
    }
    if (opt.verify) {
      let v;
      try { v = await verifyToken(p.token); } catch (e) { v = { status: 0, nick: '', phone: '', err: e.message }; }
      if (v.status !== 200) {
        rows.push({
          from: 'desktop', name: p.name, account: acc.nickname || acc.id, action: 'reject',
          why: `桌面端 token 过不了验证（HTTP ${v.status || 'ERR'}${v.err ? ` ${v.err}` : ''}），不写`,
        });
        continue;
      }
    }
    rows.push({
      from: 'desktop', name: p.name, account: acc.nickname || acc.id, action: 'update',
      why: `桌面端 ${fmtLeft(p.exp)}（签发 ${fmtTime(p.iat)}）> 池里 ${fmtLeft(poolExp)}`,
    });
    pushPlan(ref, acc, {
      ...(refJson || {}),
      access_token: p.token,
      expires_at: p.exp,
      exp_sec: Math.floor(p.exp / 1000),
      iat: Math.floor(p.iat / 1000),
    }, 'desktop', p.token, '桌面端导入');
  }

  // ── 来源 B：refresh_token 续期 ─────────────────────────────────────────
  for (const acc of accounts) {
    const ref = String(acc.credentialRef || '');
    const refJson = ref ? readRefJson(credText, ref) : null;
    const pending = planned.find((p) => p.ref === ref);
    const curExp = pending ? Number(pending.payload.expires_at || 0) : Number(refJson?.expires_at || acc.expiresAt || 0);
    const refresh = String(refJson?.refresh_token || '');
    if (!refresh) {
      rows.push({ from: 'refresh', name: acc.nickname || acc.id, account: acc.nickname || acc.id, action: 'skip', why: '没有 refresh_token（只能人工重登）' });
      continue;
    }
    const left = daysLeft(curExp);
    const due = opt.force || left < opt.minDays;
    if (!due) {
      rows.push({ from: 'refresh', name: acc.nickname || acc.id, account: acc.nickname || acc.id, action: 'keep', why: `${fmtLeft(curExp)}，未到刷新线（<${opt.minDays}天）` });
      continue;
    }
    if (!opt.apply) {
      rows.push({ from: 'refresh', name: acc.nickname || acc.id, account: acc.nickname || acc.id, action: 'would-refresh', why: `${fmtLeft(curExp)}，到线该刷新（dry-run 不真调接口）` });
      continue;
    }
    let r;
    try { r = await refreshToken(refresh); } catch (e) { r = { status: 0, access: '', refresh: '', err: e.message }; }
    const newExp = tokenClaims(r.access).exp;
    if (r.status !== 200 || !r.access || !newExp) {
      rows.push({
        from: 'refresh', name: acc.nickname || acc.id, account: acc.nickname || acc.id, action: 'fail',
        why: `刷新失败 HTTP ${r.status || 'ERR'} code=${r.code ?? '?'}${r.err ? ` ${r.err}` : ''}，保持原样`,
      });
      continue;
    }
    if (opt.verify) {
      let v;
      try { v = await verifyToken(r.access); } catch (e) { v = { status: 0, err: e.message }; }
      if (v.status !== 200) {
        rows.push({ from: 'refresh', name: acc.nickname || acc.id, account: acc.nickname || acc.id, action: 'fail', why: `刷出来的新 token 验证不过（HTTP ${v.status || 'ERR'}），不写` });
        continue;
      }
    }
    rows.push({
      from: 'refresh', name: acc.nickname || acc.id, account: acc.nickname || acc.id, action: 'refresh',
      why: `${fmtLeft(curExp)} → ${fmtLeft(newExp)}（fp ${fingerprint(r.access)}）`,
    });
    pushPlan(ref, acc, {
      ...(refJson || {}),
      access_token: r.access,
      ...(r.refresh ? { refresh_token: r.refresh } : {}),
      expires_at: newExp,
      exp_sec: Math.floor(newExp / 1000),
      iat: Math.floor(tokenClaims(r.access).iat / 1000),
      refreshed_at: new Date().toISOString(),
    }, 'refresh', r.access, '接口续期');
  }

  if (opt.json) {
    console.log(JSON.stringify({
      apply: opt.apply,
      profileRoot: opt.profileRoot,
      profiles: profiles.length,
      rows: rows.map((r) => ({ ...r, fp: r.token ? fingerprint(r.token) : undefined })),
      planned: planned.map((p) => ({ ref: p.ref, account: p.acc.nickname || p.acc.id, from: p.from, note: p.note, exp: new Date(Number(p.payload.expires_at)).toISOString(), fp: fingerprint(p.token) })),
    }, null, 2));
  } else if (!opt.quiet) {
    console.log(`桌面端 profile：${opt.profileRoot}（${profiles.length} 个登录态）· raccoon 账号 ${accounts.length} 个`);
    for (const r of rows) console.log(`- [${r.from}] ${r.name} → ${r.account} [${r.action}] ${r.why}`);
  }

  if (!planned.length) {
    if (opt.quiet) console.log('raccoon-auth-sync: 无需改动');
    else if (!opt.json) console.log('无需改动。');
    return 0;
  }
  if (!opt.apply) {
    if (!opt.quiet && !opt.json) console.log(`dry-run：${planned.length} 个账号可更新（${planned.map((p) => p.ref).join(', ')}），加 --apply 才写盘。`);
    return 0;
  }

  // 全部替换先在内存做完，任何一处不一致就整体不写
  let nextCred = credText;
  const nextState = JSON.parse(stateText);
  const written = [];
  for (const p of planned) {
    if (!p.ref) { console.error(`跳过 ${p.acc.nickname || p.acc.id}：账号没有 credentialRef`); continue; }
    const r = replaceRefLine(nextCred, p.ref, JSON.stringify(p.payload));
    if (!r.ok) { console.error(`写失败：${r.reason}`); return 1; }
    nextCred = r.text;
    const acc = nextState.accounts.find((a) => a.credentialRef === p.ref);
    if (acc) {
      acc.expiresAt = Number(p.payload.expires_at);
      if (acc.enabled === false) acc.enabled = true; // 手里已是验证过的新 token，停用没有理由
    }
    written.push(p);
  }

  const ts = stamp();
  try {
    fs.copyFileSync(opt.cred, `${opt.cred}.bak-${ts}`);
    fs.copyFileSync(opt.state, `${opt.state}.bak-${ts}`);
  } catch (e) {
    console.error(`备份失败，不写：${e.message}`);
    return 1;
  }
  // 2026-12-24 改（审查建议 f20442c，收中）：原来是两处裸 writeFileSync —— 写到一半被杀/断电，
  // 凭据文件与 state.json 会留半截，下次启动直接解析失败。改用仓里已有的 writeFileAtomic（临时文件 + rename），
  // 失败还有上面那份 .bak-<ts> 可回滚。
  try {
    await writeFileAtomic(opt.cred, nextCred, {});
    await writeFileAtomic(opt.state, JSON.stringify(nextState, null, 2), {});
  } catch (e) {
    console.error(`写盘失败（备份 .bak-${ts} 可回滚）：${e.message}`);
    return 1;
  }

  if (opt.quiet) {
    console.log(`raccoon-auth-sync: 已更新 ${written.length} 个账号（${written.map((p) => `${p.acc.nickname || p.acc.id}:${p.from}`).join(', ')}）`);
  } else if (!opt.json) {
    for (const p of written) {
      console.log(`  已写 ${p.acc.nickname || p.acc.id}（${p.from}）到期 ${fmtTime(Number(p.payload.expires_at))} fp=${fingerprint(p.token)}`);
    }
    console.log(`共写入 ${written.length} 条（备份后缀 .bak-${ts}）`);
  }
  return 0;
}

// 只认「文件名完全相等」：endsWith 会把 test-*.mjs 也当成自己，import 时就跑真身
const invokedDirectly = process.argv[1] && path.basename(process.argv[1]) === 'raccoon-auth-sync.mjs';
if (invokedDirectly) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(`出错：${e?.stack || e}`);
    process.exit(1);
  });
}
