#!/usr/bin/env node
// feature-map.mjs — 功能地图查询器（2026-12-28）
//
// 为什么有它：src 有 996 个文件、675 个顶层、按语义分成 230 组。
// 人和 Agent 都会"忘了哪块是哪块"。文档会过期，命令不会。
//
// 用法：
//   node scripts/feature-map.mjs                    总览：10 个域 + 文件数 + 体积
//   node scripts/feature-map.mjs --find=唤醒         按关键词找（域中文名/文件名都能匹配）
//   node scripts/feature-map.mjs --file=bridge-wake-prompt.js   反查：这个文件属于哪个域
//   node scripts/feature-map.mjs --check            体检：哪些文件没归进任何域（防漏，要求为 0）
//   node scripts/feature-map.mjs --json             机器读
//
// 退出码：0 正常 / 1 --check 有未归域文件
//
// 设计约束（抄 dsh-world 的分层）：
// 1. 域定义只有一份 DOMAINS 表，加规则只改这里。
// 2. 目录优先、文件名次之、兜底 misc。misc 必须靠 --check 暴露出来，不许悄悄藏。
// 3. 纯只读：不写任何文件，不做缓存。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

/** 域定义：顺序即优先级，先匹配先归属。dir 精确匹配目录名，file 匹配文件名前缀/正则。 */
const DOMAINS = [
  {
    id: 'assembly', name: '装配与主循环',
    hint: '找运行时挂载先看这里：bridge-stage-* 和 bridge-islands-* 装了所有模块',
    dirs: ['core'],
    files: [/^bridge\.js$/, /^bridge-stage-/, /^bridge-islands-/, /^bridge-wiring-/, /^bridge-imports-/, /^bridge-pure/, /^bridge-fns-/, /^bridge-main-tables/, /^bootstrap\./, /^bridge-slots/, /^disposer-registry/, /^faults\./],
  },
  {
    id: 'inbound', name: '入站与通道',
    hint: '消息怎么进来：handler、OneBot、SnowLuma、网关、多路复用',
    dirs: ['gateway', 'mux', 'inbound', 'live'],
    files: [/^bridge-incoming-/, /^bridge-onebot-/, /^bridge-reserved2-/, /^bridge-poll-snowluma/, /^bridge-start-snowluma/, /^bridge-report-snowluma/, /^bridge-snowluma/, /^snowluma-conn/, /^onebot-/, /^bridge-mux/, /^bridge-gateway-/, /^incoming\./, /^http\//],
  },
  {
    id: 'outbound', name: '出站与发送',
    hint: '话怎么出去：拆条、突发、最终投递；串台闸在 egress-guard-lib.js',
    dirs: ['outbound'],
    files: [/^bridge-send-/, /^bridge-deliver-/, /^bridge-clean-outbound/, /^egress-guard-lib/, /^outgoing-text/, /^send-message-parse/, /^send-voice-lib/, /^bridge-onebot-send/, /^bridge-onebot-image/, /^bridge-onebot-outgoing/, /^bridge-file-send/, /^bridge-sticker-send/, /^bridge-voice-send/, /^delivery-queue/],
  },
  {
    id: 'model', name: '模型链与额度',
    hint: '用哪个模型、还能不能用、花了多少；tier/quota/chain 三个前缀是核心',
    dirs: ['tier', 'token', 'raccoon', 'dumate'],
    files: [/^bridge-model-/, /^bridge-chain-/, /^bridge-tier-/, /^bridge-quota-/, /^bridge-promotion-/, /^bridge-smart-regulate/, /^bridge-adaptive-regulate/, /^bridge-avoid-/, /^bridge-pause-model/, /^bridge-resolve-model-chain/, /^bridge-apply-pinned-chain/, /^bridge-maybe-restore-model-chain/, /^bridge-revalidate-chain-cursors/, /^bridge-detect-manual-model-change/, /^bridge-session-model/, /^bridge-read-session-model/, /^bridge-write-tier-selection/, /^bridge-record-tier-outcome/, /^bridge-attribute-failure-tier/, /^bridge-quarantine-tier/, /^bridge-release-tier-quarantine/, /^bridge-resolve-quarantine-scope/, /^bridge-is-tier-/, /^bridge-before-paid-chain/, /^bridge-cheaper|^bridge-pick-/, /^bridge-count-other-usable-tiers/, /^bridge-usable-chain-tier-count/, /^bridge-cool-down-tier/, /^bridge-tighten-/, /^bridge-provider-/, /^bridge-current-context-tokens/, /^bridge-concurrency-snapshot/, /^bridge-tier-load/, /^model-prices/, /^ms-pool/, /^loomy-direct/, /^loomy-console-credit/, /^dumate-credits/, /^local-usage/, /^chain-rate-limit/, /^credit-/, /^quota-scope-policy/, /^balance-guard/, /^bridge-balance-guard/, /^bridge-is-balance-stopped/, /^bridge-bump-/, /^bridge-modal-quota/, /^bridge-read-modal-video-config/, /^bridge-file-budget-check/, /^bridge-voice-budget-check/, /^bridge-group-budget/, /^group-budget/, /^bridge-quota-/, /^bridge-lingxi/, /^bridge-qoder-probe/, /^bridge-office-ace/, /^bridge-probe-usage/, /^bridge-record-probe-health/, /^bridge-record-session-usage/, /^bridge-record-serve-success/],
  },
  {
    id: 'memory', name: '记忆与上下文',
    hint: '她记得什么、每轮发什么：bridge-memory-flow 是拼装主路径，bridge-carryover 是换本子',
    dirs: ['memory', 'experience', 'mind', 'plan'],
    files: [/^bridge-memory-/, /^bridge-experience-inject/, /^bridge-carryover/, /^life-recap/, /^context-lib/, /^inject-audit-lib/, /^pending-topics/, /^session-summary/, /^history-catchup/, /^recall-archive/, /^bridge-archive-recall/, /^bridge-build-context-output/, /^bridge-build-carry-over/, /^thought-harvest/, /^learning-lib/, /^offline-rollup-lib/, /^lib-memory-store/, /^md-to-plain/, /^bridge-append-summary/, /^bridge-flush-summaries/, /^bridge-note-slang-research-failure/, /^bridge-accept-image-buffer/],
  },
  {
    id: 'life', name: '生活线与情绪',
    hint: '她过什么日子：日记、睡觉、吃饭、情绪、亲密；她的状态契约是 her-state-contract.js',
    dirs: ['life', 'emotion', 'affinity', 'taste'],
    files: [/^bridge-diary-/, /^bridge-auto-sleep/, /^bridge-setup-sleep-timer/, /^bridge-diary-wake/, /^bridge-schedule-diary-audit/, /^bridge-start-diary-inbox/, /^bridge-start-life-consolidation/, /^sleep-reflect-lib/, /^presleep-gate/, /^deep-sleep-lib/, /^diary-/, /^scene-diary/, /^food-bank/, /^home-life/, /^desire-lib/, /^soul-anchor-lib/, /^disposition-lib/, /^intimacy-/, /^bond-stage-lib/, /^rupture-lib/, /^bridge-intimacy-/, /^bridge-record-intimacy/, /^bridge-smooth-intimacy/, /^bridge-emotion-/, /^bridge-affinity-update/, /^bridge-build-emotion-read-line/, /^bridge-build-affinity-nudge-line/, /^bridge-build-taste/, /^bridge-taste/, /^bridge-refresh-emotion-tier/, /^bridge-resolve-speak-emotion/, /^absence-note/, /^late-note/, /^her-state-contract/, /^topic-freshness/, /^bridge-build-mind-line/, /^bridge-kick-mind/, /^bridge-fresh-angle/, /^bridge-study-seed/],
  },
  {
    id: 'wake', name: '唤醒与主动',
    hint: '她什么时候主动说话：wake/* 是决策，repeat-guard 是防死循环（曾经的坑）',
    dirs: ['wake', 'task', 'owner'],
    files: [/^bridge-wake-/, /^bridge-proactive-/, /^bridge-outreach-/, /^bridge-evaluate-outreach/, /^bridge-repeat-/, /^repeat-guard/, /^repeat-text/, /^bridge-stale-unread/, /^bridge-start-stale-unread/, /^bridge-schedule-/, /^bridge-trigger-active/, /^bridge-enter-active/, /^bridge-arm-pending-wake/, /^bridge-note-pending-wake/, /^bridge-drain-pending-wake/, /^bridge-enqueue-pending-wake/, /^bridge-decide-wake/, /^bridge-ensure-wakeable/, /^bridge-merge-message-wake-reason/, /^bridge-oldest-pending-wake/, /^bridge-refresh-all-default-wake-configs/, /^bridge-wake-score-config/, /^bridge-record-wake-score-shadow/, /^bridge-build-wake-reminder-prompt/, /^butler-trigger/, /^bridge-flush-butler/, /^bridge-poke-notice/, /^bridge-owner-commands/, /^bridge-handle-tool-auth/, /^bridge-flush-tool-auth/, /^bridge-flush-permission-notifications/, /^bridge-flush-butler-notification/, /^permission-lib/, /^photo-grant/, /^bridge-issue-tool-token/, /^bridge-sanitize-tool-args/],
  },
  {
    id: 'media', name: '媒体',
    hint: '图/歌/视频/语音/表情包：vision + voice + meme + video 四块',
    dirs: ['vision'],
    files: [/^bridge-vision-/, /^bridge-image-/, /^bailian-api/, /^bridge-bailian/, /^voice-/, /^tts-/, /^bridge-voice-/, /^bridge-send-voice/, /^bridge-resolve-voice-path/, /^bridge-verify-voice-message/, /^wav-pause/, /^bridge-meme-/, /^meme-caption/, /^sticker-lib/, /^bridge-collect-sticker/, /^bridge-save-sticker/, /^bridge-sync-sticker-library/, /^bridge-get-sticker-image-data/, /^bridge-append-meme/, /^bridge-append-sticker/, /^bridge-apply-sticker-note/, /^bridge-prune-meme-jobs/, /^bridge-prune-video-jobs/, /^bridge-prune-media-cache/, /^bridge-prune-generated-images/, /^bridge-restore-meme-jobs/, /^bridge-restore-video-jobs/, /^bridge-run-meme-job/, /^bridge-take-meme-job/, /^bridge-take-video-job/, /^bridge-ack-meme-job/, /^bridge-ack-video-job/, /^bridge-save-meme/, /^bridge-search-memes/, /^bridge-resolve-meme-file/, /^bridge-sanitize-meme-slug/, /^bridge-meme-public-view/, /^bridge-load-meme-index/, /^bridge-begin-video-gif-job/, /^bridge-video-gif-/, /^bridge-send-generated-image/, /^bridge-deliver-generated-image/, /^bridge-gif-generate/, /^bridge-slideshow-gif/, /^slideshow-video/, /^video-frames/, /^video-understand/, /^media-normalize/, /^bridge-media-/, /^bridge-to-model-media/, /^bridge-can-receive-images/, /^bridge-cache-model-media/, /^bridge-find-message-media/, /^bridge-should-describe-images/, /^bridge-describe-image/, /^bridge-describe-video/, /^bridge-describe-animated/, /^bridge-with-face-images/, /^bridge-fetch-face-media/, /^bridge-auto-remember-viewed/, /^bridge-auto-viewed-desc/, /^auto-viewed-image-lib/, /^viewed-image-memory-lib/, /^image-describe-config/, /^image-identity/, /^bridge-resolve-ref-image/, /^bridge-extract-image-urls/, /^bridge-verify-file-uploaded/, /^bridge-media-hint-for/, /^bridge-media-list/, /^bridge-file-send/],
  },
  {
    id: 'identity', name: '人格与身份',
    hint: '她是谁、对面是谁：identity + persona + constitution + relation',
    dirs: ['identity', 'social'],
    files: [/^identity-anchor/, /^persona-lib/, /^person-model-lib/, /^person-detect/, /^constitution-lib/, /^role-card/, /^preset-prompt/, /^prompt-templates/, /^relation-/, /^relationship-/, /^impression-trait/, /^peer-emotion-state-lib/, /^bridge-relation/, /^bridge-record-relationship/, /^bridge-relationship-for/, /^bridge-person/, /^bridge-person-hint/, /^bridge-self-identity-text/, /^bridge-role-/, /^bridge-role-hint/, /^bridge-role-raw-content/, /^bridge-current-role-hint/, /^bridge-mode-preset/, /^bridge-refresh-preset-list/, /^bridge-resolve-preset-name/, /^bridge-build-participation/, /^bridge-is-direct-address/, /^bridge-is-quote-target-self/, /^bridge-own-private-key-set/, /^bridge-should-notice-delivery/, /^key-hint/, /^pii-shield/, /^sensitive/, /^web-content-guard/, /^quote-/, /^message-aim/, /^message-segments/, /^bridge-format-initial-prompt/, /^bridge-set-initial-prompt/, /^bridge-load-initial-prompts/, /^bridge-save-initial-prompts/, /^bridge-role-raw/, /^expression-guard/, /^roast-lib/, /^closing-lib/, /^guide-lib/, /^lexicon-match/, /^slang/, /^bridge-slang/, /^bridge-build-slang/, /^bridge-confirmed-slang/, /^bridge-ensure-slang-learner/, /^bridge-invalidate-slang/, /^bridge-sweep-stale-slang/, /^bridge-summarize-and-delete-slang/, /^bridge-allow-slang-submit/, /^bridge-feed-slang-window/, /^bridge-maybe-queue-slang/, /^bridge-run-slang/, /^bridge-save-slang/, /^bridge-slang-session/, /^bridge-wait-learner-turn/, /^bridge-with-slang-context/, /^bridge-current-role-hint/],
  },
  {
    id: 'ops', name: '运维与诊断',
    hint: '配置、状态、健康、探针、清理：bridge-load-config 是最大单文件（33KB）',
    dirs: ['dsh', 'self', 'lib', 'runtime', 'autonomous', 'console-routes', 'mcp', 'gitignore-nonexistent'],
    files: [/^bridge-health-/, /^bridge-probe-/, /^bridge-prune-/, /^bridge-load-/, /^bridge-save-/, /^bridge-read-/, /^bridge-write-/, /^bridge-reconcile-/, /^bridge-sweep-/, /^bridge-find-/, /^bridge-archive-/, /^bridge-can-archive/, /^bridge-session-sweep/, /^bridge-session-retire/, /^bridge-session-retention/, /^bridge-stop-retired/, /^bridge-run-pending-retire/, /^bridge-mark-retired/, /^bridge-hide-archived/, /^bridge-maybe-rotate/, /^bridge-schedule-session-rotate/, /^bridge-rotate-/, /^bridge-dsh-resync/, /^bridge-recover-/, /^bridge-force-break-stuck-turn/, /^bridge-config-reload/, /^raw-config/, /^config-selfheal/, /^state-acl/, /^state-tx/, /^atomic-write/, /^bridge-state/, /^bridge-log/, /^log-rotate/, /^bridge-io-utils/, /^bridge-text-utils/, /^shared-utils/, /^pure-helpers/, /^bridge-pure-utils/, /^bridge-with-slang-context/, /^bridge-apply-/, /^bridge-install-/, /^bridge-start-backup/, /^bridge-backup-tick/, /^bridge-run-pending/, /^bridge-schedule-capacity-retry/, /^bridge-schedule-promotion-expiry/, /^bridge-schedule-meme-index-rebuild/, /^bridge-schedule-auto-promotion/, /^bridge-schedule-quota-probe/, /^bridge-auto-promotion/, /^bridge-compute-promotion-candidates/, /^bridge-promotion-/, /^bridge-schedule-reply-check/, /^bridge-schedule-social-reply/, /^bridge-reply-check/, /^bridge-reply-timing/, /^bridge-reply-info/, /^bridge-find-local-reply-info/, /^bridge-prune-reply-info-cache/, /^bridge-note-reactive-failure/, /^bridge-record-delivery-failure/, /^bridge-delivery-failure/, /^bridge-notify-owner-outbound-blocked/, /^bridge-assert-outbound-audit-ok/, /^bridge-audit-and-send/, /^bridge-capture-send-guard/, /^bridge-save-send-ledger/, /^bridge-sent-record/, /^bridge-record-session-snapshot/, /^bridge-record-session-usage/, /^bridge-record-tool-call-axis/, /^bridge-record-voice-sent/, /^bridge-record-relationship-signals/, /^bridge-append-feedback-entry/, /^bridge-append-recent-message/, /^bridge-append-tool-log/, /^bridge-append-social-v2-poke/, /^bridge-touch-collected-manifest/, /^bridge-record-/, /^bridge-session-sweep-cfg/, /^bridge-session-retention-cfg/, /^bridge-session/, /^bridge-slots/, /^bridge-start-/, /^bridge-stop-/, /^bridge-track-turn-event/, /^bridge-persist-turn-starts/, /^bridge-private-turn-watchdog-tick/, /^bridge-is-conversation-busy/, /^bridge-busy-reason/, /^bridge-heartbeat/, /^heartbeat-lib/, /^bridge-health/, /^bridge-today-feed/, /^daily-digest/, /^chat-day-archive/, /^checkin-/, /^doubao-checkin/, /^teleagent-checkin/, /^butler-trigger/, /^bridge-schedule/, /^system-notice/, /^bridge-main-tables/, /^bridge-fns-store/, /^bridge-fns-ledger/, /^bridge-imports/, /^bridge-migrat/, /^lib-/, /^log-rotate/, /^tmp-probe-range/, /^sedJSFcFW/, /^unsettled/, /^v2-wait/, /^safe-fetch/, /^web-search/, /^content-source-lib/, /^checkin-orchestrator/, /^checkin-domains/, /^local-usage/, /^lib-exe/, /^lib-projcache-hide/, /^lib-relations-graph/, /^ocr/, /^person-model/, /^outgoing-text/, /^person-detect/, /^bridge-catalog-tier-can-see-images/, /^bridge-dynamic-catalog-groups/, /^bridge-fetch-model-catalog/, /^bridge-model-picker-snapshot/, /^bridge-desktop-picker-status/, /^bridge-vision-picker/, /^bridge-vision-provider-excluded/, /^bridge-vision-tier-/, /^bridge-refresh-mode/, /^bridge-role-hint-for-mode/, /^bridge-cleanup-social-for-mode-change/, /^bridge-scope-cfg/, /^bridge-file-cfg/, /^bridge-voice-cfg/, /^bridge-taste-cfg/, /^bridge-time-sense-cfg/, /^bridge-compaction-guard-cfg/, /^bridge-compaction-trigger-tokens/, /^bridge-load-compaction-policies/, /^bridge-maybe-rotate-before-compaction/, /^bridge-recover-switch-compaction-failure/, /^bridge-recover-prompt-overflow/, /^bridge-load-manual-pins/, /^bridge-set-manual-pin/, /^bridge-build-time-sense-line/, /^bridge-config/],
  },
];

/** 补充规则（2026-12-28）：DOMAINS 里没覆盖到的那批，按段批量归。
 *  这些是 --check 抓出来的 135 个里的可判部分；规则只写文件名语义，不猜内容。 */
const EXTRA = [
  ['memory', /^bridge-build-/, /^bridge-absorb-pending-topic/, /^bridge-handle-pending-answer/, /^bridge-cancel-pending-entry/, /^bridge-mark-stable-inject-dirty/, /^bridge-process-prompt-queue/, /^bridge-history-normalize/, /^bridge-harvest-into-state/, /^bridge-forget-conversation-caches/, /^bridge-format-participation/, /^bridge-plan-stable-dedup/, /^bridge-rebuild-in-flight-collector/, /^bridge-followup/, /^bridge-register-pending/],
  ['identity', /^bridge-consume-appraisal-tag/, /^bridge-capture-taste-from-self-text/, /^bridge-alias-categories-for/, /^bridge-list-group-members-for-at/, /^bridge-text-hint-for/, /^bridge-speak-gate-block/, /^bridge-shield-inbound-prompt/, /^bridge-resident-rules-active/, /^bridge-suggest-quiet-ms/, /^bridge-fetch-peer-display-name/, /^bridge-query-group-mute/, /^bridge-refresh-group-mute/, /^bridge-social/, /^bridge-get-social/, /^bridge-clear-.*social/, /^bridge-save-social-v2-state/, /^bridge-append-social-v2-poke/, /^bridge-person-hint-for/],
  ['media', /^bridge-meme\./, /^bridge-build-meme-nudge/, /^bridge-build-face-nudge/],
  ['outbound', /^bridge-assert-group-/, /^bridge-clamp-kind-ceiling/, /^bridge-kind-ceiling-of/, /^bridge-closing-tools/, /^bridge-inspect-send-file/, /^bridge-is-must-reply-text/, /^bridge-is-duplicate-inbound/, /^bridge-is-quote-target-self/, /^bridge-is-direct-address/, /^bridge-rollback-read-state-if-no-reply/, /^ai-sent/],
  ['model', /^bridge-chat-model-ensure/, /^bridge-agent-token-in-grace/, /^bridge-drain-desktop-tier-events/, /^bridge-expired-limited-free-tiers/, /^bridge-evaluate-upgrade-all/, /^bridge-upgrade-target/, /^bridge-park-on-all-failed/, /^bridge-last-routed-model/, /^bridge-recent-bad-count/, /^bridge-other-failure-keys-of/, /^bridge-live-credit-of/, /^bridge-heal-token-if-stale/, /^bridge-maintain-pool-ledger/, /^bridge-raccoon-official-models/, /^bridge-is-tier-hard-fail/, /^bridge-is-model-paused/, /^bridge-private-batch-window-ms/],
  ['life', /^bridge-refresh-emotion-tier/, /^bridge-maybe-schedule-morning-ritual/, /^bridge-last-qzone-post-at/, /^bridge-build-qzone-nudge/, /^bridge-build-diary-night-prompt/, /^bridge-append-recent-message/],
  ['wake', /^action-feedback/, /^bridge-evaluate-outreach/, /^bridge-beg-cooldown-remain-of/, /^bridge-try-open-beg-license/, /^bridge-build-beg-hint-line/, /^bridge-build-private-beg-hint-line/, /^bridge-build-closing-nudge-line/, /^bridge-build-roast-nudge-line/, /^bridge-build-intent-nudge-line/, /^bridge-build-self-closing-line/, /^bridge-build-soft-for-owner-line/, /^bridge-build-taste-nudge-line/, /^bridge-build-desk-brief-lines/, /^bridge-build-proactive-prompt/, /^bridge-build-proactive-seed-block/, /^bridge-build-chat-directory-line/, /^bridge-build-cross-chat-line/, /^bridge-build-desktop-hand-line/, /^bridge-build-batch-prompt/, /^bridge-build-pixel-grid-text/, /^bridge-build-sdk-out-segments/, /^bridge-build-time-sense-line/, /^bridge-build-wake-reminder-prompt/, /^butler-trigger/],
  ['ops', /^bridge-plugin-proxy-/, /^bridge-resolve-/, /^bridge-ensure-/, /^bridge-process-verdict/, /^bridge-grant-desktop-lease/, /^bridge-redact-sensitive/, /^bridge-router-v1-headers/, /^bridge-room-token-/, /^bridge-sync-room-token/, /^bridge-sync-token-to-file/, /^bridge-release-daily-pause/, /^app-state/, /^artifact-lib/, /^bridge-absorb-/, /^static-asset/, /^bridge-drop-sticky-session/, /^console-html-token-form/, /^bridge-plugin-session-chat/, /^shared-runtime-state-lib/, /^mcp-tmp-probe/, /^tmp-probe-range/],
  // 第二拨（--check 报的 26 个里的目录级文件：按文件名前缀认，不改目录表）
  ['memory', /^intelligent-/, /^followup-lib/, /^her-inject-bridge/],
  ['outbound', /^reply-/, /^text-/, /^forward\./, /^turn-gate/],
  ['media', /^bridge-is-safe-local-media-path/, /^qq-face-lib/],
  ['wake', /^desk-brief-lib/],
  ['life', /^organic-lib/, /^scene-cards-lib/],
  ['model', /^qq-model-view/],
];

/** 口语 → 代码里的叫法（2026-12-28：拿 14 条真实口语测出来 --find 只命中域、文件数全 0，才补的这张表）。
 *  加词只加在真实用户说过的说法上，不要给每个英文名反推一个中文别名——那是臆想，不是需求。 */
const ALIAS = new Map([
  ['睡觉', ['sleep', 'presleep', 'deep-sleep']],
  ['睡', ['sleep']],
  ['打盹', ['sleep', 'nap']],
  ['失忆', ['carryover', 'carry-over', 'recap', 'memory']],
  ['换本子', ['carryover', 'carry-over', 'recap']],
  ['压缩', ['compaction', 'compact', 'prune']],
  ['不回我', ['wake', 'silent', 'watchdog', 'unsettled']],
  ['不理我', ['wake', 'silent', 'watchdog', 'unsettled']],
  ['发到群里', ['egress', 'guard', 'dup-guard', 'quote', 'aim']],
  ['串台', ['egress', 'guard', 'quote', 'aim', 'dup']],
  ['重复发', ['repeat', 'guard', 'dup']],
  ['重复', ['repeat', 'dup']],
  ['额度', ['quota', 'tier', 'balance', 'credit']],
  ['日记', ['diary', 'journal']],
  ['表情包', ['meme', 'sticker']],
  ['记忆', ['memory', 'recall', 'carryover']],
  ['唤醒', ['wake', 'proactive', 'butler']],
  ['生活线', ['life', 'diary', 'day-book', 'her-day']],
  ['她的一天', ['her-day', 'day-book']],
  ['主动说话', ['proactive', 'outreach', 'wake']],
  ['人格', ['identity', 'persona', 'constitution']],
  ['身份', ['identity', 'persona']],
  ['情绪', ['emotion', 'affinity', 'mood']],
  ['语音', ['voice', 'tts']],
  ['视频', ['video']],
  ['图片', ['vision', 'image']],
  ['看图', ['vision', 'describe-image']],
  ['提交', ['commit', 'lease', 'recon']],
  ['测试', ['test', 'verify', 'gate']],
  ['工具', ['tool', 'mcp']],
  ['她的状态', ['her-state', 'runtime-state']],
  ['状态', ['state', 'runtime-state']],
]);

/** 目录直映射：src 下的子目录优先按表归域，没列到的进 misc。 */
const DIR_TO_DOMAIN = new Map();
for (const d of DOMAINS) for (const dir of d.dirs) DIR_TO_DOMAIN.set(dir, d.id);

const argOf = (name, fallback = '') => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const has = (name) => process.argv.includes(`--${name}`);

function listFiles() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(js|mjs|cjs)$/.test(e.name)) continue;
      out.push({ abs: p, rel: path.relative(ROOT, p).split(path.sep).join('/'), base: e.name, size: fs.statSync(p).size });
    }
  };
  walk(SRC);
  return out;
}

/** 归域：目录优先（相对 src 的第一段），其次文件名规则，最后 misc。 */
function domainOf(file) {
  const parts = file.rel.replace(/^src\//, '').split('/');
  if (parts.length > 1 && DIR_TO_DOMAIN.has(parts[0])) return DIR_TO_DOMAIN.get(parts[0]);
  for (const d of DOMAINS) for (const re of d.files) if (re.test(file.base)) return d.id;
  for (const [id, ...res] of EXTRA) for (const re of res) if (re.test(file.base)) return id;
  return 'misc';
}

const files = listFiles();
const byDomain = new Map();
for (const d of DOMAINS) byDomain.set(d.id, []);
byDomain.set('misc', []);
for (const f of files) byDomain.get(domainOf(f)).push(f);

if (has('check')) {
  const misc = byDomain.get('misc');
  if (!misc.length) { console.log('✔ 所有 ' + files.length + ' 个 src 文件都归到了域，没有遗留。'); process.exit(0); }
  console.log('✘ 有 ' + misc.length + ' 个文件没归进任何域：');
  for (const f of misc.slice(0, 40)) console.log('  ' + f.rel);
  if (misc.length > 40) console.log('  ... 还有 ' + (misc.length - 40) + ' 个');
  console.log('\n补法：在 scripts/feature-map.mjs 的 DOMAINS 里给对应域加一条文件名正则，或加一个目录映射。');
  process.exit(1);
}

if (argOf('file')) {
  const want = argOf('file');
  const hit = files.find((f) => f.base === want || f.rel === want || f.rel.endsWith('/' + want));
  if (!hit) { console.log('找不到文件：' + want); process.exit(2); }
  const id = domainOf(hit);
  const d = DOMAINS.find((x) => x.id === id);
  console.log(hit.rel);
  console.log('  域：' + (d ? d.name + ' (' + d.id + ')' : '未归域 misc'));
  if (d) console.log('  用法：' + d.hint);
  process.exit(0);
}

if (argOf('find')) {
  const raw = argOf('find');
  const kw = raw.toLowerCase();
  // 口语展开（2026-12-28 验证后补）：用户会说「睡觉」「失忆」「不回我」「重复发」，
  // 代码里叫 sleep / carryover / wake / repeat。不展开的话 --find 只命中「域」，
  // 文件数永远是 0 —— 那等于只告诉他「在生活线这一域」，他还得在 68 个文件里翻，
  // 比直接 grep 更绕。实测 14 条真实口语里 5 条完全听不懂，所以这张表必须有。
  const alias = ALIAS.get(raw) || ALIAS.get(kw) || [];
  const words = [kw, ...alias.map((a) => String(a).toLowerCase())];
  const hitDomains = DOMAINS.filter((d) => words.some((w) => d.name.toLowerCase().includes(w) || d.hint.toLowerCase().includes(w) || d.id.includes(w)));
  // 命中词越多越相关：--find=额度 展开成 quota/tier/balance/credit 会撞 58 个文件，
  // 不排序等于没缩小范围。按「同时命中几个词」降序，同分再按路径。
  const hitFiles = files
    .map((f) => {
      const low = f.base.toLowerCase();
      const relLow = f.rel.toLowerCase();
      const matched = words.filter((w) => low.includes(w) || relLow.includes(w));
      return { ...f, matched, score: matched.length };
    })
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  if (has('json')) { console.log(JSON.stringify({ keyword: kw, alias, domains: hitDomains, files: hitFiles }, null, 2)); process.exit(0); }
  if (alias.length) console.log(`（「${raw}」在你代码里叫：${alias.join(' / ')}）\n`);
  if (hitDomains.length) { console.log('命中域：'); for (const d of hitDomains) console.log('  ' + d.name + ' (' + d.id + ') — ' + d.hint); }
  if (hitFiles.length) {
    console.log('命中文件（' + hitFiles.length + ' 个）：');
    for (const f of hitFiles.slice(0, 30)) {
      const why = f.matched.filter((w) => w !== kw).join('+');
      console.log('  ' + f.rel + '  ' + Math.round(f.size / 1024) + ' KB  [' + domainOf(f) + ']' + (why ? '  ← ' + why : ''));
    }
    if (hitFiles.length > 30) console.log('  ... 还有 ' + (hitFiles.length - 30) + ' 个，加 --json 拿全量');
  }
  if (!hitDomains.length && !hitFiles.length) console.log('没找到「' + kw + '」。试试更短的关键词，或用 --check 看归类全貌。');
  process.exit(0);
}

const summary = DOMAINS.map((d) => {
  const list = byDomain.get(d.id);
  return { id: d.id, name: d.name, hint: d.hint, files: list.length, kb: Math.round(list.reduce((a, f) => a + f.size, 0) / 1024) };
});
const misc = byDomain.get('misc');

if (has('json')) { console.log(JSON.stringify({ totalFiles: files.length, domains: summary, misc: misc.map((f) => f.rel) }, null, 2)); process.exit(0); }

console.log('src 共 ' + files.length + ' 个文件，' + summary.length + ' 个域：\n');
for (const s of summary) {
  console.log('  ' + s.name.padEnd(14, '　') + String(s.files).padStart(4) + ' 个  ' + String(s.kb).padStart(6) + ' KB');
  console.log('    ' + s.hint);
}
if (misc.length) console.log('\n未归域：' + misc.length + ' 个（跑 --check 看清单）');
console.log('\n查法：node scripts/feature-map.mjs --find=唤醒    /    --file=bridge-carryover.js');
