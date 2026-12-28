// 2026-12-07：权限申请队列（他没被白名单放行时自己「要」，老大在控制台点通过/拒绝）。
//
// 为什么存在：自主动作被 policies 拦下时，以前只留一条 DENY 审计，人看不到「他想要什么」。
// 现在拦下即登记一条申请；通过只做一件事——把目标目录补进 roots / 应用补进 apps，
// 然后**再跑一遍原样的 checkAction**。realpath、mandatory deny、短名检测一个都不跳过，
// 所以「通过」不是绕过策略，只是把白名单放大到人明确批准的范围。
import fs from 'node:fs';
import path from 'node:path';
import { isSensitiveRoot } from './autonomous-policy-lib.js';

const QUEUE_FILE = 'permission-queue.json';
const NOTIFY_FILE = 'permission-notify.json';
// 2026-12-13：一次说定的域授权。老大原话「我希望一次性允许之后就不再问」——
// 这里按动作域写一次，之后永久生效；路径仍走 mandatory deny（.env/.ssh/.git/config.json 永远拒）。
const GRANTS_FILE = 'autonomous-grants.json';

export function grantsPath(stateDir) {
  return path.join(stateDir, GRANTS_FILE);
}

export function readDomainGrants(stateDir) {
  try {
    const j = JSON.parse(fs.readFileSync(grantsPath(stateDir), 'utf8'));
    return j && typeof j === 'object' && j.actions && typeof j.actions === 'object' ? j : { actions: {} };
  } catch {
    return { actions: {} };
  }
}

export function queuePath(stateDir) {
  return path.join(stateDir, QUEUE_FILE);
}

export function notifyPath(stateDir) {
  return path.join(stateDir, NOTIFY_FILE);
}

// 给老大在 QQ 里回话用的短编号：同一条申请永远是同一个号（不随机，可复算）。
export function shortId(key) {
  let h = 0x811c9dc5;
  const s = String(key ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').slice(0, 4);
}

// 桥接要替他发到 QQ 的通知（调度器和桥接是两个进程，只能靠文件交接）。
export function readNotify(stateDir) {
  try {
    const j = JSON.parse(fs.readFileSync(notifyPath(stateDir), 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

export function clearNotify(stateDir) {
  try { fs.rmSync(notifyPath(stateDir), { force: true }); } catch { /* 删不掉下次还会再发，不致命 */ }
}

export function readQueue(stateDir) {
  try {
    const j = JSON.parse(fs.readFileSync(queuePath(stateDir), 'utf8'));
    return {
      pending: (j && typeof j.pending === 'object' && j.pending) || {},
      grants: Array.isArray(j?.grants) ? j.grants : [],
      rejects: Array.isArray(j?.rejects) ? j.rejects : []
    };
  } catch {
    return { pending: {}, grants: [], rejects: [] };
  }
}

function writeQueue(stateDir, q) {
  const file = queuePath(stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(q, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function permissionKey(intent) {
  return `${String(intent?.action ?? '')}|${String(intent?.target ?? intent?.to ?? '')}|${String(intent?.app ?? '')}`;
}

// 被策略拦下时登记。同一条（动作+目标）只留一条，累加次数；已批准/已拒绝的不再打扰。
export function noteDenied(stateDir, intent, reason, at = Date.now()) {
  const key = permissionKey(intent);
  const q = readQueue(stateDir);
  if (q.grants.some((g) => g.key === key)) return { recorded: false, reason: 'already-granted' };
  if (q.rejects.some((r) => r.key === key)) return { recorded: false, reason: 'already-rejected' };
  const isNew = !q.pending[key];
  const cur = q.pending[key] ?? {
    key,
    short: shortId(key),
    action: String(intent?.action ?? ''),
    target: String(intent?.target ?? intent?.to ?? ''),
    app: String(intent?.app ?? ''),
    firstAt: at,
    count: 0
  };
  cur.count += 1;
  cur.lastAt = at;
  cur.reason = String(reason ?? '');
  q.pending[key] = cur;
  writeQueue(stateDir, q);
  // 第一次出现才提醒：桥接随后会替他私聊老大。重复被拦不刷屏，等人回话。
  if (isNew) {
    try {
      const list = readNotify(stateDir);
      if (!list.some((n) => n.key === key)) {
        list.push({ key, short: cur.short, action: cur.action, target: cur.target, app: cur.app, reason: cur.reason, at });
        fs.writeFileSync(notifyPath(stateDir), JSON.stringify(list, null, 2), 'utf8');
      }
    } catch { /* 通知写入失败不影响申请本身 */ }
  }
  return { recorded: true };
}

// 老大在 QQ 里回「给 #a1b2」/「拒 #a1b2」时按短号找申请。
export function findByShort(stateDir, short) {
  const want = String(short ?? '').toLowerCase();
  if (!/^[0-9a-f]{4}$/.test(want)) return null;
  const q = readQueue(stateDir);
  return Object.values(q.pending).find((p) => String(p.short ?? '').toLowerCase() === want) ?? null;
}

export function decide(stateDir, key, decision, at = Date.now()) {
  const q = readQueue(stateDir);
  const req = q.pending[key];
  if (!req) return { ok: false, reason: '这条申请不在了（可能已经被处理过）' };
  delete q.pending[key];
  if (decision === 'grant') {
    q.grants.push({ ...req, grantedAt: at });
  } else {
    q.rejects.push({ ...req, rejectedAt: at });
  }
  writeQueue(stateDir, q);
  return { ok: true, decision, request: req };
}

function scopeOf(grant) {
  if (grant.action === 'open_app') return grant.target || grant.app || '';
  const target = String(grant.target ?? '');
  if (!target) return '';
  // 批准文件 → 放开它所在目录；批准目录 → 放开目录本身。
  return path.extname(target) ? path.dirname(target) : target;
}

// 已批准的授权 → 扩一份 cfg 副本；拿不到有效扩权时返回 null（调用方按原样拒绝）。
export function applyGrants(cfg, stateDir, intent) {
  const q = readQueue(stateDir);
  const roots = [...(cfg?.roots ?? [])];
  const apps = [...(cfg?.apps ?? [])];
  const action = String(intent?.action ?? '');
  const app = String(intent?.app ?? '');
  let hit = false;

  // ① 域授权优先：按动作域一次说定（2026-12-13）。
  // 只扩 roots/apps，不跳过任何安全检查；mandatory deny 与 realpath 仍在 checkAction 里。
  const domain = readDomainGrants(stateDir).actions?.[action];
  if (domain && domain.enabled !== false) {
    for (const r of Array.isArray(domain.roots) ? domain.roots : []) {
      if (typeof r !== 'string' || !r.trim()) continue;
      if (isSensitiveRoot(r)) continue;
      roots.push(r);
      hit = true;
    }
    for (const a of Array.isArray(domain.apps) ? domain.apps : []) {
      if (typeof a !== 'string' || !a.trim()) continue;
      apps.push(a);
      hit = true;
    }
    // 无路径动作（draw/sing/list_windows/write_playground）只要开了域就算命中；
    // 真正的落点仍由 checkAction 的 roots / 执行器自己判。
    if (domain.enabled === true) hit = true;
  }

  if (q.grants.length) {
    for (const g of q.grants) {
      if (g.action !== action) continue;
      if (action === 'open_app') {
        const want = path.basename(String(g.target || g.app || '')).toLowerCase();
        if (want && want === path.basename(app).toLowerCase()) {
          apps.push(app);
          hit = true;
        }
        continue;
      }
      const scope = scopeOf(g);
      if (!scope) continue;
      // 与 resolvePolicyConfig 同一条底线：家目录 / Windows / Program Files 不做授权根。
      if (isSensitiveRoot(scope)) continue;
      roots.push(scope);
      hit = true;
    }
  }
  return hit ? { ...cfg, roots, apps } : null;
}
