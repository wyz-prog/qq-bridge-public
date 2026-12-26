// createRolePresetRoutes：由 AST 切段器从 bridge.js 搬出的端点族（'/api/presets' / '/api/role' / '/api/role-mode' / '/api/roles' / '/api/roles/content' / '/api/roles/limit' / '/api/roles/create' / '/api/roles/update' / '/api/roles/rename' / '/api/roles/delete' / '/api/preset/sim-prompt' / '/api/preset/sim-prompt' / '/api/preset/sim-prompt/backups' / '/api/preset/sim-prompt/restore'）
// 依赖全部走 deps.*（按引用注入；let 状态请传 getter）；返回 { 'METHOD /path': handler }，命中即已处理。

export function createRolePresetRoutes(deps) {
  return {
    'GET /api/presets': (ctx) => H0(deps, ctx),
    'POST /api/role': (ctx) => H1(deps, ctx),
    'POST /api/role-mode': (ctx) => H2(deps, ctx),
    'GET /api/roles': (ctx) => H3(deps, ctx),
    'GET /api/roles/content': (ctx) => H4(deps, ctx),
    'POST /api/roles/limit': (ctx) => H5(deps, ctx),
    'POST /api/roles/create': (ctx) => H6(deps, ctx),
    'POST /api/roles/update': (ctx) => H7(deps, ctx),
    'POST /api/roles/rename': (ctx) => H8(deps, ctx),
    'POST /api/roles/delete': (ctx) => H9(deps, ctx),
    'GET /api/preset/sim-prompt': (ctx) => H10(deps, ctx),
    'POST /api/preset/sim-prompt': (ctx) => H11(deps, ctx),
    'GET /api/preset/sim-prompt/backups': (ctx) => H12(deps, ctx),
    'POST /api/preset/sim-prompt/restore': (ctx) => H13(deps, ctx),
  };
}

// 收口（2026-12-14）：四个仿真提示词端点原本各自重复「取 preset 名 + 未知就 400」两行，
// clone-gate 点名成对克隆。抽成一函数，行为不变（未知仍 400 并已回包，调用方 return 即止）。
const pickPreset = (deps, raw) => {
  const preset = deps.knownPresetName(raw);
  if (!preset) deps.sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(deps.PRESET_NAMES).join(' / ')}）` }, 400);
  return preset;
};

// 收口：建人格与改人格的前奏（读 body + 两个校验 + 400）一模一样，只差后面「已存在 / 不存在」判断。
const readRoleDraft = async (deps, body) => {
  try { return { name: deps.validateRoleName(body.name), content: deps.validateRoleContent(body.content) }; }
  catch (error) { deps.sendJson({ ok: false, error: error.message }, 400); return null; }
};

const H0 = async (deps, ctx) => {
  let presets = [];
  try {
    const { presets: list } = deps.unwrap(await deps.api.agentPresets.list({}), 'agentPreset.list');
    presets = list.map((p) => ({ id: p.id, trust: p.trust ?? 'system' }));
  } catch {}
  deps.sendJson({ presets });
  return;
};

const H1 = async (deps, ctx) => {
  const body = await deps.readBody();
  const rs = deps.readRoleState();
  if (body.role && typeof body.role === 'string') {
    const name = deps.sanitizeRoleName(body.role);
    if (!deps.fs.existsSync(deps.path.join(deps.ROOT, 'roles', name + '.md'))) {
      deps.sendJson({ ok: false, error: `角色「${name}」不存在（roles/${name}.md）` }, 400);
      return;
    }
    deps.writeRoleState(name, rs.mode);
    deps.log(`控制台：角色已设置为 ${name}`);
    deps.sendJson({ ok: true, role: name });
  } else {
    deps.writeRoleState(null, rs.mode);
    deps.log('控制台：角色已清除');
    deps.sendJson({ ok: true, role: null });
  }
  return;
};

const H2 = async (deps, ctx) => {
  const body = await deps.readBody();
  const rs = deps.readRoleState();
  const mode = body.mode === 'silent' ? 'silent' : 'active';
  deps.writeRoleState(rs.role, mode);
  deps.log(`控制台：静默模式 ${mode === 'silent' ? '开启' : '关闭'}`);
  deps.sendJson({ ok: true, roleMode: mode });
  return;
};

const H3 = async (deps, ctx) => {
  const rs = deps.readRoleState();
  const summaries = deps.roleSummaries();
  deps.sendJson({
    // roles 保持「人格名字符串数组」的既有契约（scripts/test-console.mjs 等调用方依赖它）；
    // 富信息放在 summaries 里，新老调用方互不影响。
    roles: summaries.map((role) => role.name),
    summaries,
    current: rs.role ?? null,
    limits: { nameMax: deps.ROLE_NAME_MAX, contentMaxBytes: deps.ROLE_CONTENT_MAX_BYTES, injectMaxChars: deps.roleInjectMaxChars },
  });
  return;
};

const H4 = async (deps, ctx) => {
  const { url } = ctx;
  let name;
  try { name = deps.validateRoleName(url.searchParams.get('name')); } catch (error) { deps.sendJson({ ok: false, error: error.message }, 400); return; }
  if (!deps.fs.existsSync(deps.roleFilePath(name))) { deps.sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return; }
  const content = deps.readRoleContent(name);
  deps.sendJson({
    ok: true,
    name,
    content,
    chars: content.length,
    bytes: Buffer.byteLength(content, 'utf8'),
    warnings: deps.roleWarnings(content),
    limits: { injectMaxChars: deps.roleInjectMaxChars },
    stats: deps.roleCharStats(content),
    // 每个小节在各模式下是否会被注入，供控制台预览「这条规则到底生不生效」
    sections: { v1: deps.roleSectionReport(content, 'v1'), v2: deps.roleSectionReport(content, 'v2') },
  });
  return;
};

const H5 = async (deps, ctx) => {
  const body = await deps.readBody();
  const next = deps.applyRoleInjectLimit(body.maxInjectChars);
  const configFile = deps.path.join(deps.ROOT, 'config.json');
  const file = deps.readConfigObject(configFile);
  file.role = { ...(file.role ?? {}), maxInjectChars: next };
  deps.atomicWriteJson(configFile, file);
  deps.cfg.role = { ...(deps.cfg.role ?? {}), maxInjectChars: next };
  deps.setRoleInjectMaxChars(next);
  deps.log(`控制台：人格注入上限已设为 ${next} 字符（下一条消息生效）`);
  deps.sendJson({ ok: true, maxInjectChars: next, limits: { injectMaxChars: next } });
  return;
};

const H6 = async (deps, ctx) => {
  const body = await deps.readBody();
  const draft = await readRoleDraft(deps, body);
  if (!draft) return;
  const { name, content } = draft;
  if (deps.fs.existsSync(deps.roleFilePath(name))) { deps.sendJson({ ok: false, error: `人格「${name}」已存在` }, 400); return; }
  deps.writeRoleContent(name, content);
  deps.log(`控制台：创建人格「${name}」（${content.length} 字符）`);
  deps.sendJson({ ok: true, role: name, warnings: deps.roleWarnings(content) });
  return;
};

const H7 = async (deps, ctx) => {
  const body = await deps.readBody();
  const draft = await readRoleDraft(deps, body);
  if (!draft) return;
  const { name, content } = draft;
  if (!deps.fs.existsSync(deps.roleFilePath(name))) { deps.sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return; }
  deps.writeRoleContent(name, content);
  deps.log(`控制台：更新人格「${name}」（${content.length} 字符）`);
  deps.sendJson({ ok: true, role: name, chars: content.length, warnings: deps.roleWarnings(content) });
  return;
};

const H8 = async (deps, ctx) => {
  const body = await deps.readBody();
  let from; let to;
  try { from = deps.validateRoleName(body.from); to = deps.validateRoleName(body.to); }
  catch (error) { deps.sendJson({ ok: false, error: error.message }, 400); return; }
  if (from === to) { deps.sendJson({ ok: true, role: to, renamed: false }); return; }
  if (!deps.fs.existsSync(deps.roleFilePath(from))) { deps.sendJson({ ok: false, error: `人格「${from}」不存在` }, 404); return; }
  if (deps.fs.existsSync(deps.roleFilePath(to))) { deps.sendJson({ ok: false, error: `人格「${to}」已存在` }, 400); return; }
  deps.fs.renameSync(deps.roleFilePath(from), deps.roleFilePath(to));
  const rs = deps.readRoleState();
  const switched = rs.role === from;
  if (switched) deps.writeRoleState(to, rs.mode);
  deps.log(`控制台：人格重命名「${from}」→「${to}」${switched ? '（当前启用中，已跟随切换）' : ''}`);
  deps.sendJson({ ok: true, role: to, renamed: true, currentFollowed: switched });
  return;
};

const H9 = async (deps, ctx) => {
  const body = await deps.readBody();
  let name;
  try { name = deps.validateRoleName(body.name); } catch (error) { deps.sendJson({ ok: false, error: error.message }, 400); return; }
  if (!deps.fs.existsSync(deps.roleFilePath(name))) { deps.sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return; }
  deps.fs.rmSync(deps.roleFilePath(name));
  const rs = deps.readRoleState();
  const cleared = rs.role === name;
  if (cleared) deps.writeRoleState(null, rs.mode);
  deps.log(`控制台：删除人格「${name}」${cleared ? '（该人格正在启用，已同时清除当前人格）' : ''}`);
  deps.sendJson({ ok: true, deleted: name, clearedCurrent: cleared });
  return;
};

const H10 = async (deps, ctx) => {
  const { url } = ctx;
  const preset = pickPreset(deps, url.searchParams.get('preset'));
  if (!preset) return;
  try {
    const { prefix } = deps.readPresetPromptText(preset);
    deps.sendJson({
      ok: true,
      content: prefix,
      chars: prefix.length,
      bytes: Buffer.byteLength(prefix, 'utf8'),
      warnings: deps.presetPromptWarnings(prefix),
      status: deps.presetStatus(preset),
      presets: Object.values(deps.PRESET_NAMES).map((n) => deps.presetStatus(n)),
    });
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? '读取预设失败', status: deps.presetStatus(preset) }, 500);
  }
  return;
};

const H11 = async (deps, ctx) => {
  const body = await deps.readBody();
  const preset = pickPreset(deps, body.preset);
  if (!preset) return;
  let nextText;
  try {
    const { text, prefix } = deps.readPresetPromptText(preset);
    // 内容没变就不要写：写回会把折叠块规整成字面量块（值不变但排版变化），
    // 让一次"打开又保存"把整个提示词块变成全删全加的 diff，失去可复审性。
    const normalized = String(body.content ?? '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
    if (normalized === prefix) {
      deps.sendJson({ ok: true, unchanged: true, chars: prefix.length, warnings: deps.presetPromptWarnings(prefix), synced: deps.fs.existsSync(deps.installedPresetYaml(preset)), requiresRestart: false, status: deps.presetStatus(preset) });
      return;
    }
    nextText = deps.renderPresetPromptYaml(text, body.content, preset === deps.PRESET_NAMES.v1 ? 'v1' : 'v2');
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? '校验失败' }, 400);
    return;
  }
  const warnings = deps.presetPromptWarnings(body.content);
  let sourceBackup = null;
  try {
    sourceBackup = deps.backupPresetFile(preset);
    deps.atomicWriteText(deps.presetSourceYaml(preset), nextText);
    // 同步到 DSH 实际读取的安装目录。
    // 注意：安装副本**不做仓库内备份**——它的内容与刚写好的源文件一致，
    // 备份它等于把含本机绝对路径的快照塞进仓库工作区，没有额外价值。
    const installed = deps.installedPresetYaml(preset);
    if (deps.fs.existsSync(installed)) {
      deps.fs.copyFileSync(deps.presetSourceYaml(preset), installed);
    }
  } catch (error) {
    // 尽力回滚源文件，避免留下半截状态
    if (sourceBackup && deps.fs.existsSync(sourceBackup)) {
      try { deps.fs.copyFileSync(sourceBackup, deps.presetSourceYaml(preset)); } catch {}
    }
    deps.sendJson({ ok: false, error: `写入失败：${error?.message ?? error}` }, 500);
    return;
  }
  deps.log(`控制台：${preset} 仿真提示词已更新（${String(body.content ?? '').length} 字符）${warnings.length ? `，${warnings.length} 条警告` : ''}；需重启 DSH 生效`);
  deps.sendJson({
    ok: true,
    chars: String(body.content ?? '').length,
    warnings,
    synced: deps.fs.existsSync(deps.installedPresetYaml(preset)),
    requiresRestart: true,
    status: deps.presetStatus(preset),
  });
  return;
};

const H12 = async (deps, ctx) => {
  const { url } = ctx;
  const preset = pickPreset(deps, url.searchParams.get('preset'));
  if (!preset) return;
  try {
    deps.sendJson({ ok: true, backups: deps.listPresetBackups(preset) });
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? '读取备份失败' }, 500);
  }
  return;
};

const H13 = async (deps, ctx) => {
  const body = await deps.readBody();
  const preset = pickPreset(deps, body.preset);
  if (!preset) return;
  try {
    const requested = String(body.file ?? '').trim();
    const candidates = deps.listPresetBackups(preset).map((b) => b.file);
    const target = requested || candidates[0];
    // 只允许还原本预设目录下的备份文件，拒绝任何路径穿越
    if (!target || !candidates.includes(target)) { deps.sendJson({ ok: false, error: '没有可用的备份' }, 400); return; }
    const backupPath = deps.path.join(deps.PRESET_BACKUP_DIR, target);
    const restored = deps.fs.readFileSync(backupPath, 'utf8');
    const restoredPrefix = deps.extractPresetPrefix(restored);
    if (restoredPrefix === null) { deps.sendJson({ ok: false, error: '备份内容不是有效的预设文件' }, 400); return; }
    // 还原路径必须与保存路径同样严格：旧备份可能来自安全基线加入之前，
    // 直接还原会把弱化版提示词（缺「你没有本地工具」等不变量）写回去。
    // 不变量清单**按预设取**：一代本来就没有「你没有本地工具」这类工具面表述。
    const blockers = deps.presetPromptBlockers(restoredPrefix, preset === deps.PRESET_NAMES.v1 ? 'v1' : 'v2');
    if (blockers.length) {
      deps.sendJson({ ok: false, error: `该备份不满足当前的安全不变量，拒绝还原：${blockers.join('；')}` }, 400);
      return;
    }
    deps.backupPresetFile(preset);
    deps.atomicWriteText(deps.presetSourceYaml(preset), restored);
    const installed = deps.installedPresetYaml(preset);
    if (deps.fs.existsSync(installed)) deps.fs.copyFileSync(deps.presetSourceYaml(preset), installed);
    deps.log(`控制台：${preset} 仿真提示词已还原自备份 ${target}；需重启 DSH 生效`);
    deps.sendJson({ ok: true, restoredFrom: target, requiresRestart: true });
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? '还原失败' }, 500);
  }
  return;
};

export const __deps = ["PRESET_BACKUP_DIR","PRESET_NAMES","ROLE_CONTENT_MAX_BYTES","ROLE_NAME_MAX","ROOT","api","applyRoleInjectLimit","atomicWriteJson","atomicWriteText","backupPresetFile","cfg","extractPresetPrefix","fs","installedPresetYaml","knownPresetName","listPresetBackups","log","path","presetPromptBlockers","presetPromptWarnings","presetSourceYaml","presetStatus","readBody","readConfigObject","readPresetPromptText","readRoleContent","readRoleState","renderPresetPromptYaml","roleCharStats","roleFilePath","roleInjectMaxChars","roleSectionReport","roleSummaries","roleWarnings","sanitizeRoleName","sendJson","setRoleInjectMaxChars","unwrap","validateRoleContent","validateRoleName","writeRoleContent","writeRoleState"];
