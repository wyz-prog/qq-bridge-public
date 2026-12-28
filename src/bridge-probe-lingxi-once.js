// 整函数搬出：probeLingxiOnce（18 行，原 src/bridge.js L11564~L11581）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createProbeLingxiOnce(deps) {
  const lingxiCookieCandidates = deps.lingxiCookieCandidates;
  const probeLingxiWithCookie = deps.probeLingxiWithCookie;

  async function probeLingxiOnce(model) {
    const candidates = lingxiCookieCandidates();
    if (!candidates.length) return { kind: 'skip', detail: '灵犀 vault 里没有登录态（插件未登录）' };
    const tried = [];
    for (const c of candidates) {
      const r = await probeLingxiWithCookie(c.cookie, model);
      // ok / 额度满 / 限流 都说明这个号本身能通，直接用它的结论。
      if (r.kind === 'ok' || r.kind === 'quota' || r.kind === 'throttle') {
        if (tried.length) r.detail = `${r.detail}（用 ${c.id}，跳过 ${tried.join(' / ')}）`;
        return r;
      }
      // 401/403 是单号权限/登录问题：换下一个号，别把整厂判死。
      if (r.kind === 'hard') { tried.push(`${c.id} ${r.detail}`); continue; }
      // 网络/上游非鉴权错：换号也没用，原样回报。
      return r;
    }
    return { kind: 'hard', detail: `灵犀各号对话均被拒：${tried.join(' / ')}` };
  }

  return probeLingxiOnce;
}
