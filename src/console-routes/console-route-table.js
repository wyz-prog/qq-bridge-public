import { createReviewModelRoutes } from './console-routes-review-model.js';
import { ifNoneMatchHits, staticSecHeaders } from '../http/static-asset.js';
// 路由派发链搬出：handleConsoleRouteChain（原 D:/qq-bridge-split/src/bridge.js L7746~L8477，共 732 行）
// scope = 外层闭包的活视图（bridge 侧 getter/setter 生成，引用不老化）；ctx = 每请求闭包。
// 协议：命中已处理 return true，未命中落到底 return false。
export async function handleConsoleRouteChain(scope, ctx) {
  const { SECURITY_HEADERS, readBody, req, res, sendJson, url } = ctx;
    // 空 agent token 一律拒绝，防止 MCP 传入空字符串时被当作“管理端/无 token”绕过校验
    if (req.headers['x-agent-token'] === '') {
      sendJson({ ok: false, error: 'agent token 不能为空' }, 403);
      return true;
    }
    // 暂停二代 AI 时，所有带 agent token 的 v2 工具调用一律拒绝
    if (scope.socialV2.paused && req.headers['x-agent-token'] && (url.pathname.startsWith('/api/socialV2/') || url.pathname.startsWith('/api/send/') || url.pathname.startsWith('/api/images/'))) {
      sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行 v2 工具' }, 403);
      return true;
    }
    // 二代模式总开关：关闭后 agent token 调用的 v2 工具全部拒绝（控制台仍可管理）
    if (scope.cfg.socialV2?.enabled === false && req.headers['x-agent-token'] && (url.pathname.startsWith('/api/socialV2/') || url.pathname.startsWith('/api/send/') || url.pathname.startsWith('/api/images/'))) {
      sendJson({ ok: false, error: '二代模式已关闭，当前不允许执行 v2 工具' }, 403);
      return true;
    }
    // 模式隔离：带会话票（某聊天窗口的临时票）的 v2 接口只允许在 reserved2 模式下使用；
    // 身份票（服务主体长期票）已在 tokenCanSendTo 内过白名单 + 模式准入 + 配额，豁免这条（#111 步2）。
    const _agentHdr = req.headers['x-agent-token'];
    const _isIdentityReq = Boolean(_agentHdr) && Boolean(scope.identityTokenOk?.(_agentHdr));
    if (_agentHdr && url.pathname.startsWith('/api/socialV2/') && scope.currentMode !== 'reserved2' && !_isIdentityReq) {
      sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${scope.currentMode}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403);
      return true;
    }
    // 管理端专用 v2 接口：带 agent token 的请求一律拒绝，防止 MCP 工具越权访问控制台功能
    // /api/socialV2/initial-prompt 也在这里：它是操作者写给 AI 的"环境背景"，
    // 让 AI 自己读/改等于把控制台的管理输入（以及未来可能写入的其它群信息）交给会话主体。
    const adminOnlyV2Paths = ['/api/socialV2/config', '/api/socialV2/activity', '/api/socialV2/reset', '/api/socialV2/states', '/api/socialV2/wake', '/api/socialV2/retire', '/api/socialV2/initial-prompt'];
    if (req.headers['x-agent-token'] && (adminOnlyV2Paths.includes(url.pathname) || (url.pathname === '/api/socialV2/feedback' && req.method === 'GET') || (url.pathname === '/api/socialV2/tool-log' && req.method === 'GET'))) {
      sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return true;
    }
    // 表情库管理接口只允许控制台（带 agent token 的 v2 工具一律拒绝，防止越权改库）
    if (req.headers['x-agent-token'] && (url.pathname === '/api/stickers' || url.pathname.startsWith('/api/stickers/'))) {
      sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return true;
    }
    // agent token 默认拒绝：MCP 的 v2 工具同时携带 x-console-token 与 x-agent-token，
    // 因此仅靠控制台令牌挡不住 AI。这里改成白名单：只有 AI 真正需要的面放行，
    // 其余（人格/提示词/思考强度/白名单/重启…）一律 403——避免以后新增管理端点时忘记拉黑。
    if (req.headers['x-agent-token']) {
      const agentAllowed = url.pathname === '/api/status'
        || url.pathname.startsWith('/api/socialV2/')
        || url.pathname.startsWith('/api/send/')
        || url.pathname.startsWith('/api/images/')
        || (url.pathname === '/api/video/frames' && req.method === 'GET') // 抽帧只有一个端点（src/console-routes-media-inspect.js:139）；收窄成精确路径，防以后新增 /api/video/* 被顺手放行
        // 图书馆待跟进：只放行「登记」这一种写（端点内还会再挡一次非 add）
        || (url.pathname === '/api/library/followups' && req.method === 'POST')
        // 自我层（C 期）：她只能读、只能往分段里加；锚点的写入在端点内单独挡成 403。
        // 漏了这两条 = 工具注册了但一调就 403，属于"有能力却说没能力"的老坑。
        || url.pathname === '/api/self/read'
        || (url.pathname === '/api/self/edit' && req.method === 'POST')
        // 欲望账本：她主动开口要一件事。只放行 POST 申请；审批仍由桥接的 owner 消息处理。
        || (url.pathname === '/api/desire/request' && req.method === 'POST')
        || url.pathname === '/api/authorize/read';
      if (!agentAllowed) {
        sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
        return true;
      }
    }
    // 只读降级：黑话库/表情库在启动时加载失败时，写接口必须**明确失败**。
    // 旧行为是 save 函数里只打一行日志就 return，而接口照样回 {ok:true}：
    // 控制台显示"✅ 已保存"，实际只改在内存里，重启后全部消失。
    if (req.method !== 'GET') {
      const readonlyStore = (!scope.slangStoreWritable && (url.pathname === '/api/slang'
        || url.pathname === '/api/slang/clear'
        || url.pathname === '/api/slang/extract'
        || url.pathname === '/api/slang/research'
        || url.pathname.startsWith('/api/slang/batch-')
        || url.pathname === '/api/socialV2/slang/submit')) ? '黑话库'
        : (!scope.stickerStoreWritable && (url.pathname === '/api/stickers/sync'
          || url.pathname === '/api/stickers/note'
          || url.pathname === '/api/stickers/remark'
          || url.pathname === '/api/socialV2/sticker-note'
          || url.pathname === '/api/socialV2/sticker-remark'
          || url.pathname === '/api/socialV2/collect-sticker')) ? '表情库'
          : '';
      if (readonlyStore) {
        sendJson({ ok: false, error: `${readonlyStore}处于只读降级状态（启动时加载失败，未覆盖原文件），本次修改不会落盘；请修复 state/ 下的对应文件后重启桥接` }, 503);
        return true;
      }
    }
    if (req.method === 'GET' && url.pathname === '/') {
      // 控制台是单文件页面，改了代码后浏览器若吃缓存会一直看旧界面。
      // no-store 让每次打开/刷新都拿最新版本（这也回答「更新了软件咋刷新最新近况」）。
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
      try {
        res.end(scope.fs.readFileSync(scope.path.join(scope.ROOT, 'public', 'console.html'), 'utf8'));
      } catch {
        res.end('控制台页面缺失：qq-bridge/public/console.html');
      }
      return true;
    }
    // 关系网页面（2026-11-19）：控制台「关系网」页用 iframe 嵌入。
    // 之前只有 `/` 一处托管静态页，其余 public/ 文件一律 404，所以这里单独放行这一个页面；
    // 它仍走上面的控制台令牌校验，且只读（数据由 /api/relations 提供）。
    if (req.method === 'GET' && url.pathname === '/relations.html') {
      // X-Frame-Options 全局是 DENY，但这一页就是要被控制台同源 iframe 嵌入；
      // 仍只允许同源（SAMEORIGIN），外站照样嵌不进来。
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, 'X-Frame-Options': 'SAMEORIGIN' });
      try {
        res.end(scope.fs.readFileSync(scope.path.join(scope.ROOT, 'public', 'relations.html'), 'utf8'));
      } catch {
        res.end('关系网页面缺失：qq-bridge/public/relations.html');
      }
      return true;
    }
    // 居民名册（2026-12-20）：馆里"真实进程小人"的唯一数据源，由 tmp/gen-residents.mjs 定时重写。
    // 之前 public/ 只放行 `/` 与 `/relations.html`，这条 JSON 一直 404，前端 fetchResidents()
    // 只能永远吃构建时内联的那份快照 —— "小人"看着在，其实从构建那一刻就冻住了。
    // 这是"忙碌必须是真的"这件事的地基：没有它，馆里所有活人都是假的。
    // 只读、不写文件，走与其它接口同一套控制台令牌校验。
    if (req.method === 'GET' && url.pathname === '/hall-residents.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
      try {
        res.end(scope.fs.readFileSync(scope.path.join(scope.ROOT, 'public', 'hall-residents.json'), 'utf8'));
      } catch {
        res.end('{"residents":[]}');
      }
      return true;
    }
    // 在场快照（2026-12-24）：3D 展厅"谁真的在屋里"的唯一实时源。
    // 直接透传 state/presence.json 原文（bridge 自己写的 PRESENT / SUSPECT / AWAY 三档），
    // 由前端 stage.html 折叠成"干活/待机/不在"——折叠逻辑放前端是因为样机（file:// 或本地
    // 静态服务）走同一份 stage.html，两边认同一套档名就不会分叉；只认一套的坑已经踩过一次。
    // 只读、不写文件，走与其它接口同一套控制台令牌校验。
    if (req.method === 'GET' && url.pathname === '/hall-presence.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
      try {
        res.end(scope.fs.readFileSync(scope.path.join(scope.ROOT, 'state', 'presence.json'), 'utf8'));
      } catch {
        res.end('{"state":"AWAY","why":"读不到 presence.json"}');
      }
      return true;
    }
    // 展厅的三维运行库（2026-12-24）：srcdoc 的 base 是控制台根，页面里那句
    // `../dist/three-bundle.js` 会解析成 `/dist/three-bundle.js` —— 控制台从来没这条路由，
    // 所以展厅一直是 404 空黑框，不是"数据没接上"那么简单。这里给一条固定别名，
    // 构建脚本 scripts/build-hall-srcdoc.mjs 负责把页面里的相对路径换成占位符再由前端拼令牌。
    // 1.1 MB，必须给 ETag：展厅开厅时会重建 1~2 次 srcdoc，没有 ETag 每次都要重下整包，
    // 重建期间旧请求被 abort，看起来就像"库加载失败"。
    if (req.method === 'GET' && url.pathname === '/hall-assets/three-bundle.js') {
      const fp = scope.path.join('/srv/\', 'agent-data', 'lib3d-runtime', 'dist', 'three-bundle.js');
      try {
        const st = scope.fs.statSync(fp);
        const etag = `W/"${st.size}-${Math.round(st.mtimeMs)}"`;
        // SECURITY_HEADERS 里自带 Cache-Control: no-store，必须剔掉——健壮写法是大小写不敏感地删，
        // 光靠对象字面量再写一个 'cache-control' 会输出两行头，no-store 赢，ETag/缓存全白做。
        const sec = staticSecHeaders(SECURITY_HEADERS);
        if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
          res.writeHead(304, { ...sec, ETag: etag, 'Cache-Control': 'public, max-age=300' });
          res.end();
          return true;
        }
        res.writeHead(200, { ...sec, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', ETag: etag });
        res.end(scope.fs.readFileSync(fp));
      } catch {
        res.writeHead(404, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`console.error('three-bundle.js 读不到：/srv/\agent-data\\lib3d-runtime\\dist\\three-bundle.js');`);
      }
      return true;
    }
    // 控制台自己的三维库（2026-12-24）：原来是内联在 console.html 里的一大段 three.js，
    // 占整个文件的 57%（2016.5 KB → 854.9 KB）。内联等于每次打开控制台都要重新解析 1.1 MB JS，
    // 而且没法缓存。抽成独立文件 + 这条带 ETag 的路由后，第二次打开直接 304。
    // 引用处必须保持同步 <script src>：后面 lib3d 立刻就要用 THREE，不能改成 async/defer。
    if (req.method === 'GET' && url.pathname === '/assets/three-lib3d.js') {
      const fp = scope.path.join(scope.ROOT, 'public', 'three-lib3d.js');
      try {
        const st = scope.fs.statSync(fp);
        const etag = `W/"${st.size}-${Math.round(st.mtimeMs)}"`;
        const sec = staticSecHeaders(SECURITY_HEADERS);
        if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
          res.writeHead(304, { ...sec, ETag: etag, 'Cache-Control': 'public, max-age=300' });
          res.end();
          return true;
        }
        res.writeHead(200, { ...sec, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', ETag: etag });
        res.end(scope.fs.readFileSync(fp));
      } catch {
        res.writeHead(404, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`console.error('three-lib3d.js 读不到：public/three-lib3d.js');`);
      }
      return true;
    }
    // 项目级定时任务看板（2026-12-09）：实现整段在 src/console-routes-trae-tasks.js，只读，不写文件不改 enabled。
    if (await scope.createTraeTasksRoute({ sendJson })(req, url)) return true;
    // 实时模型健康快照（只读，随控制台鉴权）。数据来自事件驱动的 tierHealth，
    // 不是定时探针；只含档位名/健康分/连续成败/是否隔离，不含任何凭证字段。
    // /api/model-health 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 可选性清单（2026-11-24）：给「模型下拉禁用」消费的权威真相源 ────────────
    // 与 /api/model-health.concurrency 的区别：那份只算「并发满没满」，隔离/冷却在另一个
    // map 里（isTierBlocked）。只按 saturated 做禁用，下拉会把正在冷却的档显示成「可选」，
    // 选完立刻 session/model-unavailable；只按档位算又漏判账户级（同厂 2 路被别的档占光）。
    // 三态合成一个 selectable，缺一条下拉就在骗人。纯只读，零写入。
    // /api/model-picker 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 手动解除隔离（2026-12-02 16:40）───────────────────────────────────
    // 为什么需要出口：provider 级隔离只有在「该厂**全部**档位探针都通」时才自动解除
    // （见 releaseTierQuarantine）。魔搭是**按模型**计额度的，一句「当前请求的额度已用尽」
    // 曾被我当成账号级 → 封 provider 到次日 00:05；同厂 Qwen3.5 还有额度，却因
    // GLM-5.2 这一档死透而永远解不开，housekeeping 直接「跳过（blocked）」。
    // 本端点只清内存里的隔离/冷却（可逆、不发外部请求），给「已确认额度回来了」
    // 或「判定写错了」留一条人工纠偏路。
    // /api/model-chain/clear-quarantine 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 手动置隔离（2026-12-02 16:50）：与上面成对 ─────────────────────────
    // 用途：已知某档今天打满（如魔搭 429「当前请求的额度已用尽」），但探针还写着「可用」，
    // 轮换就会一轮轮把它顶回链首。给它一个明确的到期点，代码不用猜。
    // /api/model-chain/quarantine 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）

    // ── 模型链面板（2026-11-15）：只读快照，给控制台「模型链」页 ─────────────
    // 为什么不复用 /api/model-health：那份只有健康分。控制台要回答的三件事——
    // 「链现在长什么样、每个会话落在第几档、每档今日额度还剩多少」——散在
    // model-chain-state.json / quota-monitor.json / 链配置三处，前端拼不出来。
    // 本端点只读文件与内存快照：不触发探针、不改光标、不发任何外部请求。
    // /api/model-chain 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── Trae 多账号签到（2026-11-17）：控制台「模型链」页里看哪个号没签、手动补签 ──
    // 数据：D:/TraeAccounts/accounts.json（0600）+ 官方签到 status 接口，逐号实时问一次并缓存 60s。
    // 安全：token 只在桥接进程内使用，响应只回脱敏 userId（前 4 后 4）与设备号后 4 位，
    // 错误信息也不带 token；agent token 已被上面的白名单默认拒绝，只有控制台能调。
    // ── 人性化（语气训练）面板：GET 只读，POST 才跑批 ─────────────────────
    // 为什么不在 GET 里顺手算：面板 5 秒轮询一次，在 GET 里打分等于每 5 秒烧一遍 CPU。
    // buildDashboard 只读 state/persona-train/*.json，纯文件读，安全可反复调。
    // /api/persona-train 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // 手动「现在跑一次」：后台进程跑，不阻塞 HTTP（打分 + 写报告要几秒）。
    // /api/persona-train/run 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
            // Trae 签到面板（状态 + 手动补签）已整族搬出：src/console-routes-trae-checkin.js（2026-12-15 第三刀）
    if (await scope.createTraeCheckinRoutes({ sendJson, readJsonSafe: scope.readJsonSafe, readBody, log: scope.log })({ req, url })) return true;
    // ── 账号签到总览（2026-11-18）：Qoder / WPS 灵犀 / Loomy 等 ──
    // 全部只读本地状态文件：不代签、不自动探测（真实探测会花额度或触发频控）。
    // Trae 走上面的 /api/trae-checkin（那里能真补签），这里只补其他平台。
    // 华为码道（2026-11-27 不可用）已从本总览摘除，不再显示卡片。
    if (await scope.createAccountsOverviewRoute({ readJsonSafe: scope.readJsonSafe, fs: scope.fs, path: scope.path, log: scope.log, os: scope.os, lingxiPluginAction: scope.lingxiPluginAction, readLingxiAuto: scope.readLingxiAuto, logThrottled: scope.logThrottled, loomyCreditRowsForConsole: scope.loomyCreditRowsForConsole, loomyTodayLocal: scope.loomyTodayLocal, yaml: scope.yaml, sendJson, overviewState: scope.accountsOverviewState })(req, url)) return true;
    // 手动补签（2026-11-19）：灵犀走插件 claim-checkin；MiniMax（2026-11-21）跑签到脚本补三号，均幂等。
    // 手动补签/补领：整段搬出到 src/console-routes-accounts-claim.js（2026-12-13）
    if (await scope.createAccountsClaimRoute({
      readBody, sendJson, log: scope.log, readJsonSafe: scope.readJsonSafe, execFile: scope.execFile, writeLingxiAuto: scope.writeLingxiAuto, lingxiPluginAction: scope.lingxiPluginAction, yaml: scope.yaml, fs: scope.fs,
    })(req, url)) return true;
    // ── 判定回放：这句话会不会被判成「告别」/「攻击」────────
    //
    // 2026-11-22 加的。起因：11-21 18:05「过来亲我一下再走」被判成弱档告别，她记了
    // abandon_cling_hard（伤心+48.3）并进 18 分钟冷淡期。事后想验证修没修好，只有两条路：
    //   ① 跑离线测试（但要自己想起来跑，且测的是源码不是运行中的那份）；
    //   ② 重启桥接（要掐断正在聊的天）。
    // 两条都不合适。这个接口只调**运行中**的那份判定函数，不记账、不发消息、不碰任何状态，
    // 所以随时可问、问多少次都一样。修完同类问题先调它确认，再决定要不要重启。
    //
    // 刻意只读：调 detectAbandon / detectEmotionEvents 两个纯函数，绝不调 apply* 那一侧。
    // /api/console/probe-detect 已搬出：src/console-routes-probe-detect.js（第 44 刀，2026-12-14）
    // 手动补签：body {userId?}，不传=全量。跑 daily-checkin.mjs（单号靠 TRAE_CHECKIN_ONLY）。
    // 9074 活动限流时脚本内部会退避重试 5 次，最坏要等一分钟左右，前端按钮显示「签到中…」。

    // /api/diagnostics/hfapi-models 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 图书馆·资料跟进体检：只读 ──────────────────────────────────────
    // 回答「资料写完以后世界变了没有」：锚点指向的文件/符号还在不在、
    // 绑定的回归还通不通电、open 案例挂了多久、哪些从没被确认过。
    // 默认读上次落账的报告（毫秒级）；?refresh=1 才现算（含全库锚点校验，可能几秒）。
    // 懒加载 + 兜底：脚本缺失或报错只让这个面板空着，绝不连累桥接。
    // /api/console/kb-followup 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 图书馆（library）：只读索引 ────────────────────────────────────
    // 解析 knowledge/ 下各项目卡，给控制台「图书馆」面板：做了哪些项目、
    // 哪些高价值推进还悬着、哪些高风险没收尾。
    // 懒加载 + 兜底：索引脚本缺失或解析报错绝不能连累桥接本身
    // （少一个面板是小事，桥接起不来是 QQ 全挂）。
    // /api/library 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 图书馆·待跟进：手动登记 / 已处理（2026-11-17）─────────────────────
    // 补两个边界：① agent 在聊天里提过、但没落卡也没写日志的建议，正文抓不到，
    // 给控制台一个一键补录口；② 「动过」不能只看标题文字，做完的用手动「已处理」收口。
    // agent token 进不来（上面的白名单默认拒绝），只有控制台能写。
    // /api/library/followups 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 监察组：需要观察几天才知道生没生效的变更（2026-11-17）──────────────
    // 与「待跟进」分工：待跟进催没做的事；监察组管「做完了、等真实消息验证」的。
    // 台账在 state/watchlist.json；agent 用 scripts/watchlist.mjs 登记，控制台可增删改。
    // 写操作只给控制台：agent token 一律拒绝（结论要有人的证据，不许 AI 自己销账）。
    // /api/watchlist 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // /api/watchlist 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 冗余待查清单（2026-11-19）────────────────────────────────────────
    // 只读扫描器的产物（state/redundancy-queue.json）：哪些东西造出来用得少、白占地方。
    // 写操作只允许「标记保留/忽略」和「重扫」，绝不在这里删文件——删不删由人看过清单再决定。
    // /api/redundancy 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // /api/redundancy 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 杂项管家（butler）：只读报告 / 手动跑一次 ────────────────────────
    // 这三个端点都在管理端白名单内（agent token 默认拒绝新增管理端点），
    // POST 还会被上面的 CSRF 中间件强制 application/json + 本机 Origin。
    // 每日开会（2026-11-15）：读 kb-gate 开工时落盘的那份结论，控制台负责展示。
    // /api/daily-brief 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // 杂项管家端点已搬出：src/console-routes-butler.js（2026-12-15 第九刀）
    // execFile 也注进去：run 会真起子进程巡检，模块自己 import 就没法测了。
    if (await scope.createButlerRoutes({
      sendJson, readBody, flushButlerNotification: scope.flushButlerNotification, readJsonSafe: scope.readJsonSafe, STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, execFile: scope.execFile,
    })({ req, url })) return true;
    // ── 控制台管理面板族已搬出（src/console-routes-console-admin.js，第 54 刀 2026-12-15）──
    // health-alerts / token / notify-ai / context / refine-experiences(GET+POST) / refine-rollback：
    // 原本散在本文件四段 if 里（13116 / 13594 / 13797 / 14360），中间夹着别的端点；
    // 它们共用同一批控制台依赖（sendJson / readBody / cfg / STATE_DIR / 经验精炼三件），
    // 散着放等于改一处口径要跳四段。搬出后只剩这一处派发，四段原位各留一句指路。
    // cfg 与 consoleToken 走 getter/setter（都是可变状态，按值注入会把「改了令牌还在用旧值」写进代码），
    // state.sessions / social.silentTurns / dshReady 同理 —— 传引用或 getter，不拷值。
    const consoleAdminRoutes = scope.createConsoleAdminRoutes({
      sendJson, readBody, readJsonBody, readJsonSafe: scope.readJsonSafe, log: scope.log, appendActivity: scope.appendActivity,
      STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, atomicWriteText: scope.atomicWriteText,
      getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
      getConsoleToken: () => scope.consoleToken, setConsoleToken: (t) => { scope.consoleToken = t; },
      modeAllowed: scope.modeAllowed, allowed: scope.allowed, getSessions: () => scope.state.sessions,
      isDshReady: () => scope.dshReady, readRoleState: scope.readRoleState, getSocialV2State: scope.getSocialV2State,
      TOOL_REAL_NAME_LINE: scope.TOOL_REAL_NAME_LINE, closingTools: scope.closingTools, ensureSession: scope.ensureSession,
      getSilentTurns: () => scope.social.silentTurns, deliverPrompt: scope.deliverPrompt,
      resolveExperienceConfig: scope.resolveExperienceConfig, refineExperiences: scope.refineExperiences, listRefineBackups: scope.listRefineBackups, rollbackRefine: scope.rollbackRefine,
    });
    {
      const consoleAdminRoute = consoleAdminRoutes[`${req.method} ${url.pathname}`];
      if (consoleAdminRoute) { await consoleAdminRoute({ req, url }); return true; }
    }
    // 运行时状态与模式端点已搬出：src/console-routes-runtime-state.js（2026-12-15 第八刀）
    // currentMode / lastMode / closedAgentPreset 都是 let，模块里写不了，读写都走回调。
    if (await scope.createRuntimeStateRoutes({
      readRoleState: scope.readRoleState, readActivityTail: scope.readActivityTail, normalizeModeInput: scope.normalizeModeInput, VALID_MODES: scope.VALID_MODES, readJsonSafe: scope.readJsonSafe,
      atomicWriteJson: scope.atomicWriteJson, STATE_DIR: scope.STATE_DIR, unwrap: scope.unwrap, log: scope.log, sendJson, readBody, cfg: scope.cfg, socialV2: scope.socialV2,
      snowlumaHealthSnapshot: scope.snowlumaHealthSnapshot, v2TurnStartAt: scope.v2TurnStartAt, oldestPendingWakeAtV2: scope.oldestPendingWakeAtV2, pendingWakeMaxWaitMs: scope.pendingWakeMaxWaitMs,
      busyReasonV2: scope.busyReasonV2, hasRealInflightV2: scope.hasRealInflightV2, pendingWakeStats: scope.pendingWakeStats, steerStats: scope.steerStats, api: scope.api,
      cleanupSocialForModeChange: scope.cleanupSocialForModeChange, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, drainAllPromptQueues: scope.drainAllPromptQueues,
      reconcileSessionPolicies: scope.reconcileSessionPolicies, setupSleepTimerV2: scope.setupSleepTimerV2, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2,
      getCurrentMode: () => scope.currentMode,
      getClosedAgentPreset: () => scope.closedAgentPreset,
      getDshReady: () => scope.dshReady,
      setCurrentMode: (v) => { scope.currentMode = v; },
      setClosedAgentPreset: (v) => { scope.closedAgentPreset = v; },
      setLastMode: (v) => { scope.lastMode = v; },
    })({ req, url })) return true;
    // /api/role 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/role-mode 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // ── 人格管理 ──────────────────────────────────────────────────────────
    // /api/roles 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/content 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/limit 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/create 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/update 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/rename 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/delete 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）

    // ── 仿真提示词（一代 / 二代各自的预设内置提示词）──────────────────────
    // /api/preset/sim-prompt 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/preset/sim-prompt 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/preset/sim-prompt/backups 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/preset/sim-prompt/restore 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）

    // ── 黑话库管理九端点已搬出（src/console-routes-slang-admin.js，第五十一刀）──
    // 与 src/console-routes-slang.js（她的两把黑话学习工具）不是一回事，别混。
    // slangEntries 是模块级 let 且会被整段替换（filter 结果 / 清空成 []）：
    // 只给 getter 在严格模式下会 TypeError，只按引用注入又会写丢——给一对 getter/setter。
    const slangState = {
      get entries() { return scope.slangEntries; },
      set entries(next) { scope.slangEntries = next; },
      get writable() { return scope.slangStoreWritable; },
    };
    const slangAdminRoutes = scope.createSlangAdminRoutes({
      sendJson, readBody, log: scope.log, cfg: scope.cfg, path: scope.path, ROOT: scope.ROOT, SLANG_STATUS: scope.SLANG_STATUS,
      createSlangEntry: scope.createSlangEntry, saveSlangStore: scope.saveSlangStore, slangState,
      slangWindows: scope.slangWindows, slangExtractionCooldowns: scope.slangExtractionCooldowns, slangSubmitTimes: scope.slangSubmitTimes, slangResearchingIds: scope.slangResearchingIds,
      queueSlangTask: scope.queueSlangTask, runSlangExtraction: scope.runSlangExtraction, runSlangResearch: scope.runSlangResearch,
      readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, invalidateSlangLearnerSession: scope.invalidateSlangLearnerSession,
    });
    {
      const route = slangAdminRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
    // ── 黑话单条子资源（regex 前奏 + 4 个 handler）已搬出（src/console-routes-slang-ids.js，第五十二刀）──
    // 路径是 /api/slang/:id 与 /:id/(confirm|reject)，没有字面量键，故仍是「先算 slangMatch 再分派」；
    // 模块内 route() 返回 true=已处理、false=未命中，未命中继续走后面的端点（原 4 个 if 都不会命中）。
    {
      const slangIdRoutes = scope.createSlangIdRoutes({ sendJson, readBody, log: scope.log, SLANG_STATUS: scope.SLANG_STATUS, saveSlangStore: scope.saveSlangStore, slangState });
      if (await slangIdRoutes({ req, url })) return true;
    }
    // ── 会话查看 ──────────────────────────────────────────────────────────
    // /api/sessions 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 手动回绑会话（2026-11-17）────────────────────────────────────
    // 用途：退役会话属于「不可逆代价」时给一条补救路——把 key 重新指回旧 sessionId，
    // 让下一轮重新续上原上下文。必须走运行态：SIGTERM 收尾会 saveState()，
    // 直接改 sessions.json 会被内存里的旧映射覆盖（已实测）。
    // /api/session/bind 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // 用途：会话里残留的 in-flight turn 卡住（日志反复出现「重连后恢复了进行中的回合」），
    // 或模型只写正文、不再调用任何 QQ 工具时，退役旧会话，下一条消息用全新会话重新挂载
    // preset 与工具集。记忆（socialV2）不丢，只是新会话不带旧上下文。
    // /api/session/retire 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 清理机器会话孤儿（默认试运行，?apply=1 才真归档）──────────────────
    //
    // 2026-10-30：机器一次性会话（黑话学习器、mnemon delegated review 等）作废后
    // 从不回收，实测 253 个会话里只有 19 个被归档，聊天列表被淹没。
    // 增量侧已由 invalidateSlangLearnerSession 改成「作废即归档」；这个端点负责
    // 清理**存量**。
    //
    // 默认只读（返回待归档清单），必须显式带 apply=1 才会真的调 DSH 归档。
    // 归档是可逆的（会话仍在，只是从列表收起），但分批下手前仍建议先看 dry run 结果。
    // 可选：minAgeMs（默认 6 小时）、limit（默认 200）。
    // ── 会话标题对账 + 被换掉的自建会话清扫（2026-11-05）─────────────
    // 两个都是「平时自动跑」的动作，这里开一个手动入口方便排查：
    //   GET /api/sessions/tidy?apply=1&titles=1&superseded=1
    // /api/sessions/tidy 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // /api/sessions/sweep-orphans 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 黑话会话：先摘要入库，再删除（可逆性为零，所以默认只试运行） ─────
    // /api/sessions/purge-slang-agent 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 挂起审批 / 提问 ───────────────────────────────────────────────────
    // /api/pending 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // ── 「要老大定的事」统一收件箱（2026-11-20）─────────────────────────
    // 老大定过：凡是要他看/拍板的事都放控制台，他只看这一处。
    // 由服务端读而不是前端直接拉文件：浏览器没有 state/ 的读取权限，
    // 也不该为了一个角标把 state 目录挂成静态资源。
    // /api/owner-todo 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // /api/owner-todo/done 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // 撤销：勾错一条的成本比多一个接口高——老大手抖点了「已处理」，
    // 那条提醒就再也看不到了，等于静默丢事项。
    // /api/owner-todo/reopen 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // ── 白名单可视化编辑（写 config.json + 热更新内存） ───────────────────
    // 白名单读写（第 64 刀搬出）：读的是内存 cfg，写的是 config.json + 立刻回灌 cfg + 重算会话策略。
    if (scope.createWhitelistRoutes({
      sendJson, readBody, cfg: scope.cfg, ROOT: scope.ROOT, path: scope.path, readConfigObject: scope.readConfigObject,
      normalizeOwnerQQ: scope.normalizeOwnerQQ, atomicWriteJson: scope.atomicWriteJson, reconcileSessionPolicies: scope.reconcileSessionPolicies, log: scope.log
    })({ req, url })) return true;

    // ── 配置热重载（手动：从文件重新读入内存，等价于监听到的文件变更）──
    // 给「只改了 config.json 文件、忘了走 API」的兜底入口；也可用于验证热重载逻辑。
    // 模块级 JSON 请求体读取：主请求处理器里另有局部 readBody，大厅端点（在本函数内）也要用，
    // 所以在此就近声明一个（函数声明会提升到本函数作用域顶部，可安全被下方端点调用）。
    async function readJsonBody(req) {
      return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        const fail = (status, message) => { const e = new Error(message); e.statusCode = status; reject(e); };
        req.on('data', (c) => {
          total += c.length;
          if (total > 1_000_000) { fail(413, '请求体过大'); req.destroy(); return true; }
          chunks.push(c);
        });
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8').trim();
          if (!raw) return resolve({});
          try { resolve(JSON.parse(raw)); } catch { fail(400, 'JSON 解析失败'); }
        });
        req.on('error', (e) => fail(400, e.message));
      });
    }
    // 全程在 DSH 内部、本机工作区里跑，不碰 QQ；这里只做「读档案 / 建房间 / 开一轮」。
    // 桥接自身配置端点已搬出：src/console-routes-bridge-config.js（2026-12-15 第十刀）
    // 三个 let 写点（modelCatalogInFlight / modelSelectionEpoch / stateDirHardened）全走回调。
    if (await scope.createBridgeConfigRoutes({
      reloadConfigIntoMemory: scope.reloadConfigIntoMemory, sendJson, readBody, withTimeout: scope.withTimeout, log: scope.log,
      normalizeReasoningEffort: scope.normalizeReasoningEffort, readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, hardenStateDirAcl: scope.hardenStateDirAcl, unwrap: scope.unwrap,
      manualDirCommand: scope.manualDirCommand, cfg: scope.cfg, modelCatalogErrorLogged: scope.modelCatalogErrorLogged, REASONING_EFFORT_OPTIONS: scope.REASONING_EFFORT_OPTIONS,
      REASONING_EFFORT_DEFAULT: scope.REASONING_EFFORT_DEFAULT, ROOT: scope.ROOT, STATE_DIR: scope.STATE_DIR, fetchModelCatalog: scope.fetchModelCatalog,
      getModelCatalogInFlight: () => scope.modelCatalogInFlight,
      setModelCatalogInFlight: (v) => { scope.modelCatalogInFlight = v; },
      bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; },
      getStateDirHardened: () => scope.stateDirHardened,
      setStateDirHardened: (v) => { scope.stateDirHardened = v; },
    })({ req, url })) return true;
    // ── 控制台访问令牌（可手动修改/生成随机） ─────────────────────────────
    // ── 控制台访问令牌 /api/console/token（第 54 刀已搬出：src/console-routes-console-admin.js）──
    // ── 测试发送消息（强制走白名单校验） ───────────────────────────────────
    // 测试发送（第 66 刀搬出）：四道闸（洗文本 → 出口检查 → 白名单 → 模式）顺序不变。
    // currentMode 是 let 会被改写、bot 定义在一万六千行之后，两个都走 getter。
    if (scope.createTestSendRoutes({
      sendJson, readBody, cfg: scope.cfg, STATE_DIR: scope.STATE_DIR, cleanOutbound: scope.cleanOutbound, guardEgress: scope.guardEgress, allowed: scope.allowed, modeAllowed: scope.modeAllowed,
      buildSdkOutSegments: scope.buildSdkOutSegments, redactKnownTokensOnly: scope.redactKnownTokensOnly, openRecallWindow: scope.openRecallWindow, log: scope.log,
      getCurrentMode: () => scope.currentMode,
      getBot: () => scope.bot
    })({ req, url })) return true;
    // 一代社交配置/状态/关系网（第 65 刀搬出）：5 条端点一次接管，不是自己的一律 return false 交下游。
    if (scope.createSocialLegacyRoutes({
      sendJson, readBody, cfg: scope.cfg, ROOT: scope.ROOT, path: scope.path, readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, log: scope.log,
      social: scope.social, enterActive: scope.enterActive, leaveActive: scope.leaveActive, flushSummaries: scope.flushSummaries,
      buildRelationsGraph: scope.buildRelationsGraph, tierStore: scope.tierStore, axesStore: scope.axesStore, affinityStore: scope.affinityStore
    })({ req, url })) return true;
    // ── 社交关系网（2026-11-19；2026-11-27 补阶梯与关系动态）：只读聚合，供控制台「关系网」页 ──
    // 只读投影：人物/好感来自 emotion.db，关系边来自 person_relation；
    // 阶梯/五轴由 tierStore/axesStore 现算后传入（衰减已算好），接口不写库。
    // ── 她的日记（2026-12-01，只有一本）：控制台「小吉的日常生活 · 日记」页 ──────────
    if (scope.createDiaryRoutes({ sendJson })({ req, url })) return true;
  if (createReviewModelRoutes({ sendJson })({ req, url })) return true;
    if (await scope.createAlbumRoutes({ sendJson, SECURITY_HEADERS, worldDir: scope.worldDir })({ req, url, res })) return true;
    // ── 仿真群友模式（社交引擎）配置 ──────────────────────────────────────
    // ── 后台控制端引导：向指定会话的 DSH agent 投递提醒 ──────────────────
    // ── 后台控制端提醒 /api/console/notify-ai（第 54 刀已搬出：src/console-routes-console-admin.js）──
    // ── 二代仿真模式（reserved2）内部 Agent API ─────────────────────────
    if (!scope.createConsoleRoutesSocialV2AgentImpl) scope.createConsoleRoutesSocialV2AgentImpl = scope.createConsoleRoutesSocialV2Agent({ getModelSelectionEpoch: () => scope.modelSelectionEpoch, setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; }, getDailyBriefRebuildAt: () => scope.dailyBriefRebuildAt, setDailyBriefRebuildAt: (v) => { scope.dailyBriefRebuildAt = v; }, getRoleInjectMaxChars: () => scope.roleInjectMaxChars, setRoleInjectMaxChars: (v) => { scope.roleInjectMaxChars = v; }, modelSelectionEpoch: scope.modelSelectionEpoch, fs: scope.fs, path: scope.path, CREDIT_SNAPSHOT_FILE: scope.CREDIT_SNAPSHOT_FILE, DAILY_BRIEF_FILE: scope.DAILY_BRIEF_FILE, KB_GATE_SCRIPT: scope.KB_GATE_SCRIPT, MODEL_CHAIN_STATE_PATH: scope.MODEL_CHAIN_STATE_PATH, PRESET_BACKUP_DIR: scope.PRESET_BACKUP_DIR, PRESET_NAMES: scope.PRESET_NAMES, QUOTA_MONITOR_PATH: scope.QUOTA_MONITOR_PATH, ROLE_CONTENT_MAX_BYTES: scope.ROLE_CONTENT_MAX_BYTES, ROLE_NAME_MAX: scope.ROLE_NAME_MAX, ROOT: scope.ROOT, SLANG_ARCHIVE_DIR: scope.SLANG_ARCHIVE_DIR, SLANG_SEED_NOTICE: scope.SLANG_SEED_NOTICE, SLANG_SEED_URL: scope.SLANG_SEED_URL, SLANG_STATUS: scope.SLANG_STATUS, SOCIAL_V2_FILE: scope.SOCIAL_V2_FILE, STATE_DIR: scope.STATE_DIR, TOKEN_USAGE_FILE: scope.TOKEN_USAGE_FILE, __dirname: scope.__dirname, acknowledgeMessagesV2: scope.acknowledgeMessagesV2, agentTokenOk: scope.agentTokenOk, allowSlangSubmit: scope.allowSlangSubmit, api: scope.api, appendActivity: scope.appendActivity, appendMemoryV2: scope.appendMemoryV2, applyRoleInjectLimit: scope.applyRoleInjectLimit, applyYesterday: scope.applyYesterday, atomicWriteJson: scope.atomicWriteJson, atomicWriteText: scope.atomicWriteText, backupPresetFile: scope.backupPresetFile, bjDay: scope.bjDay, buildDayTimeline: scope.buildDayTimeline, buildMemeContext: scope.buildMemeContext, buildSlangContext: scope.buildSlangContext, buildTasteLine: scope.buildTasteLine, cancelReplyCheckV2: scope.cancelReplyCheckV2, canonicalV2Key: scope.canonicalV2Key, cfg: scope.cfg, chainRate: scope.chainRate, chatDayOf: scope.chatDayOf, clearAllPendingWakeLeases: scope.clearAllPendingWakeLeases, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, collectors: scope.collectors, computeWakeSafetyV2: scope.computeWakeSafetyV2, concurrencySnapshot: scope.concurrencySnapshot, confirmedSlangListV2: scope.confirmedSlangListV2, createInitialPromptRoutes: scope.createInitialPromptRoutes, createKnowledgeRoutes: scope.createKnowledgeRoutes, createLibraryRoutes: scope.createLibraryRoutes, createMarkReadRoute: scope.createMarkReadRoute, createModelChainRoutes: scope.createModelChainRoutes, createOwnerTodoRoutes: scope.createOwnerTodoRoutes, createProbeDetectRoutes: scope.createProbeDetectRoutes, createPromptRoute: scope.createPromptRoute, createRolePresetRoutes: scope.createRolePresetRoutes, createSessionsRoutes: scope.createSessionsRoutes, createSlangEntry: scope.createSlangEntry, createSlangRoutes: scope.createSlangRoutes, createSocialConfigRoute: scope.createSocialConfigRoute, createSocialReadRoutes: scope.createSocialReadRoutes, createSocialSelfwakeRoutes: scope.createSocialSelfwakeRoutes, createSocialWakeConfigRoute: scope.createSocialWakeConfigRoute, createSocialWakeRoutes: scope.createSocialWakeRoutes, createSocialWindowRoutes: scope.createSocialWindowRoutes, createStateRoutes: scope.createStateRoutes, currentMemeTaste: scope.currentMemeTaste, currentMode: scope.currentMode, currentRoleHint: scope.currentRoleHint, currentRoleHintV2: scope.currentRoleHintV2, dailyBriefRebuildAt: scope.dailyBriefRebuildAt, describePreSleepBlock: scope.describePreSleepBlock, detectAbandon: scope.detectAbandon, detectEmotionEvents: scope.detectEmotionEvents, detectFarewell: scope.detectFarewell, drainAllPromptQueues: scope.drainAllPromptQueues, emotionKeyOf: scope.emotionKeyOf, emotionProactiveFactorV2: scope.emotionProactiveFactorV2, emotionStore: scope.emotionStore, ensureWakeableV2: scope.ensureWakeableV2, execFile: scope.execFile, execFileSync: scope.execFileSync, extractPresetPrefix: scope.extractPresetPrefix, fillSeedMeaning: scope.fillSeedMeaning, forgetAgentToken: scope.forgetAgentToken, formatMemoryV2: scope.formatMemoryV2, formatParticipationV2: scope.formatParticipationV2, formatRemainingMs: scope.formatRemainingMs, getGuardian: scope.getGuardian, getRaccoonUsage: scope.getRaccoonUsage, getSocialV2State: scope.getSocialV2State, harvestThoughtsFromMemoryV2: scope.harvestThoughtsFromMemoryV2, healthSnapshot: scope.healthSnapshot, initialPromptMaxChars: scope.initialPromptMaxChars, initialPrompts: scope.initialPrompts, initialPromptsWritable: scope.initialPromptsWritable, installedPresetYaml: scope.installedPresetYaml, isConversationBusyV2: scope.isConversationBusyV2, isCrossSessionUse: scope.isCrossSessionUse, isOwnerPrivateKey: scope.isOwnerPrivateKey, isPrivateKey: scope.isPrivateKey, isSleepingConfigV2: scope.isSleepingConfigV2, isTierBlocked: scope.isTierBlocked, knownPresetName: scope.knownPresetName, listDayKeys: scope.listDayKeys, listOwnerTodo: scope.listOwnerTodo, listPresetBackups: scope.listPresetBackups, loadConstitution: scope.loadConstitution, loadLibraryIndex: scope.loadLibraryIndex, loadMemeIndex: scope.loadMemeIndex, log: scope.log, lookupSlangSeed: scope.lookupSlangSeed, markOwnerTodoDone: scope.markOwnerTodoDone, markReadCalledKeys: scope.markReadCalledKeys, memeEnabled: scope.memeEnabled, mergeEvidence: scope.mergeEvidence, mergeLocalUsage: scope.mergeLocalUsage, mergeUsage: scope.mergeUsage, modeAllowed: scope.modeAllowed, modelAppliedSessions: scope.modelAppliedSessions, modelChainIndexOf: scope.modelChainIndexOf, modelPickerSnapshot: scope.modelPickerSnapshot, modelProviderQuarantine: scope.modelProviderQuarantine, modelTierCooldown: scope.modelTierCooldown, modelTierFailAt: scope.modelTierFailAt, modelTierQuarantine: scope.modelTierQuarantine, muteStatusText: scope.muteStatusText, normalizeSpeakerIdsV2: scope.normalizeSpeakerIdsV2, noteModelMessagesV2: scope.noteModelMessagesV2, ownerTodoView: scope.ownerTodoView, parseCreditTable: scope.parseCreditTable, pending: scope.pending, pendingSendToolCalls: scope.pendingSendToolCalls, pendingWakeKeys: scope.pendingWakeKeys, pendingWakeSince: scope.pendingWakeSince, pickWakeTriggersV2: scope.pickWakeTriggersV2, preSleepRemainingMs: scope.preSleepRemainingMs, preSleepWaitBlockedV2: scope.preSleepWaitBlockedV2, preSleepWaitMsV2: scope.preSleepWaitMsV2, presetPromptBlockers: scope.presetPromptBlockers, presetPromptWarnings: scope.presetPromptWarnings, presetSourceYaml: scope.presetSourceYaml, presetStatus: scope.presetStatus, providerOf: scope.providerOf, publicSlangEntry: scope.publicSlangEntry, queryArchiveShards: scope.queryArchiveShards, queueSlangTask: scope.queueSlangTask, readConfigObject: scope.readConfigObject, readCredential: scope.readCredential, readDayUsage: scope.readDayUsage, readJsonSafe: scope.readJsonSafe, readPresetPromptText: scope.readPresetPromptText, readRoleContent: scope.readRoleContent, readRoleState: scope.readRoleState, readThroughSeqV2: scope.readThroughSeqV2, reconcileSessionTitles: scope.reconcileSessionTitles, redactKnownTokensOnly: scope.redactKnownTokensOnly, refreshAllDefaultWakeConfigsV2: scope.refreshAllDefaultWakeConfigsV2, refreshGroupMuteV2: scope.refreshGroupMuteV2, renderPresetPromptYaml: scope.renderPresetPromptYaml, reopenOwnerTodo: scope.reopenOwnerTodo, replyTimingV2: scope.replyTimingV2, requestedReadThroughSeqV2: scope.requestedReadThroughSeqV2, resolveConstitutionConfig: scope.resolveConstitutionConfig, resolveEmotionConfig: scope.resolveEmotionConfig, resolveModelChain: scope.resolveModelChain, retireSession: scope.retireSession, reverse: scope.reverse, roleCharStats: scope.roleCharStats, roleFilePath: scope.roleFilePath, roleInjectMaxChars: scope.roleInjectMaxChars, roleSectionReport: scope.roleSectionReport, roleSummaries: scope.roleSummaries, roleWarnings: scope.roleWarnings, runSlangResearch: scope.runSlangResearch, sanitizeRoleName: scope.sanitizeRoleName, saveModelChainState: scope.saveModelChainState, saveSlangStore: scope.saveSlangStore, saveSocialV2State: scope.saveSocialV2State, saveState: scope.saveState, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2, searchSlangSeed: scope.searchSlangSeed, seenForwardIds: scope.seenForwardIds, selfDisplayName: scope.selfDisplayName, selfIdentityTextV2: scope.selfIdentityTextV2, selfUserId: scope.selfUserId, sendToolSucceededSessions: scope.sendToolSucceededSessions, sendWakePromptV2: scope.sendWakePromptV2, sessionEpoch: scope.sessionEpoch, sessionModels: scope.sessionModels, sessionPromises: scope.sessionPromises, setInitialPrompt: scope.setInitialPrompt, setupSleepTimerV2: scope.setupSleepTimerV2, slangEntries: scope.slangEntries, slangSeedStats: scope.slangSeedStats, snapshotOf: scope.snapshotOf, socialV2: scope.socialV2, spawn: scope.spawn, speakGateBlockV2: scope.speakGateBlockV2, state: scope.state, stickerEnabled: scope.stickerEnabled, stickerEntries: scope.stickerEntries, stopRetiredSessionWork: scope.stopRetiredSessionWork, summarizeAndPurgeSlangSessions: scope.summarizeAndPurgeSlangSessions, sweepOrphanMachineSessions: scope.sweepOrphanMachineSessions, sweepOwnerTodo: scope.sweepOwnerTodo, sweepSupersededBridgeSessions: scope.sweepSupersededBridgeSessions, syncStickerLibrary: scope.syncStickerLibrary, tasteCfg: scope.tasteCfg, tasteEnabled: scope.tasteEnabled, tasteSnapshotForPrompt: scope.tasteSnapshotForPrompt, tierQuotaStrikes: scope.tierQuotaStrikes, tiersOfProvider: scope.tiersOfProvider, tokenCanReadSession: scope.tokenCanReadSession, toolCallNames: scope.toolCallNames, turnLeaseNoted: scope.turnLeaseNoted, unreadNewerThanReplyV2: scope.unreadNewerThanReplyV2, unwrap: scope.unwrap, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, v2TurnStartAt: scope.v2TurnStartAt, validateRoleContent: scope.validateRoleContent, validateRoleName: scope.validateRoleName, voiceCfg: scope.voiceCfg, voiceLibrary: scope.voiceLibrary, wakeConfigMissCount: scope.wakeConfigMissCount, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, withFaceImages: scope.withFaceImages, writeRoleContent: scope.writeRoleContent, writeRoleState: scope.writeRoleState });
    if (await scope.createConsoleRoutesSocialV2AgentImpl({ req, url, readBody, sendJson })) return true;
    // 操作者预写的「会话初始提示词」：控制台专用（AI 既读不到也改不了 —— adminOnlyV2Paths）。
    // 内容只在该会话**首次唤醒**（bootstrap）时注入一次，见 buildWakePromptV2。
    // ── 会话初始提示词已搬出（src/console-routes-initial-prompt.js，第四十一刀）──
    if (await scope.createSendBurstRoute({ readBody, groupBudgetSendError: scope.groupBudgetSendError, sendJson, cfg: scope.cfg, pickSendMaxChars: scope.pickSendMaxChars, log: scope.log, applyRepeatGuardV2: scope.applyRepeatGuardV2, tokenCanSendTo: scope.tokenCanSendTo, identityTokenOk: scope.identityTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, currentMode: scope.currentMode, modeAllowed: scope.modeAllowed, shouldBlockSilentReply: scope.shouldBlockSilentReply, cleanOutbound: scope.cleanOutbound, getSocialV2State: scope.getSocialV2State, computeGapsV2: scope.computeGapsV2, sendMessagesV2: scope.sendMessagesV2, resolveReadDelayV2: scope.resolveReadDelayV2, recordSentMessagesV2: scope.recordSentMessagesV2, saveSocialV2State: scope.saveSocialV2State, appendActivity: scope.appendActivity, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, findCjkSpaceWarning: scope.findCjkSpaceWarning, findSplitBoundaryWarning: scope.findSplitBoundaryWarning })(req, url)) return true;
    if (await scope.createSendMessageRoute({ readBody, groupBudgetSendError: scope.groupBudgetSendError, sendJson, cfg: scope.cfg, pickSendMaxChars: scope.pickSendMaxChars, log: scope.log, applyRepeatGuardV2: scope.applyRepeatGuardV2, tokenCanSendTo: scope.tokenCanSendTo, identityTokenOk: scope.identityTokenOk, identityQuotaStatus: scope.identityQuotaStatus, describeIdentityQuota: scope.describeIdentityQuota, selfSpeechElsewhere: scope.selfSpeechElsewhere, noteSelfSpeech: scope.noteSelfSpeech, describeSpeechElsewhere: scope.describeSpeechElsewhere, noteSelfPresence: scope.noteSelfPresence, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, currentMode: scope.currentMode, modeAllowed: scope.modeAllowed, resolveAtTargetV2: scope.resolveAtTargetV2, shouldBlockSilentReply: scope.shouldBlockSilentReply, cleanOutbound: scope.cleanOutbound, computeGapsV2: scope.computeGapsV2, getSocialV2State: scope.getSocialV2State, readThroughSeqV2: scope.readThroughSeqV2, peopleEmotion: scope.peopleEmotion, saveSocialV2State: scope.saveSocialV2State, resolveReplyTargetV2: scope.resolveReplyTargetV2, sendMessagesV2: scope.sendMessagesV2, resolveReadDelayV2: scope.resolveReadDelayV2, recordSentMessagesV2: scope.recordSentMessagesV2, recordServeSuccessFor: scope.recordServeSuccessFor, appendActivity: scope.appendActivity, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, findCjkSpaceWarning: scope.findCjkSpaceWarning, findSplitBoundaryWarning: scope.findSplitBoundaryWarning, noteModelMessagesV2: scope.noteModelMessagesV2, steerStats: scope.steerStats, turnDeliveredSeqs: scope.turnDeliveredSeqs })(req, url)) return true;
    if (await scope.createSentAckRoute({ readBody, sendJson, cfg: scope.cfg, log: scope.log, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, recordSentMessagesV2: scope.recordSentMessagesV2, recordServeSuccessFor: scope.recordServeSuccessFor, appendActivity: scope.appendActivity, tokenCanSendTo: scope.tokenCanSendTo, v2SessionAllowed: scope.v2SessionAllowed, currentMode: scope.currentMode, modeAllowed: scope.modeAllowed, shouldBlockSilentReply: scope.shouldBlockSilentReply, identityTokenOk: scope.identityTokenOk, noteSelfSpeech: scope.noteSelfSpeech, noteSelfPresence: scope.noteSelfPresence })(req, url)) return true;
    if (await scope.createSocialActionDispatcher(scope, { readBody, sendJson })({ req, url })) return true;
    // ── 表情包体系（reserved2） ──────────────────────────────────────
    // ── 「把图给模型看」两端点已搬出（src/console-routes-social-media.js）──
    const socialMediaRoutes = scope.createSocialMediaRoutes({
      sendJson, stickerEnabled: scope.stickerEnabled, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getStickerImageData: scope.getStickerImageData, safeFetchBuffer: scope.safeFetchBuffer, getImageDimensions: scope.getImageDimensions, toModelMedia: scope.toModelMedia,
      mimeFromBuffer: scope.mimeFromBuffer, mimeFromUrl: scope.mimeFromUrl, root: scope.ROOT,
      maxMediaBytes: scope.MAX_MEDIA_BYTES, maxMediaPixels: scope.MAX_MEDIA_PIXELS,
    });
    {
      const mediaRoute = socialMediaRoutes[`${req.method} ${url.pathname}`];
      if (mediaRoute) { await mediaRoute({ req, url }); return true; }
    }
    // ── 表情库四端点已搬出（src/console-routes-social-stickers.js）──────────
    const socialStickerRoutes = scope.createSocialStickerRoutes({
      sendJson, readBody, stickerEnabled: scope.stickerEnabled, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      applyStickerNoteV2: scope.applyStickerNoteV2, setStickerRemarkV2: scope.setStickerRemarkV2, syncStickerLibrary: scope.syncStickerLibrary, formatStickerList: scope.formatStickerList,
      stickerEntries: scope.stickerEntries, stickerSyncedAt: scope.stickerSyncedAt, getCfg: () => scope.cfg, log: scope.log,
      tryReserveForceSync: () => {
        const now = Date.now();
        if (now - scope.lastForcedAgentStickerSync < 10000) return false;
        scope.lastForcedAgentStickerSync = now;
        return true;
      },
    });
    {
      const stickerRoute = socialStickerRoutes[`${req.method} ${url.pathname}`];
      if (stickerRoute) { await stickerRoute({ req, url }); return true; }
    }
    // ── 操作者发送通道（语音/文件，4 个 pathname）已搬出（src/console-routes-send-operator.js，第五十三刀）──
    // 不套会话/模式闸门（操作者可能不在任何会话里），白名单 + 频次预算 + 文件名审计都在模块内。
    // 两个 /api/send/* 别名是 AI 工具入口：带 x-agent-token 一律 403 打回，别改成放行。
    {
      const sendOperatorRoutes = scope.createSendOperatorRoutes({
        sendJson, readBody, log: scope.log, appendActivity: scope.appendActivity, cfg: scope.cfg, parseTargetKey: scope.parseTargetKey, modeAllowed: scope.modeAllowed,
        getCurrentMode: () => scope.currentMode,
        voiceCfg: scope.voiceCfg, resolveVoicePathForOperator: scope.resolveVoicePathForOperator, resolveAudioProcessing: scope.resolveAudioProcessing, inspectAudio: scope.inspectAudio, describeAudio: scope.describeAudio,
        voiceBudgetCheck: scope.voiceBudgetCheck, sendVoiceV2: scope.sendVoiceV2, voiceBudgetCommit: scope.voiceBudgetCommit, verifyVoiceMessageSent: scope.verifyVoiceMessageSent,
        fileCfg: scope.fileCfg, resolveFilePathForOperator: scope.resolveFilePathForOperator, inspectSendFile: scope.inspectSendFile, sanitizeSendFileName: scope.sanitizeSendFileName,
        fileBudgetCheck: scope.fileBudgetCheck, sendFileV2: scope.sendFileV2, fileBudgetCommit: scope.fileBudgetCommit, verifyFileUploadedV2: scope.verifyFileUploadedV2, formatBytes: scope.formatBytes,
        basename: scope.path.basename,
      });
      const route = sendOperatorRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }

    // ── 语音发送（AI 通道：reserved2 + agent token，只能发自己那个会话） ────
    // ── 媒体外发族已搬出（src/console-routes-media-send.js）──────────────
    // 语音 / 文件 / 收藏表情 / 好恶账本 / 表情审美 / 画图 / 动图 / 发图 / 本地表情，共 11 个端点。
    // imageGenTimes、videoJobs 是共享 Map，必须按引用注入（模块内 new 会让限频与任务查询失效）。
    const mediaSendRoutes = scope.createMediaSendRoutes({
      sendJson, readBody, log: scope.log, appendActivity: scope.appendActivity, getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
      groupBudgetSendError: scope.groupBudgetSendError, shouldBlockSilentReply: scope.shouldBlockSilentReply, tokenCanSendTo: scope.tokenCanSendTo, agentTokenOk: scope.agentTokenOk,
      v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, modeAllowed: scope.modeAllowed, allowed: scope.allowed,
      getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, resolveReplyTargetV2: scope.resolveReplyTargetV2, recordSentMessagesV2: scope.recordSentMessagesV2,
      voiceCfg: scope.voiceCfg, resolveSpeakEmotion: scope.resolveSpeakEmotion, resolveVoicePathForV2: scope.resolveVoicePathForV2, voiceBudgetCheck: scope.voiceBudgetCheck, sendVoiceForV2: scope.sendVoiceForV2, sendWakePromptV2: scope.sendWakePromptV2,
      fileCfg: scope.fileCfg, resolveFilePathForV2: scope.resolveFilePathForV2, inspectSendFile: scope.inspectSendFile, sanitizeSendFileName: scope.sanitizeSendFileName,
      fileBudgetCheck: scope.fileBudgetCheck, sendFileV2: scope.sendFileV2, fileBudgetCommit: scope.fileBudgetCommit, recordFileSentV2: scope.recordFileSentV2, verifyFileUploadedV2: scope.verifyFileUploadedV2,
      stickerEnabled: scope.stickerEnabled, resolveAtTargetV2: scope.resolveAtTargetV2, sendStickerV2: scope.sendStickerV2,
      tasteEnabled: scope.tasteEnabled, tasteCfg: scope.tasteCfg, tasteStore: scope.tasteStore, currentMemeTaste: scope.currentMemeTaste, loadMemeIndex: scope.loadMemeIndex,
      generateImageViaAgnes: scope.generateImageViaAgnes, resolveRefImageFromMessage: scope.resolveRefImageFromMessage, generateGifV2: scope.generateGifV2, generateVideoGifV2: scope.generateVideoGifV2,
      beginVideoGifJob: scope.beginVideoGifJob, videoJobs: scope.videoJobs, videoJobView: scope.videoJobView, imageGenTimes: scope.imageGenTimes,
      sendPhotoFileV2: scope.sendPhotoFileV2, deliverGeneratedImageV2: scope.deliverGeneratedImageV2, STATE_DIR: scope.STATE_DIR, groupImageGate: scope.groupImageGate,
      memeEnabled: scope.memeEnabled, pickSendMaxChars: scope.pickSendMaxChars, cleanOutbound: scope.cleanOutbound, sendBurstToQQ: scope.sendBurstToQQ, sendMemeV2: scope.sendMemeV2,
      inspectAudio: scope.inspectAudio, describeAudio: scope.describeAudio, ttsConfig: scope.ttsConfig, synthesize: scope.synthesize, cleanupSynth: scope.cleanupSynth, guardEgress: scope.guardEgress, parseSentiment: scope.parseSentiment, truncateText: scope.truncateText,
    });
    {
      const msRoute = mediaSendRoutes[`${req.method} ${url.pathname}`] || mediaSendRoutes[`* ${url.pathname}`];
      if (msRoute) { await msRoute({ req, url }); return true; }
    }

    // ── 造表情 + 收藏表情已搬出（src/console-routes-social-meme-make.js）──
    const socialMemeMakeRoutes = scope.createSocialMemeMakeRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getMode: () => scope.currentMode, groupBudgetSendError: scope.groupBudgetSendError,
      memeJobs: scope.memeJobs, pruneMemeJobs: scope.pruneMemeJobs, saveMemeJobs: scope.saveMemeJobs, runMemeJobV2: scope.runMemeJobV2,
      stickerEnabled: scope.stickerEnabled, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, collectStickerV2: scope.collectStickerV2,
      getCfg: () => scope.cfg, log: scope.log, appendActivity: scope.appendActivity,
    });
    {
      const mmRoute = socialMemeMakeRoutes[`${req.method} ${url.pathname}`];
      if (mmRoute) { await mmRoute({ req, url }); return true; }
    }


    // ── 本地表情库：浏览/检索（qq_list_memes）────────────────────────
    // 与 /api/socialV2/stickers（QQ 收藏表情）是两套独立资源，别混。
    // ── 本地表情库三端点已搬出（src/console-routes-social-memes.js）──────
    const socialMemeRoutes = scope.createSocialMemeRoutes({
      sendJson, readBody, memeEnabled: scope.memeEnabled, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      loadMemeIndex: scope.loadMemeIndex, pickMeme: scope.pickMeme, searchMemes: scope.searchMemes, memePublicView: scope.memePublicView, saveMemeV2: scope.saveMemeV2, fetchMemeV2: scope.fetchMemeV2,
      getCfg: () => scope.cfg, log: scope.log,
    });
    {
      const memeRoute = socialMemeRoutes[`${req.method} ${url.pathname}`];
      if (memeRoute) { await memeRoute({ req, url }); return true; }
    }


    // ── 语音库列表 + QQ 表情检索已搬出（src/console-routes-social-voice-face.js）──
    const socialVoiceFaceRoutes = scope.createSocialVoiceFaceRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      voiceCfg: scope.voiceCfg, listAudioFiles: scope.listAudioFiles, inspectAudio: scope.inspectAudio, describeAudio: scope.describeAudio, searchFaces: scope.searchFaces, getFaceTable: scope.getFaceTable,
    });
    {
      const vfRoute = socialVoiceFaceRoutes[`${req.method} ${url.pathname}`];
      if (vfRoute) { await vfRoute({ req, url }); return true; }
    }

    // 2026-12-14（第四十二刀）：管理端表情库四端点搬进 src/console-routes-stickers-admin.js。
    // stickerEntries / stickerSyncedAt / stickerStoreWritable 都是 let（会被整体重赋值/翻转），
    // 所以注入 getter 而不是值。
    const stickersAdminRoutes = scope.createStickersAdminRoutes({
      sendJson, readBody, getCfg: () => scope.cfg,
      syncStickerLibrary: scope.syncStickerLibrary, formatStickerList: scope.formatStickerList,
      getStickerEntries: () => scope.stickerEntries,
      getStickerSyncedAt: () => scope.stickerSyncedAt,
      getStickerStoreWritable: () => scope.stickerStoreWritable,
      applyStickerNoteV2: scope.applyStickerNoteV2, setStickerRemarkV2: scope.setStickerRemarkV2,
    });
    {
      const route = stickersAdminRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }

    // 2026-12-14（第四十三刀）：控制台情绪聚合（296 行只读）搬进 src/console-routes-emotion-console.js。
    // 两个 let 状态走 accessor：__peerResidualCache 会被模块**写回**（60s 缓存），只给 getter 会在
    // 严格模式下直接 TypeError；legacyBackendReady 只读但会随后端可用性变化。
    const emotionConsoleRoutes = scope.createEmotionConsoleRoutes({
      AFFINITY_HISTORY_FILE: scope.AFFINITY_HISTORY_FILE, AXIS_META: scope.AXIS_META, EMOTION_FILE: scope.EMOTION_FILE, SHARED_EMOTION_KEY: scope.SHARED_EMOTION_KEY, STATE_DIR: scope.STATE_DIR,
      cfg: scope.cfg, fs: scope.fs, path: scope.path, socialV2: scope.socialV2, legacyDb: scope.legacyDb,
      affinityShadow: scope.affinityShadow, affinityStore: scope.affinityStore, axesStore: scope.axesStore, axisSelfEval: scope.axisSelfEval, emotionShadow: scope.emotionShadow, peopleEmotion: scope.peopleEmotion, tierStore: scope.tierStore, tierVerifier: scope.tierVerifier,
      composeAttitudeScore: scope.composeAttitudeScore, intimacyCurrentOfV2: scope.intimacyCurrentOfV2, intimacyDetailOfV2: scope.intimacyDetailOfV2, projectPeerEmotion: scope.projectPeerEmotion, rankAffinityRows: scope.rankAffinityRows,
      resolveAffinityConfig: scope.resolveAffinityConfig, resolveIntimacyEmotionConfig: scope.resolveIntimacyEmotionConfig, resolvePeerStateConfig: scope.resolvePeerStateConfig, resolveSemanticConfig: scope.resolveSemanticConfig, sendJson,
      get __peerResidualCache() { return scope.__peerResidualCache; },
      set __peerResidualCache(v) { scope.__peerResidualCache = v; },
      get legacyBackendReady() { return scope.legacyBackendReady; },
    });
    {
      const route = emotionConsoleRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }

    // ── 管理端表情库四端点已搬出（src/console-routes-stickers-admin.js，第四十二刀）──
    if (await scope.createWaitRoute({ readBody, sendJson, tokenCanReadSession: scope.tokenCanReadSession, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, socialV2: scope.socialV2, getSocialV2State: scope.getSocialV2State, readThroughSeqV2: scope.readThroughSeqV2, cfg: scope.cfg, canonicalV2Key: scope.canonicalV2Key, MAX_WAITS_PER_TURN_DEFAULT: scope.MAX_WAITS_PER_TURN_DEFAULT, turnWaitCounts: scope.turnWaitCounts, TURN_WAIT_COUNT_TTL_MS: scope.TURN_WAIT_COUNT_TTL_MS, logThrottled: scope.logThrottled, closingTools: scope.closingTools, activeWaits: scope.activeWaits, ACTIVE_WAIT_LEASE_MS: scope.ACTIVE_WAIT_LEASE_MS, suggestQuietMsV2: scope.suggestQuietMsV2, cancelReplyCheckV2: scope.cancelReplyCheckV2, isPrivateKey: scope.isPrivateKey, sleep: scope.sleep, currentMode: scope.currentMode, getCurrentMode: () => scope.currentMode, preSleepWaitMsV2: scope.preSleepWaitMsV2, preSleepWaitBlockedV2: scope.preSleepWaitBlockedV2, residentBudgetV2: scope.residentBudgetV2, saveSocialV2State: scope.saveSocialV2State, noteModelMessagesV2: scope.noteModelMessagesV2 })(req, url, res)) return true;
    // ── 诊断 / 转发 / 控制台账本族已搬出（src/console-routes-diagnostics.js）──
    const diagnosticsRoutes = scope.createDiagnosticsRoutes({
      sendJson, readBody, log: scope.log, getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
      agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, modeAllowed: scope.modeAllowed, allowed: scope.allowed,
      getFeedbackTimes: () => scope.feedbackTimes,
      readToolLog: scope.readToolLog, readFeedbackEntries: scope.readFeedbackEntries, appendFeedbackEntry: scope.appendFeedbackEntry,
      toolLogFile: scope.TOOL_LOG_FILE, feedbackFile: scope.FEEDBACK_FILE, atomicWriteJson: scope.atomicWriteJson,
      appendActivity: scope.appendActivity, truncateText: scope.truncateText,
      getSocialV2State: scope.getSocialV2State, readThroughSeqV2: scope.readThroughSeqV2, resolveReplyInfo: scope.resolveReplyInfo, formatForwardResponse: scope.formatForwardResponse,
      botRaw: (action, params) => scope.bot.raw(action, params),
      botRequest: (action, params) => scope.bot.request(action, params),
      onebotHttpAction: scope.onebotHttpAction, seenForwardIds: scope.seenForwardIds, fetchMediaData: scope.fetchMediaData,
      tokenLedger: scope.tokenLedger, priceTable: scope.priceTable, readAccountState: scope.readAccountState,
      // balanceGuardReader 可能未声明（极早期路径），typeof 检查后传 undefined，
      // 模块内会退回 readAccountState 默认路径。
      balanceGuardReader: (typeof scope.balanceGuardReader === 'function') ? scope.balanceGuardReader : undefined,
    });
    {
      const diagRoute = diagnosticsRoutes[`${req.method} ${url.pathname}`];
      if (diagRoute) { await diagRoute({ req, url }); return true; }
      // /api/tokens/* 的未知子路径：仍按「控制台专用」处理（带 agent token 403，其余 404），
      // 与搬出前一致 —— 不能让 agent 从 404/403 的差异里嗅出哪些子路径存在。
      if (url.pathname.startsWith('/api/tokens/')) {
        if (req.headers['x-agent-token']) { sendJson({ ok: false, error: '该接口仅控制台可用' }, 403); return true; }
        sendJson({ ok: false, error: 'not found' }, 404);
        return true;
      }
    }
    // ── 宪法（L0）：只读端点，唯一用途是让她自己查到全文 ──────────
    // 这里刻意**只实现 GET**：宪法没有任何 agent 可调的写端点，
    // 写入只能走 scripts/admin.js（管理员令牌 + 哈希链审计）。
    // ── 宪法只读已搬出（src/console-routes-social-window.js，第四十刀）──
    // ── 内在三本账（经验/自我/欲望）已搬出（src/console-routes-self-ledger.js）──
    const selfLedgerRoutes = scope.createSelfLedgerRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getCfg: () => scope.cfg, stateDir: scope.STATE_DIR,
      redactKnownTokensOnly: scope.redactKnownTokensOnly, experienceScope: scope.EXPERIENCE_SCOPE, selfSections: scope.SELF_SECTIONS,
      resolveExperienceConfig: scope.resolveExperienceConfig, addExperience: scope.addExperience, recallExperiences: scope.recallExperiences, listExperiences: scope.listExperiences,
      removeExperience: scope.removeExperience, applyRevise: scope.applyRevise, proposeRevise: scope.proposeRevise, markExperienceNoInject: scope.markExperienceNoInject,
      loadExperiences: scope.loadExperiences, effectiveMaxItems: scope.effectiveMaxItems, setCapacity: scope.setCapacity,
      loadSelf: scope.loadSelf, setAnchor: scope.setAnchor, editSelf: scope.editSelf, removeSelf: scope.removeSelf,
      findKeyByAgentToken: scope.findKeyByAgentToken, parseDesireText: scope.parseDesireText, createDesire: scope.createDesire, findLeaseByDesire: scope.findLeaseByDesire,
      askDesire: scope.askDesire, recordRequest: scope.recordRequest, availableDesires: scope.availableDesires,
    });
    {
      const ledgerRoute = selfLedgerRoutes[`${req.method} ${url.pathname}`];
      if (ledgerRoute) { await ledgerRoute({ req, url }); return true; }
    }
    // ── 学习闭环四端点已搬出（src/console-routes-social-study.js）──
    const socialStudyRoutes = scope.createSocialStudyRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getCfg: () => scope.cfg, stateDir: scope.STATE_DIR,
      resolveLearningConfig: scope.resolveLearningConfig, redactKnownTokensOnly: scope.redactKnownTokensOnly,
      addLearning: scope.addLearning, recallLearning: scope.recallLearning, listLearning: scope.listLearning, removeLearning: scope.removeLearning, gaps: scope.gaps,
    });
    {
      const studyRoute = socialStudyRoutes[`${req.method} ${url.pathname}`];
      if (studyRoute) { await studyRoute({ req, url }); return true; }
    }

    // ── 人生线 + 日记原文七端点已搬出（src/console-routes-social-life.js）──
    const socialLifeRoutes = scope.createSocialLifeRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, log: scope.log,
      getCfg: () => scope.cfg, stateDir: scope.STATE_DIR,
      redactKnownTokensOnly: scope.redactKnownTokensOnly,
      resolveLifeConfig: scope.resolveLifeConfig, addEpisode: scope.addEpisode, listEpisodes: scope.listEpisodes, recallLife: scope.recallLife, touchLife: scope.touchLife, parseCues: scope.parseCues,
      listChapters: scope.listChapters, buildOverviewBlock: scope.buildOverviewBlock, lifeStats: scope.lifeStats, lifeGaps: scope.lifeGaps, removeEpisode: scope.removeEpisode,
      diarySceneOfKey: scope.diarySceneOfKey, diaryTodaySH: scope.diaryTodaySH, isPureCorrectionText: scope.isPureCorrectionText, checkDiaryQuotes: scope.checkDiaryQuotes,
      rejectDiaryAttr: scope.rejectDiaryAttr, appendSceneDiary: scope.appendSceneDiary, recordDiaryProvenance: scope.recordDiaryProvenance, drainProvenanceOutbox: scope.drainProvenanceOutbox,
      readSceneDay: scope.readSceneDay, searchSceneDiary: scope.searchSceneDiary, recentSceneDiary: scope.recentSceneDiary, listSceneDays: scope.listSceneDays,
    });
    {
      const lifeRoute = socialLifeRoutes[`${req.method} ${url.pathname}`];
      if (lifeRoute) { await lifeRoute({ req, url }); return true; }
    }
    // ── 自主只读观测七端点已搬出（src/console-routes-autonomous.js，第五十刀）──
    // 全族只读：不写 audit.jsonl、不碰总闸、不触发自主动作；异常一律降级返回而不是 500。
    const autonomousRoutes = scope.createAutonomousRoutes({
      sendJson, readBody, fs: scope.fs, path: scope.path, STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, cfg: scope.cfg,
      resolveViewConfig: scope.resolveViewConfig, buildView: scope.buildView, RESOURCE_STATES: scope.RESOURCE_STATES, buildResourceView: scope.buildResourceView,
      classifyResource: scope.classifyResource, readResourceSnapshot: scope.readResourceSnapshot, readArtifact: scope.readArtifact, latestDiaryFile: scope.latestDiaryFile,
      readPermissionQueue: scope.readPermissionQueue, decidePermission: scope.decidePermission, runLayeredRegression: scope.runLayeredRegression,
    });
    {
      const route = autonomousRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
    // ── 自主进化观测（控制台只读聚合）：宪法 / 经验 / 人格 / 审计 / 活跃度 ──
    if (await scope.createEvolutionRoutes({ cfg: scope.cfg, STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, tasteStore: scope.tasteStore, tasteCfg: scope.tasteCfg, peopleEmotion: scope.peopleEmotion, readRoleState: scope.readRoleState, roleFilePath: scope.roleFilePath, sendJson })(req, url)) return true;
    // ── 情绪系统运行状况（只读聚合，控制台展示用；与 DSH /api/emotion 同数据源、同字段）────
    // ── 控制台情绪聚合已搬出（src/console-routes-emotion-console.js，第四十三刀）──
    // ── 家会话上下文水位 + 经验精炼预览/精炼/回滚 4 条（第 54 刀已搬出：src/console-routes-console-admin.js）──
    // 2026-12-13：memory 六端点（stats/append/update/query/remove/clear）整族搬进
    // src/console-routes-social-memory.js（第十刀）。依赖全部注入，行为逐字保留。
    if (await scope.createMemoryRoutes({
    readBody, sendJson, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
    getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State, appendMemoryV2: scope.appendMemoryV2, formatMemoryV2: scope.formatMemoryV2,
    experienceConfig: () => scope.resolveExperienceConfig(scope.cfg),
    forgetConfig: () => scope.resolveForgetConfig(scope.cfg),
    readInjectStats: scope.readInjectStats, loadExperiences: scope.loadExperiences, effectiveMaxItems: scope.effectiveMaxItems,
    decayTopics: scope.decayTopics, decayImpressions: scope.decayImpressions, reinforceMemory: scope.reinforceMemory, isImpressionDueForReinforcement: scope.isImpressionDueForReinforcement,
    splitTraitText: scope.splitTraitText, redactKnownTokensOnly: scope.redactKnownTokensOnly, stateDir: scope.STATE_DIR,
    })({ req, url })) return true;
    // 跨窗口传话（2026-11-01 老大：让小吉能主动给另一个窗口留带信/提醒）
    // ── 跨窗带信已搬出（src/console-routes-social-window.js，第四十刀）──


    if (req.method === 'POST' && url.pathname === '/api/authorize/read') {
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const token = String(body.token ?? '').trim();
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
      if (!token || !scope.agentTokenOk(key, token)) {
        // 空 token 一律拒绝：该端点对 agent 流量开放（见 startConsoleServer 里的
        // agent 白名单），而 MCP 的 agentApi 总是带着真实控制台令牌，
        // 所以「不传 token 就跳过校验」等于把它变成免鉴权端点。
        sendJson({ ok: false, error: token ? 'agent token 无效' : '缺少会话令牌；旧只读工具在需要令牌的模式下不可用，请改用带会话令牌的 v2 读工具' }, 403);
        return true;
      }
      const kind = keyMatch[1];
      const id = Number(keyMatch[2]);
      if (!Number.isFinite(id) || id <= 0 || !scope.modeAllowed(key, kind, id, scope.cfg, scope.currentMode)) {
        sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
        return true;
      }
      sendJson({ ok: true, key });
      return true;
    }
    // ── 图片/表情查询端点（MCP qq_get_message_images 走这里） ────────────
            // 图片按需读取 / 视频抽帧已整族搬出：src/console-routes-media-inspect.js（2026-12-15 第六刀）
    if (await scope.createMediaInspectRoutes({
      sendJson, log: scope.log, v2ToolEnabled: scope.v2ToolEnabled, agentTokenOk: scope.agentTokenOk, modeAllowed: scope.modeAllowed, findMessageMedia: scope.findMessageMedia, fetchMediaData: scope.fetchMediaData,
      autoRememberViewed: scope.autoRememberViewed, pickBestVideoMedia: scope.pickBestVideoMedia, videoMediaToImageParts: scope.videoMediaToImageParts, cacheModelMedia: scope.cacheModelMedia,
      getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
    })({ req, url })) return true;

    // ── 视频抽帧端点（MCP qq_get_message_video_frames 走这里） ──────────


    // ── 统一发送端点（/api/send/group|private|reply）已搬出（src/console-routes-send-unified.js，第五十三刀下半）──
    // 五道闸（模式/token/目标/内容/限频）全在模块里；currentMode 与 socialV2.paused 传的是 getter，
    // 不是值拷贝。st/now 在 try 外声明这条结构约束也在模块里，别把 catch 的回滚额度改没了。
    {
      const sendUnifiedRoutes = scope.createSendUnifiedRoutes({
        sendJson, readBody, log: scope.log, appendActivity: scope.appendActivity, cfg: scope.cfg, unquoteJsonString: scope.unquoteJsonString,
        getCurrentMode: () => scope.currentMode,
        isPaused: () => scope.socialV2.paused,
        tokenCanSendTo: scope.tokenCanSendTo, v2ToolEnabled: scope.v2ToolEnabled, shouldBlockSilentReply: scope.shouldBlockSilentReply, modeAllowed: scope.modeAllowed,
        resolveAtTargetV2: scope.resolveAtTargetV2, getSocialV2State: scope.getSocialV2State, resolveReplyTargetV2: scope.resolveReplyTargetV2, pickSendMaxChars: scope.pickSendMaxChars,
        cleanOutbound: scope.cleanOutbound, sanitizeOutgoingBubbles: scope.sanitizeOutgoingBubbles, applyRepeatGuardV2: scope.applyRepeatGuardV2,
        sendMessagesV2: scope.sendMessagesV2, recordSentMessagesV2: scope.recordSentMessagesV2, saveSocialV2State: scope.saveSocialV2State, scheduleReplyCheckV2: scope.scheduleReplyCheckV2,
      });
      const route = sendUnifiedRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
    // ── 清除上下文 / 清空工作区 ──────────────────────────────────────────
    // 会话生命周期端点已搬出：src/console-routes-session-lifecycle.js（2026-12-15 第七刀）
    // sessionEpoch 是 let，模块里写不了，只能由这边传自增回调进去。
    if (await scope.createSessionLifecycleRoutes({
      readBody, sendJson, isOwnerPrivateKey: scope.isOwnerPrivateKey, markRetiredSessionTitle: scope.markRetiredSessionTitle, cancelPendingEntry: scope.cancelPendingEntry,
      drainPromptQueue: scope.drainPromptQueue, cancelSocialTimers: scope.cancelSocialTimers, clearSocialV2Timers: scope.clearSocialV2Timers, dropPendingWakeKey: scope.dropPendingWakeKey, saveSocialV2State: scope.saveSocialV2State,
      drainAllPromptQueues: scope.drainAllPromptQueues, cancelAllSocialTimers: scope.cancelAllSocialTimers, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, log: scope.log, forgetAgentToken: scope.forgetAgentToken,
      saveState: scope.saveState, withTimeout: scope.withTimeout, canArchiveSession: scope.canArchiveSession, unwrap: scope.unwrap,
      reverse: scope.reverse, sendToolSucceededSessions: scope.sendToolSucceededSessions, pendingSendToolCalls: scope.pendingSendToolCalls, v2TurnStartAt: scope.v2TurnStartAt, turnLeaseNoted: scope.turnLeaseNoted,
      toolCallNames: scope.toolCallNames, pending: scope.pending, queued: scope.queued, queuedHintAt: scope.queuedHintAt, sessionPromises: scope.sessionPromises, slangWindows: scope.slangWindows,
      slangExtractionCooldowns: scope.slangExtractionCooldowns, slangSubmitTimes: scope.slangSubmitTimes, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, markReadCalledKeys: scope.markReadCalledKeys,
      wakeConfigMissCount: scope.wakeConfigMissCount, modelAppliedSessions: scope.modelAppliedSessions, collectors: scope.collectors, messageMediaStore: scope.messageMediaStore, seenForwardIds: scope.seenForwardIds,
      CONVERSATION_TOKENS: scope.CONVERSATION_TOKENS, KNOWN_AGENT_TOKENS: scope.KNOWN_AGENT_TOKENS,
      state: scope.state, social: scope.social, socialV2: scope.socialV2, api: scope.api,
      DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, STATE_DIR: scope.STATE_DIR, ACTIVITY_LOG: scope.ACTIVITY_LOG,
      bumpSessionEpoch: () => { scope.sessionEpoch += 1; },
    })({ req, url })) return true;
    // ── 重启桥接（守护模式下 5 秒后自动拉起） ──────────────────────────────
            // 重启桥接已搬出：src/console-routes-restart.js（2026-12-15 第四刀）
    if (await scope.createRestartRoute({ sendJson, log: scope.log, stateDir: scope.STATE_DIR, saveState: scope.saveState, saveSocialV2State: scope.saveSocialV2State, disposeAllSync: scope.disposeAllSync, releaseLock: scope.releaseLock })({ req, url })) return true;

  return false;
}
