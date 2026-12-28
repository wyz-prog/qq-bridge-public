// test-cov-ledger-fns — 直测 bridge-fns-ledger 的纯函数簇。
//
// 为什么要这么写：这个文件里的函数全部通过 `S.x` 取配置，而 `S` 是 bridge.js:295 的
// `export const S = {}`，真正填值发生在 bridge.js:685 的 `Object.assign(S, {...})`（main 之后）。
// 所以单跑测试时 S 是空的，直接调 knownPresetName('') 会 TypeError —— 这不是产品 bug，
// 是测试环境没走 main。这里按 bridge.js:685-698 的同一份键名把最小集合注入进去。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-fns-'));
process.env.DSH_HOME = path.join(tmp, '.dsh');

const { S } = await import('../src/bridge-state.js');
Object.assign(S, {
  PRESET_NAMES: { v1: 'qq-chat', v2: 'qq-chat-v2' },
  ROOT: tmp,
  PRESET_BACKUP_DIR: path.join(tmp, 'preset-backup'),
  PRESET_BACKUP_KEEP: 2,
  ROLES_DIR: path.join(tmp, 'roles'),
  ROLE_STATE_FILE: path.join(tmp, 'role-state.json'),
  ROLE_CONTENT_MAX_BYTES: 2048,
  ROLE_NAME_MAX: 20,
  ROLE_INJECT_MAX_CHARS_DEFAULT: 4000,
  ROLE_RESERVED_NAMES: new Set(['default']),
  WINDOWS_RESERVED_NAMES: new Set(['CON', 'NUL']),
  MODE_INPUT_ALIASES: { 聊天: 'chat', chat: 'chat', 仿真: 'persona' },
  REASONING_EFFORT_OPTIONS: ['low', 'medium', 'high'],
  CONVERSATION_TOKENS: new Map(),
  KNOWN_AGENT_TOKENS: new Set(),
  MAX_KNOWN_AGENT_TOKENS: 4,
  accountsOverviewState: {},
  loadConfig: () => ({}),
});

const L = await import('../src/bridge-fns-ledger.js');

test('allowed：deny 优先，单复数都认，数字 id 按字符串比', () => {
  const cfg = { deny: { group: [123] }, allow: {}, allowAllWhenEmpty: true };
  assert.equal(L.allowed('group', '123', cfg), false);
  const cfg2 = { deny: { group: [123] }, allow: { groups: ['456'] }, allowAllWhenEmpty: true };
  assert.equal(L.allowed('group', '456', cfg2), true);
  assert.equal(L.allowed('group', '789', cfg2), false);
  assert.equal(L.allowed('private', '789', { deny: {}, allow: {}, allowAllWhenEmpty: false }), false);
});

test('applyRoleInjectLimit：非法值回默认，越界夹紧，四舍五入', () => {
  assert.equal(L.applyRoleInjectLimit('abc'), 4000);
  assert.equal(L.applyRoleInjectLimit(NaN), 4000);
  assert.equal(L.applyRoleInjectLimit(1), 1000);
  assert.equal(L.applyRoleInjectLimit(99999), 20000);
  assert.equal(L.applyRoleInjectLimit(1500.6), 1501);
});

test('firstMeaningfulLine：跳过空行/标题符/列表符，截断 80 字', () => {
  assert.equal(L.firstMeaningfulLine('## 标题\n- 要点'), '标题');
  // 只有行首就是 # / - / * 才被剥；前导空格挡住剥离，trim 后仍留着 *（这是现状，不是期望）
  assert.equal(L.firstMeaningfulLine('\n\n  * 后面\n'), '* 后面');
  assert.equal(L.firstMeaningfulLine('- 列表项'), '列表项');
  assert.equal(L.firstMeaningfulLine(''), '');
  assert.equal(L.firstMeaningfulLine(null), '');
  assert.equal(L.firstMeaningfulLine('x'.repeat(200)).length, 80);
});

test('isSilentMarker：大小写与首尾空白都认，其它不认', () => {
  assert.equal(L.isSilentMarker('  [silent] '), true);
  assert.equal(L.isSilentMarker('[SILENT]'), true);
  assert.equal(L.isSilentMarker('[SILENT] 后面'), false);
  assert.equal(L.isSilentMarker(''), false);
});

test('knownPresetName：空回二代，已知名原样，未知回 null', () => {
  assert.equal(L.knownPresetName(''), 'qq-chat-v2');
  assert.equal(L.knownPresetName('  qq-chat '), 'qq-chat');
  assert.equal(L.knownPresetName('nope'), null);
  assert.equal(L.knownPresetName(null), 'qq-chat-v2');
});

test('normalizeModeInput：非字符串 null，别名命中，未知 null', () => {
  assert.equal(L.normalizeModeInput(1), null);
  assert.equal(L.normalizeModeInput(' 聊天 '), 'chat');
  assert.equal(L.normalizeModeInput('仿真'), 'persona');
  assert.equal(L.normalizeModeInput('不在表里'), null);
});

test('normalizeReasoningEffort：大小写不敏感，非法抛错', () => {
  assert.equal(L.normalizeReasoningEffort(' HIGH '), 'high');
  assert.throws(() => L.normalizeReasoningEffort('xxx'), /思考强度只能是/);
  assert.throws(() => L.normalizeReasoningEffort(null), /思考强度只能是/);
});

test('pickSendMaxChars：私聊/群聊各取各的，非法值回 500，最小 1', () => {
  assert.equal(L.pickSendMaxChars({}, 'private:1'), 500);
  assert.equal(L.pickSendMaxChars({ maxMessageCharsPrivate: 900 }, 'private:1'), 900);
  assert.equal(L.pickSendMaxChars({ maxMessageCharsGroup: 700 }, 'group:1'), 700);
  assert.equal(L.pickSendMaxChars({ maxMessageChars: 600 }, 'group:1'), 600);
  // Number(v)||500：0 和非法字符串都回 500，所以下限 1 实际只在传小数时体现
  assert.equal(L.pickSendMaxChars({ maxMessageCharsGroup: 0 }, 'group:1'), 500);
  assert.equal(L.pickSendMaxChars({ maxMessageCharsGroup: 0.5 }, 'group:1'), 1);
  assert.equal(L.pickSendMaxChars(null, null), 500);
  assert.equal(L.pickSendMaxChars({ maxMessageCharsGroup: 700 }, 'weird:9'), 700, '未知场所键走群聊档');
});

test('preset 三个路径函数：都在 ROOT/DSH_HOME 下拼，前缀带源文件名', () => {
  assert.equal(L.presetSourceYaml('qq-chat'), path.join(tmp, 'dsh', 'agent-presets', 'qq-chat', 'agent.cordis.yml'));
  assert.ok(L.installedPresetYaml('qq-chat').includes(path.join('.agent-presets', 'qq-chat')));
  assert.equal(L.presetBackupPrefix('qq-chat'), 'qq-chat.agent.cordis.yml');
  assert.equal(L.dshHomeDir(), path.join(tmp, '.dsh'));
});

test('presetStatus：只回相对路径与是否安装，不回绝对路径', () => {
  const st = L.presetStatus('qq-chat');
  assert.equal(st.preset, 'qq-chat');
  assert.ok(!path.isAbsolute(st.sourceFile));
  assert.equal(st.installed, false);
  assert.equal(st.requiresRestart, true);
});

test('settingFromDshNamespace：user 优先、value 兜底、数组跳过、非对象 undefined', () => {
  assert.equal(L.settingFromDshNamespace({ user: { a: 1 }, value: { a: 2 } }, 'a'), 1);
  assert.equal(L.settingFromDshNamespace({ value: { a: 2 } }, 'a'), 2);
  assert.equal(L.settingFromDshNamespace({ user: [1, 2], value: { a: 3 } }, 'a'), 3);
  assert.equal(L.settingFromDshNamespace({}, 'a'), undefined);
  assert.equal(L.settingFromDshNamespace(null, 'a'), undefined);
});

test('validateRoleContent：空/超长抛错，CRLF 归一后返回', () => {
  assert.throws(() => L.validateRoleContent('  '), /人格内容不能为空/);
  assert.throws(() => L.validateRoleContent('x'.repeat(3000)), /人格内容过长/);
  assert.equal(L.validateRoleContent('a\r\nb'), 'a\nb');
});

test('validateRoleName：空/过长/保留名/设备名四类都拦，正常名放行', () => {
  assert.throws(() => L.validateRoleName('  '), /人格名不能为空/);
  assert.throws(() => L.validateRoleName('x'.repeat(30)), /人格名过长/);
  assert.throws(() => L.validateRoleName('default'), /保留名称/);
  assert.throws(() => L.validateRoleName('con'), /系统保留名称/);
  assert.equal(L.validateRoleName(' 小吉 '), '小吉');
});

test('rememberAgentToken / forgetAgentToken：登记与撤销都动两张表', () => {
  // 值是「[当代, 上一代]」数组：同代重复调用不该动表，换代要把旧代从 KNOWN 里删掉
  const key = 'conv-1';
  L.rememberAgentToken(key, 'tk-1');
  assert.deepEqual(S.CONVERSATION_TOKENS.get(key), ['tk-1']);
  assert.equal(S.KNOWN_AGENT_TOKENS.has('tk-1'), true);
  L.rememberAgentToken(key, 'tk-1'); // 同代再登记：早退
  assert.deepEqual(S.CONVERSATION_TOKENS.get(key), ['tk-1']);
  L.rememberAgentToken(key, 'tk-2'); // 换代：旧代移出 KNOWN
  assert.deepEqual(S.CONVERSATION_TOKENS.get(key), ['tk-2', 'tk-1']);
  assert.equal(S.KNOWN_AGENT_TOKENS.has('tk-2'), true);
  L.rememberAgentToken(key, ''); // 空令牌：早退，不动表
  assert.deepEqual(S.CONVERSATION_TOKENS.get(key), ['tk-2', 'tk-1']);
  L.forgetAgentToken(key);
  assert.equal(S.CONVERSATION_TOKENS.has(key), false);
  assert.equal(S.KNOWN_AGENT_TOKENS.has('tk-2'), false);
  L.forgetAgentToken('不存在的 key'); // 空指针路径也要不抛
});

test('raccoonFetchGate：成功缓存 10 分钟内不重拉，失败后 60 秒冷却，其余照拉', () => {
  const now = 1_800_000_000_000;
  // 有数据且未过期 → 命中缓存
  assert.deepEqual(L.raccoonFetchGate({ now, cacheAt: now - 60_000, cacheData: { a: 1 }, missAt: 0 }), { skip: true, why: 'hit' });
  // 有数据但超过 10 分钟，且不在冷却期 → 重新拉
  assert.deepEqual(L.raccoonFetchGate({ now, cacheAt: now - 11 * 60_000, cacheData: { a: 1 }, missAt: 0 }), { skip: false, why: 'fetch' });
  // 没有数据、刚失败过（59 秒前）→ 冷却跳过，别再等一次外网
  assert.deepEqual(L.raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: now - 59_000 }), { skip: true, why: 'cooldown' });
  // 冷却过了 → 允许重试
  assert.deepEqual(L.raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: now - 61_000 }), { skip: false, why: 'fetch' });
  // 冷启动（从没成功也从没失败）→ 照拉
  assert.deepEqual(L.raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: 0 }), { skip: false, why: 'fetch' });
});

test('guardianFetchGate：余额接口失败后 60 秒冷却，成功缓存 10 分钟内不重拉', () => {
  const now = 1_800_000_000_000;
  assert.deepEqual(L.guardianFetchGate({ now, cacheAt: now - 60_000, cacheData: { suggestions: [] }, missAt: 0 }), { skip: true, why: 'hit' });
  assert.deepEqual(L.guardianFetchGate({ now, cacheAt: now - 11 * 60_000, cacheData: { suggestions: [] }, missAt: 0 }), { skip: false, why: 'fetch' });
  assert.deepEqual(L.guardianFetchGate({ now, cacheAt: 0, cacheData: null, missAt: now - 59_000 }), { skip: true, why: 'cooldown' });
  assert.deepEqual(L.guardianFetchGate({ now, cacheAt: 0, cacheData: null, missAt: now - 61_000 }), { skip: false, why: 'fetch' });
});

test('fetchGate 是唯一实现，raccoonFetchGate / guardianFetchGate 只是同一个函数', () => {
  assert.equal(L.raccoonFetchGate, L.fetchGate, '浣熊闸必须就是 fetchGate 本身（不许复制一份）');
  assert.equal(L.guardianFetchGate, L.fetchGate, '守卫闸必须就是 fetchGate 本身');
});

test('writeRoleContent / writeRoleState：真的落盘到 ROLES_DIR 与状态文件', () => {
  L.writeRoleContent('小吉', '内容');
  const file = L.roleFilePath('小吉');
  assert.equal(fs.readFileSync(file, 'utf8'), '内容\n');
  L.writeRoleState('小吉', 'sleep');
  const st = JSON.parse(fs.readFileSync(S.ROLE_STATE_FILE, 'utf8'));
  assert.deepEqual(st, { role: '小吉', mode: 'sleep' });
  L.writeRoleState(null, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(S.ROLE_STATE_FILE, 'utf8')), { role: null, mode: 'active' });
});

test('withTimeout：按时完成就走，超时就抛带标签的错', async () => {
  assert.equal(await L.withTimeout(Promise.resolve(7), 50, '快'), 7);
  await assert.rejects(() => L.withTimeout(new Promise(() => {}), 10, '慢操作'), /操作超时\(10ms\)：慢操作/);
  await assert.rejects(() => L.withTimeout(Promise.reject(new Error('底层错')), 50, 'x'), /底层错/);
});

test('cleanup', () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});