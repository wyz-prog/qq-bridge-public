#!/usr/bin/env node
/**
 * test-session-list-prune.mjs —— 「归档后从 sessionIds 移除」判据测试（TDD 红→绿）
 *
 * 判据来源：2026-12-08 根修。archiveSession 只写 global.archivedSessionIds、
 * 不从 tables.workspaces[*].sessionIds 移除 → 列表越归档越堆。
 * 本测试锁定 prune 的边界：只移除「已归档 ∩ 在册」，保护家会话/活跃/未归档，反向注入可变红。
 */
import assert from 'node:assert/strict';
import { pickRemovable, pruneWorkspaceInMemory } from './lib-session-list-prune.mjs';

const HOME = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const archived = new Set(['session-a', 'session-b', 'session-c']);
const protectedIds = new Set(['session-c', HOME]);

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  PASS ${name}`); };

ok('pickRemovable：移除已归档且未受保护的', () => {
  assert.deepEqual(
    pickRemovable({ sessionIds: ['session-a', 'session-x', 'session-b'], archived, protectedIds }),
    ['session-a', 'session-b'],
  );
});

ok('pickRemovable：家会话与活跃会话永不移除', () => {
  assert.deepEqual(
    pickRemovable({ sessionIds: ['session-c', HOME, 'session-x'], archived, protectedIds }),
    [],
  );
});

ok('pickRemovable：未归档的绝不移除', () => {
  assert.deepEqual(
    pickRemovable({ sessionIds: ['session-x', 'session-y'], archived, protectedIds }),
    [],
  );
});

ok('pickRemovable：sessionIds 非数组返回空', () => {
  assert.deepEqual(pickRemovable({ sessionIds: undefined, archived, protectedIds }), []);
});

ok('pruneWorkspaceInMemory：只改副本、返回移除数与干净 ws', () => {
  const ws = {
    global: { archivedSessionIds: ['session-a', 'session-b'] },
    tables: { workspaces: { w1: { sessionIds: ['session-a', 'session-x'] }, w2: { sessionIds: ['session-b', HOME] } } },
  };
  const before = JSON.stringify(ws);
  const r = pruneWorkspaceInMemory(ws, new Set([HOME]));
  assert.equal(r.removed, 2);
  assert.deepEqual(r.ws.tables.workspaces.w1.sessionIds, ['session-x']);
  assert.deepEqual(r.ws.tables.workspaces.w2.sessionIds, [HOME]);
  assert.equal(JSON.stringify(ws), before, '原对象不得被修改');
  assert.deepEqual(r.ws.global.archivedSessionIds, ['session-a', 'session-b'], '归档台账原样保留');
});

ok('反向注入：归档集清空 → 一个都不移除', () => {
  const ws = { tables: { workspaces: { w1: { sessionIds: ['session-a', 'session-x'] } } } };
  const r = pruneWorkspaceInMemory(ws, new Set(), new Set());
  assert.equal(r.removed, 0);
  assert.deepEqual(r.ws.tables.workspaces.w1.sessionIds, ['session-a', 'session-x']);
});

ok('反向注入：把归档标记去掉后，原本移除的必须保留', () => {
  assert.deepEqual(
    pickRemovable({ sessionIds: ['session-a'], archived: new Set(), protectedIds: new Set() }),
    [],
  );
});

console.log(`\nPASS ${n}/${n}`);
