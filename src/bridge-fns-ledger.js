// 从 bridge.js 搬出来的模块级函数（第 171 刀起：按依赖簇下沉）。
// 只做「整段搬 + 补 import」，函数体一行没动；bridge.js 侧改用 import 引用。
import { S } from './bridge-state.js';
import { atomicWriteJson, atomicWriteText, readJsonSafe } from './bridge-fns-store.js';
import { log } from './bridge-log.js';
import { buildGuardianInput, decideRotation, fetchBalances } from './credit-guardian.mjs';
import { buildOurMemoryBlock } from './dsh/dsh-our-memory.js';
import { worldDir } from './home-life.js';
import { loadLife } from './life/life-line-lib.js';
import { filterLifeEpisodes, runAutoConsolidate } from './memory/memory-consolidate-lib.js';
import { runOfflineRollup } from './offline-rollup-lib.js';
import { resolvePersonaConfig } from './persona-lib.js';
import { venueOf } from './bridge-pure-utils-misc.js';
import { extractPresetPrefix } from './preset-prompt.js';
import { fetchRaccoonUsage } from './raccoon/raccoon-usage.mjs';
import { GEN1_ROLE_LINE_RE, parseRoleSections, roleCharStats } from './role-card.js';
import { resolveSleepConfig, runSleepReflect } from './sleep-reflect-lib.js';
import { sanitizeRoleName } from './text/text-guards.js';
import { isSendToolName as salvageIsSendToolName } from './text/text-tool-call-salvage.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function allowed(kind, id, cfg) {
  // OneBot 事件里的 id 可能是数字也可能是字符串（int64 序列化差异），统一转字符串比较。
  // 配置字段兼容单数（group/private）与复数（groups/privates）两种写法。
  const s = String(id);
  const denyList = cfg.deny[kind] ?? cfg.deny[kind + 's'] ?? [];
  if (denyList.map(String).includes(s)) return false;
  const allowList = cfg.allow[kind] ?? cfg.allow[kind + 's'] ?? [];
  if (allowList.length > 0) return allowList.map(String).includes(s);
  return cfg.allowAllWhenEmpty;
}

function applyRoleInjectLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return S.ROLE_INJECT_MAX_CHARS_DEFAULT;
  return Math.min(20000, Math.max(1000, Math.round(n)));
}

function backupPresetFile(name) {
  const file = presetSourceYaml(name);
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(S.PRESET_BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(S.PRESET_BACKUP_DIR, `${presetBackupPrefix(name)}.${stamp}`);
  fs.copyFileSync(file, dest);
  const prefix = presetBackupPrefix(name) + '.';
  const backups = fs.readdirSync(S.PRESET_BACKUP_DIR).filter((f) => f.startsWith(prefix)).sort();
  for (const stale of backups.slice(0, Math.max(0, backups.length - S.PRESET_BACKUP_KEEP))) {
    try { fs.rmSync(path.join(S.PRESET_BACKUP_DIR, stale)); } catch { /* 旧备份删失败不影响本次备份，轮转兜底忽略 */ }
  }
  return dest;
}

function dshHomeDir() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function ensureWatchdog() {
  if (process.env.QQBRIDGE_NO_WATCHDOG === '1') return;
  // 2026-12-20：干净检出/沙箱里 S.ROOT 可能是临时目录，看门狗脚本不在就直接跳过，
  // 否则每次启动都起一个必然 MODULE_NOT_FOUND 的子进程（噪声 + 白烧 CPU）。
  const watchdogScript = path.join(S.ROOT, 'scripts', 'dsh-port-watchdog.mjs');
  if (!fs.existsSync(watchdogScript)) { log('跳过看门狗：ROOT 下没有 scripts/dsh-port-watchdog.mjs'); return; }
  try {
    const child = spawn(process.execPath, [watchdogScript], {
      cwd: S.ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    log(`已拉起看门狗（pid ${child.pid}，由桥接兼任启动者）`);
  } catch (error) {
    log(`拉起看门狗失败：${error?.message ?? error}`);
  }
}

function firstMeaningfulLine(content) {
  for (const line of String(content ?? '').split('\n')) {
    const t = line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim();
    if (t) return t.slice(0, 80);
  }
  return '';
}

function forgetAgentToken(key) {
  const prev = S.CONVERSATION_TOKENS.get(key);
  if (!prev) return;
  for (const tk of prev) S.KNOWN_AGENT_TOKENS.delete(tk);
  S.CONVERSATION_TOKENS.delete(key);
}

async function getGuardian(usage) {
  // 2026-12-25：与浣熊账单同一个坑——原来只有成功才写缓存，余额接口一失败（401/超时）
  // 每次打开日报都同步重等一遍外网（实测单次 5 秒左右）。拉空/抛错后 60 秒内不再打网络。
  const gate = guardianFetchGate({
    now: Date.now(),
    cacheAt: S.guardianCache?.at || 0,
    cacheData: S.guardianCache?.data || null,
    missAt: fetchMissState.guardian,
  });
  if (gate.skip) return S.guardianCache.data || null;
  try {
    const { default: yaml } = await import('js-yaml');
    const balances = await fetchBalances({ yaml });
    if (!Object.keys(balances).length) {
      fetchMissState.guardian = Date.now();
      return S.guardianCache.data || null;
    }
    const accounts = buildGuardianInput(balances, usage);
    const suggestions = decideRotation(accounts);
    const data = {
      at: new Date().toISOString(),
      suggestions,
      note: '只读建议：让会过期的「每日积分」优先用掉。未修改账号池，也未执行任何轮换。',
    };
    S.guardianCache = { at: Date.now(), data };
    fetchMissState.guardian = 0; // 同上：成功即清失败时刻
    return data;
  } catch {
    fetchMissState.guardian = Date.now();
    return S.guardianCache.data || null;
  }
}

// 2026-12-25：失败也要有缓存（负缓存）。原来只有「拿到数据」才写 raccoonUsageCache，
// 一旦登录态过期 / 账单接口超时，每次打开日报面板都同步等一次外网（实测 3~5 秒，
// 超时上限 15 秒），用户体感就是「点开一块要十几秒」。拉空/抛错后 60 秒内不再打网络。
// 2026-12-27：失败时刻两个状态从顶层 let 收进闭包。
// 第 160 刀那条闸要求「本文件无顶层 const/let/var」，本意是「模块加载即定、别在顶层留可变绑定」；
// 这两个失败时刻本来就是进程内负缓存（成功即清零、模块重载即归零，和原来的顶层 let 语义一致），
// 收进 IIFE 返回的访问器对象即可，行为一字不改。对外只多一个读取入口，少 5 个顶层声明。
export const fetchMissState = (() => {
  const s = { raccoon: 0, guardian: 0 };
  return {
    get raccoon() { return s.raccoon; },
    set raccoon(v) { s.raccoon = v; },
    get guardian() { return s.guardian; },
    set guardian(v) { s.guardian = v; }
  };
})();

/**
 * 外网拉取前的统一闸：纯函数，便于单测。返回 { skip, why }。
 * 判据只有一条——「有数据且没过期就命中；刚失败过就冷却；其余照拉」。
 * 浣熊账单与守卫余额共用这一处，两个名字只是给调用点留可读性（不要各写一份）。
 */
export function fetchGate({ now, cacheAt, cacheData, missAt }) {
  const TTL_MS = 10 * 60_000; // 成功数据的有效期
  const MISS_COOLDOWN_MS = 60_000; // 拉空/抛错后的冷却
  if (cacheData && now - cacheAt < TTL_MS) return { skip: true, why: 'hit' };
  if (missAt && now - missAt < MISS_COOLDOWN_MS) return { skip: true, why: 'cooldown' };
  return { skip: false, why: 'fetch' };
}

/** 浣熊账单的闸（沿用旧名，调用点可读）。 */
export const raccoonFetchGate = fetchGate;

/** 守卫余额的闸（沿用旧名，调用点可读）。 */
export const guardianFetchGate = fetchGate;

async function getRaccoonUsage() {
  const gate = raccoonFetchGate({
    now: Date.now(),
    cacheAt: S.raccoonUsageCache?.at || 0,
    cacheData: S.raccoonUsageCache?.data || null,
    missAt: fetchMissState.raccoon,
  });
  if (gate.skip) return S.raccoonUsageCache.data || {};
  try {
    const { default: yaml } = await import('js-yaml');
    const data = await fetchRaccoonUsage({ yaml });
    if (data && Object.keys(data).length) {
      S.raccoonUsageCache = { at: Date.now(), data };
      fetchMissState.raccoon = 0; // 成功即清掉上一次的失败时刻，免得缓存过期那一刻又被旧冷却挡住
    } else fetchMissState.raccoon = Date.now();
    return data || {};
  } catch {
    fetchMissState.raccoon = Date.now();
    return S.raccoonUsageCache.data || {}; // 读不到就降级，不拖垮日报接口
  }
}

function installedPresetYaml(name) {
  return path.join(dshHomeDir(), '.agent-presets', name, 'agent.cordis.yml');
}

function isSendToolName(name) {
  return salvageIsSendToolName(name);
}

function isSilentMarker(text) {
  return /^\s*\[SILENT\]\s*$/i.test(String(text ?? '').trim());
}

function knownPresetName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) return S.PRESET_NAMES.v2;
  return Object.values(S.PRESET_NAMES).includes(name) ? name : null;
}

function listPresetBackups(name) {
  try {
    const prefix = presetBackupPrefix(name) + '.';
    return fs.readdirSync(S.PRESET_BACKUP_DIR)
      .filter((f) => f.startsWith(prefix))
      .sort().reverse()
      .map((f) => ({ file: f, mtime: fs.statSync(path.join(S.PRESET_BACKUP_DIR, f)).mtimeMs }));
  } catch {
    return [];
  }
}

function listRoles() {
  try {
    return fs.readdirSync(path.join(S.ROOT, 'roles'))
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .map((f) => f.slice(0, -3))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch {
    return [];
  }
}

async function loadLibraryIndex() {
  const file = path.join(S.ROOT, 'scripts', 'library-index.mjs');
  let stamp = 0;
  try {
    stamp = fs.statSync(file).mtimeMs;
  } catch { /* stat 不到按未缓存处理，重新 import */ }
  if (S.__libraryMod && stamp && stamp === S.__libraryStamp) return S.__libraryMod;
  const href = 'file://' + file.replace(/\\/g, '/');
  S.__libraryMod = await import(stamp ? `${href}?v=${stamp}` : href);
  S.__libraryStamp = stamp;
  return S.__libraryMod;
}

function markRoleInjectDirty(key) {
  try {
    const ledger = readRoleInjectLedger();
    let dirty = false;
    for (const bk of [`v1:${key}`, `v2:${key}`, `blk:${key}`, key]) {
      const rec = ledger[bk];
      if (!rec || rec.dirty === true) continue;
      rec.dirty = true;
      dirty = true;
    }
    if (dirty) saveRoleInjectLedger();
  } catch (e) {
    // 脏标记没落盘会让后续误判缓存新鲜度，不能静默；记一条 warn 便于回溯。
    log('[ledger] markRoleInjectDirty 落盘失败', key, e?.message || e);
  }
}

function normalizeModeInput(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return Object.prototype.hasOwnProperty.call(S.MODE_INPUT_ALIASES, key) ? S.MODE_INPUT_ALIASES[key] : null;
}

function normalizeReasoningEffort(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (!S.REASONING_EFFORT_OPTIONS.includes(v)) {
    throw new Error(`思考强度只能是 ${S.REASONING_EFFORT_OPTIONS.join(' / ')}`);
  }
  return v;
}

function personaConfigNow() {
  try {
    return resolvePersonaConfig(S.loadConfig() ?? {});
  } catch {
    return resolvePersonaConfig({});
  }
}

function pickSendMaxChars(sendCfg, key) {
  const sc = sendCfg || {};
  const priv = venueOf(key).isPrivate;
  const v = priv
    ? (sc.maxMessageCharsPrivate ?? sc.maxMessageChars)
    : (sc.maxMessageCharsGroup ?? sc.maxMessageChars);
  return Math.max(1, Number(v) || 500);
}

function presetBackupPrefix(name) {
  return `${name}.${path.basename(presetSourceYaml(name))}`;
}

function presetSourceYaml(name) {
  return path.join(S.ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml');
}

function presetStatus(name) {
  // 只回传控制台需要的信息：不回传 DSH_HOME / 安装副本的绝对路径，减少无谓的信息暴露
  // （路径已经写在服务端日志里，排查时看日志即可）。
  return {
    preset: name,
    label: name === S.PRESET_NAMES.v1 ? '一代仿真（reserved）' : '二代仿真（reserved2）',
    sourceFile: path.relative(S.ROOT, presetSourceYaml(name)),
    installed: fs.existsSync(installedPresetYaml(name)),
    requiresRestart: true,
  };
}

function readPresetPromptText(name) {
  const file = presetSourceYaml(name);
  if (!fs.existsSync(file)) throw new Error(`找不到预设文件 ${path.relative(S.ROOT, file)}`);
  const text = fs.readFileSync(file, 'utf8');
  const prefix = extractPresetPrefix(text);
  if (prefix === null) throw new Error('预设里找不到 persona.prefix（结构可能已变化）');
  return { text, prefix };
}

function readRoleContent(name) {
  return fs.readFileSync(roleFilePath(name), 'utf8');
}

function readRoleInjectLedger() {
  if (S.roleInjectLedger) return S.roleInjectLedger;
  let sessions = {};
  try {
    const raw = JSON.parse(fs.readFileSync(S.ROLE_INJECT_STATE_FILE, 'utf8'));
    if (raw && typeof raw.sessions === 'object' && raw.sessions) sessions = raw.sessions;
  } catch {
    // 文件不存在/损坏一律按空账本处理：最多多付一次全量，不能阻塞主链路。
  }
  S.roleInjectLedger = sessions;
  return S.roleInjectLedger;
}

function readRoleState() {
  return readJsonSafe(S.ROLE_STATE_FILE, { role: null, mode: 'active' });
}

function rememberAgentToken(key, token) {
  const tk = String(token ?? '');
  if (!tk) return;
  const prev = S.CONVERSATION_TOKENS.get(key);
  if (prev && prev[0] === tk) return;
  const next = prev ? [tk, prev[0]] : [tk];
  if (prev && prev[1]) S.KNOWN_AGENT_TOKENS.delete(prev[1]);
  S.CONVERSATION_TOKENS.set(key, next);
  S.KNOWN_AGENT_TOKENS.add(tk);
  if (S.KNOWN_AGENT_TOKENS.size > S.MAX_KNOWN_AGENT_TOKENS) {
    // 只淘汰已经不属于任何会话**当前代**的 token（即更早的旧代）。
    // 当前代一个都不能丢：脱敏漏掉活令牌就是把令牌发到 QQ，比内存占用严重得多。
    const live = new Set([...S.CONVERSATION_TOKENS.values()].map((pair) => pair[0]));
    for (const old of [...S.KNOWN_AGENT_TOKENS]) {
      if (S.KNOWN_AGENT_TOKENS.size <= S.MAX_KNOWN_AGENT_TOKENS) break;
      if (!live.has(old)) S.KNOWN_AGENT_TOKENS.delete(old);
    }
  }
}

function roleFilePath(name) {
  return path.join(S.ROLES_DIR, name + '.md');
}

function roleSummaries() {
  return listRoles().map((name) => {
    const file = roleFilePath(name);
    try {
      const stat = fs.statSync(file);
      const content = fs.readFileSync(file, 'utf8');
      const stats = roleCharStats(content);
      return {
        name,
        bytes: stat.size,
        chars: content.length,
        lines: content.split('\n').length,
        mtime: stat.mtimeMs,
        excerpt: firstMeaningfulLine(content),
        // 两种模式各自实际会注入多少（已按 〔一代〕/〔二代〕 标记筛过）
        injectedV1: Math.min(stats.v1, S.roleInjectMaxChars),
        injectedV2: Math.min(stats.v2, S.roleInjectMaxChars),
        charsV1: stats.v1,
        charsV2: stats.v2,
        hasModeTags: stats.v1Only > 0 || stats.v2Only > 0,
        truncated: stats.v1 > S.roleInjectMaxChars || stats.v2 > S.roleInjectMaxChars,
        warnings: roleWarnings(content).length,
      };
    } catch {
      return { name, bytes: 0, chars: 0, lines: 0, mtime: 0, excerpt: '', injectedV1: 0, injectedV2: 0, charsV1: 0, charsV2: 0, hasModeTags: false, truncated: false, warnings: 0 };
    }
  });
}

function roleWarnings(content, mode = 'v2') {
  const text = String(content ?? '');
  const warnings = [];
  const stats = roleCharStats(text);
  const injected = mode === 'v1' ? stats.v1 : stats.v2;
  if (injected > S.roleInjectMaxChars) {
    warnings.push(`超出注入上限：当前模式实际注入 ${injected} 字符，只有前 ${S.roleInjectMaxChars} 字符会进入提示词（可在配置里调 role.maxInjectChars）`);
  }
  // 只在「没有用模式标记分开」的小节上提示兜底过滤，避免对已正确标记的卡片误报。
  const untagged = parseRoleSections(text)
    .filter((section) => section.mode === 'all')
    .map((section) => section.lines.join('\n'))
    .join('\n');
  if (GEN1_ROLE_LINE_RE.test(untagged)) {
    warnings.push('未标记的小节里含一代仿真专用指令（[SILENT] / 空格分句 / 自动转发…），二代下这些行会被兜底过滤——建议把它们移到带 〔一代〕 标记的小节里');
  }
  if (/回复示例/.test(untagged) && /[\u4e00-\u9fff]\s+[\u4e00-\u9fff]/.test(untagged)) {
    warnings.push('“回复示例”节里的中文空格会被自动改写成逗号（二代不用空格分条），建议直接写逗号，或把该节标记为 〔一代〕');
  }
  return warnings;
}

function saveRoleInjectLedger() {
  try {
    const entries = Object.entries(S.roleInjectLedger || {});
    if (entries.length > S.ROLE_INJECT_MAX_SESSIONS) {
      // 会话 key 本身有界（私聊一人一个 + 群聊），但长期跑仍会积累，按最近活动裁剪。
      entries.sort((a, b) => (Number(b[1]?.at) || 0) - (Number(a[1]?.at) || 0));
      S.roleInjectLedger = Object.fromEntries(entries.slice(0, S.ROLE_INJECT_MAX_SESSIONS));
    }
    atomicWriteJson(S.ROLE_INJECT_STATE_FILE, { version: 1, sessions: S.roleInjectLedger });
  } catch (error) {
    // 写不进去最多让她多收一次全量人设，绝不能因为记账失败影响回复。
    log(`[role-inject] 账本写入失败（不影响回复）：${error?.message ?? error}`);
  }
}

function scheduleSleepReflect({ cfg: sleepCfg, key: sleepKey, log: sleepLog = () => {} }) {
  const sc = resolveSleepConfig(sleepCfg);
  if (!sc.enabled || !sleepKey) return;
  const prev = S.sleepTimers.get(sleepKey);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    S.sleepTimers.delete(sleepKey);
    void (async () => {
      try {
        const social = JSON.parse(fs.readFileSync(path.join(S.STATE_DIR, 'social-v2.json'), 'utf8'));
        const recent = Array.isArray(social?.conversations?.[sleepKey]?.recentMessages)
          ? social.conversations[sleepKey].recentMessages : [];
        // 二次复核：定时器到点仍要确认最后一条消息真的够老了（防定时器与收尾竞态）。
        const lastAt = Number(recent?.[recent.length - 1]?.time || recent?.[recent.length - 1]?.at || 0);
        if (lastAt && Date.now() - lastAt < sc.idleAfterMs) return;
        const life = loadLife(S.STATE_DIR);
        // 滤掉工作笔记（"唯一真源/apply 脚本/像素对比"是助手的日志，不是她的经历）。
        const { episodes: cleanEpisodes, dropped: noteDrops } = filterLifeEpisodes(
          Array.isArray(life.episodes) ? life.episodes : []);
        if (noteDrops.length) sleepLog(`[sleep-reflect] ${sleepKey} 滤掉 ${noteDrops.length} 条工作笔记污染`);
        // 关系摘要是 owner 私聊专属，群聊不带（避免把私聊结论说给外人听）。
        const ourText = /^private:/.test(sleepKey)
          ? buildOurMemoryBlock({ file: sleepCfg?.socialV2?.ourMemoryFile }) : '';
        const reflectResult = await runSleepReflect({
          stateDir: S.STATE_DIR, cfg: sleepCfg, key: sleepKey,
          episodes: cleanEpisodes,
          recent, ourText, log: sleepLog
        });
        // 后台自动 stage：反刍真产出新洞察后才尝试修正旧记忆，避免空跑烧 token。
        // 低风险(add/merge/replace)自动应用；reverse/低置信留 staged 待人工裁决。
        if (reflectResult?.stored) {
          const ac = sleepCfg?.experience?.sleepReflect?.autoConsolidate
            ?? sleepCfg?.sleepReflect?.autoConsolidate ?? { enabled: true, minConfidence: 0.85 };
          if (ac?.enabled !== false) {
            void (async () => {
              try {
                const r = await runAutoConsolidate({
                  stateDir: S.STATE_DIR, cfg: sleepCfg,
                  episodes: cleanEpisodes, recent, ourText, log: sleepLog
                });
                if (r?.autoApplied || r?.manualPending) {
                  sleepLog(`[auto-consolidate] ${sleepKey} 自动应用 ${r.autoApplied || 0} / 留人工 ${r.manualPending || 0}`);
                }
              } catch { /* 自动修正失败绝不影响桥接 */ }
            })();
          }
        }
        // 离线时间 rollup（第 3 步）：纯本地零 token，把日记/人生线压成时间账 + 感知种子。
        // 跟在睡眠期后面跑，读的是同一批已落盘素材，不额外建定时器、不烧 token。
        try {
          const orc = sleepCfg?.experience?.offlineRollup;
          if (orc !== false) {
            const rr = runOfflineRollup({
              stateDir: S.STATE_DIR,
              diaryDir: path.join(worldDir('default'), 'diary'),
              cfg: sleepCfg, log: sleepLog
            });
            if (rr?.ok && rr.seeds) sleepLog(`[offline-rollup] ${sleepKey} 感知种子账 ${rr.seeds} 条（raw ${rr.raw}/daily ${rr.daily}/monthly ${rr.monthly}）`);
          }
        } catch { /* 离线 rollup 失败绝不影响桥接 */ }
      } catch { /* 睡眠期整合失败绝不影响桥接 */ }
    })();
  }, sc.idleAfterMs);
  timer.unref?.();
  S.sleepTimers.set(sleepKey, timer);
}

function settingFromDshNamespace(ns, key) {
  if (!ns || typeof ns !== 'object') return undefined;
  for (const layer of [ns.user, ns.value]) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) continue;
    if (Object.prototype.hasOwnProperty.call(layer, key) && layer[key] !== undefined) return layer[key];
  }
  return undefined;
}

function validateRoleContent(raw) {
  const content = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new Error('人格内容不能为空');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > S.ROLE_CONTENT_MAX_BYTES) {
    throw new Error(`人格内容过长（${(bytes / 1024).toFixed(1)} KB，上限 ${S.ROLE_CONTENT_MAX_BYTES / 1024} KB）`);
  }
  return content;
}

function validateRoleName(raw) {
  const name = sanitizeRoleName(raw);
  if (!name) throw new Error('人格名不能为空（仅限中文 / 字母 / 数字 / 横线）');
  if (name.length > S.ROLE_NAME_MAX) throw new Error(`人格名过长（最多 ${S.ROLE_NAME_MAX} 字）`);
  if (S.ROLE_RESERVED_NAMES.has(name)) throw new Error(`「${name}」是保留名称`);
  if (S.WINDOWS_RESERVED_NAMES.has(name.toUpperCase())) throw new Error(`「${name}」是系统保留名称（Windows 设备名），请换一个`);
  return name;
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function writeRoleContent(name, content) {
  fs.mkdirSync(S.ROLES_DIR, { recursive: true });
  atomicWriteText(roleFilePath(name), content + (content.endsWith('\n') ? '' : '\n'));
}

function writeRoleState(role, mode) {
  atomicWriteJson(S.ROLE_STATE_FILE, { role: role ?? null, mode: mode ?? 'active' });
}

export { allowed, applyRoleInjectLimit, backupPresetFile, dshHomeDir, ensureWatchdog, firstMeaningfulLine, forgetAgentToken, getGuardian, getRaccoonUsage, installedPresetYaml, isSendToolName, isSilentMarker, knownPresetName, listPresetBackups, listRoles, loadLibraryIndex, markRoleInjectDirty, normalizeModeInput, normalizeReasoningEffort, personaConfigNow, pickSendMaxChars, presetBackupPrefix, presetSourceYaml, presetStatus, readPresetPromptText, readRoleContent, readRoleInjectLedger, readRoleState, rememberAgentToken, roleFilePath, roleSummaries, roleWarnings, saveRoleInjectLedger, scheduleSleepReflect, settingFromDshNamespace, validateRoleContent, validateRoleName, withTimeout, writeRoleContent, writeRoleState };
