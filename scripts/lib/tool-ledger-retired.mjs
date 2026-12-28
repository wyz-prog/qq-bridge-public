// 已确认退役的工具名（单一真源，2026-12-27）
//
// 判据（三条同时成立才算退役，缺一条只能算「备而不用」）：
//   ① 全库扫不到注册源 —— 注意只认带引号的标识符，源码注释里提到不算（desktop_shot 就踩过这个坑：
//      her-desktop 的 driver.js 里只剩一行注释在讲它历史失败，旧脚本按字符串 grep 把它误判成「还有代码」）；
//   ② 已停止出现在会话工具表里（清单里这批最后出现都在 7 天以上）；
//   ③ 不在 profile 的 MCP 挂载清单里。
//
// 来源：scripts/tool-ledger-gate.mjs --scan（快照 state/tool-ledger-snapshot.json）+ 人工复核
// 被谁取代：desktop_* → her-desktop 的 desktop_look / desktop_act；web_* → her-browser 的 web_look / web_act；
//           ops_* → dsh-ops 的新名（ops_bash 等仍在役，不要整组当退役）。
//
// 这里只收「静态可判、与本机运行态无关」的名字，所以能同时给测试和闸用，CI 上也不会假绿。
// 台账闸每次 --scan 得出的 retired 是动态的（会变化），两者交叉使用：
//   · 没有快照时，用这份静态名单守住底线；
//   · 有快照时，以快照为准，并检查这份名单没有漏（新增退役的应当在下次 --scan 后补进来）。

export const KNOWN_RETIRED = Object.freeze([
  // 桌面那代（12 天前上线，7 天前被 desktop_look/desktop_act 取代）
  'desktop_click',
  'desktop_launch',
  'desktop_mail',
  'desktop_press',
  'desktop_scroll',
  'desktop_type',
  'desktop_windows',
  // 浏览器那代（同批，被 web_look/web_act 取代）
  'web_click',
  'web_open',
  'web_press',
  'web_read',
  'web_scroll',
  'web_status',
  'web_type',
  // ops 那代（43 天前停用，其中 ops_bash / ops_list 等仍在役，不在此列）
  'ops_copy',
  'ops_diff',
  'ops_move',
  'ops_remove',
  'ops_read_docx',
  'ops_read_pdf',
  'ops_read_table',
  'ops_discover_tools',
  // 截图落盘那代：her-desktop 里已无注册，截屏能力由 desktop_look 承担
  'desktop_shot',
]);

export const KNOWN_RETIRED_SET = new Set(KNOWN_RETIRED);