#!/usr/bin/env node
/**
 * dsh-ctx-watch.mjs —— 家会话上下文巡检（「该压没压 / 最后一次压缩失败」告警）
 * （2026-12-18 从 dsh-guard.mjs 按域切出；函数体逐字搬来，未改语义）
 *
 * 为什么有它：压缩成功/失败只写 worlds/default/compactions.jsonl，没人读它 → 失败不出声。
 * 这里每 5 分钟看两眼（只看现成文件、不碰 DSH 内部），结论落 state/dsh-ctx-watch.json，
 * 告警追加 dsh-ctx-alerts.jsonl；失败只记日志，绝不影响拉起 DSH。
 *
 * 用法（唯一使用方 scripts/dsh-guard.mjs）：
 *   const ctxWatch = createCtxWatch({ DSH_ROOT, DSH_WORLD, COMPACTIONS_PATH, PROJCACHE_DIR, CORDIS_PATCH,
 *     CTX_WATCH_PATH, CTX_ALERTS_PATH, CTX_CHECK_MS, CTX_WARN_RATIO, CTX_STALE_MS, CTX_ALERT_KEEP_MS, log });
 *   const { ensureCtxWatch, worldCompactionSegment, loomyPolicyOf } = ctxWatch;
 *   ctxWatch.resetThrottle();   // 等价于原来主文件里把 ctxCheckedAt 归零
 * 阈值常量仍住在 dsh-guard.mjs（docs/guard-checks.spec.json 的 spec-gate 照旧量它们，口径不变）。
 */
import fs from 'node:fs';
import path from 'node:path';

export function createCtxWatch(deps) {
  const { DSH_ROOT, DSH_WORLD, COMPACTIONS_PATH, PROJCACHE_DIR, CORDIS_PATCH, CTX_WATCH_PATH, CTX_ALERTS_PATH, CTX_CHECK_MS, CTX_WARN_RATIO, CTX_STALE_MS, CTX_ALERT_KEEP_MS, log } = deps;
  let ctxCheckedAt = 0;

function readCompactionTail(maxLines = 800) {
  try {
    const lines = fs.readFileSync(COMPACTIONS_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
    const out = [];
    for (const line of lines.slice(-maxLines)) {
      try { out.push(JSON.parse(line)); } catch { /* 正在写的半截行，跳过 */ }
    }
    return out;
  } catch { return []; }
}

/** world-compaction 块：按「下一个同级 - id:」切，不用写死长度。
 *  2026-11-24 实测：往 modelPolicies 里加几档后，loomy-glm 从偏移 <2500
 *  被推到 2883，固定 2500 窗口把它切没了 → configProblems 假报
 *  「缺 thresholdRatio / defaultContextWindow」，guard 停手不换 DSH 进程。 */
function worldCompactionSegment(text, at) {
  if (at < 0) return '';
  const rest = text.slice(at);
  const next = rest.match(/\r?\n[ \t]{2,8}-[ \t]+id:/);
  const end = next ? at + next.index + 1 : Math.min(text.length, at + 20000);
  return text.slice(at, end);
}

/** 从 world-compaction 段里取 loomy-glm 档的 ratio/window。
 *  2026-12-15 根修：段里两条字段的顺序是 defaultContextWindow → thresholdRatio，
 *  而旧正则写死了 thresholdRatio → defaultContextWindow，顺序一反就匹配不上，
 *  假报「缺 thresholdRatio / defaultContextWindow」，ensureReload 因此停手不换 DSH 进程
 *  （status 里「配置待重载但校验不过」就是这一条）。改成顺序无关：
 *  先定位 model: loomy-glm，再在后续 600 字内各取各的（一条 policy 约 250 字，够）。 */
/** dsh-world 的 Policy.defaultContextWindow 缺省值（lib/compaction.js L112 `config.defaultContextWindow ?? 1_048_576`）。
 *  升级 dsh-world 后这个数变了，只改这一处。 */
const DSH_WORLD_DEFAULT_WINDOW = 1_048_576;

function loomyPolicyOf(seg) {
  const li = seg.search(/model:\s*loomy-glm/);
  if (li < 0) return null;
  const body = seg.slice(li, li + 600);
  const r = body.match(/thresholdRatio:\s*([\d.]+)/);
  if (!r) return null;
  const ratio = Number(r[1]);
  if (!(ratio > 0)) return null;
  // 2026-12-27 根修：defaultContextWindow 是「可选」的，旧代码把它当必需，于是
  // router/loomy-glm（只写 thresholdRatio: 0.1336）被判「缺 defaultContextWindow」，
  // ensureReload 一直判「校验不过」、停手不换 DSH 进程。源码依据（dsh-world 0.x）：
  //   ① Policy.defaultContextWindow 有默认值 1_048_576（lib/compaction.js L112：
  //      `config.defaultContextWindow ?? 1_048_576`）；
  //   ② modelPolicies 项的类型是 Partial<Policy>（lib/compaction.d.ts L42），
  //      即每条 policy 本身就可以不写 defaultContextWindow，继承顶层；
  //   ③ 实际跑的引擎是 @imboss.dev/dsh-checkpoint，包里根本没有 thresholdRatio /
  //      defaultContextWindow 的校验字符串。
  // 所以缺省时先回退段内顶层那一行，再回退 dsh-world 自己的默认 1_048_576；
  // 用默认值时标 assumed:true，让上层决定是报警还是只记一笔。
  const pickWindow = () => {
    const own = body.match(/defaultContextWindow:\s*(\d+)/);
    if (own) return { win: Number(own[1]), assumed: false };
    const top = seg.match(/^[ \t]{4,10}defaultContextWindow:\s*(\d+)/m); // 顶层（config: 下一级）
    if (top) return { win: Number(top[1]), assumed: false };
    return { win: DSH_WORLD_DEFAULT_WINDOW, assumed: true };
  };
  const { win, assumed } = pickWindow();
  // 2026-12-27 修：原来这里 `if (!(win > 0)) return null`，把「写了但非法（如 defaultContextWindow: 0）」
  // 和「压根没写」混成同一个 null，于是 configProblems 里的「defaultContextWindow 不是正数」永远走不到，
  // 只会误报成「缺 thresholdRatio」。改成原样返回，让调用方各自判（configProblems 报文案、compactionTrigger 返回 null）。
  return { ratio, win, assumed };
}

/** 触发点从配置真源读，不写死——改了阈值这里自动跟上。 */
function compactionTrigger() {
  try {
    const yml = fs.readFileSync(CORDIS_PATCH, 'utf8');
    const at = yml.indexOf('id: world-compaction');
    if (at < 0) return null;
    const seg = worldCompactionSegment(yml, at);
    const pol = loomyPolicyOf(seg);
    const glb = seg.match(/config:\s*\r?\n\s*thresholdRatio:\s*([\d.]+)\s*\r?\n\s*defaultContextWindow:\s*(\d+)/);
    const ratio = pol ? pol.ratio : (glb ? Number(glb[1]) : NaN);
    const window = pol ? pol.win : (glb ? Number(glb[2]) : NaN);
    if (!(ratio > 0) || !(window > 0)) return null;
    return {
      ratio,
      window,
      trigger: Math.round(ratio * window),
      source: pol ? 'world-compaction/loomy-glm' : 'world-compaction/默认档',
    };
  } catch { return null; }
}

/** life.json 的路径（家会话登记在那里）。搬盘/换 DSH_HOME 时跟着 DSH_ROOT 走。 */
const LIFE_PATH = path.join(DSH_ROOT, 'worlds', DSH_WORLD, 'life.json');

/**
 * 家会话 id（life.json 里登记的那条）。巡检要盯的是她——不是「最近碰过的任意会话」：
 *  实测 01:00 快照跟到了一个刚开的小会话（61K），家会话 487K 反而没被看住。
 *
 * 2026-11-22 补退路：life.json 不在（知识库/世界搬盘、或 DSH 尚未写过）时，
 * 原来直接返回空串 → 一路降级到「最近修改的会话」，会把一个刚开的小会话
 * 当成家会话看住。这里补一道「world 里登记的会话」兜底。
 */
function homeSessionId() {
  try {
    const j = JSON.parse(fs.readFileSync(LIFE_PATH, 'utf8'));
    const id = String(j.homeSessionId || '');
    if (id) return id;
  } catch { /* 落到下面的兜底 */ }
  for (const f of ['world.json', 'session.json']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(DSH_ROOT, 'worlds', DSH_WORLD, f), 'utf8'));
      const id = String(j.homeSessionId || j.sessionId || '');
      if (id) return id;
    } catch { /* 继续试下一个 */ }
  }
  return '';
}

/**
 * 会话的当前上下文量。
 *
 * 2026-11-22 根修（这块曾静默报 327 长达数日）：
 *   原来只认 `tokenMeasurement.anchor.usage.inputTokens`，还要求 > 0。但那是
 *   **最后一次请求的未命中部分**——命中全走 cacheRead 时它就是 327 这类个位数，
 *   这既不是上下文体积，也不是「小得可疑」而是**语义就错**。实测家会话：
 *   input=327 / cacheRead=78464 / 真实上下文 652K，于是巡检一直以为「才 327 tokens」，
 *   「该压没压」这条告警从来没可能触发（阈值 92% × 356K）。
 *
 * 现行口径，按可信度取第一个正数：
 *   ① contextBreakdown.surfaceTokens —— DSH 自己算的「这轮实际喂进去多少」，
 *      实测 = system + tools + 全部 surface 条目，就是上下文体积本体；
 *   ② contextPressure.pressureTokens —— 备用；注意它含「估计的历史累积」，
 *      实测比 ① 高一倍多（795K vs 357K），只在 ① 缺失时兜底，并如实标注来源；
 *   ③ 旧口径 inputTokens + cacheReadTokens —— 最后兜底。
 * 口径一律写进返回值（source 字段），控制台看得见，不再拿一个无声的数字骗人。
 */
function contextOf(sessionId) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(PROJCACHE_DIR, `${sessionId}.json`), 'utf8'));
    const rows = j?.record?.rows || {};
    const posi = (v) => (Number.isFinite(v) && v > 0 ? v : null);

    // ⓠ 2026-11-22 二次根修（当日第二次栽在同一处，务必读完再改）：
    //   surfaceTokens 是**会话历史累计值**，不是当前上下文。DSH 压缩之后历史
    //   不会消失（要留着回溯），所以这个数只增不减——实测家会话压缩后真实
    //   prompt 是 56.8K，surfaceTokens 仍是 660K，于是巡检持续报「185% 该压没压」，
    //   而界面明摆着写 5%。**用「只增不减的历史总量」当「上下文体积」，压缩在
    //   数学上永远追不上它**，这条告警一旦有历史就必然永假。
    //   真值 = 最后一次请求的 prompt 体积：contextTimeline.requests 末项。
    //   prompt = 那一次实际喂进去的全部（含压缩摘要），会随压缩回落，这是唯一
    //   能反映「现在多满」的量。
    // ⓠ 2026-11-24 三次根修（同一个坑的第三张脸，务必读完再改）：
    //   上面定下的口径「真值 = contextTimeline.requests 末项的 prompt」本身没错，
    //   错在**假设末项一定有 prompt**。实测家会话 turn 652 step 1 那条记录里
    //   prompt 字段整个不存在（只有 total/activeMs），于是 posi() 拿到 null，
    //   一路落到 ② 兜底的 surfaceTokens=708220 —— 而同一份文件前一条
    //   （turn 651 step 7）的 prompt 是 57022。真实占用 57K / 触发点 356K = 16%，
    //   ops status 却报「708K / 357K（199%）已越告警线」。
    //   也就是说：报 199% 的根因不是压缩不动，是**读数取不到时退回了只增不减的
    //   历史累计**。压缩追不上一个只增不减的量，这条告警一旦有历史就必然永假。
    //   修法：末项缺 prompt 就往前回溯，取最近一条真有的；请求列表是滚动窗口
    //   （totals.turns=460 而 requests 只有 2 条），回溯成本可忽略。
    // ⓠ 2026-12-01 四次根修（同一个坑第四张脸，务必读完再改）：
    //   上面三条修完，本以为「末项缺 prompt 就往前回溯」已经够用。实测家会话整段
    //   requests 只有 2 条、**两条都没有 prompt**（turn 243 step 9/10 只有
    //   {time,seq,total,turn,step,activeMs}）——因为 tokenMeasurement.anchor.usage
    //   是 null（这一次上游没回 usage），DSH 只能记下自己算的分项合计 total。
    //   于是回溯也拿不到，一路掉到 surfaceTokens（205510）或 pressureTokens（172839），
    //   而真实体积是 62K。也就是说「回溯」这条兜底对「usage 全程缺失」的会话是死的。
    //   修法：prompt 拿不到就退到同一条的 total —— 实测 total 恒等于
    //   system+tools+user+inject+skill+assistant+tool 之和（62 条样本 100% 吻合），
    //   就是这次请求真实喂进去的内容体积，**是 live 读数不是历史累计**，
    //   只是比 prompt 少算了那几段 usage 没报回来的部分（偏保守，宁可晚报不可假报）。
    const reqs = rows.contextTimeline?.val?.requests;
    if (Array.isArray(reqs) && reqs.length) {
      let totalHit = null;
      for (let i = reqs.length - 1; i >= 0; i--) {
        const live = posi(Number(reqs[i]?.prompt));
        if (live) {
          const back = reqs.length - 1 - i;
          return {
            tokens: live,
            source: back === 0
              ? 'contextTimeline.requests[-1].prompt'
              : `contextTimeline.requests[-${back + 1}].prompt（末 ${back} 条无 prompt 字段，回溯取值）`,
            kind: 'live',
          };
        }
        if (!totalHit) {
          const t = posi(Number(reqs[i]?.total));
          if (t) totalHit = { tokens: t, back: reqs.length - 1 - i };
        }
      }
      if (totalHit) {
        return {
          tokens: totalHit.tokens,
          source: totalHit.back === 0
            ? 'contextTimeline.requests[-1].total（prompt 缺失时用分项合计：usage 没回传时 DSH 只记这项）'
            : `contextTimeline.requests[-${totalHit.back + 1}].total（整段无 prompt 字段，退到分项合计）`,
          kind: 'live',
        };
      }
    }

    // 兜底顺序按「谁更接近真实体积」排：pressureTokens 是估算（偏高），
    // surfaceTokens 是**只增不减的历史累计**（压缩后不回落），后者最不该先取。
    // 2026-12-01 之前它俩是反的，于是「live 拿不到」时先撞上那个永远追不上的数，
    // 巡检就会天天报 185% —— 这条顺序本身就是那次误报的一部分成因。
    const pr = posi(Number(rows.contextPressure?.val?.pressureTokens));
    if (pr) return { tokens: pr, source: 'contextPressure.pressureTokens（含历史累积估计，偏高）', kind: 'pr' };

    const bd = posi(Number(rows.contextBreakdown?.val?.surfaceTokens));
    if (bd) return { tokens: bd, source: 'contextBreakdown.surfaceTokens（历史累计，压缩后不回落，最后兜底）', kind: 'bd' };

    const u = rows.tokenMeasurement?.val?.anchor?.usage || {};
    const sum = (Number(u.inputTokens) || 0) + (Number(u.cacheReadTokens) || 0);
    if (posi(sum)) return { tokens: sum, source: 'inputTokens+cacheReadTokens', kind: 'u' };

    return null;
  } catch { return null; }
}

/** 会话累计压过几次（读 contextTimeline.totals.compactions，读不到给 null）。 */
function compactionsOf(sessionId) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(PROJCACHE_DIR, `${sessionId}.json`), 'utf8'));
    const n = j?.record?.rows?.contextTimeline?.val?.totals?.compactions;
    return Number.isFinite(Number(n)) ? Number(n) : null;
  } catch { return null; }
}

/** 当前上下文：优先家会话；它没有 projcache 时退回「最近修改的会话」。 */
function currentContext() {
  try {
    const home = homeSessionId();
    if (home) {
      const hit = contextOf(home);
      if (hit) return { session: home, tokens: hit.tokens, updatedAt: Date.now(), source: `life.json/${hit.source}`, kind: hit.kind, compactions: compactionsOf(home) };
    }
    const files = fs.readdirSync(PROJCACHE_DIR).filter((f) => f.endsWith('.json'));
    let newest = null;
    for (const f of files) {
      const p = path.join(PROJCACHE_DIR, f);
      const st = fs.statSync(p);
      if (!newest || st.mtimeMs > newest.mtimeMs) newest = { p, mtimeMs: st.mtimeMs, name: f };
    }
    if (!newest) return null;
    const sid = newest.name.replace(/\.json$/, '');
    const hit = contextOf(sid);
    return {
      session: sid,
      tokens: hit?.tokens ?? null,
      updatedAt: newest.mtimeMs,
      source: hit ? `最新会话/${hit.source}` : '最新会话（读不到上下文量）',
      kind: hit?.kind ?? null,
      compactions: compactionsOf(sid),
    };
  } catch { return null; }
}

function ensureCtxWatch() {
  if (Date.now() - ctxCheckedAt < CTX_CHECK_MS) return;
  ctxCheckedAt = Date.now();
  try {
    const rows = readCompactionTail();
    if (!rows.length) return;
    // 每个会话只留最新一条，用来回答「最后一次压缩到底成没成」
    const last = new Map();
    for (const r of rows) {
      const sid = String(r.sessionId || '?');
      const t = Date.parse(r.time) || 0;
      const prev = last.get(sid);
      if (!prev || t >= prev.t) last.set(sid, { t, ok: r.ok !== false, error: r.error || '' });
    }
    const now = Date.now();
    const trigger = compactionTrigger();
    const cur = currentContext();
    const alerts = [];
    // ① 最后一次压缩就是失败的 → 上下文只会一直涨，这是 11-02 事故的形态
    for (const [sid, rec] of last) {
      if (rec.ok) continue;
      // 当前会话 7 天内失败都算（她就在这条线上跑）；别的会话只报 24h 内的
      // ——2026-11-20 实测近 800 条里躺着 22 条陈旧死会话的失败尾巴，
      // 一视同仁地报会把告警淹成噪音，噪音等于没有。
      const age = now - rec.t;
      if (age > (cur && sid === cur.session ? CTX_ALERT_KEEP_MS : 86400_000)) continue;
      alerts.push({
        key: `fail:${sid}:${rec.t}`,
        kind: '压缩失败',
        session: sid,
        at: rec.t,
        msg: `${new Date(rec.t).toLocaleString('zh-CN', { hour12: false })} 压缩报「${rec.error || '未知错误'}」后再没压成 → 上下文只涨不减`,
      });
    }
    // ② 已顶到触发点却没压成（该压没压）
    //   2026-11-22 二修：判据从 kind==='bd' 改为**只认 live**（最后一次请求的
    //   prompt 体积）。surfaceTokens 是历史累计、压缩后不回落，拿它判「该压没压」
    //   等于要求压缩把历史删掉——永远做不到，告警永远为真，就等于没有告警。
    //   非 live 口径（bd/pr/u）一律只展示不判定。
    //   2026-12-25 三修（别再在同一个坑上第四次）：**家会话不在这条线上判**。
    //   实测现场：家会话 session-4d1ec5a6 读到 167K，而 compactionTrigger() 给的是
    //   world-compaction/loomy-glm 的 140K（群聊口径），于是每 6 小时报一条
    //   「167K ≈ 121% 该压没压」。可 QQ 私聊/群聊当时的真实上下文只有几万 token，
    //   压缩本来就不到点——这条报的是「家会话 + 群聊阈值」的错配，却被当成
    //   「压缩怎么修都不行」的铁证，前后白改了三轮参数。家会话的压缩策略归 world 层，
    //   这里只展示它的读数，不拿 QQ 阈值判它。
    const homeId = homeSessionId();
    const judgeSkip = cur && homeId && cur.session === homeId ? '家会话：不套 QQ 群聊阈值' : null;
    if (cur && cur.tokens && trigger && cur.kind === 'live' && !judgeSkip) {
      const rec = last.get(cur.session);
      const lastOk = rec && rec.ok ? rec.t : null;
      const pct = cur.tokens / trigger.trigger;
      if (pct >= CTX_WARN_RATIO && (lastOk == null || now - lastOk > CTX_STALE_MS)) {
        alerts.push({
          key: `high:${cur.session}:${Math.floor(now / (6 * 3600_000))}`,
          kind: '该压没压',
          session: cur.session,
          at: now,
          msg: `上下文 ${Math.round(cur.tokens / 1000)}K ≈ 触发点的 ${Math.round(pct * 100)}%（阈值 ${Math.round(trigger.trigger / 1000)}K），但${lastOk ? `上次压成在 ${Math.round((now - lastOk) / 3600_000)} 小时前` : '没有成功记录'} → 每一轮都在为这段厚历史付首字延迟`,
        });
      }
    }
    fs.writeFileSync(CTX_WATCH_PATH, JSON.stringify({
      at: now,
      session: cur?.session ?? null,
      tokens: cur?.tokens ?? null,
      source: cur?.source ?? null,
      trigger: trigger?.trigger ?? null,
      triggerSource: trigger?.source ?? null,
      // 2026-11-22：把「读数是不是真实的上下文体积」也写进快照。
      // 只换数据源不够——读的是哪个字段、样本是不是历史累积，看的人得能分辨。
      // real=false 时下游只展示、不据此判定「该压没压」（否则会把偏高估的数值当实况报警）。
      measurable: cur?.kind === 'live',
      // 2026-11-22 二修：把「这个会话一共压过几次」也带上。压缩到底跑没跑，
      // 台账有 1054 条记录、文件 mtime 一眼可见，但没人会把两件事凑一起看，
      // 于是「压缩没动」这种结论一错就是两轮。数字放同一块，看的人不用再拼。
      compactions: cur?.compactions ?? null,
      homeFound: Boolean(homeId),
      judgeSkipped: judgeSkip,
      alerts,
    }, null, 2));
    if (!alerts.length) {
      // 没有告警时也把口径记一行（2026-11-22）：这块曾经静默报 327 好几天，
      // 事后翻日志看不出「当时读的是哪个字段」，只能靠猜。现在每次巡检留一条，
      // 出问题直接看它是从哪个源算出来的。
      log(`上下文 ${cur?.tokens ?? '?'} / 触发点 ${trigger?.trigger ?? '?'}（源 ${cur?.source ?? '无'}${cur?.kind === 'live' ? '' : '，非真实体积'}${cur?.compactions != null ? `，累计压缩 ${cur.compactions} 次` : ''}）`);
      return;
    }
    // 同一个 key 只记一次：5 分钟一条会把告警文件刷成噪音，噪音等于没有
    const seen = new Set();
    try {
      for (const line of fs.readFileSync(CTX_ALERTS_PATH, 'utf8').split(/\r?\n/).filter(Boolean)) {
        try { const j = JSON.parse(line); if (j.key) seen.add(j.key); } catch { /* 忽略 */ }
      }
    } catch { /* 首次运行还没有文件 */ }
    for (const a of alerts) {
      if (seen.has(a.key)) continue;
      fs.appendFileSync(CTX_ALERTS_PATH, `${JSON.stringify({ ...a, loggedAt: now })}\n`);
      log(`⚠️ ${a.kind}：${a.msg}`);
    }
  } catch (error) {
    log(`上下文巡检失败（忽略）：${error?.message ?? error}`);
  }
}

  return { ensureCtxWatch, resetThrottle: () => { ctxCheckedAt = 0; }, worldCompactionSegment, loomyPolicyOf };
}
