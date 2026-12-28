// QQ 桥接安全硬边界：只允许 QQ MCP 工具与少量无害模型侧工具。
//
// 本文件是 qq-agent-presets bundle 里的**唯一权威实现**，由 qq-chat / qq-chat-v2 两个
// agent preset 的 qq-tool-restrict 行共同引用（dsh/agent-presets/<preset>/qq-tool-restrict.mjs
// 只是个 re-export 壳，避免出现两份会漂移的实现）。
//
// 为什么引用方式是「包名/子路径」而不是 `./qq-tool-restrict.mjs`（DSH 0.1.7 的机制变化）：
//   0.1.5 的 preset 是 ~/.dsh/.agent-presets/<preset>/ 目录，相对名按 preset 目录解析；
//   0.1.7 的 preset 变成一条 loader 行，子行 name 按**声明它的 loader 上下文**
//   （= profile 目录 file:///…/.dsh/profiles/<profile>/）解析，因此 `./x.mjs` 会去找
//   profile 根目录下的文件（不存在）。bundle patch 文件只对 insert 行自己的 name 做
//   「相对 patch 文件锚定」（dsh-app-boot 的 anchorInsertedPluginNames），不会走进
//   preset 行的 config.plugins —— 所以守卫只能用**从 profile 目录可解析的裸说明符**。
//   该包以 link: 依赖注册在 profile package.json，node_modules junction 由
//   scripts/setup-dsh.mjs（或 dsh-super-injector 的 dev_heal_links）维护：
//   不写死任何绝对路径，仓库搬家后重建链接即可。
// 作用：
//  1) 用 tools.restrict 把本地执行/文件类工具与开发工具从**工具清单**里隐藏（注册期）；
//  2) 用 tools.guard 白名单兜底：任何不在允许范围内的工具，执行时一律拒绝。
//
// ⚠️ 第 1 条是铁律 L7 的落点，不是"附注"：仿真会话的 preset 永不包含本地工具。
//    `tools.guard` 只能拒绝**执行**，工具名仍会出现在模型的 schema 里——
//    那既不满足"仿真会话不得拥有本地执行能力"的注册期要求，也会诱导模型去调它。
//    所以本地工具必须同时出现在下面的 restrict 名单里。
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { protectedFileReason } from './protected-paths.mjs'

export const name = 'qq-tool-restrict'

export const inject = ['tools']

// 这个插件的 console 输出在这台机器上进不了 boot-console，收口/装配这类一次性诊断只能自己落文件，
// 否则"配了 hide 到底有没有生效"永远只能靠请求头倒推（2026-12-28 踩过）。
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TRACE_FILE = join(REPO_ROOT, 'state', 'qq-tool-restrict.log')
// 这里原来每写一行就 mkdirSync 一次：收口 + 每轮 sweep 各一条，纯属对同一个目录反复建。
// 改成模块级标记只建一次；写失败就把标记复位，下次自会重建（2026-12-28 审查 3edcfd57 建议）。
let traceDirReady = false
function trace(msg) {
  try {
    if (!traceDirReady) {
      mkdirSync(dirname(TRACE_FILE), { recursive: true })
      traceDirReady = true
    }
    appendFileSync(TRACE_FILE, `${new Date().toISOString()} ${msg}\n`)
  } catch { traceDirReady = false /* 写不了日志绝不影响守卫 */ }
}

/**
 * 本地执行 / 文件访问 / 进程控制类工具：仿真会话**不得**拥有。
 *
 * 名字**逐个核对过** DSH 0.1.7-rc.2 实际注册的工具名（来源包见每条注释），
 * 不是凭印象列举。教训：本名单初版把 `pwsh_persistent`/`bash_persistent`/
 * `cordis`/`goal_write`/`goal_read` 当成工具名，这五个**根本不存在**——
 * 而 `tools.restrict()` 对未知名字会抛错、被下面的 try/catch 逐个吞掉，
 * 于是坏名字**静默失效**。`test-preset-local-tools.mjs` 现在会把本数组与
 * DSH 真实工具名集合求差，专门防这类拼写假名。
 *
 * 2026-09-27 针对 0.1.7-rc.2 重新对账（不是逐个打补丁）：`dsh-tool-cordis` 仍在，
 * 但 `cordis_define`/`cordis_undefine`/`cordis_run`/`cordis_stop` 四个名字**已被删除**，
 * 现在只注册 `cordis_inspect_list`/`cordis_inspect_query`——旧名字留在名单里
 * 只会换来四条静默失效的 restrict（正是本名单最怕的失败模式），
 * 而新名字能读宿主运行期状态，属于必须隐藏的那一类，所以是**替换**不是删除。
 * 同一轮对账还补上了 0.1.7 新增的两个能力：
 *   - `load_workspace_dependencies`（自带 Python/Node/pnpm 的绝对路径 ⇒ 等于递上执行能力）
 *   - `list_subagent_models`（派生 agent 家族，暴露宿主模型路由配置）
 *
 * 来源包（0.1.7-rc.2）：
 *   dsh-tool-pwsh / -pwsh-persistent   → pwsh（persistent 变体注册的就是 "pwsh"）
 *   dsh-tool-bash / -bash-persistent   → bash（同上）
 *   dsh-tool-fs                        → read / read_image / write / edit
 *   dsh-tool-fs-search                 → glob / grep
 *   dsh-tool-str-replace-editor        → str_replace_editor
 *   dsh-tool-workspace-dependencies    → load_workspace_dependencies
 *                                        （返回内置 Python/Node/pnpm 的绝对路径）
 *   dsh-tool-subagent                  → subagent / subagent_fork / list_subagent_models
 *   dsh-tool-subagent-control          → send_message / interrupt_agent / list_agents
 *   dsh-tool-workflow / -ralph         → workflow / ralph
 *   dsh-tool-jobs                      → job_list / job_output / job_kill
 *   dsh-tool-todo / -skill / -present  → todo_write / skill / present
 *   dsh-tool-goal                      → get_goal / create_goal / update_goal
 *   dsh-tool-cordis                    → cordis_inspect_list / cordis_inspect_query
 *                                        （读宿主运行期状态；0.1.7 已无装载类工具名）
 *   dsh-plugin-guard（web profile bundle）→ dsh_snapshot / dsh_rollback / incident_resolved
 *                                        （读写 package.json/lockfile/patch 并 **spawn pnpm**）
 *   dsh-mode-boost（已装插件，当前未进 bundles）→ dev_mode_set / _status / _subagent
 *                                        （dev_mode_subagent 会派生 agent）
 *
 * ⚠️ 硬证据：2026-08-29 的一次 **qq-chat-v2 仿真会话**记录下来的工具清单里，
 * 除了 MCP 工具就只有 `ask_user_question`、`todo_write`、`dev_mode_*`、
 * `dsh_rollback`、`dsh_snapshot`、`incident_resolved`。也就是说
 * **`dsh_snapshot`/`dsh_rollback` 真的进过仿真会话的 schema**——本名单初版漏了它们。
 *
 * 2026-09-29 针对 DSH 0.2.0-rc.2 重新对账（同样不是逐个打补丁，而是拿安装包重扫）。
 * 对账工具：`node scripts/scan-dsh-tool-names.mjs`（可重复运行；它从已安装的
 * `@deepseek-ai/dsh-*` 里抽真实工具名，与本名单求双向差）。
 * 该轮结论：**旧名字全部还在**（0 个假名，0.1.7 那次替换后没有再次改名），
 * 但 0.2.0 的包里多出 13 个「危险语义」名字是名单没覆盖的，逐条判定如下：
 *
 *   ① 真的会进仿真会话、必须隐藏的（它们在**全局层**，所有 preset 都继承）：
 *      · `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`
 *        —— `dsh-base` 的 `mcp-resources` 行**默认启用**（cordis.patch.yml 里没有
 *        disabled），所以每个 QQ 会话都会继承这三个工具。`read_mcp_resource` 的
 *        `server` 参数可以指向**任意已配置的 MCP server**：用户一旦挂了
 *        filesystem 之类的能力型 MCP，QQ 群就通过它拿到了文件读取权。
 *        这正是 L7 要挡的那类越权路径，因此必须从 schema 里隐藏。
 *   ② 会派生 agent / 执行外部代码（当前只在 DSH 自带 preset 里挂载，QQ preset 不挂；
 *      列进来是**回归网**：别的 composition 一旦把它们推进全局层就被挡住）：
 *      · `subagent_codex` / `subagent_claude_code`（Codex / Claude Code 子智能体）
 *      · `spawn_teammate` / `team_task_create|get|list|update`（实验性 Team 模式）
 *   ③ 等于把插件装载权交出去 ⇒ 任意代码执行：
 *      · `plugin_manager`（安装/卸载/启停插件，内部会 spawn pnpm）
 *   ④ 无人值守的自我调度（`dsh-schedule`，0.2.0 起是可选 bundle）：
 *      · `schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete`
 */
const LOCAL_EXECUTION_TOOLS = [
  // shell / 进程
  'pwsh', 'bash',
  // 文件读写
  // 2026-12-16 DSH 0.3 对账新增：`apply_patch`（dsh-tool-fs，与 write/edit 同包的补丁写入面）、
  // `user_terminal_list/read`（dsh-terminal-panel，读用户终端输出 = 泄露本机运行态）、
  // `schedule_view/edit`（dsh-tool-schedule，0.3 把 update 拆成 edit、并新增只看入口）。
  // 2026-12-20 对账曾移除 office_convert/recalculate/render 与 cordis_inspect_list/query、
  // working_directory/create_worktree（当时安装包里找不到，留假名会静默失效）。
  // 2026-12-24 对账：0.3 改名后回归为 document_*（dsh-tool-document，转格式/重算需 shell 落临时
  // 文件，render 把本地文档渲成图 = 文件读取面）、cordis_inspect、enter/exit_worktree，补回藏名单。
  'read', 'read_image', 'write', 'edit', 'str_replace_editor', 'apply_patch',
  'document_convert', 'document_recalculate', 'document_render',
  'user_terminal_list', 'user_terminal_read',
  // 文件检索
  'glob', 'grep',
  // 自带运行时（Python/Node/pnpm 的绝对路径）⇒ 等于把"跑代码"递给模型
  'load_workspace_dependencies',
  // 派生 agent 与编排（都能间接拿到 shell）
  'subagent', 'subagent_fork', 'list_subagent_models',
  'send_message', 'interrupt_agent', 'list_agents',
  'workflow', 'ralph',
  // 插件/cordis 运行期检查：0.3 合并为 cordis_inspect（读宿主运行期 API/方法/入参 schema，
  // 供写插件前探测），2026-12-24 对账补回。
  'cordis_inspect',
  // 本机文件 + 进程：plugin-guard 会改写配置并 spawn pnpm
  'dsh_snapshot', 'dsh_rollback', 'incident_resolved',
  // 会话/交付/任务面
  // 注意：`todo_write` 与 `ask_user_question` **故意不在**此名单——它们是下面
  // SAFE_EXACT 允许的无害模型侧工具，两边不能自相矛盾。
  'job_list', 'job_output', 'job_kill', 'skill', 'present',
  'get_goal', 'create_goal', 'update_goal',
  // dsh-timeline：多分支任务树编排（读计划/查剩余/选树/增改任务/存讨论回复），
  // 与 goal 组同属自我调度编排面，仿真会话不带；todo_write 这种单清单才放行。
  'timeline_read', 'timeline_pull', 'timeline_tree', 'timeline_tasks', 'timeline_reply',
  // 0.2.0 新增对账（见上方长注释的 4 类判定）：
  //   ① 全局层默认启用 ⇒ 真的会进仿真会话
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  //   ② 派生 agent / 执行外部代码
  'subagent_codex', 'subagent_claude_code',
  'spawn_teammate', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  //   ③ 插件装载权（= 任意代码执行）
  'plugin_manager',
  //   ④ 无人值守的自我调度（0.3 把 update 换成 schedule_edit，并补了只读的 schedule_view）
  'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_edit', 'schedule_view',
  // DSH 0.2.1: persistent terminals, workspace/worktree access and session history.
  'terminal_open', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_close', 'terminal_list',
  'wait_agent', 'plugin_market',
  'session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read',
  // dsh-tool-session-control：向独立会话发消息（跨会话传话/控制），仿真会话不能跨主体。
  'session_send_message',
  // dsh-experimental-tool-worktree：切换/退出会话工作树（本地执行面）。
  'enter_worktree', 'exit_worktree',
  // dsh-tool-exec-host：列出配置的主机清单及显示名（泄露本机/远端主机拓扑）。
  'list_host',
  // Installed Agent Teams plugin registers these globally, outside the QQ preset.
  'agent_teams_create', 'agent_teams_edit_plan', 'agent_teams_approve',
  'agent_teams_add_member', 'agent_teams_remove_member', 'agent_teams_resume',
  'agent_teams_send_message', 'agent_teams_status', 'agent_teams_update_task',
  'agent_teams_create_task', 'agent_teams_amend_task', 'agent_teams_reassign_task',
  'agent_teams_claim_task', 'agent_teams_delete',
  'ssh_exec', 'ssh_download', 'ssh_upload', 'ssh_tunnel', 'ssh_cluster', 'ssh_list',
  // 已装但当前未进 bundles 的插件（一旦加回就是新口子）
  'dev_mode_set', 'dev_mode_status', 'dev_mode_subagent',
]

const KNOWN_DANGEROUS_GLOBAL_TOOLS = [
  // 本地执行面（见上）
  ...LOCAL_EXECUTION_TOOLS,
  // dsh-super-injector / 开发注入器（0.1.7-rc.2 实测注册的全局工具）
  // 说明：这些名字是**运行时**才出现的（注入即注册、卸载即消失），所以只能尽力 restrict；
  // 真正的边界是下面的执行期白名单。
  'dev_build_plugin',
  'dev_clear_routes',
  'dev_fix_patch',
  'dev_heal_links',
  'dev_inject_plugin',
  'dev_injected_list',
  'dev_install_package',
  'dev_plugin_status',
  'dev_release_plugin',
  'dev_reload_package',
  'dev_scaffold_plugin',
  'dev_self_test',
  'dev_stage_add',
  'dev_stage_call',
  'dev_stage_demote',
  'dev_stage_list',
  'dev_stage_promote',
  'dev_uninject_plugin',
]

// 供 test-preset-local-tools.mjs 导入并与 DSH 真实工具名对账，避免两份名单漂移。
export const RESTRICTED_TOOL_NAMES = Object.freeze([...KNOWN_DANGEROUS_GLOBAL_TOOLS])

// Older/optional bundles are not shipped in every desktop build. Keep their
// restrictions for existing installs, but don't label absence as a spelling error.
export const OPTIONAL_RESTRICTED_TOOL_NAMES = Object.freeze([
  'dsh_snapshot', 'dsh_rollback', 'incident_resolved', 'subagent_codex', 'subagent_claude_code',
  // 合并时 plus 的守卫名单带进了 agent_teams_*（团队编排）与 ssh_*（SSH 工具插件）。
  // 这些工具包在部分 DSH 安装里并不存在：限制对**已安装**的实例照旧生效，
  // 但不该把「本机没装」误报成「名字拼错 ⇒ 限制静默失效」（scripts/test-preset-local-tools.mjs 的口径）。
  'agent_teams_create', 'agent_teams_edit_plan', 'agent_teams_approve', 'agent_teams_add_member',
  'agent_teams_remove_member', 'agent_teams_resume', 'agent_teams_send_message', 'agent_teams_status',
  'agent_teams_update_task', 'agent_teams_create_task', 'agent_teams_amend_task', 'agent_teams_reassign_task',
  'agent_teams_claim_task', 'agent_teams_delete',
  'ssh_exec', 'ssh_download', 'ssh_upload', 'ssh_tunnel', 'ssh_cluster', 'ssh_list',
  // 2026-12-16 DSH 0.3 对账：这三个名字在 0.3 的内置包里已不存在，是 0.2 时代的注册名，
  // 0.3 改成了别的工具（实测 asar 内 `dsh-tool-agent-team` 只注册 team_task_*；`dsh-tool-schedule`
  // 只注册 schedule_create / list / view / edit）。限制对装回旧包的实例照旧生效，但本机没装
  // 不该算「拼错 ⇒ restrict 静默失效」（test-preset-local-tools.mjs 的口径）。
  'spawn_teammate', 'schedule_update', 'schedule_delete',
])

// 执行期白名单：不在这些范围内的工具一律拒绝。
// 前缀覆盖 DSH MCP client 暴露的命名空间工具。
const SAFE_PREFIXES = [
  'mcp__snowluma__',
  'mcp__snowluma-host__',
  'mcp__web-search-safe__',
  // 2026-12-25：裸名也认。现场（私聊 00:46:30）她把发送工具叫成 `qq_send_message`（宿主没带 mcp__ 前缀），
  // 被判「不在 QQ 桥接白名单内…已拒绝」；她当成手断了，转头用 qq_say 把同一段话又说了一遍——
  // 一句话出现两个版本，就是这么来的。这批 qq_* 全是桥接自家 MCP 工具（目标白名单、冷却、审计都在工具内部），
  // 与 mcp__snowluma__ 前缀是同一批东西，只是命名空间有时没被宿主带上。
  'qq_',
  // 2026-12-20：图书馆（她的长期记忆落点）。工具名是 mcp__kb-library__kb_search / kb_read /
  // kb_rules / kb_write / kb。她的账本和人生线都在这，聊天侧不给读=她失忆。
  'mcp__kb-library__',
]

// 无害模型侧工具：ask_user_question 用于把问题转给管理员/用户，
// todo_write 仅维护任务列表。若后续 preset 不再挂载这些工具，保留无害。
//
// 2026-10-08 再追加发图片工具 `qq_send_image`（桥接侧 /api/socialV2/send-image，MCP 注册在
// snowluma-safe，schema 名 `mcp__snowluma__qq_send_image`，同样已被前缀覆盖）。
// 为什么是**执行期放行名单（SAFE_EXACT）**而不是 restrict/隐藏名单：它是一个正常的 QQ 动作，
// 仿真会话本来就该能用；真正的边界在另一端——图床白名单（桥接维护的允许域名清单）、单张 ≤4MiB、
// 目标会话白名单与发送频率上限，全部由桥接在执行时把关。把它加进 restrict 名单会让
// 「模型会发图」这件事的守卫与实现自相矛盾（同 ask_user_question / todo_write 的口径）。
const SAFE_EXACT = new Set([
  'ask_user_question',
  'todo_write',
  'qq_send_image',
  // 2026-12-14：相册（world 的 photoTools）。她在 QQ 私聊/群看到喜欢的图要能收进自己的相册，
  // 这是"收藏"类正常动作，不是本地执行/文件访问——真正落盘由 world 的 photoStore 管，
  // 不碰宿主任意路径（keep_photo 的 path 分支只能读图并提交到附件库，不写用户目录）。
  // 不加在这里的表现是她原话「相册那扇门还是没给我开」：guard 直接拒绝，restrict 也把她看不见。
  'keep_photo',
  'list_photos',
  'forget_photo',
  // 2026-12-14：相册补的两件——「打开看一眼」和「导出成文件发出去」。
  // 她原话「图能收进来，但我打不开看」，真因就是这两个名字没进执行期白名单（guard 直接拒）。
  'view_photo',
  'export_photo',
  // her-browser / her-desktop 工具名 2026-12-20 合并为 4 个现役名（8+7 → 4）。
  // 只放她自己的 Edge（独立资料目录，URL 闸在插件里只放公网 http/https）与桌面只读：
  //   web_look / web_act  —— 她自己的 Edge，进出都放
  //   desktop_look        —— 只看（窗口列表/截图）；desktop_act 仍不放（动手要回家会话）
  'web_look', 'web_act', 'desktop_look',
  // 2026-12-25 23:21 现场：她第二条路试的是 mcp__windows__Screenshot，被 L488 兜底拒
  // 「不在 QQ 桥接白名单内」。只放这一个精确名（它只截图），不放 mcp__windows__ 前缀——
  // 那个前缀下还有点击/执行类工具，前缀一放就是整扇门。
  'mcp__windows__Screenshot',
  // 2026-12-25 晚老大追加：「把她能自己点鼠标也放开吧，不过配个虚拟鼠标，别抢我的鼠标」。
  // 上一笔我把 desktop_act 只加进了 hub_call 的转调白名单——加错层了：她调它是直接调
  // （跟 desktop_look 一样），不经过 hub_call，所以照样会被下面 L488 的兜底拒掉。
  // 这里才是她真正的执行期入口。放行依据（her-desktop/lib/index.js L76）：
  //   action 只认 click / scroll / type / press / launch 五种，全部走 win32.ps1 的 PostMessage
  //   到指定 hwnd（坐标进 lParam），不动真实光标；会动真指针的 RealClick/RealDrag/rtype/
  //   rkey/rscroll（SendInput）在工具层根本没暴露。
  'desktop_act',
])

// ── 2026-12-20：她自己那一套通道工具 ─────────────────────────────────────────
// 事由（真实现场，不是推测）：2026-12-20 01:45 私聊，她把要说的话写了四轮，
// 每一轮都被 guard 拒，回执原文「工具 "qq_say" 不在 QQ 桥接白名单内，已拒绝」。
// 那一场会话的 request/header 里一共 106 个工具，**一个 mcp__snowluma__* 都没有**——
// 也就是说聊天侧的 QQ 收发早已换成自家插件（her-qq-say / her-qq-read / her-life…），
// 而白名单还停在 snowluma 时代，只认那个前缀。于是她「有嘴、有耳朵，但嘴被封着」。
//
// 口径：只放「她自己的器官」——说话、看消息、在场所间移动、记东西、写日记。
// 不放：cua_run_code / desktop_act / douyin_run / purge_* / undo_* / generate_* 这些
// 会动本机或对外产生副作用的（群里一句话就能触发，权限不该由群消息授予）。
const OWN_TOOLS = new Set([
  // 说话（her-qq-say：自带目标白名单 + 45s 冷却 + 每小时 8 条 + 同文去重 + 审计）
  'qq_say',
  // 对他说（家会话/QQ 同一个嘴的另一种叫法）
  'tell_him',
  // 换场所（去群里/回家；五分钟一次，睡着不去群里，由插件自己把关）
  'go_there',
  // 看消息（her-qq-read）
  'read_chat', 'read_page',
  // 她自己的日子与记忆（her-life / her-self）
  'my_day', 'my_pages', 'my_taste', 'review_today', 'remember', 'search_memory',
  'set_reminder', 'note_reaction', 'pet_say',
  // 相册（已在上面逐个放行，这里补合并后的分享/比较）
  'share_photo', 'compare_photos',
])

/**
 * 聊天侧放行判定——**唯一实现**，guard 与 scripts/check-tool-whitelist-coverage.mjs 共用。
 * 两处各写一份判据是这类白名单最典型的烂法（漂移一次就有工具静默被封）。
 */
// hub 门面的元工具（只读：列工具、查描述、看状态），裸名与带命名空间后缀都认。
const HUB_META_TOOLS = new Set(['hub_tools', 'hub_describe', 'hub_status'])

export function chatToolAllowed(name, extraAllowed = new Set()) {
  if (typeof name !== 'string' || !name) return false
  if (SAFE_EXACT.has(name) || OWN_TOOLS.has(name) || extraAllowed.has(name)) return true
  if (SAFE_PREFIXES.some((prefix) => name.startsWith(prefix))) return true
  // hub 门面：裸名与带命名空间后缀（mcp__lazy-hub__hub_call）都认，转调的后端再单独判。
  if (name === 'hub_call' || /__hub_call$/.test(name)) return true
  if (HUB_META_TOOLS.has(name) || /__hub_(tools|describe|status)$/.test(name)) return true
  return false
}

// 2026-12-14：lazy-hub 门面（hub_call）在聊天侧的可调用白名单。
// 门面统一了 kb / xiaoji-memory / computer / windows 等后端，但 QQ 预设的执行期 guard
// 只认 SAFE_PREFIXES，hub_call 本身会被拒——所以这里放开 hub_call，同时对 **被转调的后端工具名**
// 再做一次白名单判定：只允许小道记忆与只读/无害类，Click/Type/App 等桌面执行类一律拒绝。
// 家会话（operator profile）不走这段，保持原样。
const HUB_CHAT_ALLOWED_BACKEND_TOOLS = new Set([
  'memory_query', 'xiaodao_read', 'xiaodao_write',
  'kb_search', 'kb_read', 'kb_rules', 'kb',
  'web_search', 'web_fetch',
  'list_photos', 'keep_photo',
  // 2026-12-25 老大点名要「她能看见我的主桌面」：只放**看**的两个，不放**动**的。
  //   desktop_shot   拍一张（空参数=整个主桌面）
  //   desktop_windows 列窗口名（她挑拍哪张前要先知道现在有什么）
  // 现场依据（她自己 22:54 在私聊回的原话）：「一条直接被聊天侧的闸挡了，回执原话是
  //   不在聊天侧允许清单内，桌面执行/文件类请让 owner 在私聊提升等级」。
  'desktop_shot', 'desktop_windows',
  // 2026-12-25 晚老大追加：「把她能自己点鼠标也放开吧，不过配个虚拟鼠标，别抢我的鼠标」。
  // 放行前先核了实现（her-desktop/lib/index.js L76）：desktop_act 的 action 只认
  //   click / scroll / type / press / launch 五种，全部走 win32.ps1 的 PostMessage 到指定 hwnd
  //   （坐标进 lParam，不动真实光标）——这就是社区口径的「后台点击」，不抢老大的指针。
  // win32.ps1 里会动真指针的 RealClick/RealDrag/rtype/rkey/rscroll（SendInput）在这一层
  //   根本没有暴露，所以「放开 desktop_act」不等于「她能操作老大的鼠标」。
  // 局限（写进她本子了）：PostMessage 对 Chromium/Electron/UWP 窗口常常点不动，
  //   那种情况要换 desktop_look 看，别反复硬点。
  'desktop_act',
  // 2026-12-25 23:21 现场：她试截图时 hub_call 转调的名字是 "screenshot"（不是 desktop_shot），
  //   被这句「不在聊天侧允许清单内」挡回去；同一次她还试了 mcp__windows__Screenshot，走的是另一道闸。
  //   她本子里写的工具名（desktop_shot）和她手里真实的名字（desktop_look what=screen）对不上，
  //   所以她"两条路都走不通"其实是名字走错了门。这里把常见别名也认了，让她叫哪个都能到。
  'screenshot',
])

function hubInnerToolName(exec) {
  const a = exec?.args ?? exec?.arguments ?? exec?.input
  if (!a || typeof a !== 'object') return null
  const n = a.name ?? a.tool ?? a.toolName
  return typeof n === 'string' ? n : null
}

/**
 * v0.3.0：L1「本地只读 Agent」（qq-agent-readonly preset）额外放行的只读工具。
 *
 * 为什么 L1 不能只靠 DSH 的 read-only 沙箱：rc.2 文档写明 Windows 上 read-only 是 partial
 * （ACL 只限制写、硬链接/NUL 等仍有缝隙），而且沙箱拒绝写入后模型可以申请「越权重试」，
 * owner 一旦误批就真的写了。L1 直接在**工具层**不给 shell 与写文件工具 —— 与操作系统无关。
 * 这里只放行：读文件、读图片、glob/grep 检索、DSH 内置联网搜索/抓取（只读）。
 *
 * 2026-12-24 核入参后补 timeline_read / timeline_pull：入参全是树/任务/报告 ID 字符串，
 * 执行体绑当前 agent 会话（storage.stateOf(exec.agent.session)），无跨会话入参、无任意路径，
 * 纯只读。同包写面不放：timeline_tree（action=start 新建树）、timeline_tasks（patch 任务）、
 * timeline_reply（存讨论回复）；document_render 走 office 渲染器打开任意本地文档，面更大，
 * 保守留档待 #127 再议。
 */
export const READONLY_AGENT_TOOLS = Object.freeze(['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'timeline_read', 'timeline_pull'])

/**
 * v0.3.0：L2/L3 运维 Agent（qq-agent-workspace / qq-agent-full）的 profile。
 * 这里只负责**拒绝**派生/编排/插件/调度类工具与凭据文件读取；pwsh 与写入是否要审批由
 * qq-approval-gate.mjs 决定（守卫只能拒绝，不能要求审批）。
 */
/**
 * 现役工具名索引（闸1 静态对账的单一事实源，2026-12-20）。
 *
 * 为什么导出这份索引：提示词/preset 文本里点名的工具名，要能和"执行期到底放行什么"
 * 对账（见 scripts/check-tool-prompt-consistency.mjs）。执行期判据只有 chatToolAllowed 一份，
 * 但静态闸需要把放行的裸名/前缀摊开成集合——这里从上面的白名单常量单向汇总，
 * 不在闸脚本里另抄一份名单（两份名单必然漂移）。
 *
 * exact：聊天侧/只读侧放行的裸名全集；prefixes：现役放行的 MCP 命名空间前缀。
 * 注意：mcp__snowluma__ / mcp__snowluma-host__ 是待退役兼容前缀，**不算现役文案名**，
 * 不进这里，由对账闸的退役黑名单单独拦。
 */
export const ACTIVE_TOOL_INDEX = Object.freeze({
  exact: Object.freeze([
    ...OWN_TOOLS,
    ...SAFE_EXACT,
    ...HUB_CHAT_ALLOWED_BACKEND_TOOLS,
    ...HUB_META_TOOLS,
    ...READONLY_AGENT_TOOLS,
  ]),
  prefixes: Object.freeze([
    'mcp__kb-library__',
    'mcp__web-search-safe__',
    'mcp__lazy-hub__',
  ]),
})

export const OPERATOR_DENY_TOOLS = Object.freeze([
  'subagent', 'subagent_fork', 'subagent_codex', 'subagent_claude_code', 'list_subagent_models',
  'send_message', 'interrupt_agent', 'list_agents', 'spawn_teammate',
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  'workflow', 'ralph', 'plugin_manager', 'load_workspace_dependencies',
  'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete',
  'cordis_inspect_list', 'cordis_inspect_query',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'dsh_snapshot', 'dsh_rollback', 'incident_resolved',
])

export function apply(ctx, config = {}) {
  // profile：默认（不配）= QQ 群友会话的最严白名单；'readonly-agent' = L1 只读 Agent；
  // 'operator' = L2/L3 运维 Agent（只拒绝派生/编排/插件类工具与凭据读取，其余交给审批闸门）。
  const readonlyAgent = config?.profile === 'readonly-agent'
  const operator = config?.profile === 'operator'
  if (operator) {
    // 2026-12-14：0.3 内核删掉了一批旧工具名，restrict 未知名字会抛错。
    // 这不是故障（执行期 guard 仍兜底），逐名 console.error 把启动日志刷成红色报错；
    // 改为计数后一行 log。
    let skipped = 0
    for (const name of OPERATOR_DENY_TOOLS) {
      try { ctx.tools.restrict({ deny: [name] }) } catch { skipped += 1 }
    }
    if (skipped > 0) console.log(`[qq-tool-restrict] operator 模式：${skipped} 个危险工具名当前宿主不存在，已跳过（执行期 guard 仍生效）`)
    ctx.tools.guard((exec) => {
      const name = exec?.name
      if (typeof name !== 'string' || name.length === 0) return '工具名无效，已拒绝'
      if (OPERATOR_DENY_TOOLS.includes(name) || /^dev_/.test(name)) return `工具 "${name}" 不允许在运维 Agent 中使用（派生 agent / 编排 / 插件 / 调度类）`
      if (['read', 'read_image', 'glob', 'grep', 'write', 'edit', 'str_replace_editor'].includes(name)) return protectedFileReason(exec)
      return undefined
    })
    return
  }
  const extraAllowed = new Set(readonlyAgent ? READONLY_AGENT_TOOLS : [])
  // 1) 把已知危险全局工具从 schema 隐藏（restrict 只影响继承的全局层，
  //    不会误删 preset 自己注册的 scoped 工具）。
  // 逐个 restrict：当前 DSH 版本不存在的工具名会单独抛错并跳过，
  // 不会导致整批限制失败（restrict 的 unknown 校验是整批原子性的）。
  //
  // 口径（2026-09-27 实测 web profile 的全局层）：实际存在的全局工具只有
  // `dev_*`（注入器）与三个 MCP 命名空间的工具；`read`/`pwsh`/`subagent` 这类
  // 是**各 preset 行自己注册的 scoped 工具**，在 QQ preset 里根本没挂载，
  // 因此本名单主要防的是"别的 composition 把它们注册进全局层"这种回归，
  // 以及 MCP 之外的宿主工具（plugin-guard / cordis 检查工具等）。
// 合并口径：以 dsh-qq 的分级白名单为准（extraAllowed / protectedFileReason / L1 只读 Agent），
  // 采用 qq-bridge-plus 的 DSH 0.2.1 收敛机制（tools/change 后重新 restrict 晚注册的全局工具）。
  // HUB_META_TOOLS / allowed 定义在模块顶层（chatToolAllowed 里共用），此处不再重复声明。
  const allowed = (name) => chatToolAllowed(name, extraAllowed)
  // 2026-12-28：`config.hide` 以前**根本没被读过**——qq-chat-v2 / qq-chat-v2-group 从 11-21 起
  // 就配了 14 个 mnemon_* 要藏，实现在这里却只认 profile，于是这些名字一直留在 schema 里。
  // 现场证据：12-28 15:32 的 qq-chat-v2 请求头（seq 1398）87 个工具里 36 个是「执行期必被 guard 拒」的
  // （9,112 token，占该面 57%），其中 14 个正是这份 hide 名单，其余是白名单外但没被收紧的
  // （cua_run_code / generate_* / purge_* / douyin_* / self_* 等）。
  // 口径与本文件 L21-24 一致：执行期拒掉的工具，注册期就必须从 schema 里消失，否则既白付 token，
  // 又诱导模型去调一个注定被拒的工具（她此前「手断了」就是这一类）。
  // 口径：config.hide 是**显式意图**，不过滤白名单——名单里写了藏就是藏（装配期不注册进 schema），
  // 执行期 guard 仍按白名单放行它，两套判断各管一段，不互相抵消。
  // 早先写成「过滤掉白名单内的名字」在效果上等于「hide 对主路径完全没作用」（hide ⊆ !allowed 时
  // wantHide ≡ !allowed），审查一笔就点出来了：那种写法下主路径零变化，注释却宣称由 hide 驱动。
  const hideNames = new Set(
    (Array.isArray(config?.hide) ? config.hide : []).filter((n) => typeof n === 'string' && n),
  )
  const hideStats = { hidden: 0, skipped: 0 }
  const hideOne = (name) => {
    try {
      ctx.tools.restrict({ deny: [name] })
      hideStats.hidden += 1
      return true
    } catch {
      // 宿主里没这个名字、或该名字不允许本层收紧：只计数不抛——抛一个就断掉整轮收敛。
      // 返回 false 让调用方有机会在晚注册后重试（2026-12-28 审查 3edcfd57）。
      hideStats.skipped += 1
      return false
    }
  }
  const wantHide = (name) => {
    if (typeof name !== 'string' || !name) return false
    if (hideNames.has(name)) return true
    return !allowed(name)
  }
  // 名字从哪来（2026-12-28 收口为一条路）：宿主给了 registry view 就用 view，
  // 没有就用 getAll()（her-tool-gate 在生产上用同一条 API），两个都没有才退回已知名单。
  // 早先按「有没有 view」分成两条分支，结果这台宿主走的是一半：hide 名单兑现了、
  // 22 个白名单外的名字（cua_run_code 1174 / generate_video 972 / generate_image 680…）却没被试过。
  const candidateNames = () => {
    const out = new Set()
    try {
      const v = ctx.tools.view?.()
      if (v?.restrictableNames instanceof Set) for (const n of v.restrictableNames) out.add(n)
    } catch { /* 没有 view 就走下一路 */ }
    try {
      for (const t of ctx.tools.getAll?.() ?? []) {
        const n = t?.name
        if (typeof n === 'string' && n) out.add(n)
      }
    } catch { /* 没有 getAll 就退回已知名单 */ }
    if (!out.size) for (const n of KNOWN_DANGEROUS_GLOBAL_TOOLS) out.add(n)
    // hide 名单里的名字就算这一刻宿主还没注册，也要试一次：preset 树先起、bundle 工具后挂。
    for (const n of hideNames) out.add(n)
    return out
  }
  const restricted = new Set()
  let sweeping = false
  // names 可由调用方预先算好复用（装配时那次和日志共用一份；tools/change 与重扫必须现算，
  // 因为晚挂的 bundle 工具会在这期间出现）。2026-12-28 审查 520cb68 建议。
  const sweep = (names) => {
    if (sweeping) return 0
    sweeping = true
    let tried = 0
    try {
      for (const name of names ?? candidateNames()) {
        if (restricted.has(name) || !wantHide(name)) continue
        // restrict() 自身会触发 tools/change；调用前先记账，避免自激循环。
        restricted.add(name)
        // 收不动说明宿主这一刻还没注册这个名字（preset 树先起、bundle 工具后挂）：
        // 必须放回候选，否则 tools/change 与定时重扫都在 restricted.has() 处 continue，
        // 该名字永不再试、高危工具永久留在 schema 里（2026-12-28 审查 3edcfd57）。
        if (!hideOne(name)) restricted.delete(name)
        tried += 1
      }
    } finally { sweeping = false }
    return tried
  }
  const shape = `view=${typeof ctx.tools?.view} getAll=${typeof ctx.tools?.getAll} on=${typeof ctx.on} hide=${hideNames.size}`
  // 候选名单只算一次：sweep() 内部会数一遍，装配那行日志不必再数第二遍（2026-12-28 审查 520cb68 建议）。
  const candidates = candidateNames()
  trace(`装配：${shape} 候选=${candidates.size}`)
  sweep()
  let chainTimer = null
  try {
    if (typeof ctx.on === 'function') {
      ctx.on('tools/change', () => {
        // 订阅真的收到 tools/change＝晚挂工具会自己把消息送上门，定时重扫这条退路可以撤了。
        // 只撤链、不撤本次 sweep（本次 sweep 照样要跑）。2026-12-28 审查 3edcfd57 建议。
        if (chainTimer) { clearTimeout(chainTimer); chainTimer = null }
        sweep()
      }, { global: true })
    }
  } catch (e) {
    trace(`订阅 tools/change 失败（后面靠定时重扫兜底）：${e?.message ?? e}`)
  }
  // 晚注册兜底：这台宿主是 preset 树先起、bundle 工具后挂，一次 sweep 抓不到后来者。
  // 绝对时点仍是 4s/12s/30s/60s，但改成一条自终止的链——原来 4 个独立 setTimeout 同时挂 4 个 timer，
  // 且只有它们全部到期才释放（2026-12-28 审查 3edcfd57 建议）。链式写法任何时刻只存活 1 个；
  // 订阅到 tools/change 后链会被上面那个处理器撤掉，不再白挂。
  const RETRY_DELTA_MS = [4000, 8000, 18000, 30000]
  const armRetry = (i) => {
    if (i >= RETRY_DELTA_MS.length) return
    chainTimer = setTimeout(() => {
      chainTimer = null
      sweep()
      armRetry(i + 1)
    }, RETRY_DELTA_MS[i])
    if (typeof chainTimer?.unref === 'function') chainTimer.unref()
  }
  armRetry(0)
  trace(`收口：候选 ${candidateNames().size} 个，收紧 ${hideStats.hidden} 个，收不动 ${hideStats.skipped} 个（执行期 guard 仍兜底）`)

  // 2) 执行期白名单：任何不在允许范围内的工具调用都会被拒绝。
  ctx.tools.guard((exec) => {
    const name = exec?.name
    if (typeof name !== 'string' || name.length === 0) return '工具名无效，已拒绝'
    if (SAFE_EXACT.has(name) || OWN_TOOLS.has(name)) return
    if (extraAllowed.has(name)) return protectedFileReason(exec)
    if (SAFE_PREFIXES.some((prefix) => name.startsWith(prefix))) return
    if (HUB_META_TOOLS.has(name) || /__hub_(tools|describe|status)$/.test(name)) return
    if (name === 'hub_call' || /__hub_call$/.test(name)) {
      const inner = hubInnerToolName(exec)
      if (inner && HUB_CHAT_ALLOWED_BACKEND_TOOLS.has(inner)) return
      return `hub_call 转调 "${inner || '未知'}" 不在聊天侧允许清单内，已拒绝（桌面执行/文件类请让 owner 在私聊提升等级）`
    }
    if (readonlyAgent) return `工具 "${name}" 不在 L1 只读 Agent 白名单内，已拒绝（L1 只允许读文件/检索/联网只读；需要写入或执行命令请让 owner 在 QQ 私聊用 /level L2 申请提升）`
    return `工具 "${name}" 不在 QQ 桥接白名单内，已拒绝（仅允许 QQ MCP 工具与无害模型侧工具）`
  })
}
