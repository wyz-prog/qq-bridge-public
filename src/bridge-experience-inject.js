// 经验注入：唤醒提示词里"这次要端出哪几条经验"那一段。
//
// 2026-12-15 第 70 刀从 buildWakePromptV2 里整段搬出（119 行 async IIFE），逻辑零改动。
// 调用方给的是「已经算好的记忆行 / 人格行 / 自我行 / 学习提示行」，这里只负责
// 召回 → 衰减 → 组块 → 记指纹 → 结算上一轮 → 落观测 → 返回文本。
//
// 三个顺序不能动：
//   ① 先用**上一轮**的注入结果判这一轮（回流），再记本轮的注入；
//      反过来就是拿本轮结果判本轮，等于自己给自己打分。
//   ② 回流判的是「对方这句话」，不是本轮新召回的那批 —— 因果方向在这里。
//   ③ 判完立刻删 lastExpInject[key]，一条经验只结算一次，否则同一信号会被反复刷量。
//
// 任何一步失败都只吞掉自己那一段，绝不让注入把发消息带挂：
// 回流失败 → 只影响记账；衰减失败 → 只影响排序；观测失败 → 只影响 inject-stats.jsonl。

import crypto from 'node:crypto';
import { performance as nodePerf } from 'node:perf_hooks';
import { judgeUseSemantic } from './experience/experience-feedback.js';
import { bailianEmbed } from './bailian-api.js';

// 事件循环占用采样（2026-12-22 夜）。为什么非要它：实测已经把 recallMs − 召回耗时
// 的差额（近 24h 精确配对 p50=688ms、p95=1367ms、47 条 >1s）逼到死角——
// 注入函数里除 semanticRecall 之外全是同步代码，离线测量 loadExperiences 2.4ms /
// decayExperiences 39ms / buildExperienceBlock 0.9ms / 3MB 向量缓存 parse 15ms、
// 连跑 200 次无尖峰（p50 15ms、max 18ms），GC 假设也不成立。既然自己干的活都是几十毫秒，
// 那差额只能出在"这段时间进程没拿到 CPU"。
//
// 为什么用 eventLoopUtilization 而不是 monitorEventLoopDelay：后者是模块级单例直方图，
// 得靠 reset() 划窗口，而注入是 async 函数、中间有 await semanticRecall，同一进程里两次
// 注入完全可能重叠——后进来的 reset 会把先进那次窗口里的样本清掉，两轮的 eld 就会串。
// ELU 是「两次快照相减」，每次调用自己拿自己的快照，天然并发安全，隶属 Node 官方 API。
const eluSnapshot = () => nodePerf.eventLoopUtilization();

export function createExperienceInject({
  STATE_DIR,
  EPISODE_DIR,
  resolveExperienceConfig,
  semanticRecall,
  experienceScopeNow,
  syncItemVectors,
  resolveFeedbackConfig,
  lastExpInject,
  judgeTurn,
  recordUsage,
  decayExperiences,
  buildExperienceBlock,
  lastExpBlock,
  lastBuildInfo,
  searchEpisodes,
  recordInjectStat,
  maybeMetabolize,
  recallNudge,
  log
}) {
  /**
   * @param {{ key: string, st: object, cfg: object, reason: string,
   *           memoryLine: string, personaLine: string, selfLine: string,
   *           learnNudgeLine: string }} args
   * @returns {Promise<string>} 注入块（可能为空串）
   */
  // 原句旁路真注入的节流状态（2026-12-18）：key → 上次注入时刻。纯内存，重启清零——重启后
  // 再给一次原句是好事，不需要落盘。10 分钟是"同一段对话里别复读"的量级，不是统计口径。
  const EP_COOLDOWN_MS = 10 * 60 * 1000;
  const EP_SELF_HIT_MS = 2 * 60 * 60 * 1000;
  const lastEpLine = new Map();
  return async function injectExperience({ key, st, cfg, reason, memoryLine, personaLine, selfLine, learnNudgeLine }) {
    try {
      const expT0 = Date.now(); // 注入耗时账（2026-12-14 夜）：从取配置到写完 inject-stats 的整段
      // 分段打点（2026-12-22 夜）：recallMs 只有一个总数，照着它永远猜不出时间花在哪。
      // 已查实的事实：近 24h semanticRecall 自身 p95=1150ms（recall.jsonl 的 ms），而注入总 p95=2219ms
      // ——约 1 秒在召回之外，且 hot（查询向量命中本地、根本没调远端）也是 p95 4156ms，
      // 说明"慢在 embed 接口"这个旧结论是错的（embedMs p95 只有 489ms）。分段落盘后才谈得上修。
      // 只记差值、不带任何正文；老行没有 seg 字段，读取侧必须容忍缺失。
      const seg = {};
      let segT = expT0;
      const lap = (k) => { const n = Date.now(); seg[k] = n - segT; segT = n; };
      // 只量"这一轮注入期间"的循环占用：开个快照，写账时做差；每次调用各拿各的快照，重叠也互不干扰。
      const eluStart = (() => { try { return eluSnapshot(); } catch { return null; } })();
      // CPU 时间采样（2026-12-22 夜）：ELU 只有在窗口里发生过事件循环迭代时才可信，而"被别的活占住"
      // 恰恰可能整段没有迭代。process.cpuUsage 给的是本进程真烧掉的 CPU（微秒），与墙钟一减就能把
      // "在算" 和 "在等/被抢" 分开：cpu ≈ wall 是自己在跑，cpu ≪ wall 是没拿到 CPU。
      const cpuT0 = (() => { try { return process.cpuUsage(); } catch { return null; } })();
      // 召回诊断出参（2026-12-16 夜）：热/冷两拨账分开落盘，否则 p50 是"本地命中"和"真跑 embed"混算出来的中间数。
      const recallMeta = {};
      const ecfg = resolveExperienceConfig(cfg);
      lap('cfg');
      if (ecfg.enabled === false) return '';
      const budget = Math.max(200, Number(ecfg.memoryInjectBudgetChars) || 2600);
      const memChars = memoryLine.length + personaLine.length + selfLine.length;
      const recent = (Array.isArray(st.recentMessages) ? st.recentMessages : [])
        .slice(-5)
        .filter((m) => m && !m.isSelf)
        .map((m) => String(m.text || m.plain || ''))
        .join(' ');
      const hits = recent ? await semanticRecall(STATE_DIR, recent, { ecfg, scope: experienceScopeNow(st), log, meta: recallMeta }) : [];
      lap('recall');
      // 向量保温：只补"缺的/场景改过的"，一次最多几十条，失败就算了。
      // 放后台跑（不 await），不给这一轮回复加延迟；下一次唤醒就能吃到新向量。
      if (ecfg.enabled !== false) {
        void syncItemVectors(STATE_DIR, { log }).catch(() => {});
      }
      // ── 结果回流（2026-12-06 B 期；2026-12-16 夜改异步 + 语义补判）────────
      // 顺序很关键：**先用上一轮的注入判这一轮**，再记录本轮注入。
      // 判的是「上一轮经验有没有被用上」，不是本轮新召回的结果。
      //
      // 2026-12-16 改了两处：
      //   ① 异步：结账要算语义余弦（一次远端 embed 约 243ms），放主路径上等于每轮白等；
      //      改成 fire-and-forget，最坏结果是账晚几十毫秒、绝不拖慢回复。
      //   ② 判据补上"她自己的回复"：以前只拿对方的话去比注入场景，等于拿问题对答案，
      //      repeat 恒 0、candidate 永远升不了级。现在把她窗口内的回复交给 judgeUseSemantic。
      //
      // 并发安全：prev 必须在**同步段**先摘走再判。否则同一 key 紧接着来一轮会读同一份 prev，
      // 同一条经验被结算两次（usage.jsonl 里 id 会被重复计分，policy 侧 repeat 虚高一倍）。
      try {
        const fcfg = resolveFeedbackConfig(cfg);
        if (fcfg.enabled) {
          const prev = lastExpInject.get(key) || null;
          if (prev && prev.ids?.length) {
            lastExpInject.delete(key);
            const prevAt = Number(prev.at) || 0;
            // 她说的话：注入之后、窗口之内（默认 30 分钟）。recentMessages 里她自己的消息带 isSelf:true、time 是落盘时刻。
            const winMs = Math.max(60_000, Number(fcfg.useWindowMs) || 30 * 60 * 1000);
            const selfTexts = (Array.isArray(st.recentMessages) ? st.recentMessages : [])
              .filter((m) => m && m.isSelf && String(m.text || m.plain || '').trim())
              .filter((m) => { const t = Number(m.time || 0); return t >= prevAt && t <= prevAt + winMs; })
              .slice(-6)
              .map((m) => ({ text: String(m.plain || m.text || ''), at: Number(m.time || 0) }));
            void (async () => {
              try {
                const j = selfTexts.length
                  ? await judgeUseSemantic({ injected: prev, text: recent, selfTexts, roundsSince: prev.rounds || 0, ecfg: fcfg, embed: bailianEmbed })
                  : judgeTurn({ injected: prev, text: recent, roundsSince: prev.rounds || 0, ecfg: fcfg });
                if (j.signal) {
                  recordUsage(STATE_DIR, {
                    at: Date.now(), key, ids: j.ids, signal: j.signal,
                    attribution: j.attribution, sim: j.sim, reason: j.reason, strict: j.strict !== false
                  }, { ecfg: fcfg });
                } else if (!lastExpInject.has(key)) {
                  // 没信号：放回去继续累计轮数（隔几轮才够 silent），但不覆盖同 key 新一轮的注入记录。
                  // 原地自增：prev 已从 map 里摘走、只被这一个异步任务持有，改它不会串到别的轮次。
                  prev.rounds = (prev.rounds || 0) + 1;
                  lastExpInject.set(key, prev);
                }
              } catch {
                /* 结账失败不影响注入与发消息 */
              }
            })();
          }
        }
      } catch {
        /* 回流失败绝不影响注入与发消息 */
      }
      // 先扣掉事实记忆+人格已经占走的额度，剩下的才是经验能用的。
      const room = Math.max(0, budget - memChars);
      let block = '';
      if (hits.length) {
        // 命中的算"被想起"（本轮不衰减、小幅回升）；其余慢慢淡出。写盘失败不影响发消息。
        try {
          decayExperiences(STATE_DIR, hits.map((h) => h.id), { ecfg });
        } catch {
          /* 衰减失败忽略 */
        }
        block = buildExperienceBlock(hits, { ecfg, budgetChars: room });
      }
      lap('decayBlock');
      // 注入块指纹（2026-12-14，ADR-0072 打底子）：只记录"这轮注入内容和上轮是不是同一段"，
      // 不改注入行为。它是「会话内冻结注入」的前置数据——blockSame 为真，说明这段文本能与上轮共享前缀缓存。
      const expBlockHash = block ? crypto.createHash('sha1').update(block).digest('hex').slice(0, 10) : '';
      const prevBlock = lastExpBlock.get(key);
      const blockSame = !!(prevBlock && expBlockHash && prevBlock.hash === expBlockHash);
      if (expBlockHash) lastExpBlock.set(key, { hash: expBlockHash, at: Date.now() });
      else lastExpBlock.delete(key);
      const info = lastBuildInfo();
      // 记下"这一轮到底端出了哪几条"，供下一轮判信号；被预算挤掉的不算（没看见就无从验证）。
      try {
        if (hits.length && resolveFeedbackConfig(cfg).enabled) {
          const kept = Math.max(0, Number(info.kept) || 0) || hits.length;
          const shown = hits.slice(0, Math.min(hits.length, kept));
          lastExpInject.set(key, {
            ids: shown.map((h) => h.id).filter(Boolean),
            scenes: shown.map((h) => h.scene || '').filter(Boolean),
            // action 一并记（2026-12-16 夜）：语义补判要比的是「该怎么做」，只看场景句还是字面口径。
            actions: shown.map((h) => String(h.action || '').slice(0, 200)).filter(Boolean),
            at: Date.now(), rounds: 0
          });
        }
      } catch {
        /* 记账失败不影响注入 */
      }
      // 原句旁路（2026-12-14 夜，ADR-0073；2026-12-18 补 on 分支）：shadow 只记"若真开会注哪一句"、
      // **一个字都不进提示词**；on 则真的把那句拼进返回串。两者共用同一套查库与账本，口径可比。
      // 开关来源：环境变量优先，其次 config.json 的 experience.episodeInject（重启后仍在，免得每次手工带 env）。
      const epMode = String(process.env.EPISODE_INJECT || cfg?.experience?.episodeInject || 'off').toLowerCase();
      let epShadow = null;
      let epLine = '';
      if ((epMode === 'shadow' || epMode === 'on') && recent) {
        try {
          // shadow 用 0.05 只为记账（几乎必中，便于与真注入对照）；on 真进提示词，门栏抬到 0.30。
          // before：入站消息几毫秒后就被写进 episode 库，本轮 recent 里的话必然还在库里——
          // 不挡掉就是"把对方刚说的话原样复述回去"（抽检里大把 score=1 的逐字命中）。
          // 2 小时界限按"recent 窗口内的话本来就在上下文里、不需要再查"定，不是统计口径。
          const minS = epMode === 'on' ? 0.3 : 0.05;
          // 2026-12-23 起多取一条：社区口径（arXiv 2607.14390 §7.2）要求 episode 必须"过闸"才注入，
          // 闸的输入是检索器自己的 top1 分 + top1−top2 间隔（它实测 hits 间隔 0.046 vs misses 0.017）。
          // 我们影子账里只有 top1 分，没有间隔，所以先多查一条把 gap 记下来，等样本够了再定阈值；
          // 真注入（on）目前仍只看 minS，尚未启用 gap 闸——补数据本身不改行为。
          // minScore 传 0 而不是 minS：间隔要的是"第二名离得多远"，若被 minS 先滤掉，gap 就退化成
          // top1 本身、把间隔数据整体抬高一个量级（审查 9dcbcf64 挑出的正是这条）。够不够格只由 top1 判。
          const epHits = searchEpisodes(EPISODE_DIR, recent, { top: 2, minScore: 0, before: Date.now() - EP_SELF_HIT_MS });
          const epTop = epHits[0];
          const epHit = epTop && Number(epTop.score) >= minS ? epTop : null;
          // 库里只有一条（或第二条不存在）时无法算间隔，记 null 而不是拿 top1 冒充。
          const epGap = epHit && epHits[1] ? Number(Math.max(0, Number(epHit.score) - Number(epHits[1].score)).toFixed(3)) : null;
          epShadow = epHit ? { id: epHit.id, score: epHit.score, gap: epGap, sentence: epHit.sentence } : null;
          if (epMode === 'on' && epHit && epHit.sentence) {
            // 同 key 10 分钟节流：同一句原句连刷几轮，观感是她失忆在复读，宁可少给。
            const last = lastEpLine.get(key) || 0;
            if (Date.now() - last >= EP_COOLDOWN_MS) {
              const t = String(epHit.sentence).replace(/\s+/g, ' ').trim().slice(0, 60);
              const d = new Date(Number(epHit.at) || Date.now());
              const day = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
              epLine = `（翻旧记录 · ${day} 这一侧说过）「${t}」`;
              lastEpLine.set(key, Date.now());
            }
          }
        } catch { epShadow = null; epLine = ''; }
      }
      lap('ep');
      if (epLine && memChars + block.length + epLine.length > budget) epLine = ''; // 原句是补位，超预算先丢它
      const totalChars = memChars + block.length + epLine.length;
      const overBudget = totalChars > budget;
      // 每轮一条观测记录（有界 3000 行，2026-12-14 夜从 500 提到 3000），出问题能从 state/experience/inject-stats.jsonl 翻出来。
      // 为什么提：500 行按当前 25 行/小时约 20 小时滚一圈，跨度上限 0.83 天——日检判「召回延迟要跨 ≥3 天」
      // 在 500 行上限下**永远不可能满足**，判据会变成假红。3000 行 × ~250 B ≈ 750 KB，追加仍是 O(1)。
      try {
        lap('pre');
        // 本轮事件循环占用（**毫秒** / 0~1 比例）：active = 这段里循环真正在跑的时间。
        // 单位是毫秒不是纳秒——2026-12-22 审查用 `performance.eventLoopUtilization(快照)` 实测过：
        // 等 50ms 定时器 → idle=52.4、active=0.11；同步忙 20ms 再等 20ms → active=20.4、idle=22.8。
        // （别再照 monitorEventLoopDelay 的纳秒习惯除 1e6，那样 active/idle 会恒为 0，账全失真。）
        // 另一个已知特性：同步段只有在后面还发生过一次事件循环迭代时才会被计入，注入里正好有
        // await semanticRecall，所以窗口能被完整计到；唯一缺口是写账前的最后几十毫秒收尾。
        // 判读：recallMs − 召回 − active ≈ 进程被挂起（没拿到 CPU）；active ≈ recallMs
        // 而 seg 各段都很小 = 循环在替别人干活。两种都指向"不在这段代码自己身上"。
        // 判读（2026-12-23 更正）：**别把 util≈1 当“循环在替别人干活”**。实测 63 条慢轮里
        // active≈recallMs（p50 7327ms）、util≈1、idle≈0，而同期 process.cpuUsage 只有几十~几百毫秒
        // （cpu/墙钟 p50 0.07）——两者不可能同时为真，除非这段时间进程**阻塞在同步系统调用里**
        // （读被扫描的大文件、等文件锁）。ELU 的 active 是“这次循环迭代花了多久”，内核里阻塞的时间
        // 一样算进去，所以它分不清“在算”和“卡在 syscall”。可信的判据只有 cpu/墙钟：
        //   cpu ≈ 墙钟 → 自己在算；cpu ≪ 墙钟 → 卡在 syscall 或没拿到 CPU。
        // 另一条实测：同一份 searchEpisodes 离线跑 3538 行只要 28ms，线上 ep 段却能到 2000ms 以上，
        // 差额同样不在算法上。
        let eld = null;
        try {
          const d = eluStart ? nodePerf.eventLoopUtilization(eluStart) : null;
          // util 只在窗口够长时才有意义：active+idle 为 0 时 Node 算成 0/0=1，而窗口只有零点零几
          // 毫秒时比例同样是噪声（实测见过 activeMs=0/idleMs=0 却 util=1 的伪值）。5ms 以下记 null。
          const busy = d ? d.active + d.idle : 0;
          eld = d ? {
            activeMs: Number(Number(d.active).toFixed(2)),
            idleMs: Number(Number(d.idle).toFixed(2)),
            util: busy >= 5 ? Number(Number(d.utilization).toFixed(2)) : null
          } : null;
        } catch { eld = null; }
        // 本进程这段时间真烧掉的 CPU（毫秒）：传 cpuT0 时返回的是差值，单位微秒。
        // 判读：cpuMs 与 recallMs 同量级 = 自己在算；cpuMs 远小于 recallMs = 在等 I/O 或被别的活抢走 CPU。
        let cpu = null;
        try {
          if (cpuT0) {
            const u = process.cpuUsage(cpuT0);
            cpu = {
              userMs: Number((u.user / 1000).toFixed(2)),
              sysMs: Number((u.system / 1000).toFixed(2)),
              wallMs: Date.now() - expT0
            };
          }
        } catch { cpu = null; }
        recordInjectStat(STATE_DIR, {
          at: Date.now(), key, reason,
          expHits: hits.length, expKept: info.kept, expDropped: info.dropped,
          // B 期：把命中 id 一并落盘，否则"哪条被用过"永远追不回来。
          expIds: hits.map((h) => h.id).filter(Boolean),
          expChars: block.length, memChars, totalChars, budget,
          squeezed: hits.length > 0 && info.dropped > 0,
          overBudget,
          nudge: learnNudgeLine.length > 0, expBlockHash, blockSame, epShadow,
          epInjected: epLine.length > 0, epChars: epLine.length,
          recallMs: Date.now() - expT0,
          // 分段耗时（2026-12-22 夜）：cfg=取配置 / recall=召回 / decayBlock=衰减+拼块 / ep=原句旁路 /
          // tail=本行之前剩下的记账与杂项。全部为毫秒差，正数才算，缺字段当 0。
          seg,
          // 事件循环占用（2026-12-22 夜）：跟 seg 一起看，专门用来分辨"自己慢"还是"没拿到 CPU"。
          eld,
          // 本进程 CPU（2026-12-22 夜）：userMs+sysMs ≈ wallMs 说明这一轮确实在算；远小于 wallMs 则是
          // 在等 I/O 或被别的活抢走 CPU。ELU 在"整段没有事件循环迭代"时会给出不可读的窗口，这个是硬数。
          cpu,
          // 冷热分账（2026-12-16 夜）：cacheHit 有值 = 查询向量走了本地（mem/disk），空 = 真跑的远端 embed；
          // embedMs 只在真跑远端时才有。p50 必须分这两档算，否则一个是"缓存有多快"、一个是"接口有多慢"，
          // 加起来除以二得出一个既不能定位缓存、也不能定位接口的数字。
          cacheHit: recallMeta.cacheHit || (recallMeta.cache === 'result' ? 'result' : ''),
          embedMs: Number.isFinite(Number(recallMeta.embedMs)) ? Number(recallMeta.embedMs) : null,
          degraded: recallMeta.degrade === true,
          degradeWhy: recallMeta.degradeWhy || '',
          // 段内细分（2026-12-23 夜）：seg.recall 单笔能到 183 秒而 cpu 只有零点几秒，
          // 光看整段无法定位"到底卡在哪一步"。semSeg 是 semanticRecall 内部各步的毫秒数，
          // 两两相加与 seg.recall 的差就是"卡在两次步骤之间"（事件循环被占/进程被挂起）。
          semSeg: recallMeta.semSeg || null
        }, { keep: 3000 });
      } catch {
        /* 观测失败不影响注入 */
      }
      // D 期代谢巡检（2026-12-06）：不用 setInterval——桥接重启频繁，定时器一重启就丢；
      // 挂在"每轮真的注入了经验"这个动作上，按 30 分钟节流，不注入就不巡检，天然不空转。
      try { maybeMetabolize(STATE_DIR, { ecfg }); } catch { /* 代谢失败不影响注入 */ }
      if (overBudget) {
        console.warn(`[inject-budget] ${key} 记忆区超预算 ${totalChars}/${budget} 字（经验 ${block.length} + 原句 ${epLine.length} + 记忆 ${memChars}），经验已按剩余额度压过`);
      }
      // 原句旁路（on）单独一段、跟在经验块后面：它是"这一侧以前真的这么说过"，不是策略经验，
      // 混进策略块会让模型把一句生活原话当成"该怎么回答"的规矩。
      const body = [block, epLine].filter(Boolean).join('\n');
      // 一条都没注进来、对方又在翻旧账（上次/还记得/答应过）时提醒她现查一句；命中过就一个字不提。
      // 2026-12-20：这里不再只是"提一句"——先由系统替她查（降门槛重召回），查到就直给。
      // 软提示 9 天 17 次、她 0 次调工具，已证明"提示"这条路走不通（详见 recall-nudge 里的注释）。
      const prefetch = async () => {
        try {
          // 门槛 0.18→0.10：这次不是"挑最像的"，是"翻旧账翻到什么算什么"。
          // trace:false —— 这是同轮的第二次召回，不该再往 recall.jsonl 记一行，
          // 否则注入延迟的分母会被自己灌水。
          const low = { ...ecfg, injectTopN: 3, minScore: 0.10 };
          const got = await semanticRecall(STATE_DIR, recent, {
            ecfg: low, scope: experienceScopeNow(st), log, trace: false
          });
          if (!Array.isArray(got) || !got.length) return '';
          const g = buildExperienceBlock(got, { ecfg: low, budgetChars: 600 });
          if (!g) return '';
          return `（你自己翻的旧账，不是猜的：\n${g}）\n\n`;
        } catch {
          return '';
        }
      };
      return body || await recallNudge({ stateDir: STATE_DIR, key, recent, hits: hits.length, cfg, log, prefetch });
    } catch {
      return '';
    }
  };
}