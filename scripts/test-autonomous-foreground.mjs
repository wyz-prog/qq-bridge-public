// 前台感知单测（2026-12-14）：她得先"看见老大在干什么"，才谈得上不添堵。
// 判据只有一条口径：**认得出的场合给对分寸，认不出的不冤枉他**。
// 全部用打桩，不碰真实采样（采样要起 python，测试里不该有外部依赖）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDesktop, sampleForeground, FOREGROUND_DEFAULTS } from '../src/autonomous/autonomous-foreground-lib.js';

const NOW = 1797000000000;

test('FG1 游戏前台 → active-heavy，重动作不许抢', () => {
  const r = classifyDesktop({ process: 'C:\\Games\\LeagueClient.exe', title: 'League of Legends', idleMs: 1000, at: NOW });
  assert.equal(r.class, 'active-heavy');
  assert.equal(r.heavy, true);
  assert.equal(r.allowHeavy, false);
});

test('FG2 会议前台 → meeting，重动作排队', () => {
  const r = classifyDesktop({ process: 'wemeetapp.exe', title: '腾讯会议', idleMs: 500, at: NOW });
  assert.equal(r.class, 'meeting');
  assert.equal(r.allowHeavy, false);
});

test('FG3 播放器前台 → media，但新口径下不拦她干活', () => {
  const r = classifyDesktop({ process: 'vlc.exe', title: 'xxx.mkv', idleMs: 800, at: NOW });
  assert.equal(r.class, 'media');
  assert.equal(r.allowHeavy, true, '看片不算添堵：她可以继续做自己的事');
});

test('FG4 浏览器全屏看片也算 media（没有专属播放器进程）', () => {
  const r = classifyDesktop({ process: 'chrome.exe', title: '哔哩哔哩 (゜-゜)つロ 干杯~', idleMs: 900, at: NOW, fullscreen: true });
  assert.equal(r.class, 'media');
});

test('FG5 密码管理器 → privacyNoCapture，绝不截图', () => {
  const r = classifyDesktop({ process: 'KeePass.exe', title: 'KeePass', idleMs: 300, at: NOW });
  assert.equal(r.privacyNoCapture, true);
});

test('FG6 银行/支付标题 → privacyNoCapture（进程认不出也拦）', () => {
  const r = classifyDesktop({ process: 'chrome.exe', title: '中国建设银行 - 个人网银', idleMs: 300, at: NOW });
  assert.equal(r.privacyNoCapture, true);
});

test('FG7 未知进程 → active-light，不因为认不出就当敌人', () => {
  const r = classifyDesktop({ process: 'weird-thing.exe', title: '某个窗口', idleMs: 2000, at: NOW });
  assert.equal(r.class, 'active-light');
  assert.equal(r.allowHeavy, true);
});

test('FG8 锁屏 → away，这段时间是她的', () => {
  const r = classifyDesktop({ process: '', title: '', idleMs: 120000, locked: true, at: NOW });
  assert.equal(r.class, 'away');
  assert.equal(r.allowHeavy, true);
});

test('FG9 空闲 10 分钟 → idle（人刚走开，随时回来）', () => {
  const r = classifyDesktop({ process: 'Code.exe', title: 'bridge.js', idleMs: 10 * 60 * 1000, at: NOW });
  assert.equal(r.class, 'idle');
});

test('FG10 空闲 20 分钟 → away', () => {
  const r = classifyDesktop({ process: 'Code.exe', title: 'bridge.js', idleMs: 20 * 60 * 1000, at: NOW });
  assert.equal(r.class, 'away');
});

test('FG11 阈值口径：5 分与 15 分的分界', () => {
  assert.equal(classifyDesktop({ process: 'a.exe', idleMs: FOREGROUND_DEFAULTS.idleLightMs - 1, at: NOW }).class, 'active-light');
  assert.equal(classifyDesktop({ process: 'a.exe', idleMs: FOREGROUND_DEFAULTS.idleLightMs, at: NOW }).class, 'idle');
  assert.equal(classifyDesktop({ process: 'a.exe', idleMs: FOREGROUND_DEFAULTS.idleAwayMs, at: NOW }).class, 'away');
});

test('FG12 进程名大小写/路径/无扩展名都能认', () => {
  const a = classifyDesktop({ process: 'C:/Program Files/VMware/vmware-vmx.exe', idleMs: 0, at: NOW });
  const b = classifyDesktop({ process: 'BLENDER.EXE', idleMs: 0, at: NOW });
  const c = classifyDesktop({ process: 'leagueclient', idleMs: 0, at: NOW });
  assert.equal(a.class, 'active-heavy');
  assert.equal(b.class, 'active-heavy');
  assert.equal(c.class, 'active-heavy');
});

test('FG13 采样失败必须 fail-soft：返回 ok:false，不抛、不阻塞', () => {
  const r = sampleForeground({ execFileSync: () => { throw new Error('python 不存在'); } });
  assert.equal(r.ok, false);
  assert.equal(typeof r.reason, 'string');
  assert.ok(r.reason.length > 0);
});

test('FG14 采样返回的 JSON 能解析成分类输入', () => {
  const fake = JSON.stringify({ ok: true, process: 'vlc.exe', title: 'film', idleMs: 600, locked: false, fullscreen: true });
  const r = sampleForeground({ execFileSync: () => fake });
  assert.equal(r.ok, true);
  assert.equal(r.process, 'vlc.exe');
  // 采样只给原始信号，分类是纯函数的事——两段分开测，才能各自定位问题。
  assert.equal(classifyDesktop(r).class, 'media');
});

test('FG15 空参数不抛（默认值兜底）', () => {
  const r = classifyDesktop();
  assert.equal(typeof r.class, 'string');
  assert.equal(typeof r.reason, 'string');
});