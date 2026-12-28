// 整函数搬出：loadSocialV2State（108 行，原 src/bridge.js L18225~L18332）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createLoadSocialV2State(deps) {
  const fs = deps.fs;
  const crypto = deps.crypto;
  const createConversationStateBuilder = deps.createConversationStateBuilder;
  const normalizeImpressionMap = deps.normalizeImpressionMap;
  const log = deps.log;
  const normalizeSpeakerIdsV2 = deps.normalizeSpeakerIdsV2;
  const sanitizeForwardId = deps.sanitizeForwardId;
  const seenForwardIds = deps.seenForwardIds;
  const SOCIAL_V2_FILE = deps.SOCIAL_V2_FILE;
  const readJsonSafe = deps.readJsonSafe;
  const rememberAgentToken = deps.rememberAgentToken;
  const defaultWakeConfigV2 = deps.defaultWakeConfigV2;
  const pickWakeTriggersV2 = deps.pickWakeTriggersV2;
  const checkSocialV2LoadCoverage = deps.checkSocialV2LoadCoverage;
  const refreshDefaultWakeConfigV2 = deps.refreshDefaultWakeConfigV2;
  const ensureWakeableV2 = deps.ensureWakeableV2;
  const scheduleProactiveCheckV2 = deps.scheduleProactiveCheckV2;
  const saveSocialV2State = deps.saveSocialV2State;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getSocialV2 = deps.getSocialV2;
  const getCfg = deps.getCfg;
  const getFOOD_CFG = deps.getFOOD_CFG;

  function loadSocialV2State() {
    try {
      // 记下读取时刻的文件指纹。加载末尾会统一落盘一次（为了让 ensureWakeableV2
      // 中途的改动不丢），但如果这期间**别的进程**已经写过这个文件，我们手上的
      // 内存态就是旧的 —— 再写回去等于把它那份更新的状态覆盖掉。
      // 这不是假想：日志里出现过两个桥接实例同时启动，第二个实例在加载后立刻回写，
      // 把第一个实例刚更新的读水位/唤醒时间/转发 id 全部退回旧值。
      const fileStamp = (() => {
        try {
          const s = fs.statSync(SOCIAL_V2_FILE);
          return `${s.size}:${s.mtimeMs}`;
        } catch {
          return null;
        }
      })();
      const raw = readJsonSafe(SOCIAL_V2_FILE, null);
      getSocialV2().paused = raw?.paused === true;
      if (raw && typeof raw.conversations === 'object') {
        const seenTokens = new Set();
        // ── 会话白名单准入（2026-11-05）────────────────────────────────────────
        // 背景：把某个 QQ 号从 allow 摘除，只挡住了「新消息唤醒」，旧状态仍留在
        // state/social-v2.json 的 conversations 里。每次桥重启都会把它重新读进内存、
        // 重新排主动唤醒、再随统一落盘写回去 —— 表现为「会话没删掉 / 又复活」，
        // QQ 聊天区也一直保留这个窗口。在加载层直接掐断，让「摘白名单 = 不再保存会话」
        // 成为代码行为，而不是每次都靠手工清 state。
        // 不复用 isSessionAllowedInCurrentMode：它在 closed-agent 模式只放行 owner 私聊，
        // 加载时 currentMode 可能尚未就绪，会误杀群聊和白名单内的其它私聊。
        // 这里只按静态白名单判定，并显式豁免老大本人私聊（红线：绝不误伤 owner 窗口）。
        const allowedPrivates = new Set((Array.isArray(getCfg().allow?.private) ? getCfg().allow.private : []).map(String));
        const allowedGroups = new Set((Array.isArray(getCfg().allow?.groups) ? getCfg().allow.groups : []).map(String));
        const ownerPrivateKey = getCfg().ownerQQ ? `private:${String(getCfg().ownerQQ).trim()}` : '';
        let skippedNotAllowed = 0;
        for (const [key, val] of Object.entries(raw.conversations)) {
          if (!val || typeof val !== 'object') continue;
          if (!/^(group|private):\d+$/.test(key)) continue;
          if (key !== ownerPrivateKey) {
            const id = key.slice(key.indexOf(':') + 1);
            const ok = venueOf(key).isPrivate ? allowedPrivates.has(id) : allowedGroups.has(id);
            if (!ok) { skippedNotAllowed++; continue; }
          }
          let agentToken = String(val.agentToken || crypto.randomBytes(16).toString('hex'));
          if (!agentToken || seenTokens.has(agentToken)) {
            agentToken = crypto.randomBytes(16).toString('hex');
          }
          seenTokens.add(agentToken);
          const st = createConversationStateBuilder({
            defaultWakeConfigV2,
            pickWakeTriggersV2,
            normalizeImpressionMap,
            FOOD_CFG: getFOOD_CFG(),
            log
          })(val, agentToken);
          checkSocialV2LoadCoverage(key, val, st);
          // 旧状态/异常状态里的指定成员名单也统一归一化，防止“null”/非法值污染。
          if (st.wakeConfig?.triggers && typeof st.wakeConfig.triggers === 'object') {
            st.wakeConfig.triggers.speakerIds = normalizeSpeakerIdsV2(st.wakeConfig.triggers.speakerIds);
            if (venueOf(key).isPrivate) st.wakeConfig.triggers.speakerIds = [];
          }
          // 仍使用默认唤醒配置的会话，在重启加载时同步到当前推荐/默认参数。
          refreshDefaultWakeConfigV2(st);
          rememberAgentToken(key, st.agentToken);
          getSocialV2().conversations.set(key, st);
          // 重启后从已持久化的消息与 seenForwardIds 字段重建“本会话见过的 forward id”
          {
            const rebuilt = new Set();
            if (Array.isArray(val.seenForwardIds)) {
              for (const fid of val.seenForwardIds) {
                const safe = sanitizeForwardId(fid);
                if (safe) rebuilt.add(safe);
              }
            }
            for (const m of [...(st.recentMessages || []), ...(st.unread || [])]) {
              if (Array.isArray(m?.forwardIds)) {
                for (const fid of m.forwardIds) {
                  const safe = sanitizeForwardId(fid);
                  if (safe) rebuilt.add(safe);
                }
              }
            }
            if (rebuilt.size) seenForwardIds.set(key, rebuilt);
          }
          ensureWakeableV2(st, { skipSave: true, key });
          scheduleProactiveCheckV2(key);
        }
        if (skippedNotAllowed > 0) {
          log(`[会话准入] 加载时跳过 ${skippedNotAllowed} 个已不在白名单的会话（不入内存、不落盘）`);
        }
        // 加载阶段统一落盘一次，避免 ensureWakeableV2 中途写盘覆盖未加载会话。
        // 但只有在文件仍是「我们读到的那一份」时才写：否则说明有另一个进程写过它，
        // 我们手里的内存态已经过时，回写会静默吞掉对方的新数据。
        const nowStamp = (() => {
          try {
            const s = fs.statSync(SOCIAL_V2_FILE);
            return `${s.size}:${s.mtimeMs}`;
          } catch {
            return null;
          }
        })();
        if (fileStamp !== null && nowStamp !== null && fileStamp !== nowStamp) {
          log('⚠️ state/social-v2.json 在本次加载期间被其它进程改写，跳过回写以免覆盖更新的状态（是否误开了第二个桥接实例？）');
        } else {
          saveSocialV2State();
        }
      }
    } catch (error) {
      log('读取 getSocialV2() 状态失败:', error?.message ?? error);
    }
  }

  return loadSocialV2State;
}
