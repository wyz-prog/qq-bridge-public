// 日记本读取面板：GET /api/diary（不带 date 返日期清单，带 date 返那一天全文）
//
// 2026-12-15 第十一刀从 startConsoleServer 整段搬出，逻辑零改动：
// 返回 true = 已处理，false = 未命中，交给下游端点。
//
// 家 / QQ 私聊 / QQ 群聊 都写同一本 diary/YYYY-MM-DD.md；scene 参数只为老前端兼容，
// 传什么都不影响读哪本（旧分本已由 scripts/merge-diary-scenes.mjs 融进主本）。只读，不改原件。
//
// 三个依赖全是模块级 import；同时开放同名注入参数，只为让直测能 stub 文件系统，生产不传即走默认。
import fs from 'node:fs';
import path from 'node:path';
import { worldDir as homeWorldDir } from '../home-life.js';
import { listSceneDays as sceneDays, readSceneDay as sceneDay } from '../scene-diary.js';

export function createDiaryRoutes({
  sendJson,
  listSceneDays = sceneDays,
  readSceneDay = sceneDay,
  worldDir = homeWorldDir,
}) {
  return function handleDiary({ req, url }) {
    if (!(req.method === 'GET' && url.pathname === '/api/diary')) return false;
    const date = String(url.searchParams.get('date') || '').trim();
    try {
      if (!date) {
        sendJson({ ok: true, scene: 'home', label: '小吉', dates: listSceneDays('home') });
        return true;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        sendJson({ ok: false, error: '日期格式应为 YYYY-MM-DD' }, 400);
        return true;
      }
      const content = readSceneDay('home', date);
      if (!content) {
        sendJson({ ok: false, error: '这一天还没有写' }, 404);
        return true;
      }
      let mtime = 0;
      try {
        mtime = fs.statSync(path.join(worldDir('default'), 'diary', `${date}.md`)).mtimeMs;
      } catch { /* 拿不到 mtime 不影响正文 */ }
      sendJson({ ok: true, scene: 'home', label: '小吉', date, content, mtime });
    } catch (error) {
      sendJson({ ok: false, error: `日记读取失败: ${error?.message ?? error}` }, 500);
    }
    return true;
  };
}