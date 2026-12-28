// 2026-12-27 从 console-route-table.js 搬出：原 handleConsoleRouteChainInner（785 行）按语义切段后，
// 本文件承载其中「守卫、静态页与 hall 资源段」。段函数协议与搬出前一致：命中已处理 return true，未命中 return false。
// 拆模块是为了同时满足 size 闸（单函数有效行 ≥100 即红）与 file-cap 闸（单文件行数上限）。
import { ifNoneMatchHits, staticSecHeaders } from '../http/static-asset.js';

async function guardAgentTokenAndStores(scope, ctx) {
  const { req, sendJson, url } = ctx;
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
  return false;
}

async function serveConsoleStaticPages(scope, ctx) {
  const { SECURITY_HEADERS, req, res, url } = ctx;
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
  return false;
}

async function serveHallAssets(scope, ctx) {
  const { SECURITY_HEADERS, req, res, url } = ctx;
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
        const buf = scope.fs.readFileSync(fp);
        res.writeHead(200, { ...sec, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', ETag: etag });
        res.end(buf);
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
        const buf = scope.fs.readFileSync(fp);
        res.writeHead(200, { ...sec, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', ETag: etag });
        res.end(buf);
      } catch {
        res.writeHead(404, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`console.error('three-lib3d.js 读不到：public/three-lib3d.js');`);
      }
      return true;
    }
  return false;
}

export const staticDispatchers = [guardAgentTokenAndStores, serveConsoleStaticPages, serveHallAssets];
