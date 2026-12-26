/**
 * 积分日报表格解析（2026-12-02）
 *
 * 为什么解析 daily-brief 的 lines 而不是另读账本：上方「每日开会」日报读的就是这几行，
 * 表格也读同样几行 —— 同源，避免「上面报 710.6、下面报 711」两个数对不上（11-24 情绪面板踩过）。
 * 这里只做解析（纯函数，不碰 fs / 网络），落盘与快照由调用方负责。
 */

const pad = (n) => String(n).padStart(2, '0');
export function prevDay(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const num = (s) => {
  const n = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
const keyOf = (r) => `${r.platform}:${r.account}`;

/** 解析 lines → 账号级表格行。任何格式变化都只丢对应行，不 throw。 */
export function parseCreditTable(lines, opts = {}) {
  const text = Array.isArray(lines) ? lines.filter(Boolean).map(String) : [];
  const pick = (prefix) => text.find((x) => x.startsWith(prefix)) || '';
  const rows = [];

  // 签到行：果办 未领到｜MiniMax 152（余 710.6） · …｜Qoder 1/1 号已签（余 181）｜灵犀 未跑
  const sign = pick('签到｜');
  if (sign) {
    for (const seg of sign.slice(3).split('｜')) {
      const s = seg.trim();
      const sp = s.match(/^(\S+)\s+(.*)$/);
      if (!sp) continue;
      const platform = sp[1];
      const rest = sp[2];
      // 账号名可能是数字（152）也可能是非数字（new / user_3 / 手机号掩码），
      // 放宽为「非空白 token」，但仍要求紧跟「（余 X）」才认，避免吞掉普通说明词。
      const multi = [...rest.matchAll(/([\w.-]+)（余\s*([\d.]+)）/g)];
      if (multi.length) {
        for (const m of multi) {
          rows.push({ platform, account: m[1], balance: num(m[2]), signin: '已签', expiring: '', note: '' });
        }
        continue;
      }
      const signed = rest.match(/^(\d+\/\d+)\s*号已签/);
      const bal = rest.match(/（余\s*([\d.]+)）/);
      // 灵犀格式：4/4 号已签（910 / 275 / 900 / 734，合计 2819）——余额在「合计 X」而非「余 X」。
      const totalBal = rest.match(/合计\s*([\d.]+)/);
      if (signed || /已签/.test(rest)) {
        const balance = bal ? num(bal[1]) : (totalBal ? num(totalBal[1]) : null);
        rows.push({ platform, account: '合计', balance, signin: signed ? signed[1] + ' 已签' : '已签', expiring: '', note: '' });
        continue;
      }
      if (/未跑|未领到|失败|不可领/.test(rest)) {
        rows.push({ platform, account: '—', balance: null, signin: rest.trim(), expiring: '', note: '' });
      }
    }
  }

  // 积分余量行：浣熊 6281 7391 · 6591 7500 分（读数 11 小时前）｜天翼 152 1200 · 192 1200 分
  const balLine = pick('积分余量｜');
  if (balLine) {
    for (const seg of balLine.slice(5).split('｜')) {
      const s = seg.trim();
      const sp = s.match(/^(\S+)\s+(.*)$/);
      if (!sp) continue;
      const platform = sp[1];
      const rest = sp[2];
      const noteM = rest.match(/（读数\s*([^）]+)）/);
      const note = noteM ? '读数 ' + noteM[1] : (/到期日未公开/.test(rest) ? '到期日未公开' : '');
      // 天翼等平台的新号形如 user_3 / user_37625950，账号名不再局限于纯数字。
      // 放宽为「非空白 token + 空格 + 数字」，并要求 token 不是已知说明词。
      const STOP = new Set(['到期日未公开', '读数', '分', '合计', '到期', '今日', '昨日', '另']);
      const pairs = [...rest.matchAll(/([\w.-]+)\s+(\d+(?:\.\d+)?)/g)]
        .filter((m) => !STOP.has(m[1]));
      if (pairs.length) {
        for (const m of pairs) {
          rows.push({ platform, account: m[1], balance: num(m[2]), signin: '—', expiring: '', note });
        }
        continue;
      }
      // 2026-12-06 修：「百度 9413 分」这类「平台 + 总额 + 分」没有「（N 号）」后缀，
      // 原正则只把右括号 `）` 做成可选、左括号 `（` 仍是必需，整段匹配失败 → 该平台直接从
      // 「账号积分余额」表里消失（用户报「怎么没有 dumate」）。改成整个后缀可选。
      const same = rest.match(/^(\d+(?:\.\d+)?)\s*分(?:（(\d+)\s*号）)?/);
      // 「另 3400 分」是明细里省略未显示的批次合计，不是新平台；直接跳过，否则表里多一行「另」。
      if (same && !STOP.has(platform)) rows.push({ platform, account: '合计', balance: num(same[1]), signin: '—', expiring: '', note });
    }
  }

  // 临期行：7 天内：百度 3000 分 12-06
  const exp = pick('临期｜');
  if (exp) {
    // 去掉「7 天内：」前缀，取冒号后的主体，否则「天内：百度」会被当平台名
    const body = exp.slice(exp.indexOf('：') >= 0 ? exp.indexOf('：') + 1 : 3);
    // 平台名不许吞掉分隔符「｜」：多笔同平台临期写成「百度 253 分 12-07｜百度 2949 分 12-09」，
    // 用 \S+ 会把第二个的「｜百度」当成平台名，表里多出「｜百度」这行。
    for (const m of body.matchAll(/([^｜\s]+)\s+(\d+(?:\.\d+)?)\s*分\s+(\d{2}-\d{2})/g)) {
      const platform = m[1];
      const balance = num(m[2]);
      const hit = rows.find((r) => r.platform === platform);
      if (hit) {
        // 临期行已按到期时间升序排好，只认第一条（最近到期），别让后面的批次覆盖成更晚的日期。
        if (!hit.expiring) hit.expiring = m[3];
        if (hit.balance == null) hit.balance = balance;
      } else {
        rows.push({ platform, account: '—', balance, signin: '—', expiring: m[3], note: '' });
      }
    }
  }

  // 果办：签到行只有「未领到/已签」，总余额在 credit-guard 里，后端读好传进来。
  const gb = num(opts.guanguanBalance);
  if (gb != null && gb > 0) {
    const hit = rows.find((r) => r.platform === '果办');
    if (hit) hit.balance = gb;
    else rows.unshift({ platform: '果办', account: '合计', balance: gb, signin: '—', expiring: '', note: '签到分当日有效' });
  }

  // 每日刷新供应商（2026-12-02）：loomy / 魔塔。余额不在日报文本行里，
  // 由后端读 model-pools.json 与 modelscope-checkin.json 注入（同果办口径），
  // 这样 credit-snapshots 每天都能记到它们，次日 delta 就能看出积分有没有利用起来。
  for (const d of (Array.isArray(opts.dailyRefresh) ? opts.dailyRefresh : [])) {
    if (!d || !d.platform) continue;
    rows.push({
      platform: d.platform, account: d.account || '合计',
      balance: num(d.balance), signin: d.signin || '每日刷新',
      expiring: '', note: d.note || '',
    });
  }

  return rows;
}

/**
 * 从表格行生成某天的余额快照（只含有数字的账号）。
 * 2026-12-02 升级：同时记签到状态，供次日「今日/昨日签到」对照，分辨余额变化里可能的赠送成分。
 * 兼容老快照：老格式是纯数字 balance，applyYesterday 会按纯数字读。
 */
export function snapshotOf(rows, date) {
  const accounts = {};
  for (const r of rows) {
    if (r.balance != null) accounts[keyOf(r)] = { balance: r.balance, signin: String(r.signin || '') };
  }
  return { date, at: new Date().toISOString(), accounts };
}

/**
 * 把昨日快照的余额差贴到每行 delta，并贴上 prevSignin 供前端对照。
 * 正=比昨天多（可能含签到赠送），负=比昨天少（消耗）——单一余额差不能精确归因。
 */
export function applyYesterday(rows, snapshots, today) {
  const y = prevDay(today);
  const prev = snapshots && snapshots[y] && snapshots[y].accounts ? snapshots[y].accounts : {};
  for (const r of rows) {
    const raw = prev[keyOf(r)];
    // 老快照是纯数字，新快照是 {balance, signin}；两种都认。
    const v = (typeof raw === 'number' || typeof raw === 'string') ? num(raw) : (raw && raw.balance);
    r.prevSignin = (raw && typeof raw === 'object') ? String(raw.signin || '') : '';
    r.delta = (v != null && r.balance != null) ? Math.round((r.balance - v) * 10) / 10 : null;
  }
  return rows;
}
