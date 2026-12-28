// 状态 / 群 / 好友 / 收发消息 / 指南 / 记忆召回 / 摘要 —— 12 个工具（2026-12-15 第十一刀从 mcp-snowluma-safe.js 整段搬出）。
//
// 主链路的 12 个工具。段内自带两个顶层定义：
//   · bootBridgeMode —— 加载期读 state/mode.json 判断当前桥接模式（读盘而非问 /api/status，
//     因为离线回归会用 vm 求值本模块，那里没有 top-level await）；
//   · registerLegacyReadTools —— 只有 closed-agent 才注册旧只读工具（qq_list_groups / qq_get_group_history）。
// 两者跟着本段一起搬，在 import 期求值，时机与原先在主文件里完全一致。
//
// 判据脚本 D:/agent-data/scan-deps.mjs（切前必跑，漏一个依赖在 MCP 启动时不报错，
// 只有真调用那个工具时才炸）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { cfg, getAccess, isAllowed, unquoteJsonString, onebot, agentApi, legacyReadToolAllowed } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';
// 抖音窗口 / 情绪账本两个模块的**调用点**原本就落在这段里（第三、四刀搬走工具时只搬了工具，
// 调用留在原位）。整段搬过来后，这里成了它们的挂载处，所以要把这两个 register 引进来，
// 顺序与原来完全一致（status → 群/好友/收发 → 抖音 → 情绪 → 旧只读工具）。
import { registerDouyinTools } from './mcp-snowluma-tools-douyin.mjs';
import { registerEmotionTool } from './mcp-snowluma-tools-emotion.mjs';
import { describeInbox, inboxFromStateFile, socialStatePath } from '../self/self-inbox.js';
import { appendSelfEvent, readSelfEvents, reduceSelf, searchSelfEvents } from '../self/self-log.js';
import { projectSelf, readSelfBrief } from '../self/self-project.js';

// 本模块在 src/mcp/ 下，ROOT 要回到仓库根（两级），否则 state/ 会被解析到 src/state/。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

export function registerCoreSocialTools(server) {
  server.tool(
    'qq_status',
    '查询 QQ 机器人登录状态与账号信息（只读）。',
    {},
    async () => {
      try {
        const login = await onebot('get_login_info');
        let status = {};
        try { status = await onebot('get_status'); } catch {}
        return { content: [{ type: 'text', text: serializeModelData({ ...login, online: status.online, good: status.good }) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 她的收件箱（2026-12-19）：所有地方找她的话，并成一摞 ────────────────────
  // 为什么要这个：消息现在落进"某个会话的未读"里，于是非得有个"群会话里的她"醒着去接，
  // 这就是"群里还有个她"的来源。收件箱该属于人，不属于窗口。
  // 这一版只读：把各处的 unread 并成一摞按时间排，先看最久没回的那条。
  server.tool(
    'qq_inbox',
    '看现在都有谁找你：把群里、私聊里所有没回的话并成一摞，按时间排，最久没回的在前。只问「有人找我吗」就用这个；要知道每个地方叫什么、未读多少，用 qq_list_channels；要看某处具体说了什么，用 qq_get_recent_messages。',
    {},
    async () => {
      try {
        const { items, summary } = inboxFromStateFile(socialStatePath(path.join(ROOT, 'state')));
        const head = describeInbox(summary);
        const list = items.slice(0, 30).map((i) => ({
          地方: i.place,
          谁: i.from,
          说了: i.text,
          什么时候: new Date(i.at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit' }),
          是老大: i.owner || undefined
        }));
        return { content: [{ type: 'text', text: serializeModelData({ 一句话: head, 一共: summary.total, 最久没回的: list }) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `读收件箱失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 她自己的账（2026-12-19）：会话外面记的「我在哪、我干了啥、我欠着谁」──────
  // 为什么要工具：账本在会话外面（state/self/activity/*.jsonl），不给她读的口子，她照样只知道自己
  // 这个窗口里的事。读的是投影，不扫全量日志，快。
  const SELF_STATE_DIR = path.join(ROOT, 'state');
  server.tool(
    'self_state',
    '看你自己此刻的账：最近在哪些地方待过、最后发生了什么、有没有答应过还没做完的事。换了个地方醒来、记不清刚才在哪干过什么、或者想知道自己欠着谁什么，就看这个。',
    {},
    async () => {
      try {
        const rows = readSelfEvents(SELF_STATE_DIR, { limit: 0 });
        const st = reduceSelf(rows);
        const open = st.commitments.filter((x) => !x.doneAt);
        const hhmm = (ms) => new Date(Number(ms) + 8 * 3600 * 1000).toISOString().slice(5, 16).replace('T', ' ');
        return {
          content: [{
            type: 'text',
            text: serializeModelData({
              一句话: readSelfBrief(SELF_STATE_DIR, { maxChars: 300 }) || '账本还是空的',
              一共记了多少: rows.length,
              最近待过: Object.values(st.places).sort((a, b) => b.lastAt - a.lastAt).slice(0, 6)
                .map((p) => ({ 地方: p.place, 条数: p.count, 最后: hhmm(p.lastAt), 最后一句: String(p.lastText || '').slice(0, 40) })),
              欠着的: open.slice(0, 10).map((x) => ({ 答应: x.text, 什么时候: hhmm(x.madeAt), 地方: x.place, 说的期限: x.due || undefined }))
            })
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `读自己的账失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'self_note',
    '往你自己的账上记一笔。kind=promise 是「我答应了某件事」（以后 self_state 会追着你）；kind=done 是「那件事我做完了」（ref 填当初的原文关键词，或留空按最像的那条销）；kind=note 是记个念头。答应别人的事一定要落 promise，别只在嘴上应。',
    { text: z.string().describe('要记的内容（promise/done 时写那件事本身）'), kind: z.enum(['note', 'promise', 'done']).optional(), ref: z.string().optional().describe('done 时指哪件事：填当初答应的原话片段，或事件 id') },
    async ({ text, kind = 'note', ref = '' }) => {
      try {
        const body = String(text || '').trim();
        if (!body) return { content: [{ type: 'text', text: '要记什么？text 不能空。' }], isError: true };
        let event = 'note';
        let doneRef = '';
        if (kind === 'promise') event = 'commitment.made';
        if (kind === 'done') {
          event = 'commitment.done';
          const st = reduceSelf(readSelfEvents(SELF_STATE_DIR, { limit: 0 }));
          const open = st.commitments.filter((x) => !x.doneAt);
          const hit = open.find((x) => (ref && (x.id === ref || x.text.includes(ref))) || x.text.includes(body) || body.includes(x.text));
          if (!hit) return { content: [{ type: 'text', text: '没找到对应的欠账。先用 self_state 看看欠着哪几件，再用原话片段销。' }], isError: true };
          doneRef = hit.id;
        }
        const r = appendSelfEvent(SELF_STATE_DIR, { event, place: 'self', actor: 'self', text: body, ref: doneRef });
        if (!r.ok) return { content: [{ type: 'text', text: `没记上：${r.reason}` }], isError: true };
        projectSelf(SELF_STATE_DIR);
        const st2 = reduceSelf(readSelfEvents(SELF_STATE_DIR, { limit: 0 }));
        const openN = st2.commitments.filter((x) => !x.doneAt).length;
        return { content: [{ type: 'text', text: `记上了（${event}）。现在欠着 ${openN} 件。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `记账失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 在她自己的账里翻旧事（2026-12-19）────────────────────────────
  // 为什么要有：会话窗口带不走，但账本在会话外面。她想不起"上次答应谁什么""这事我以前遇到过没有"，
  // 就按关键词翻自己的账——命中、新鲜度、重要度三路一起排（Generative Agents 那套三信号，本地不烧模型）。
  server.tool(
    'self_recall',
    '在自己的账里按关键词翻旧事：不管在哪个会话/哪个群说过的，只要记进账里就能翻到。记不清以前答应过谁什么、这事以前怎么处理的、某个人上次说了啥，就用这个。',
    { query: z.string().describe('要翻的关键词，尽量用当时的原话（人名、群名、事由都行）'), limit: z.number().optional() },
    async ({ query, limit = 8 }) => {
      try {
        const q = String(query || '').trim();
        if (!q) return { content: [{ type: 'text', text: '要翻什么？query 不能空。' }], isError: true };
        const hits = searchSelfEvents(SELF_STATE_DIR, { query: q, limit: Math.min(20, Math.max(1, Number(limit) || 8)) });
        if (!hits.length) return { content: [{ type: 'text', text: `账里没翻到「${q}」。换个说法，或先 self_state 看最近发生了什么。` }] };
        const hhmm = (ms) => new Date(Number(ms) + 8 * 3600 * 1000).toISOString().slice(5, 16).replace('T', ' ');
        return {
          content: [{
            type: 'text',
            text: serializeModelData({
              翻到几条: hits.length,
              记录: hits.map((r) => ({
                什么时候: hhmm(r.ts),
                地方: r.place,
                谁: r.who || (r.actor === 'self' ? '我' : undefined),
                事: String(r.text || '').slice(0, 120),
                类型: r.event,
                重要度: r.w || 1
              }))
            })
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `翻账失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 地点目录（2026-12-19）：她能去哪儿、那儿叫什么、有没有人说话 ─────────────
  // 为什么必须有这个工具：18:15 她想接群里的话，第一步就卡住，原话「没有列会话的工具。得先
  // 知道群号。」——她有嘴，却没有地图，只能去翻 config.json。这张表就是地图。
  // 只读、不碰白名单校验（列出来的全是白名单内的），也不占会话票。
  server.tool(
    'qq_list_channels',
    '列出你能去的地方（白名单内的群和好友），带名字、群号/QQ号、未读条数、最后一条消息时间。想知道「还有哪些群」「那个群叫什么」「家里能不能过去」就先看这个——不要翻 config.json，也不要猜群号。',
    {},
    async () => {
      try {
        const access = getAccess();
        const snapshot = (() => {
          try {
            const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'social-v2.json'), 'utf8'));
            return j?.conversations ?? {};
          } catch { return {}; }
        })();
        const dayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
        const hhmm = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit' });
        // 只给「HH:MM」会把五周前的消息写成「19:37」，看着像刚发生 —— 她会被自己的目录骗。
        // 所以今天/昨天明说，更早的带月日。
        const when = (ms) => {
          const n = Number(ms);
          if (!Number.isFinite(n) || n <= 0) return '';
          const today = dayOf(Date.now());
          const d = dayOf(n);
          if (d === today) return `今天 ${hhmm(n)}`;
          if (d === dayOf(Date.now() - 86400000)) return `昨天 ${hhmm(n)}`;
          return `${d.slice(5)} ${hhmm(n)}`;
        };

        const groupNames = new Map();
        try {
          const list = await onebot('get_group_list');
          for (const g of Array.isArray(list) ? list : []) groupNames.set(String(g?.group_id ?? ''), String(g?.group_name ?? ''));
        } catch { /* 网关抖了就只给号，别把整个目录搞挂 */ }

        const friendNames = new Map();
        try {
          const list = await onebot('get_friend_list');
          for (const f of Array.isArray(list) ? list : []) {
            friendNames.set(String(f?.user_id ?? ''), String(f?.remark || f?.nickname || ''));
          }
        } catch { /* 同上 */ }

        const places = [];
        for (const id of access.allowGroups) {
          const key = `group:${id}`;
          const st = snapshot[key] ?? {};
          const last = Array.isArray(st.recentMessages) && st.recentMessages.length ? st.recentMessages[st.recentMessages.length - 1] : null;
          places.push({
            key,
            kind: '群',
            name: groupNames.get(id) || '（没拿到群名）',
            // 白名单里有、但网关的群列表里没有 —— 要么退群了要么号写错了。标出来，别让她白跑。
            reachable: groupNames.has(id),
            unread: Array.isArray(st.unread) ? st.unread.length : 0,
            lastAt: when(last?.time ?? st.lastIncomingAt)
          });
        }
        for (const id of access.allowPrivate) {
          const key = `private:${id}`;
          const st = snapshot[key] ?? {};
          const last = Array.isArray(st.recentMessages) && st.recentMessages.length ? st.recentMessages[st.recentMessages.length - 1] : null;
          places.push({
            key,
            kind: '私聊',
            name: friendNames.get(id) || '（没拿到备注）',
            reachable: friendNames.has(id),
            unread: Array.isArray(st.unread) ? st.unread.length : 0,
            lastAt: when(last?.time ?? st.lastIncomingAt)
          });
        }
        places.sort((a, b) => (Number(b.reachable) - Number(a.reachable)) || (b.unread - a.unread) || (a.kind === b.kind ? 0 : a.kind === '群' ? -1 : 1));

        const payload = {
          places,
          hint: '这些地方你都能去：qq_send_message 直接发，不用带 token；qq_get_recent_messages 直接看，也不用带 token。想去哪儿不用等被叫。'
        };
        return { content: [{ type: 'text', text: serializeModelData(payload) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `列目录失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 抖音窗口只读工具已搬出：src/mcp-snowluma-tools-douyin.mjs（2026-12-15 第三刀）──
  registerDouyinTools(server);

  // ── 情绪账本只读工具已搬出：src/mcp-snowluma-tools-emotion.mjs（2026-12-15 第四刀）──
  registerEmotionTool(server);

  // ── 旧只读工具：**按启动时的桥接模式决定是否注册** ─────────────────────────
  //
  // 为什么必须在注册期就砍掉（而不是只在调用期 403）：
  //   每个工具的描述 + 参数 schema 都随 system prompt 在**每一次**请求里重发。
  //   实测一份 reserved2 会话的请求头是「58 个工具 / 45.5 KB schema（≈14k token/次）」，
  //   其中 3 个旧只读工具在 reserved2 下**必然**返回 403，却照样占着 2500+ 字节；
  //   更要命的是它们会诱导模型误调（实测 turn10 有一次 qq_get_group_members → 403，白烧一步）。
  //   本文件开头（TOOL_CONFIG_FLAGS 那段）已经为「关掉的工具」立过同样的规矩，这里补齐模式维度。
  //
  // 语义：旧只读工具没有会话令牌，`legacyReadToolAllowed()` 只放行 closed-agent。
  //   所以只有在 closed-agent 下注册它们才有意义。探测失败（读不到状态文件）时按「注册」处理：
  //   那种情况下所有 QQ 工具都不可用，少注册只会让模型看到更少的失败路径，不必激进。
  //
  // ⚠️ 为什么读 `state/mode.json` 而**不**去问 `/api/status`：
  //   注册发生在模块加载期，走网络就得用 top-level await；而本文件会被若干离线回归
  //   （test-audit-security-mcp.mjs）用 `vm`/`new Function` 求值，那里没有 TLA —— 会直接
  //   `ReferenceError: await is not defined`，把整批断言打红。模式文件是桥接每次切换模式时
  //   原子写出的（bridge.js 的 writeMode），与 `/api/status` 同源，读盘既准确又是同步的。
  const bootBridgeMode = (() => {
    try {
      const raw = fs.readFileSync(path.join(ROOT, 'state', 'mode.json'), 'utf8');
      const parsed = JSON.parse(raw);
      return String(parsed?.mode ?? '').trim();
    } catch { return ''; }
  })();
  const registerLegacyReadTools = bootBridgeMode === '' || bootBridgeMode === 'closed-agent';
  if (!registerLegacyReadTools) {
    console.error(`[snowluma-safe] 当前桥接模式 ${bootBridgeMode}：不注册旧只读工具（qq_list_groups / qq_get_group_history），改用带令牌的 v2 读工具`);
  }

  if (registerLegacyReadTools) {
  server.tool(
    'qq_list_groups',
    '列出机器人所在的全部 QQ 群（只读）：群号、群名。',
    {},
    async () => {
      // 旧只读工具没有 agent token：只允许在封闭 agent（管理员私聊）里使用。
      // 判定失败一律拒绝（fail-closed），不依赖「看到某个模式才拒绝」的黑名单写法。
      try {
        if (!(await legacyReadToolAllowed())) {
          return { content: [{ type: 'text', text: '旧只读工具仅在封闭 agent（管理员私聊）模式可用；其它模式请使用带会话令牌的 v2 读工具' }], isError: true };
        }
      } catch (error) {
        return { content: [{ type: 'text', text: `无法确认当前模式，拒绝执行：${error?.message ?? error}` }], isError: true };
      }
      try {
        const a = getAccess();
        const data = await onebot('get_group_list');
        const list = (Array.isArray(data) ? data : (data?.data ?? []))
            .filter((g) => isAllowed(a.allowGroups, a.denyGroups, g.group_id, a.allowAllWhenEmpty))
            .map((g) => ({ group_id: g.group_id, group_name: g.group_name }));
        return { content: [{ type: 'text', text: serializeModelData(list) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
  }

  // 群成员列表：**换成 v2 形态**（key + token）。
  //
  // 为什么不再沿用旧的无令牌版本：它是 qq-chat-v2 预设里唯一被点名的"拿 QQ 号"的途径
  // （见 dsh/agent-presets/qq-chat-v2/agent.cordis.yml 第 6 条），但旧版在 reserved2 下必然 403
  // —— 预设教模型用一个永远失败的工具，等于每次都白烧一步。改成 v2 后同一个名字在两种模式下都成立。

  // 好友列表（2026-10-25 新增）：模型侧此前完全没有通讯录能力——57 个工具里只有群列表和
  // 群成员，私聊侧唯一的"拿 QQ 号"途径是她自己收到的消息。由此产生两个具体缺口：
  //   ① 问"我有几个好友 / 某某是不是我好友"只能瞎猜；
  //   ② 无法主动私聊一个没先找过她的人（发私聊要 private:QQ号，号无从得知）。
  // 隐私边界：默认**只返回白名单内**的好友——白名单外的人她本来也发不了消息（桥接侧 403），
  // 返回只会诱导误调白烧一步。scope="all" 才展开全部，且逐条标注 canMessage=false。
  // 不做提示词注入：通讯录属于"需要时才查"的信息，不该常驻上下文吃 token。
  server.tool(
    'qq_list_friends',
    '查你的 QQ 好友（只读）。默认只返回"能私聊"的好友：备注/昵称、QQ 号，以及可直接用于发送的 key（private:QQ号）。用来回答"我有哪些好友 / 某某是不是我好友"，或在需要主动找一个没先找过你的人时拿到 QQ 号。传 scope="all" 可以看到账号下全部好友，但白名单外的会标 canMessage=false——给他们发消息会被系统拒绝，不要尝试。注意：① 这是通讯录不是聊天记录，别频繁查；② 有人给你发消息你会自动收到，不需要靠它判断"有没有人找我"；③ 昵称像"我的电脑 / 我的手机 / 我的Pad"的是你自己的设备，不是真人。',
    {
      scope: z.enum(['allowed', 'all']).optional().describe('allowed（默认）= 只返回可私聊的白名单好友；all = 返回全部好友并逐条标注 canMessage')
    },
    async ({ scope }) => {
      try {
        const a = getAccess();
        const data = await onebot('get_friend_list');
        const all = (Array.isArray(data) ? data : (data?.data ?? []))
          .filter((f) => f && f.user_id != null && String(f.user_id) !== '0');
        // 自己的设备（"我的电脑"等）会混在好友列表里，但它们不是人，不算通讯录。
        const deviceRe = /^(我的\s*(电脑|手机|平板|pad|ipad)|my\s*(computer|phone|pad|ipad))$/i;
        const rows = all
          .map((f) => {
            const uid = String(f.user_id);
            const nickname = String(f.nickname ?? '').trim();
            const remark = String(f.remark ?? '').trim();
            return {
              uid,
              nickname,
              remark,
              canMessage: isAllowed(a.allowPrivate, a.denyPrivate, uid, a.allowAllWhenEmpty),
              device: deviceRe.test(nickname) || deviceRe.test(remark)
            };
          })
          .filter((r) => !r.device);
        const people = scope === 'all' ? rows : rows.filter((r) => r.canMessage);
        if (!people.length) {
          return {
            content: [{
              type: 'text',
              text: scope === 'all'
                ? '账号下没有真人好友（只剩你自己的设备）。'
                : '白名单内没有好友：config.json 的 allow.private 为空，或与账号好友列表不重合。'
            }]
          };
        }
        const lines = people.map((r) => {
          const name = r.remark && r.remark !== r.nickname
            ? `${r.remark}（昵称 ${r.nickname}）`
            : (r.remark || r.nickname || '（无昵称）');
          return `- ${name}｜QQ ${r.uid}｜key=private:${r.uid}${r.canMessage ? '' : '｜canMessage=false（发消息会被拒绝）'}`;
        });
        const hidden = scope === 'all' ? 0 : rows.length - people.length;
        const head = scope === 'all'
          ? `账号下共 ${people.length} 个真人好友（含白名单外）：`
          : `可私聊的好友 ${people.length} 个（白名单内）：`;
        const tail = hidden > 0 ? `\n（另有 ${hidden} 个好友不在可联系范围，未返回其 QQ 号。）` : '';
        return { content: [{ type: 'text', text: `${head}\n${lines.join('\n')}${tail}` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询好友列表失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_group_members',
    '列出指定群的成员（只读）：QQ 号、昵称、群名片。等特定的人、要 @ 某个人、或需要确认谁在群里时用；QQ 号取返回里的 userId。只返回白名单群，且只读取桥接允许的会话。',
    {
      key: z.string().describe('会话 key，格式 group:群号'),
      token: z.string().optional().describe('会话令牌（见唤醒提示中的【会话令牌】；closed-agent 模式不需要）'),
      limit: z.number().optional().describe('最多返回多少成员，默认 50，最大 100')
    },
    async ({ key, token, limit }) => {
      try {
        const q = new URLSearchParams({ key });
        if (limit != null) q.set('limit', String(limit));
        // token 可选：closed-agent（管理员私聊）里代理没有会话令牌，走的是操作者路径；
        // 桥接那边的白名单/模式判定对**这条**请求同样生效（不依赖 header 是否存在）。
        const data = await agentApi(`/api/socialV2/group-members?${q.toString()}`, token ? { headers: { 'x-agent-token': token } } : {});
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取群成员失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  if (registerLegacyReadTools) {
  server.tool(
    'qq_get_group_history',
    '获取指定群的最近消息历史（只读）。messageSeq 可选：从该消息序号往前取。注意：是否可用取决于 SnowLuma 是否实现 get_group_msg_history。',
    { groupId: z.coerce.string().describe('群号'), messageSeq: z.number().optional().describe('起始消息序号（可选）') },
    async ({ groupId, messageSeq }) => {
      const g = String(groupId);
      try {
        if (!(await legacyReadToolAllowed())) {
          return { content: [{ type: 'text', text: '旧只读工具仅在封闭 agent（管理员私聊）模式可用；其它模式请使用带会话令牌的 v2 读工具' }], isError: true };
        }
      } catch (error) {
        return { content: [{ type: 'text', text: `无法确认当前模式，拒绝读取：${error?.message ?? error}` }], isError: true };
      }
      const a = getAccess();
      if (!isAllowed(a.allowGroups, a.denyGroups, g, a.allowAllWhenEmpty)) {
        return { content: [{ type: 'text', text: `拒绝：群 ${g} 不在只读白名单中` }], isError: true };
      }
      try {
        const params = { group_id: Number(g) };
        if (messageSeq !== undefined) params.message_seq = messageSeq;
        const data = await onebot('get_group_msg_history', params);
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
  }

  server.tool(
    'qq_send_group_message',
    '向指定 QQ 群发送一条纯文本消息；如需引用某条消息，可传 replyToMessageId（非零整数，可为负数），可先用 qq_get_recent_messages / qq_get_message_detail 查询。二代模式（reserved2）下这是可用的发送工具之一，但优先使用 qq_send_message；reserved2 下调用时必须携带会话令牌 token，否则会被拒绝。不要在发送后输出“已发送”类汇报。目标群必须命中系统白名单（config.json 的 allow.groups），否则拒绝。',
    {
      groupId: z.coerce.string().describe('群号（必须在白名单内）'),
      message: z.string().describe('消息文本，纯文本，不要用 Markdown 或 CQ 码；需要夹 QQ 自带表情时写 [[face:名字]]（如 [[face:微笑]]），会显示成真正的表情图，不确定名字先调 qq_search_face'),
      replyToMessageId: z.coerce.string().optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
      atName: z.string().optional().describe('要 @ 的群成员名字（群名片或昵称，写一部分也能匹配），主动点名时用它，不用查 QQ 号'),
      token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）')
    },
    async ({ groupId, message, replyToMessageId, atName, token }) => {
      try {
        const cleanMessage = unquoteJsonString(message);
        const data = await agentApi('/api/send/group', {
          method: 'POST',
          // token 既放 body（兼容旧调用）又放 header：桥接的「agent 流量」判定基于 header，
          // 只带 body 会让这条请求在桥接眼里像控制台请求，绕过 agent 专用的闸门与审计。
          ...(token ? { headers: { 'x-agent-token': token } } : {}),
          body: JSON.stringify({ groupId: String(groupId), message: cleanMessage, replyToMessageId, atName: atName ?? null, token: token || undefined })
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_reply',
    '在指定 QQ 群里引用/回复某条消息，并发送一条文本。适合群消息很多、需要明确“我回的是哪条”时使用；replyToMessageId 是被引用消息的 id（非零整数，QQ 消息 id 可能为负数），可先用 qq_get_recent_messages / qq_get_unread_messages / qq_get_message_detail 查到具体消息内容和 id。发送前桥接会校验该 id 存在且属于当前会话。二代模式下这是你正常可用的引用工具，但不要每条都引用。只有以下情况才需要引用：① 你这条消息指向的人或消息并非最新一条别人的消息（也就是你在回更早的某条）；② 你连续几句话里不同消息指代的是不同的消息或不同的人。其他情况（上下文唯一、刚在接同一条最新消息）不要引用，别让对方猜，也别为了用工具而用。reserved2 下调用时必须携带会话令牌 token。目标群必须命中系统白名单（config.json 的 allow.groups），否则拒绝。',
    {
      groupId: z.coerce.string().describe('群号（必须在白名单内）'),
      replyToMessageId: z.coerce.string().describe('被引用/回复的消息 id（非零整数，可为负数）'),
      message: z.string().describe('要发送的文本，纯文本，不要用 Markdown 或 CQ 码；需要夹 QQ 自带表情时写 [[face:名字]]（如 [[face:微笑]]），会显示成真正的表情图，不确定名字先调 qq_search_face'),
      atName: z.string().optional().describe('顺手 @ 某个人（群名片或昵称，写一部分也能匹配）。回某人的消息时可以带上，让他看到这条是给他的；不用查 QQ 号'),
      token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）')
    },
    async ({ groupId, replyToMessageId, message, atName, token }) => {
      try {
        const cleanMessage = unquoteJsonString(message);
        const data = await agentApi('/api/send/reply', {
          method: 'POST',
          ...(token ? { headers: { 'x-agent-token': token } } : {}),
          body: JSON.stringify({ groupId: String(groupId), replyToMessageId, message: cleanMessage, atName: atName ?? null, token: token || undefined })
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_send_private_message',
    '向指定 QQ 好友发送一条私聊消息。若提供 replyToMessageId，会以 QQ 引用/回复形式发出（引用条 + 文本）。replyToMessageId 必须是非零整数消息 id（QQ 消息 id 可能为负数），可先用 qq_get_message_detail 查询。二代模式（reserved2）下这是可用的发送工具之一，但优先使用 qq_send_message；调用时必须携带会话令牌 token，否则会被拒绝。不要在发送后输出“已发送”类汇报。目标 QQ 必须命中系统白名单（config.json 的 allow.private），否则拒绝。',
    {
      userId: z.coerce.string().describe('好友 QQ 号（必须在白名单内）'),
      message: z.string().describe('消息文本，纯文本，不要用 Markdown 或 CQ 码；需要夹 QQ 自带表情时写 [[face:名字]]（如 [[face:微笑]]），会显示成真正的表情图，不确定名字先调 qq_search_face'),
      replyToMessageId: z.coerce.string().optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
      token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）')
    },
    async ({ userId, message, replyToMessageId, token }) => {
      try {
        const cleanMessage = unquoteJsonString(message);
        const data = await agentApi('/api/send/private', {
          method: 'POST',
          ...(token ? { headers: { 'x-agent-token': token } } : {}),
          body: JSON.stringify({ userId: String(userId), message: cleanMessage, replyToMessageId, token: token || undefined })
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  // ── 做法手册（2026-11-14）：按需检索，永不注入 ─────────────────────────────
  // 取向是「宁可她不查，也别每轮都查」——检索本身也是一次调用成本。
  // 所以描述写「拿不准才查」，不是「做之前先查」。
  if (cfg.socialV2?.tools?.guide !== false) {
    server.tool(
      'qq_guide_search',
      '查「做法手册」——预写好的操作说明（现有：画动图怎么描述动作、frames 与 video 怎么选、怎么跟人等）。'
      + '**拿不准才查，本来就会做就别查。** 只返回标题、小节名和摘录（省上下文），选定后必须再用 qq_guide_read 读正文——只搜不读等于没查。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        query: z.string().min(1).describe('要查什么，用自己的话说（如「动图」「让人物动起来」「描述怎么写」）')
      },
      async ({ key, token, query }) => {
        try {
          const data = await agentApi(`/api/socialV2/guide?key=${encodeURIComponent(key)}&query=${encodeURIComponent(query)}`, { headers: { 'x-agent-token': token } });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `查手册失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );

    server.tool(
      'qq_guide_read',
      '读手册正文。topic 传 qq_guide_search 给的 id（也可传标题片段）；只想看某一节就传 section，不传读全文。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        topic: z.string().min(1).describe('手册 id（如 animated-gif）或标题片段'),
        section: z.string().optional().describe('小节名或其中片段（如「描述」「额度」）；不传读全文')
      },
      async ({ key, token, topic, section }) => {
        try {
          const qs = `key=${encodeURIComponent(key)}&topic=${encodeURIComponent(topic)}`
            + (section ? `&section=${encodeURIComponent(section)}` : '');
          const data = await agentApi(`/api/socialV2/guide?${qs}`, { headers: { 'x-agent-token': token } });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `读手册失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  // ── 旧话本回溯（2026-11-17）：按需检索，永不注入 ───────────────────────────
  // 与【记忆·三层】的分工：三层常驻给「最近窗口 + 按天摘要」，摘要之外的**原话**
  // 只有她主动查才出现。取向同做法手册：宁可她不查，也别每轮都带。
  if (cfg.socialV2?.tools?.recall !== false) {
    server.tool(
      'qq_recall_old_chat',
      '回溯旧话本：很久以前（按天摘要之外）的**原话**，按关键词查，只返回最近几条命中（带日期和「我方/对方」）。'
      + '只在「记得有这么件事、但细节想不起来」时用；当下的事用 qq_get_recent_messages / qq_get_unread_messages，别用这个。'
      + '查不到就说记不清了，不要凭印象编。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        query: z.string().min(1).describe('要回忆的关键词，用自己的话说（如「游泳」「上次答应的事」）'),
        days: z.number().optional().describe('只回溯最近多少天，默认 14，最大 365'),
        limit: z.number().optional().describe('最多返回几条，默认 3，最大 10')
      },
      async ({ key, token, query, days, limit }) => {
        try {
          const qs = `key=${encodeURIComponent(key)}&query=${encodeURIComponent(query)}`
            + (days ? `&days=${Math.round(days)}` : '')
            + (limit ? `&limit=${Math.round(limit)}` : '');
          const data = await agentApi(`/api/socialV2/recall?${qs}`, { headers: { 'x-agent-token': token } });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `回溯旧话失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  // ── 每日摘要（2026-11-17）：把当天的事写成 4-6 行，供以后「记得久」 ─────────────
  // DSH 自己的摘要文件 11-12 后断更，只剩一条 10-28；这条通道让 agent 用已有上下文
  // 补上「为什么改、结论是什么」，不额外开模型调用，也不新增会话。
  if (cfg.socialV2?.tools?.digest !== false) {
    server.tool(
      'qq_digest_write',
      '把「今天」发生的事写成 4-6 行摘要（事实、结论、约定），追加到长期记忆的按天摘要里，以后换本子/新的一天还能记得。'
      + '一天写一次就够，重复写会覆盖当天（以最新一条为准）；只写今天或昨天，别写更早的（那走 qq_recall_old_chat）。'
      + '写法：不加寒暄，不写「今天我们聊了」这种空话，直接 4-6 条 `· ` 开头的短句，100-300 字。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        text: z.string().min(4).describe('摘要正文，4-6 行，100-300 字'),
        day: z.string().optional().describe('日期 YYYY-MM-DD，默认今天；只能写今天或昨天')
      },
      async ({ key, token, text, day }) => {
        try {
          const data = await agentApi('/api/socialV2/digest', {
            method: 'POST',
            headers: { 'x-agent-token': token, 'content-type': 'application/json' },
            body: JSON.stringify({ key, text, day: day || '' }),
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `写每日摘要失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }
}
