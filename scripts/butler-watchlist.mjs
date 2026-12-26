// 管家「观测清单」段——2026-12-17 从 scripts/butler.mjs（原 663-913 行）整段搬出。
// butler.mjs 撞 scripts 默认线 1200 行，这一段自封闭（只用到 DIR/ROOT/readJson/writeJson/
// iso/check/need/heal/DRY 与自己的 WATCHLIST 常量），搬出来不需要改任何判断逻辑。
// 搬法：原行一字不动，只加 2 空格进 `makeWatchlist` 工厂；两处必要改写——
//   ① inspectWatchlist 改成收 ctx 参数（它原本直接闭包主文件的 ctx，搬出来后要显式传）；
//   ② `!DRY` 改成 `!isDry()`（DRY 是主文件的启动期常量，由装配方以函数注入）。
import fs from 'node:fs';
import path from 'node:path';

export function makeWatchlist(deps) {
  const {
    DIR, ROOT, CONFIG, readJson, writeJson, iso, check, need, heal, isDry,
    argv: argvOf = () => process.argv,
  } = deps;

  // ── L1：观测清单（老大把「要盯一阵子的事」挂这儿，每轮自动求值）─────────────
  // 用途：任何「改完要观察几天」的任务（压缩补丁、模型档切换、新插件上线…）
  //      都登记成一条，管家每轮巡检时求值；异常直接进「待你拍板」，到期自动归档。
  //      登记：node scripts/butler.mjs --watch-add '<json>'
  const WATCHLIST = path.join(DIR, 'watchlist.json');
  const WATCH_ARCHIVE = path.join(DIR, 'watchlist-archive.jsonl');

  function readWatchlist() {
    const j = readJson(WATCHLIST);
    return j && Array.isArray(j.items) ? j : { version: 1, items: [] };
  }

  function pickPath(obj, dotted) {
    if (!dotted) return obj;
    let cur = obj;
    for (const seg of dotted.split('.')) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[seg];
    }
    return cur;
  }

  /** 从一行日志里尽量取出时间戳（ms）；取不到返回 0。 */
  function lineTimestamp(line) {
    const iso = line.match(/"(?:at|ts|time)":"([^"]{10,40})"/);
    if (iso) {
      const t = Date.parse(iso[1]);
      if (Number.isFinite(t)) return t;
    }
    const ms = line.match(/"t":(\d{13})/);
    if (ms) return Number(ms[1]);
    return 0;
  }

  async function evalWatchItem(item) {
    const c = item.check || {};
    const kind = c.type || 'log-absent';

    if (kind === 'log-absent' || kind === 'log-present') {
      const p = path.isAbsolute(c.file) ? c.file : path.join(ROOT, c.file);
      if (!fs.existsSync(p)) return { state: 'SKIP', detail: `监控文件不存在：${c.file}` };
      const re = new RegExp(c.pattern, c.flags || 'i');
      let lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
      if (c.tail) lines = lines.slice(-c.tail);
      // since：只算这之后的行；行内解析不出时间戳的（纯文本日志）按 tail 截断后的范围算
      const since = c.since ? Date.parse(c.since) : 0;
      // sinceTime："01:46:00" —— 给「HH:MM:SS [tag] …」这种无日期的文本日志用。
      // 假定都是今天的行；跨零点的日志请改用 since（JSON 行）或只看 tail。
      const sinceTime = c.sinceTime || '';
      // withinHours：只看最近 N 小时的命中。没有时间窗时，一次性抖动会被累计计数
      // 永久挂在 ALERT（2026-11-13 实测 02:15~02:20 的 6 次 429 到 04:00 仍在报）。
      // 与 sinceTime 同前提：无日期文本日志按「今天」解释；窗口跨过 00:00 时放宽到
      // 当天全部（宁可多报不漏报）。行内解析不出时间戳时保留原行为（计入，不漏报）。
      const withinHours = Number(c.withinHours) || 0;
      const nowSec = (() => { const d = new Date(); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds(); })();
      const winStartSec = withinHours > 0 ? Math.max(0, nowSec - Math.round(withinHours * 3600)) : -1;
      const winTag = withinHours > 0 ? `（近 ${withinHours}h）` : '';
      let hits = 0;
      let lastAt = '';
      for (const line of lines) {
        if (!re.test(line)) continue;
        if (sinceTime) {
          const hm = line.match(/^\s*(\d{2}:\d{2}:\d{2})/);
          if (!hm || hm[1] < sinceTime) continue;
        }
        if (since) {
          const t = lineTimestamp(line);
          if (t && t < since) continue;
        }
        if (winStartSec >= 0) {
          const hms = line.match(/^\s*(\d{2}):(\d{2}):(\d{2})/);
          if (hms) {
            const sec = Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
            if (sec < winStartSec) continue;
          } else {
            const t = lineTimestamp(line);
            if (t && t < Date.now() - withinHours * 3600 * 1000) continue;
          }
        }
        hits += 1;
        lastAt = (line.match(/"(?:at|ts|time)":"([^"]+)"/) || [])[1] || lastAt;
      }
      if (kind === 'log-absent') {
        const max = c.maxHits ?? 0;
        return hits <= max
          ? { state: 'OK', hits, detail: `命中 ${hits} 次${winTag}（阈值 ≤${max}）` }
          : { state: 'ALERT', hits, detail: `命中 ${hits} 次${winTag}、阈值 ≤${max}${lastAt ? `，最近 ${lastAt}` : ''}` };
      }
      const min = c.minHits ?? 1;
      return hits >= min
        ? { state: 'OK', hits, detail: `命中 ${hits} 次${winTag}（期望 ≥${min}）` }
        : { state: 'WARN', hits, detail: `仅 ${hits} 次${winTag}（期望 ≥${min}），可能还没跑到` };
    }

    if (kind === 'file-exists') {
      const p = path.isAbsolute(c.file) ? c.file : path.join(ROOT, c.file);
      const ok = fs.existsSync(p);
      if (c.expect === false) {
        return ok ? { state: 'ALERT', detail: `不应存在却存在：${c.file}` } : { state: 'OK', detail: '已消失 ✓' };
      }
      return ok ? { state: 'OK', detail: '存在 ✓' } : { state: 'ALERT', detail: `不见了：${c.file}` };
    }

    if (kind === 'json-file') {
      const p = path.isAbsolute(c.file) ? c.file : path.join(ROOT, c.file);
      if (!fs.existsSync(p)) return { state: 'ALERT', detail: `证据文件不存在：${c.file}` };
      // 证据过期比证据变差更隐蔽：--run 没跑过，旧结论会一直被当成现状。
      if (c.maxAgeHours) {
        const ageH = (Date.now() - fs.statSync(p).mtimeMs) / 3600000;
        if (ageH > c.maxAgeHours) {
          return { state: 'ALERT', detail: `证据已 ${ageH.toFixed(1)}h 未更新（上限 ${c.maxAgeHours}h），请重跑审计` };
        }
      }
      const j = readJson(p);
      if (!j) return { state: 'ALERT', detail: 'JSON 解析失败' };
      const v = pickPath(j, c.pick);
      if (v === undefined) return { state: 'SKIP', detail: `${c.pick || '(root)'} 无此字段` };
      const label = `${c.pick}=${JSON.stringify(v)}`;
      if (c.lte !== undefined) {
        return Number(v) <= c.lte
          ? { state: 'OK', detail: `${label} ≤ ${c.lte}` }
          : { state: 'ALERT', detail: `${label} 超过阈值 ${c.lte}` };
      }
      if (c.gte !== undefined) {
        return Number(v) >= c.gte
          ? { state: 'OK', detail: `${label} ≥ ${c.gte}` }
          : { state: 'ALERT', detail: `${label} 低于阈值 ${c.gte}` };
      }
      if (c.eq !== undefined) {
        return v === c.eq
          ? { state: 'OK', detail: `${label} = ${JSON.stringify(c.eq)}` }
          : { state: 'ALERT', detail: `${label} ≠ ${JSON.stringify(c.eq)}` };
      }
      return { state: 'OK', detail: label };
    }

    if (kind === 'http-json') {
      const cfg = readJson(CONFIG) || {};
      const url = String(c.url || '').replace('{dsh.baseUrl}', cfg?.dsh?.baseUrl || '');
      if (!url) return { state: 'SKIP', detail: 'url 为空' };
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), c.timeoutMs ?? 5000);
      try {
        const resp = await fetch(url, { signal: ctrl.signal });
        const j = await resp.json();
        const v = pickPath(j, c.pick);
        const a = c.assert || { kind: 'exists' };
        if (a.kind === 'exists') {
          const ok = v !== undefined && v !== null;
          return { state: ok ? 'OK' : 'ALERT', detail: ok ? `${c.pick || '(root)'} 有值` : `${c.pick} 缺失` };
        }
        if (a.kind === 'arrayEvery') {
          const arr = Array.isArray(v) ? v : [];
          const bad = arr.filter((x) => !(Number(x?.[a.field]) > (a.gt ?? 0)));
          return arr.length && bad.length === 0
            ? { state: 'OK', detail: `${arr.length} 项全部满足 ${a.field}>${a.gt ?? 0}` }
            : { state: 'ALERT', detail: `${bad.length}/${arr.length} 项缺 ${a.field}>${a.gt ?? 0}` };
        }
        if (a.kind === 'arrayNonEmpty') {
          const ok = Array.isArray(v) && v.length > 0;
          return { state: ok ? 'OK' : 'ALERT', detail: ok ? `${v.length} 项` : '空数组 / 非数组' };
        }
        return { state: 'SKIP', detail: `未知断言 ${a.kind}` };
      } finally {
        clearTimeout(timer);
      }
    }

    return { state: 'SKIP', detail: `未知检查类型 ${kind}` };
  }

  async function inspectWatchlist(ctx) {
    const wl = readWatchlist();
    const items = wl.items || [];
    if (!items.length) {
      check('watchlist', '观测清单', 'OK', '无登记项');
      return;
    }
    const now = Date.now();
    const keep = [];
    const done = [];
    const rows = [];
    const table = [];
    let alerted = false;
    for (const item of items) {
      let r;
      try { r = await evalWatchItem(item); } catch (e) {
        r = { state: 'ERROR', detail: String(e?.message ?? e).slice(0, 160) };
      }
      table.push({ id: item.id, title: item.title, state: r.state, detail: r.detail, expireAt: item.expireAt || '' });
      if (r.state === 'ALERT' || r.state === 'ERROR') {
        alerted = true;
        const on = item.onAlert || {};
        need(`watch-${item.id}`, `观测异常：${item.title}`,
          on.impact || r.detail,
          on.suggestion || '看 state/butler/latest.md 的观测段，必要时手工排查',
          on.command || '', item.severity || 'P1', { watch: true });
      }
      rows.push(`${item.title}=${r.state}`);
      const expireAt = item.expireAt ? Date.parse(item.expireAt) : 0;
      if (expireAt && now > expireAt && r.state !== 'ALERT' && r.state !== 'ERROR') {
        done.push({ ...item, closedAt: iso(), finalState: r.state, finalDetail: r.detail });
      } else {
        keep.push(item);
      }
    }
    check('watchlist', '观测清单', alerted ? 'WARN' : 'OK',
      `${items.length} 项登记 · ${rows.join('、')}`.slice(0, 480));
    ctx.raw.watch = table;
    if (done.length && !isDry()) {
      fs.appendFileSync(WATCH_ARCHIVE, done.map((d) => JSON.stringify(d)).join('\n') + '\n', 'utf8');
      writeJson(WATCHLIST, { ...wl, version: 1, items: keep, updatedAt: iso() });
      for (const d of done) heal('观测到期归档', `${d.title}（到期 ${d.expireAt}，末次 ${d.finalState}）`);
    }
  }

  /** --watch-list / --watch-add / --watch-remove：观测清单的增删查（不跑巡检）。 */
  function watchCli() {
    // argv 默认取 process.argv，但允许注入：直测要跑 CLI 三条路又不想改真实 process.argv
    // （整批并行跑 node --test 时改 process.argv 会把 runner 的 IPC 打乱，
    //  症状是 "Unable to deserialize cloned data"，单跑却全绿）。
    const argv = argvOf().slice(2);
    const iList = argv.indexOf('--watch-list');
    const iAdd = argv.indexOf('--watch-add');
    const iRm = argv.indexOf('--watch-remove');
    if (iList < 0 && iAdd < 0 && iRm < 0) return false;

    const wl = readWatchlist();
    if (iList >= 0) {
      console.log(JSON.stringify({ ...wl, archive: WATCH_ARCHIVE }, null, 2));
      return true;
    }
    if (iAdd >= 0) {
      const raw = argv[iAdd + 1];
      if (!raw) { console.error('用法：--watch-add \'{"id":"…","title":"…","check":{…}}\''); process.exitCode = 1; return true; }
      let item;
      try { item = JSON.parse(raw); } catch (e) { console.error(`JSON 解析失败：${e.message}`); process.exitCode = 1; return true; }
      if (!item.id || !item.title || !item.check) {
        console.error('必须有 id / title / check 三个字段'); process.exitCode = 1; return true;
      }
      const idx = wl.items.findIndex((x) => x.id === item.id);
      if (idx >= 0) wl.items[idx] = { ...wl.items[idx], ...item, updatedAt: iso() };
      else wl.items.push({ addedAt: iso(), ...item });
      writeJson(WATCHLIST, { ...wl, version: 1, items: wl.items, updatedAt: iso() });
      console.log(`已登记 ${item.id}（共 ${wl.items.length} 项）→ 下次巡检开始盯`);
      return true;
    }
    const id = argv[iRm + 1];
    const before = wl.items.length;
    wl.items = wl.items.filter((x) => x.id !== id);
    writeJson(WATCHLIST, { ...wl, version: 1, items: wl.items, updatedAt: iso() });
    console.log(`已移除 ${id || '(空 id)'}（${before} → ${wl.items.length}）`);
    return true;
  }

  return { inspectWatchlist, watchCli, WATCHLIST, WATCH_ARCHIVE };
}
