/**
 * 从 doctor.mjs 切出的步骤块（L318-L618，1 块）。
 * 由 scripts/factory-steps.mjs 生成：块原文逐字搬运（仅整体缩进 2 格），依赖全部经由 env 传入，
 * 本模块不 import 任何东西，保证只有一份来源。
 */
export async function registerWorkspaceChecks(env) {
  const { CFG, HOME, ROOT, fs, http, issues, loadCordisYaml, path, result, say, yaml } = env;

  try {
    const patchTxt = fs.readFileSync(path.join(HOME, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8');
    const parsedPatch = loadCordisYaml(patchTxt);
    const mProv = /^    summarizationProvider:\s*(\S+)/m.exec(patchTxt);
    const mModel = /^    summarizationModel:\s*(\S+)/m.exec(patchTxt);
    const sumTier = mProv && mModel ? `${mProv[1]}/${mModel[1]}` : '(未配置)';
    const cfg = CFG || JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    // 2026-11-11 20:20：摘要改走桥接的杂活链网关（housekeeping/auto），它不是真实厂商。
    // 体检必须落回**真实档位**去探（链头 + 兜底），否则只会显示「窗口未登记 / 探针 skip」——等于没体检。
    const hkChain = (cfg.dsh?.housekeepingChain || []).map((t) => `${t.provider}/${t.model}`);
    const viaGateway = sumTier === 'housekeeping/auto';
    const effTier = viaGateway ? (hkChain[0] || '') : sumTier;
    const effProv = effTier.includes('/') ? effTier.split('/')[0] : '';
    const sumLabel = viaGateway
      ? `${sumTier} → ${hkChain.join(' → ') || '(链空 ⚠️)'}`
      : sumTier;
    if (viaGateway && hkChain.length < 2) issues.push('杂活链不足两档：魔搭挂了就没有 hf 兜底');
    const pol = cfg.dsh?.modelChainPolicy || {};
    const paidTiers = new Set(pol.paidTiers || []);
    const paidProviders = new Set(pol.paidProviders || []);
    // 限时免费档（loomy 两档限时免费至 limitedFreeExpiresAt）：到期前视为免费，
    // 优先于 paidTiers 的判定，避免 spark 探针偶发抖动/空正文回落时把免费档误报成付费档。
    const limitedFreeTiers = new Set(pol.limitedFreeTiers || []);
    const limitedFreeExpiresAt = pol.limitedFreeExpiresAt ? Date.parse(String(pol.limitedFreeExpiresAt)) : NaN;
    const isLimitedFree = (t) => limitedFreeTiers.has(t) && Number.isFinite(limitedFreeExpiresAt) && Date.now() < limitedFreeExpiresAt;
    // 2026-11-13：Loomy 组合登记在 paidTiers 只为防智能调控当免费档乱切；是否真扣费
    // 稍后以实时探针返回的 usage.points_consumed 为准（spark 限时免费实测 0）。
    let sumPaid = paidTiers.has(effTier) || paidProviders.has(effProv);
    // 窗口按「网关实际首选档」报；没有登记就用链内最小的那个（压缩最怕窗口虚高）。
    const winOf = (t) => Number(cfg.dsh?.modelWindows?.[t] || 0);
    const sumWin = viaGateway
      ? (hkChain.map(winOf).filter(Boolean).sort((a, b) => a - b)[0] || 0)
      : winOf(effTier);
    // 付费告警推迟到实时探针之后判定，见下方 points_consumed 实测口径。

    // 实时 1-token 探针：2026-11-04 的教训就是「体检全档通过，但摘要通道实际撞
    // 429003 TPM → 压缩 100% 失败」。配置正确 ≠ 通道可用，必须真调一次。
    // 2026-11-11：摘要走网关后，只探链头会误报——链头挂了网关会自动落到下一档，
    // 那是设计内的正常降级。所以按**网关的真实顺序**逐档探，报第一个能应答的档。
    // 只回状态码，绝不打印凭证或响应里的敏感内容。
    const KEYMAP = {
      hfapi: 'HFAPI_API_KEY', bailian: 'BAILIAN_API_KEY', zhipu: 'ZHIPU_API_KEY',
      modelscope: 'MODELSCOPE_ACCESS_TOKEN', longcat: 'LONGCAT_API_KEY',
      tokenhub: 'TOKENHUB_API_KEY', siliconflow: 'SILICONFLOW_API_KEY',
      // 2026-12-08：这三家凭据早就在 .credentials.yaml 里，KEYMAP 漏登记导致体检把它们
      // 误报成「缺凭证」，摘要链因此被整条判死。补上映射后按真实端点探测。
      teleai: 'TELEAI_API_KEY', deepai: 'DEEPAI2API_MASTER_KEY', teleagent: 'TELEAGENT_ACCESS_TOKEN',
    };
    // 2026-11-16：插件式 provider（qoder / officeace / our-free-model）没有可直连的
    // baseURL 与厂商密钥，唯一可行的是桥接进程内的会话代理（bridge.js 的 pluginSessionChat）。
    // 体检是独立进程，永远拿不到那条会话通道；旧版把它记成「缺baseURL/凭证」，
    // 于是链头明明是健康的 qoder，整条链却被判成「不可用」——这就是启动日志里那条误报。
    // 现在的探针分两级：
    //   ① 桥接在跑 → 直接打它自己的杂活网关 /v1/chat/completions。网关内部就是
    //      runHousekeeping：同一套凭证解析、插件会话代理、逐档降级，结论与真实压缩同源；
    //   ② 桥接没起（启动补检正是这个时序）→ 逐档直探；插件档标「无法直探」、
    //      429/探针超时标「限流/额度不足」，这两类都不再算整链故障。
    const SESSION_PROXY_PROVIDERS = new Set(['qoder', 'officeace', 'our-free-model']);
    const providerOf = (tier) => String(tier).split('/')[0];
    const readCred = (keyEnv) => {
      const fromEnv = String(process.env[keyEnv] || '').trim();
      if (fromEnv) return fromEnv;
      try {
        const txt = fs.readFileSync(path.join(HOME, '.dsh', '.credentials.yaml'), 'utf8');
        const m = txt.match(new RegExp(`^\\s*${keyEnv}:\\s*(.+)$`, 'm'));
        return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
      } catch { return ''; }
    };
    // 与 bridge.js 的 readCredential 同源：先环境变量、再 DSH 凭据库。
    const gwKey = readCred('HOUSEKEEPING_API_KEY');
    const gwPort = Number(cfg?.consolePort) || 3100;
    const probeGateway = async () => {
      if (!gwKey) return { why: 'no-key' };
      const body = JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '1' }], max_tokens: 1, stream: false });
      return await new Promise((resolve) => {
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; resolve(v); } };
        const req = http.request({
          host: '127.0.0.1', port: gwPort, path: '/v1/chat/completions', method: 'POST',
          headers: {
            authorization: 'Bearer ' + gwKey,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
          timeout: 25_000, // qoder 会话代理实测 ~10s；再慢就按「未验证」处理，不拖垮启动补检
        }, (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { data += c; });
          res.on('end', () => {
            let parsed = null;
            try { parsed = JSON.parse(data); } catch { /* 非 JSON 就只看状态码 */ }
            done({ status: res.statusCode, model: String(parsed?.model || ''), data });
          });
        });
        req.on('timeout', () => { req.destroy(new Error('timeout')); });
        req.on('error', (e) => done({ why: String(e?.code || e?.message || e) }));
        req.write(body);
        req.end();
      });
    };

    const flat = Array.isArray(parsedPatch) ? parsedPatch : [];
    const llm = flat.find((x) => x && x.id === 'llm-pi-ai');
    let creds = null;
    const tierBase = (tier) => {
      const p = String(tier).split('/')[0];
      const m = String(tier).slice(String(tier).indexOf('/') + 1);
      if (!p || !m) return null;
      // 2026-11-13：router 组合没有静态 provider 声明，直接探 DSH 自己的 v1。
      // 不补这一支会误报「链头不可用、网关已降级」，其实 spark 活得好好的。
      if (p === 'router') {
        const base = String(cfg?.dsh?.baseUrl || '').replace(/\/+$/, '');
        return base ? { base: base + '/v1', model: m, router: true } : null;
      }
      const base = llm?.config?.providers?.[p]?.baseURL || llm?.config?.providers?.[p]?.baseUrl;
      creds = creds || yaml.load(fs.readFileSync(path.join(HOME, '.dsh', '.credentials.yaml'), 'utf8'));
      const key = String(creds?.refs?.[KEYMAP[p]] || '').trim();
      return base && key ? { base: String(base).replace(/\/$/, ''), model: m } : null;
    };

    const candidates = viaGateway ? hkChain : [effTier];
    const probeFails = [];
    let probeTier = '';
    let probeFree = false;
    let probePoints = null; // 实测积分（null=上游未回计费字段）
    // 2026-12-12（ADR-0032 第一步）：不只看积分，把所有"计费真值"字段都记下来。
    // 聚合网关（OpenRouter 这类）会在 usage.cost 里直接回这次调用花了多少钱，有它就
    // 不用再按 token 单价估；cached_tokens 则是判断"这个档到底返不返 prompt cache"的硬证据。
    // 三者都为 null 才能说"上游确实一点计费信息都没给"。
    let probeBill = null;
    const numOrNull = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const readBilling = (u) => ({
      cost: numOrNull(u?.cost ?? u?.total_cost ?? u?.cost_cny),
      points: numOrNull(u?.points_consumed),
      cached: numOrNull(u?.prompt_tokens_details?.cached_tokens),
    });
    let probeVia = 'direct';
    let hardFail = false;   // 401/403/404/4xx 这类「确定坏了」
    let transient = false;  // 429 / 探针超时这类「过一会儿可能自己好」
    let deferred = false;   // 会话代理档：体检进程根本探不到，不等于坏了
    // 只有摘要真的走网关时才探网关；直连档仍按原路逐档探。
    const gw = viaGateway ? await probeGateway() : { why: 'direct-tier' };
    if (gw.status === 200) {
      probeVia = 'gateway';
      // 网关返回的 model 就是链上实际应答的那一档（它自己按 housekeepingChain 降级）。
      probeTier = candidates.find((c) => String(c).slice(String(c).indexOf('/') + 1) === gw.model) || candidates[0] || '';
      try {
        const j = JSON.parse(gw.data);
        probeBill = readBilling(j?.usage);
        if (probeBill.points != null) { probePoints = probeBill.points; if (probeBill.points === 0) probeFree = true; }
      } catch { /* 没给计费字段就维持静态判定 */ }
    } else {
      // 只有「网关答了但拒答」才算硬故障；连不上（ECONNREFUSED）= 桥还没开始监听，
      // 这正是启动补检的正常时序，不能当成摘要通道坏了。
      if (gw.status === 401) { hardFail = true; probeFails.push('gateway:HTTP401（HOUSEKEEPING_API_KEY 与网关不一致）'); }
      else if (gw.status) { hardFail = true; probeFails.push(`gateway:HTTP${gw.status}`); }
      for (const c of candidates) {
        const t = tierBase(c);
        if (!t) {
          if (SESSION_PROXY_PROVIDERS.has(providerOf(c))) {
            deferred = true;
            probeFails.push(`${c}:会话代理档（体检进程无法直探）`);
          } else {
            hardFail = true;
            probeFails.push(`${c}:缺baseURL/凭证`);
          }
          continue;
        }
        try {
          const r = await fetch(t.base + '/chat/completions', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + (t.router ? String(cfg?.dsh?.authToken || '') : creds.refs[KEYMAP[providerOf(c)]]), 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: t.model, messages: [{ role: 'user', content: '1' }], max_tokens: 1, stream: false }),
            signal: AbortSignal.timeout(9000),
          });
          const txt = await r.text();
          if (r.ok) {
            probeTier = c;
            // 以实测计费为准：免费期结束、上游开始扣积分时体检会自动翻回「付费」。
            try {
              const j = JSON.parse(txt);
              probeBill = readBilling(j?.usage);
              if (probeBill.points != null) { probePoints = probeBill.points; if (probeBill.points === 0) probeFree = true; }
            } catch { /* 上游没给计费字段就维持静态判定 */ }
            break;
          }
          // 429 是「这一档现在给不了」，不是「整条链没了」：上游可能回的是速率限制，
          // 也可能回 insufficient balance（实测魔搭就是后者）。链头能应答就不算整链故障；
          // 这只是兜底档的可用性问题，压缩下一次重试/换档就可能成功。
          if (r.status === 429) { transient = true; probeFails.push(`${c}:HTTP429（限流/额度不足）`); }
          else { hardFail = true; probeFails.push(`${c}:HTTP${r.status}`); }
        } catch (e) {
          // 9 秒探针超时同样只说明「这次没等到」，不代表通道永久坏了。
          const msg = String(e?.message ?? e).slice(0, 24).replace(/\s+/g, '_');
          if (/abort|timeout/i.test(msg)) { transient = true; probeFails.push(`${c}:${msg}（临时超时）`); }
          else { hardFail = true; probeFails.push(`${c}:${msg}`); }
        }
      }
    }
    // 链头明确 0 积分 → 免费；限时免费档（limitedFreeTiers 且未到期）同样视为免费，
    // 避免 spark 探针偶发抖动/空正文回落时把免费档误报成付费档；
    // 实测 points_consumed>0 → 按「应答档」分三态（2026-11-23 老大拍板口径 A）：
    //   应答档在限免名单 → 扣的是限免额度，单列「限免额度消耗」，不算走付费档；
    //   应答档不在限免名单 → 真扣钱，翻回付费；
    //   链头明确 0 积分 → 免费。
    // 为什么不按 effTier 判：网关首选 officeace 偶发接不住时会降级到第二档 loomy-glm，
    // 真正产生扣费的是**应答的那一档**，拿首选档判会把限免档的额度消耗算成真付费。
    let sumPaidFinal = sumPaid;
    if (isLimitedFree(effTier)) sumPaidFinal = false;
    let sumQuotaBurn = false;
    const burnTier = probeTier || effTier;
    if (Number.isFinite(probePoints) && probePoints > 0) {
      if (isLimitedFree(burnTier)) {
        sumQuotaBurn = true;
        sumPaidFinal = false;
      } else {
        sumPaidFinal = true;
      }
    } else if (probeFree && probeTier === candidates[0]) {
      sumPaidFinal = false;
    }
    sumPaid = sumPaidFinal;
    // 文案带上探针实测计费值：付费判定可能来自静态档位，也可能来自上游那一下回了非零
    // points_consumed（2026-11-23：officeace 免费档偶发回非零 → 报告时有时无的「狼来了」）。
    // 判定规则不动，只把实据写进文字，看报告时能一眼分出「真扣费」还是「字段闪了一下」。
    const ptsLabel = Number.isFinite(probePoints)
      ? `points_consumed=${probePoints}`
      : '未回计费字段';
    // ADR-0032 第一步的现场证据：这次探针到底回了哪些计费字段。
    // 有 cost 就说明"不用猜，可以实测"；一个都没有，才轮到按三类口径判。
    // 只说字段名和值，不打印任何凭据。
    if (probeBill && [probeBill.cost, probeBill.points, probeBill.cached].some((v) => v != null)) {
      const parts = [];
      if (probeBill.cost != null) parts.push(`cost=${probeBill.cost}`);
      if (probeBill.points != null) parts.push(`points=${probeBill.points}`);
      if (probeBill.cached != null) parts.push(`cached_tokens=${probeBill.cached}`);
      say(`      探针回的计费字段：${parts.join(' · ')}${probeBill.cost != null ? '（有 cost，这一档可以按实测记账，不用估）' : ''}`);
    }
    if (sumPaid) issues.push(`压缩摘要走付费档 ${sumTier}（群聊禁付费管不到摘要；实测 ${probeTier || effTier} ${ptsLabel}）`);
    else if (sumQuotaBurn) {
      // 限免档扣额度只作说明，不进 issues：不是故障，也不该把人赶去改一份没坏的链。
      const burnExp = Number.isFinite(limitedFreeExpiresAt) ? new Date(limitedFreeExpiresAt).toISOString().slice(0, 10) : '到期日未配置';
      say(`      ⓘ 摘要由限免档 ${burnTier} 应答并消耗限免额度（${ptsLabel}）· 限免至 ${burnExp} 自动撤档 · 非真扣费`);
    }
    const probe = probeTier
      ? (probeTier === candidates[0] ? 'ok' : `ok@${probeTier}`)
      : hardFail
        ? 'all_failed'
        : deferred
          ? 'unverified'
          : transient
            ? 'rate_limited'
            : (probeFails.every((x) => x.includes('缺baseURL')) ? 'skip(缺 baseURL/凭证)' : 'all_failed');
    if (probe === 'all_failed') {
      issues.push(`摘要通道整链不可用（${probeFails.join(', ')}）→ 压缩会全失败`);
    } else if (probe.startsWith('ok@')) {
      say(`      ⓘ 链头 ${candidates[0]} 未应答（${probeFails[0] || '?'}），已由 ${probeTier} 应答${probeVia === 'gateway' ? '（经杂活网关）' : ''}`);
    } else if (probe === 'rate_limited') {
      // 429 / 探针超时只说明「这一秒太挤」，压缩重试就可能成功，不按整链故障报警。
      say(`      ⓘ 摘要通道逐档都临时限流（${probeFails.join(', ')}），限流窗口内压缩可能失败；不算整链故障`);
    } else if (probe === 'unverified') {
      say(`      ⓘ 链头为会话代理档，体检进程无法直探（${probeFails.join(', ')}）；桥起后由杂活网关自探`);
    }
    result.summarization = {
      tier: sumTier, chain: viaGateway ? hkChain : undefined, probedTier: effTier,
      answeredBy: probeTier || null, paid: sumPaid, window: sumWin, probe, probeVia, probeFails,
      measuredPoints: Number.isFinite(probePoints) ? probePoints : null,
      limitedFreeBurn: sumQuotaBurn, burnTier: sumQuotaBurn ? burnTier : null,
    };
    const probeLabel = probe === 'ok'
      ? '✓ ok'
      : probe.startsWith('ok@')
        ? '✓ 降级 ' + probeTier
        : probe === 'rate_limited'
          ? 'ⓘ 临时限流'
          : probe === 'unverified'
            ? 'ⓘ 无法直探（会话代理档）'
            : '⚠️ ' + probe;
    const sumStateLabel = sumPaid ? '💰 付费 ⚠️' : sumQuotaBurn ? '限免额度消耗 ↻' : '免费 ✓';
    say(`[6] 压缩摘要通道        ${sumLabel} · ${sumWin ? (sumWin / 1000).toFixed(0) + 'K' : '窗口未登记'} · ${sumStateLabel}（实测 ${ptsLabel}） · 实时探针 ${probeLabel}${probeVia === 'gateway' ? '（网关同源）' : ''}`);
    // ── 历史探针记录 vs 实时探针（2026-11-12）────────────────────────────────
    // 病灶：quota-monitor.json 里的探针结论是**历史累积**的，免费档被上游限一次就留一条
    //   `modelscope/ZhipuAI/GLM-5.2:quota`，之后上游恢复了这条记录也不会自动消失。
    //   [4] 只看历史记录就报「压缩摘要会落到兜底档」，而 [6] 同一秒实时探针是 ok ——
    //   同一份报告自相矛盾，管家照抄成「待拍板」，人就被赶去改一份没坏的配置。
    // 裁法：以实时探针为准。ok = 历史记录过期，只留一行 ⓘ 不报警；
    //   ok@xxx = [6] 已经说明降级，不重复报；all_failed = [6] 已报「整链不可用」；
    //   rate_limited / unverified = 无法验证（临时限流 / 会话代理档探不到），也不按历史记录报警；
    //   只有「实时探针跑不起来」（skip/缺凭证）这种确凿的无法验证，才回落到历史记录报警。
    if (result.chain.hkHeadStoredFail) {
      const live = String(result.summarization?.probe || '');
      if (live === 'ok') {
        say(`      ⓘ 杂活链头档 ${result.chain.hkHead} 的历史探针记录是失败，但实时探针 ok → 按实时为准，忽略历史记录`);
      } else if (!live.startsWith('ok@') && !['all_failed', 'rate_limited', 'unverified'].includes(live)) {
        issues.push(`杂活链头档 ${result.chain.hkHead} 探针失败（历史记录，实时探针无法验证：${live || '未跑'}）→ 压缩摘要可能落到兜底档`);
      }
    }
  } catch (e) {
    say('[6] 压缩摘要通道        — 读取失败：' + String(e?.message ?? e).slice(0, 80));
  }
}
