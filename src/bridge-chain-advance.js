// bridge-chain-advance.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（advanceModelChain）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { modelChainCursor, tailRewindAt, modelChainDemotedAt, sessionStickyVision } from './bridge-state.js';
import { markTierBlocked } from './bridge-islands-peel-1.js';
import { log } from './bridge-log.js';
import path from 'node:path';
import fs from 'node:fs';

const REQUIRED_DEPS = ["resolveModelChain","currentContextTokens","pickDowngradeTier","kindCeilingOf","chainPolicy","rotateForWindowShrink","TAIL_REWIND_GAP_MS","STATE_DIR","getModelSelectionEpoch","setModelSelectionEpoch","saveModelChainState","isGatewayChainTier"];

export function createChainAdvance(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const resolveModelChain = deps.resolveModelChain;
  const currentContextTokens = deps.currentContextTokens;
  const pickDowngradeTier = deps.pickDowngradeTier;
  const kindCeilingOf = deps.kindCeilingOf;
  const chainPolicy = deps.chainPolicy;
  const rotateForWindowShrink = deps.rotateForWindowShrink;
  const TAIL_REWIND_GAP_MS = deps.TAIL_REWIND_GAP_MS;
  const STATE_DIR = deps.STATE_DIR;
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;
  const saveModelChainState = deps.saveModelChainState;
  // 网关别名（gwchat/*）内部自己换档、自己重试：零发送/5xx 是「链上各档都试完了」，
  // 不是这一个入口品性坏。缺省给一个恒 false 的兜底，避免未注入时抛错。
  const isGatewayChainTier = typeof deps.isGatewayChainTier === 'function' ? deps.isGatewayChainTier : () => false;

function advanceModelChain(key, why) {
    const chain = resolveModelChain(key);
    // 起点必须是「光标原值」，不能用 modelChainIndexOf——后者会自动跳过刚被冷却的那一档，
    // 于是从 4.7 出发会先跳到 4.5 再 +1，把同厂备胎白白跳过（实测 00:16 就这样）。
    // switchAway 已经先把光标对齐到真实失败档了，所以这里直接从它 +1 即可。
    const raw = Number(modelChainCursor.get(key) ?? 0);
    const current = Math.min(Math.max(0, Number.isFinite(raw) ? raw : 0), chain.length - 1);
    // 已在链尾也**不要**直接放弃：链头可能还有可用档。
    // 下面 pickDowngradeTier 的后续扫描会自然返回 null，再由 scanAll 回绕统一处理（2026-11-04 修）。
    // ── 窗口保护（2026-11-04 重写，老大两次追问「大上下文切小上下文」）──────────
    // 先说清楚 DSH 的机制：压缩阈值是按**目标档自己的窗口**算的
    // （compaction.modelPolicies 按 provider/model 精确匹配），摘要请求由
    // summarizationProvider 单独走 bailian/deepseek-v4.1-flash，所以压缩本身不会 1261。
    // 但「能压」不等于「该压」：
    //   · 36 万上下文压进 13 万窗口，压缩比 2.8×，摘要质量崩（丢的比留的多）；
    //   · 每次压缩都要一次完整摘要调用，连降两档就是两次，体感是「半天不回话」；
    //   · 压完仍贴着阈值跑，多聊几句又超 → 反复压缩 = 老大说的「一下子就满了」。
    // 所以现在两条保护：
    //   ① 选档时按窗口挑（pickDowngradeTier）：能装下就挑最靠前的，装不下就挑窗口最大的；
    //   ② 压缩比 ≥ contextRotateRatio 且上下文足够大时，直接换新会话
    //      （rotateForWindowShrink，带 carryOver 尾巴），比硬压干净得多。
    // 这不是「拦截降级」——降级照常发生，只是落点更聪明。
    const ctxTokens = currentContextTokens(key);
    let picked = pickDowngradeTier(chain, current, ctxTokens);
    let rewind = false;
    // 2026-11-04 老大反馈「魔塔额度用尽了怎么没自动换别的」：
    // 降级只会往链尾找。群聊禁付费把链截成免费段后，光标停在 [4] GLM-5.2，
    // 后面只剩同厂连坐的 Qwen3.5（一起被隔离）+ 已禁用的付费档 → 判定无档可换，
    // 可链头 [0] zhipu/glm-4.5-flash 探针明明是 ok 的，压根不在候选里。
    // 修：后续无路时回绕扫全链（排除当前失败档），优先挑探针 ok 的免费档。
    // ⚠️ 旧版只对「被天花板截断的链」（群聊禁付费）启用回绕；完整链（私聊）
    // 只在滑到链尾时才回绕，链中间直接判「往后无可用档」→ park → 用户看到私聊中断。
    // 2026-12-12 实测 private:<qq-id> 光标停在链中间 [3] raccoon（整厂隔离），
    // 后面 [4][5] 也全在隔离/冷却，但链头有可用档却回头无门 →「本轮运行失败」。
    // 修：完整链只要「往后已无可用档」（!picked，含链尾和链中间）就回绕扫全链，
    // 仍走 strict 护栏（探针 ok + 30min 失败<2 + 并发未满 + 免费段）+ 60s 防乒乓。
    // 正常降级（picked 非空）不受影响，群聊（canRewind 本来 true）也不受影响。
    let canRewind = kindCeilingOf(key) !== Infinity;
    let tailRewind = false;
    if (!canRewind && !picked && Date.now() - Number(tailRewindAt.get(key) || 0) >= TAIL_REWIND_GAP_MS) {
      canRewind = true;
      tailRewind = true;
    }
    if (!picked && canRewind) {
      picked = pickDowngradeTier(chain, current, ctxTokens, { scanAll: true, strict: tailRewind, key });
      if (picked) {
        rewind = true;
        if (tailRewind) tailRewindAt.set(key, Date.now());
      }
    }
    if (!picked) {
      log(`[modelChain] ${key} 从 ${chain[current].provider}/${chain[current].model} ${canRewind ? '全链回绕后仍' : '往后'}无可用档（其余均在隔离/冷却期，或探针判定没额度），等恢复（${why}）`);
      // 链尾告警落盘（2026-11-30 老大要求）：全链回绕仍无档 = 那一刻真的无模型可用。
      // 只在距上次 ≥5 分钟时写，避免熔断期每 2s 刷盘；计数值保留便于看反复次数。
      try {
        const tailFile = path.join(STATE_DIR, 'model-chain-tail.json');
        let prev = {};
        try { prev = JSON.parse(fs.readFileSync(tailFile, 'utf8')); } catch { /* 首次写 */ }
        if (Date.now() - Number(prev.at || 0) >= 5 * 60_000) {
          fs.writeFileSync(tailFile, JSON.stringify({
            at: Date.now(),
            key: String(key || ''),
            tier: `${chain[current].provider}/${chain[current].model}`,
            why: String(why || '').slice(0, 300),
            count: Number(prev.count || 0) + 1,
          }, null, 2));
        }
      } catch (e) { log(`[modelChain] 链尾告警落盘失败：${e?.message ?? e}`); }
      return null;
    }
    const next = picked.index;
    const nextWin = picked.win;
    if (ctxTokens > 0) {
      if (nextWin > 0 && nextWin < ctxTokens) {
        const ratio = ctxTokens / nextWin;
        if (ratio >= chainPolicy().contextRotateRatio && ctxTokens >= chainPolicy().contextRotateMinTokens) {
          // 压缩比太大：换本子比硬压划算（见 rotateForWindowShrink 注释）。
          rotateForWindowShrink(key, ctxTokens, nextWin, picked.tier);
        } else {
          log(`[modelChain] ${key} 降级前先压缩：当前上下文 ${Math.round(ctxTokens / 1000)}K → ${picked.tier} 窗口 ${Math.round(nextWin / 1000)}K（压缩比 ${ratio.toFixed(1)}×），摘要走百炼不会 1261`);
        }
      } else if (nextWin <= 0) {
        log(`[modelChain] ⚠️ ${picked.tier} 没配窗口，DSH 会按默认 256K 估算，实际窗口更小时可能 1261`);
      }
    }
    // 失败打点统一在 handleModelFailure 里做（noteTierFailure），这里不再记一次，
    // 否则同一次故障被算成两次，升档安静期会被无端拉长。
    modelChainCursor.set(key, next);
    modelChainDemotedAt.set(key, Date.now());
    // 2026-12-19：零发送降级要「记住这档不适合」，否则 20 分钟后升档/探针又把它请回来，
    // 现场就是 13:46 降到 Qwen（会调工具）→ 13:54 升回 wps-lingxi/zhipu 系（只回正文）→ 又不说话。
    // 落一笔 20 分钟冷却，升档评估与选档都会自动跳过它。
    if (/零发送|不会调工具/.test(String(why || ''))) {
      const bad = `${chain[current].provider}/${chain[current].model}`;
      if (isGatewayChainTier(bad)) {
        // 网关别名内部自己换档：本轮没发出 ≠ 这个入口不会调工具。按单档拉黑 20min 会把
        // 唯一稳定入口从选档台账除名，会话被逼到链上裸档（model-unavailable/超时）→ 整链无档。
        // 这里只沿链换位，不把别名写进冷却黑名单；网关自己的短冷却由 coolDownTier 管。
        log(`[modelChain] ${key} 网关别名 ${bad} 本轮未发出，只换位不拉黑（内部换档，不按单档判死）`);
      } else {
        markTierBlocked(bad, 20 * 60_000, String(why));
        log(`[modelChain] ${key} 记下「这档不会调工具」：${bad} 按住 20 分钟，升档/探针不再请它回来`);
      }
    }
    saveModelChainState(); // 立刻落盘：重启后保持档位，不从链头重新挨打
    setModelSelectionEpoch(getModelSelectionEpoch() + 1); // 让 ensureChatModel 下次唤醒重新 selectModel
    log(`[modelChain] ${key} 模型降级${rewind ? '（回绕到链头可用档）' : ''}：${chain[current].provider}/${chain[current].model} → ${chain[next].provider}/${chain[next].model}（${why}）`);
    // 档位降级了就别再粘着旧识图档：它刚被判定不可用，粘住只会把每一轮都送回失败处。
    for (const [sid, sv] of sessionStickyVision) {
      if (sv?.key === key) sessionStickyVision.delete(sid);
    }
    return chain[next];
  }

  return { advanceModelChain };
}
