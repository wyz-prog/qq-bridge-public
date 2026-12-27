// 判据：人格卡（role / role-mode / roles 增删改重命名）+ 仿真提示词预设（读 / 存 / 备份 / 还原）14 个端点
//       （src/console-routes-role-preset.js）
// 口径：这族全是「读一份 state 或 yaml + 写回」，错了不报错——
//   重命名/删除时没跟随当前人格 = 当前人格指向一个不存在的文件（小吉当场失忆）；
//   预设保存把内容没变也写回 = 整个提示词块全删全加的 diff；
//   还原不做安全不变量检查 = 旧备份把弱化版提示词写回去；
//   注入上限写进 config 却没同步 cfg / 内存值 = 改完不生效，要重启才生效。
//   R1 presets 列表 | R2 role | R3 role-mode | R4 roles 摘要 | R5 roles/content
//   R6 roles/limit | R7 create | R8 update | R9 rename | R10 delete
//   R11 sim-prompt 读 | R12 sim-prompt 存 | R13 备份列表 | R14 还原
import { createRolePresetRoutes } from '../src/console-routes/console-routes-role-preset.js';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const ROOT = path.join(os.tmpdir(), 'role-preset-root');
const PRESET_NAMES = { v1: 'v1', v2: 'v2' };

const mk = (over = {}) => {
  const calls = { sendJson: [], log: [], writeState: [], writeContent: [], rename: [], rm: [], copy: [], writeText: [], backup: [], limitSet: [], cfg: null };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    readBody: async () => ({}),
    log: (m) => calls.log.push(String(m)),
    path,
    fs: {
      existsSync: () => true,
      renameSync: (a, b) => calls.rename.push([a, b]),
      rmSync: (p) => calls.rm.push(p),
      copyFileSync: (a, b) => calls.copy.push([a, b]),
      readFileSync: () => 'backup file',
    },
    ROOT,
    cfg: {},
    api: { agentPresets: { list: async () => ({ presets: [{ id: 'p1' }, { id: 'p2', trust: 'local' }] }) } },
    unwrap: (v) => v,
    readConfigObject: () => ({ role: { foo: 1 } }),
    atomicWriteJson: (f, v) => { calls.cfg = v; },
    atomicWriteText: (f, t) => calls.writeText.push([f, t]),
    readRoleState: () => ({ role: null, mode: 'active' }),
    writeRoleState: (r, m) => calls.writeState.push([r, m]),
    roleSummaries: () => [{ name: 'a' }, { name: 'b' }],
    roleFilePath: (n) => path.join(ROOT, 'roles', `${n}.md`),
    readRoleContent: () => 'hello',
    writeRoleContent: (n, c) => calls.writeContent.push([n, c]),
    validateRoleName: (n) => { if (!n || n === 'bad') throw new Error('名字不合法'); return String(n); },
    validateRoleContent: (c) => { if (!c || c === 'bad') throw new Error('内容不合法'); return String(c); },
    sanitizeRoleName: (n) => String(n).trim(),
    roleWarnings: (c) => [`w:${c.length}`],
    roleCharStats: (c) => ({ chars: c.length }),
    roleSectionReport: (c, mode) => ({ mode, ok: true }),
    applyRoleInjectLimit: (v) => { calls.limitSet.push(v); return Number(v) || 1000; },
    ROLE_NAME_MAX: 24,
    ROLE_CONTENT_MAX_BYTES: 4096,
    get roleInjectMaxChars() { return 777; },
    setRoleInjectMaxChars: (v) => calls.setInject = v,
    PRESET_NAMES,
    PRESET_BACKUP_DIR: path.join(ROOT, 'preset-backups'),
    knownPresetName: (n) => (n === 'v1' || n === 'v2' ? n : null),
    readPresetPromptText: () => ({ text: 'T', prefix: 'P' }),
    renderPresetPromptYaml: (t, c, m) => `rendered:${m}:${String(c).length}`,
    presetSourceYaml: (p) => path.join(ROOT, `preset-${p}.yaml`),
    installedPresetYaml: (p) => path.join(ROOT, `installed-${p}.yaml`),
    backupPresetFile: (p) => { calls.backup.push(p); return path.join(ROOT, 'bak.yaml'); },
    listPresetBackups: () => [{ file: 'b1.yaml' }, { file: 'b2.yaml' }],
    extractPresetPrefix: () => 'RESTORED',
    presetPromptWarnings: (c) => (c && c.length > 5 ? ['太长'] : []),
    presetPromptBlockers: () => [],
    presetStatus: (p) => ({ preset: p, ok: true }),
    ...over,
  };
  return { deps, calls, routes: createRolePresetRoutes(deps) };
};
const hit = (routes, key) => routes[key];
const url = (q = '') => new URL(`http://x/api/anything${q}`);

// ── R1 presets ───────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/presets')({ req: {}, url: url() });
  const b = calls.sendJson[0].body;
  ok('R1 预设列表：trust 缺省为 system', b.presets.length === 2 && b.presets[0].trust === 'system' && b.presets[1].trust === 'local', JSON.stringify(b));
}
{
  const { routes, calls } = mk({ api: { agentPresets: { list: async () => { throw new Error('DSH 挂了'); } } } });
  await hit(routes, 'GET /api/presets')({ req: {}, url: url() });
  ok('R1b 预设列表取不到 → 空数组不报错', Array.isArray(calls.sendJson[0].body.presets) && calls.sendJson[0].body.presets.length === 0, JSON.stringify(calls.sendJson[0].body));
}

// ── R2 role ──────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ role: 'nope' }), fs: { existsSync: () => false, renameSync() {}, rmSync() {}, copyFileSync() {}, readFileSync() {} } });
  await hit(routes, 'POST /api/role')({ req: {} });
  ok('R2 角色文件不存在 → 400 且带路径', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('roles/nope.md'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ role: ' 小吉 ' }), readRoleState: () => ({ role: 'old', mode: 'silent' }) });
  await hit(routes, 'POST /api/role')({ req: {} });
  ok('R2b 设置角色：名字先 sanitize、mode 沿用旧值', calls.writeState[0][0] === '小吉' && calls.writeState[0][1] === 'silent' && calls.sendJson[0].body.role === '小吉', JSON.stringify(calls.writeState));
}
{
  const { routes, calls } = mk({ readBody: async () => ({}), readRoleState: () => ({ role: 'x', mode: 'active' }) });
  await hit(routes, 'POST /api/role')({ req: {} });
  ok('R2c 不传 role → 清除（writeRoleState null）', calls.writeState[0][0] === null && calls.sendJson[0].body.role === null && calls.log[0].includes('角色已清除'), JSON.stringify(calls.writeState));
}
{
  // body.role 不是字符串也要走清除分支（数字/对象不能当名字）
  const { routes, calls } = mk({ readBody: async () => ({ role: 123 }) });
  await hit(routes, 'POST /api/role')({ req: {} });
  ok('R2d role 非字符串 → 清除而不是设置', calls.writeState[0][0] === null && calls.sendJson[0].body.role === null, JSON.stringify(calls.sendJson[0].body));
}

// ── R3 role-mode ─────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ mode: 'silent' }), readRoleState: () => ({ role: 'cur', mode: 'active' }) });
  await hit(routes, 'POST /api/role-mode')({ req: {} });
  ok('R3 静默：mode=role 保留、日志「开启」', calls.writeState[0][1] === 'silent' && calls.writeState[0][0] === 'cur' && calls.log[0].includes('开启'), JSON.stringify(calls.writeState));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ mode: 'whatever' }) });
  await hit(routes, 'POST /api/role-mode')({ req: {} });
  ok('R3b 非 silent 一律 active', calls.writeState[0][1] === 'active' && calls.log[0].includes('关闭') && calls.sendJson[0].body.roleMode === 'active', JSON.stringify(calls.writeState));
}

// ── R4 roles 摘要 ────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/roles')({ req: {}, url: url() });
  const b = calls.sendJson[0].body;
  ok('R4 roles 是名字数组 + summaries 富信息', JSON.stringify(b.roles) === '["a","b"]' && b.summaries.length === 2, JSON.stringify(b.roles));
  ok('R4b current 缺省 null + 三个上限', b.current === null && b.limits.nameMax === 24 && b.limits.contentMaxBytes === 4096 && b.limits.injectMaxChars === 777, JSON.stringify(b.limits));
}

// ── R5 roles/content ─────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/roles/content')({ req: {}, url: url('?name=bad') });
  ok('R5 名字不合法 → 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error === '名字不合法', JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ fs: { existsSync: () => false, renameSync() {}, rmSync() {}, copyFileSync() {}, readFileSync() {} } });
  await hit(routes, 'GET /api/roles/content')({ req: {}, url: url('?name=ok') });
  ok('R5b 人格文件不存在 → 404', calls.sendJson[0].code === 404 && calls.sendJson[0].body.error.includes('不存在'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/roles/content')({ req: {}, url: url('?name=ok') });
  const b = calls.sendJson[0].body;
  ok('R5c 内容 + 字符/字节 + 警告 + stats + v1/v2 两套 sections',
    b.ok && b.content === 'hello' && b.chars === 5 && b.bytes === 5 && b.warnings[0] === 'w:5'
    && b.stats.chars === 5 && b.sections.v1.mode === 'v1' && b.sections.v2.mode === 'v2' && b.limits.injectMaxChars === 777, JSON.stringify(b));
}

// ── R6 roles/limit ───────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ maxInjectChars: '1234' }) });
  await hit(routes, 'POST /api/roles/limit')({ req: {} });
  ok('R6 上限落 config.json 且保留原 role 键', calls.limitSet[0] === '1234' && calls.cfg.role.foo === 1 && calls.cfg.role.maxInjectChars === 1234, JSON.stringify(calls.cfg));
  ok('R6b 同时写 cfg 与内存值（否则要重启才生效）', calls.setInject === 1234 && calls.sendJson[0].body.limits.injectMaxChars === 1234, JSON.stringify({ set: calls.setInject, body: calls.sendJson[0].body }));
}
{
  const { routes, calls } = mk({ cfg: { role: { other: 2 } }, readConfigObject: () => ({ role: { other: 2 } }), readBody: async () => ({ maxInjectChars: 'abc' }) });
  await hit(routes, 'POST /api/roles/limit')({ req: {} });
  ok('R6c 非法值落到默认 1000，并保留 cfg 里原有键', calls.cfg.role.maxInjectChars === 1000 && calls.cfg.role.other === 2, JSON.stringify(calls.cfg));
}

// ── R7 create ────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'bad', content: 'x' }) });
  await hit(routes, 'POST /api/roles/create')({ req: {} });
  ok('R7 名字校验失败 → 400 且不写文件', calls.sendJson[0].code === 400 && calls.writeContent.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'a', content: 'bad' }) });
  await hit(routes, 'POST /api/roles/create')({ req: {} });
  ok('R7b 内容校验失败 → 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error === '内容不合法', JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'a', content: 'hi' }) });
  await hit(routes, 'POST /api/roles/create')({ req: {} });
  ok('R7c 已存在 → 400 且不覆盖', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('已存在') && calls.writeContent.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({
    fs: { existsSync: () => false, renameSync() {}, rmSync() {}, copyFileSync() {}, readFileSync() {} },
    readBody: async () => ({ name: 'a', content: 'hi' }),
  });
  await hit(routes, 'POST /api/roles/create')({ req: {} });
  ok('R7d 新建成功 → 落盘 + 警告 + 日志', calls.writeContent[0][0] === 'a' && calls.sendJson[0].body.warnings[0] === 'w:2' && calls.log[0].includes('创建人格'), JSON.stringify(calls.sendJson[0].body));
}

// ── R8 update ────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ fs: { existsSync: () => false, renameSync() {}, rmSync() {}, copyFileSync() {}, readFileSync() {} }, readBody: async () => ({ name: 'a', content: 'hi' }) });
  await hit(routes, 'POST /api/roles/update')({ req: {} });
  ok('R8 不存在 → 404（不许凭空建）', calls.sendJson[0].code === 404 && calls.writeContent.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'a', content: 'hello' }) });
  await hit(routes, 'POST /api/roles/update')({ req: {} });
  ok('R8b 更新成功 → chars 回填', calls.writeContent[0][1] === 'hello' && calls.sendJson[0].body.chars === 5 && calls.log[0].includes('更新人格'), JSON.stringify(calls.sendJson[0].body));
}

// ── R9 rename ────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ from: 'a', to: 'a' }) });
  await hit(routes, 'POST /api/roles/rename')({ req: {} });
  ok('R9 同名 → renamed:false 且不动文件', calls.sendJson[0].body.renamed === false && calls.rename.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ from: 'bad', to: 'b' }) });
  await hit(routes, 'POST /api/roles/rename')({ req: {} });
  ok('R9b 名字不合法 → 400', calls.sendJson[0].code === 400, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ from: 'a', to: 'b' }), fs: { existsSync: (p) => !p.endsWith('a.md'), renameSync: () => calls.rename.push(1), rmSync() {}, copyFileSync() {}, readFileSync() {} } });
  await hit(routes, 'POST /api/roles/rename')({ req: {} });
  ok('R9c 源不存在 → 404', calls.sendJson[0].code === 404 && calls.rename.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ from: 'a', to: 'b' }) });
  await hit(routes, 'POST /api/roles/rename')({ req: {} });
  ok('R9d 目标已存在 → 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('已存在'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ from: 'a', to: 'b' }), readRoleState: () => ({ role: 'a', mode: 'silent' }), fs: { existsSync: (p) => p.endsWith('a.md'), renameSync: (x, y) => calls.rename.push([x, y]), rmSync() {}, copyFileSync() {}, readFileSync() {} } });
  await hit(routes, 'POST /api/roles/rename')({ req: {} });
  ok('R9e 改的正是当前人格 → 跟着切换 + currentFollowed', calls.rename.length === 1 && calls.writeState[0][0] === 'b' && calls.sendJson[0].body.currentFollowed === true && calls.log[0].includes('已跟随切换'), JSON.stringify({ rename: calls.rename, ws: calls.writeState }));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ from: 'a', to: 'b' }), readRoleState: () => ({ role: 'other', mode: 'active' }), fs: { existsSync: (p) => p.endsWith('a.md'), renameSync: (x, y) => calls.rename.push([x, y]), rmSync() {}, copyFileSync() {}, readFileSync() {} } });
  await hit(routes, 'POST /api/roles/rename')({ req: {} });
  ok('R9f 改的不是当前人格 → 不碰 role-state、不提示跟随', calls.writeState.length === 0 && calls.sendJson[0].body.currentFollowed === false && !calls.log[0].includes('已跟随切换'), JSON.stringify({ ws: calls.writeState, log: calls.log[0] }));
}

// ── R10 delete ───────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'a' }), fs: { existsSync: () => false, renameSync() {}, rmSync() {}, copyFileSync() {}, readFileSync() {} } });
  await hit(routes, 'POST /api/roles/delete')({ req: {} });
  ok('R10 不存在 → 404 且不删', calls.sendJson[0].code === 404 && calls.rm.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'bad' }) });
  await hit(routes, 'POST /api/roles/delete')({ req: {} });
  ok('R10b 名字不合法 → 400', calls.sendJson[0].code === 400, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'a' }), readRoleState: () => ({ role: 'a', mode: 'silent' }) });
  await hit(routes, 'POST /api/roles/delete')({ req: {} });
  ok('R10c 删的是当前人格 → 同时清除当前人格', calls.rm[0].endsWith('a.md') && calls.writeState[0][0] === null && calls.sendJson[0].body.clearedCurrent === true, JSON.stringify({ rm: calls.rm, ws: calls.writeState }));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ name: 'a' }), readRoleState: () => ({ role: 'x', mode: 'silent' }) });
  await hit(routes, 'POST /api/roles/delete')({ req: {} });
  ok('R10d 删的不是当前人格 → 不清当前人格', calls.writeState.length === 0 && calls.sendJson[0].body.clearedCurrent === false && !calls.log[0].includes('已同时清除'), JSON.stringify(calls.sendJson[0].body));
}

// ── R11 sim-prompt 读 ────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/preset/sim-prompt')({ req: {}, url: url('?preset=nope') });
  ok('R11 未知预设 → 400 且列出可选项', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('v1 / v2'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/preset/sim-prompt')({ req: {}, url: url('?preset=v2') });
  const b = calls.sendJson[0].body;
  ok('R11b 读到 prefix + 字符/字节 + 警告 + status + presets 两项',
    b.ok && b.content === 'P' && b.chars === 1 && b.bytes === 1 && Array.isArray(b.warnings) && b.status.preset === 'v2' && b.presets.length === 2, JSON.stringify(b));
}
{
  const { routes, calls } = mk({ readPresetPromptText: () => { throw new Error('yaml 坏了'); } });
  await hit(routes, 'GET /api/preset/sim-prompt')({ req: {}, url: url('?preset=v1') });
  ok('R11c 读失败 → 500 且带 status（控制台才知道文件啥状态）', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === 'yaml 坏了' && calls.sendJson[0].body.status.preset === 'v1', JSON.stringify(calls.sendJson[0].body));
}

// ── R12 sim-prompt 存 ────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'nope' }) });
  await hit(routes, 'POST /api/preset/sim-prompt')({ req: {} });
  ok('R12 未知预设 → 400 且不写', calls.sendJson[0].code === 400 && calls.writeText.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v2', content: 'P' }) });
  await hit(routes, 'POST /api/preset/sim-prompt')({ req: {} });
  ok('R12b 内容没变（含尾部换行）→ unchanged 且零写入', calls.sendJson[0].body.unchanged === true && calls.backup.length === 0 && calls.writeText.length === 0 && calls.sendJson[0].body.requiresRestart === false, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v2', content: 'NEW' }) });
  await hit(routes, 'POST /api/preset/sim-prompt')({ req: {} });
  ok('R12c 内容变了 → 先备份再写源 + 同步安装副本 + 要求重启',
    calls.backup[0] === 'v2' && calls.writeText[0][1] === 'rendered:v2:3' && calls.copy.length === 1 && calls.sendJson[0].body.requiresRestart === true && calls.sendJson[0].body.synced === true,
    JSON.stringify({ backup: calls.backup, write: calls.writeText, copy: calls.copy, body: calls.sendJson[0].body }));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v1', content: 'NEW' }), fs: { existsSync: (p) => !p.includes('installed'), renameSync() {}, rmSync() {}, copyFileSync: (a, b) => calls.copy.push([a, b]), readFileSync() {} } });
  await hit(routes, 'POST /api/preset/sim-prompt')({ req: {} });
  ok('R12d 安装副本不存在 → 不同步但仍成功', calls.copy.length === 0 && calls.writeText.length === 1 && calls.sendJson[0].body.synced === false, JSON.stringify(calls.sendJson[0].body));
}
{
  const e = new Error('磁盘满了');
  const { routes, calls } = mk({
    readBody: async () => ({ preset: 'v2', content: 'NEW' }),
    atomicWriteText: () => { throw e; },
  });
  await hit(routes, 'POST /api/preset/sim-prompt')({ req: {} });
  ok('R12e 写入失败 → 用备份回滚源文件 + 500', calls.copy.some(([a]) => a.endsWith('bak.yaml')) && calls.sendJson[0].code === 500 && calls.sendJson[0].body.error.includes('磁盘满了'), JSON.stringify({ copy: calls.copy, body: calls.sendJson[0].body }));
}

{
  // 备份都没拿到就炸了：没有 sourceBackup 就没有可回滚的东西，不准拿 null 去 copy
  const { routes, calls } = mk({
    readBody: async () => ({ preset: 'v2', content: 'NEW' }),
    backupPresetFile: () => { throw new Error('备份目录不可写'); },
  });
  await hit(routes, 'POST /api/preset/sim-prompt')({ req: {} });
  ok('R12f 没拿到备份就失败 → 不回滚、直接 500', calls.copy.length === 0 && calls.sendJson[0].code === 500 && calls.sendJson[0].body.error.includes('备份目录不可写'), JSON.stringify({ copy: calls.copy, body: calls.sendJson[0].body }));
}

// ── R13 备份列表 ─────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/preset/sim-prompt/backups')({ req: {}, url: url('?preset=nope') });
  ok('R13 未知预设 → 400', calls.sendJson[0].code === 400, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/preset/sim-prompt/backups')({ req: {}, url: url('?preset=v1') });
  ok('R13b 列出备份', calls.sendJson[0].body.backups.length === 2, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ listPresetBackups: () => { throw new Error('目录没了'); } });
  await hit(routes, 'GET /api/preset/sim-prompt/backups')({ req: {}, url: url('?preset=v1') });
  ok('R13c 列不出来 → 500', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '目录没了', JSON.stringify(calls.sendJson[0].body));
}

// ── R14 还原 ─────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'nope' }) });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14 未知预设 → 400', calls.sendJson[0].code === 400, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v1', file: '../../etc/passwd' }) });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14b 路径穿越（不在候选里）→ 400 且不读不写', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error === '没有可用的备份' && calls.writeText.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v1' }), listPresetBackups: () => [] });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14c 一个备份都没有 → 400', calls.sendJson[0].code === 400 && calls.writeText.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v1' }), extractPresetPrefix: () => null });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14d 备份内容不是有效预设 → 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('不是有效的预设'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v2' }), presetPromptBlockers: () => ['缺「你没有本地工具」', '缺边界声明'] });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14e 安全不变量不过 → 400 且把缺的条目列出来', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('拒绝还原') && calls.sendJson[0].body.error.includes('缺边界声明') && calls.writeText.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v2' }) });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14f 不带 file → 用第一份备份；还原前先备份当前 + 同步安装副本',
    calls.sendJson[0].body.restoredFrom === 'b1.yaml' && calls.backup[0] === 'v2' && calls.writeText[0][1] === 'backup file' && calls.copy.length === 1 && calls.sendJson[0].body.requiresRestart === true,
    JSON.stringify({ body: calls.sendJson[0].body, backup: calls.backup, copy: calls.copy }));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v1', file: 'b2.yaml' }) });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14g 点名 b2.yaml 就还 b2，日志记来源', calls.sendJson[0].body.restoredFrom === 'b2.yaml' && calls.log[0].includes('b2.yaml'), JSON.stringify(calls.log[0]));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ preset: 'v1' }), fs: { existsSync: () => true, renameSync() {}, rmSync() {}, copyFileSync() {}, readFileSync: () => { throw new Error('读不动'); } } });
  await hit(routes, 'POST /api/preset/sim-prompt/restore')({ req: {} });
  ok('R14h 读备份炸了 → 500 且不改文件', calls.sendJson[0].code === 500 && calls.writeText.length === 0 && calls.backup.length === 0, JSON.stringify(calls.sendJson[0].body));
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) process.exit(1);