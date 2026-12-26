// 整函数搬出：buildProactiveSeedBlockV2（54 行，原 src/bridge.js L19333~L19386）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildProactiveSeedBlockV2(deps) {
  const emotionProactiveFactorV2 = deps.emotionProactiveFactorV2;
  const fatigueTierV2 = deps.fatigueTierV2;

  function buildProactiveSeedBlockV2(key, st) {
    const now = Date.now();
    const list = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const lastPeer = [...list].reverse().find((m) => m && !m.isSelf && String(m.text || '').trim());
    const peerAt = lastPeer ? Number(lastPeer.time) || 0 : 0;
    const gapMin = peerAt ? Math.round((now - peerAt) / 60000) : 0;
    const gapText = !peerAt ? ''
      : gapMin < 60 ? `${gapMin} 分钟前`
        : gapMin < 1440 ? `${Math.round(gapMin / 60)} 小时前`
          : `${Math.round(gapMin / 1440)} 天前`;
    const peerLine = lastPeer
      ? `对方最后一句（${gapText}）：「${String(lastPeer.text).replace(/\s+/g, ' ').slice(0, 40)}」`
      : '这个会话里对方还没说过话';
    const ownRecent = list.filter((m) => m && m.isSelf && String(m.text || '').trim()).slice(-3)
      .map((m) => `「${String(m.text).replace(/\s+/g, ' ').slice(0, 16)}」`).join('、');
    const h = new Date().getHours();
    const slot = h < 6 ? '凌晨' : h < 11 ? '早上' : h < 14 ? '中午' : h < 18 ? '下午' : h < 23 ? '晚上' : '深夜';
    const mealHint = h >= 11 && h <= 13 ? '，正卡在饭点上' : h >= 17 && h <= 20 ? '，到饭点了' : '';
    const followUp = lastPeer ? `「${String(lastPeer.text).replace(/\s+/g, ' ').slice(0, 12)}…后来怎样了」` : '「最近在忙什么」';
    // 心念（从共同记忆里捡回来的真材料）排在锚点前面：有话可接时优先接这个。
    const liveThoughts = (Array.isArray(st?.pendingThoughts) ? st.pendingThoughts : [])
      .filter((t) => t && String(t.text || '').trim() && (!t.expiresAt || now < Number(t.expiresAt))).slice(-3);
    const thoughtBlock = liveThoughts.length
      ? `【你心里挂着的（都是从你们的记忆里捡的，都是真事）】\n${liveThoughts.map((t) => `· ${String(t.text).replace(/\s+/g, ' ').slice(0, 80)}`).join('\n')}\n挑一条顺着往下问就行，别照读原句、别写成"我记了个念头"。\n`
      : '';
    const emo = emotionProactiveFactorV2(key, st);
    // 2026-12-04：话术按疲惫分级走，且只对群聊生效——私聊（老大主号）
    // 永不注入「想睡」，别让她对着老大一直喊困。
    const fatigueTier = fatigueTierV2(key, st);
    // 2026-12-10：这里原来直接报三个 /100 分数（困倦 63/100、开心 84/100…），
    // 等于把「情绪仪表盘」端到她面前，她知道分数就会照着分数演。
    // 改成她自己能感知的粗档位：她不需要知道 63 还是 71，只需要知道"有点困"。
    const pick = (v, arr) => arr[v >= 75 ? 3 : v >= 55 ? 2 : v >= 35 ? 1 : 0];
    const badMood = Math.max(emo.sadness, emo.anger);
    const moodLine = `· 你现在的状态：${pick(fatigueTier.fatigue, ['还算精神', '还行', '有点乏', '很困'])}，心情${pick(emo.joy, ['挺闷', '一般', '还行', '不错'])}${badMood >= 45 ? '，心里还堵着点事' : ''}；跟这个人${pick(emo.intimacy, ['还不熟', '算熟了', '挺熟', '很亲近'])}。${fatigueTier.hint}`;
    const moodAdvice = !emo.lowMood ? ''
      : emo.close
        ? '【心情不好，但这个人是你信得过的】可以主动说说让你不痛快的那件具体事（真发生过的，一两句点到就行），别装没事，也别一口气倒一大段苦水。\n'
        : '【心情不好，但跟这个人还没到能说心里话的程度】要么只说一句轻的，要么这轮别开口。\n';
    return thoughtBlock + moodAdvice + `【找话题的锚点（都是真的，别编）】
· 现在 ${h} 点多（${slot}${mealHint}）
${moodLine}
· ${peerLine}
· 你最近说过：${ownRecent || '（还没说过什么）'}
【三个抓手，挑一个就够，别全上】
① 顺着对方上一句问后续：${followUp}
② 说自己的事：你正在学的/画到一半的/最近在追的、或「你心里挂着的」里你自己那条进展（这是你的生活，不是汇报；别编没做过的事）
③ 问一个你确实想知道的问题（不是客套）
【说之前自己过一遍】
① 24 小时前的旧梗（锅、白饭这类）对方早忘了，接上去像卡带——真想提，先确认他还记不记得；
② 「你最近说过」那几句，重复了你自己也嫌；
③ 一句话得让对方知道你在说谁、说什么；没头没尾的（"被骂了"）他接不住；
④ 三个抓手都拿不出像样的一句，这轮就不说（收尾带 allowSilent=true）——硬挤比不说更难受。`;
  }

  return buildProactiveSeedBlockV2;
}
