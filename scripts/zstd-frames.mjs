#!/usr/bin/env node
// DSH 会话文件的多帧 zstd 解码。
//
// 背景（2026-11-12）：`session.v4.jsonl.zstd` 是「多个独立 zstd 帧直接拼接」，
// 不是单个大帧。Node 22.22.2 原生有 `zlib.zstdDecompressSync`，
// 但同步版和流式版 `createZstdDecompress` 都只吐第一帧（实测 823KB / 433 帧
// 的文件只解出 300 字节的 session header）。必须按帧魔数切段逐帧解。
//
// 上一轮曾误判「本机无 zstd 解码器」——只查了 CLI / Python / 项目依赖，
// 没查 Node 内置 zlib。此模块即该误判的修正，且不需要任何外部依赖。

import fs from 'node:fs';
import zlib from 'node:zlib';

/** zstd 帧魔数（小端 0xFD2FB528）。 */
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 列出所有帧起点在 buffer 中的偏移。 */
export function frameOffsets(buf) {
    const out = [];
    let i = 0;
    while ((i = buf.indexOf(MAGIC, i)) >= 0) {
        out.push(i);
        i += 4;
    }
    return out;
}

/**
 * 逐帧解压，返回所有帧解压后拼接的 Buffer。
 *
 * 容错：压缩数据里若碰巧出现魔数序列，会把一帧错切成两段导致解压失败；
 * 此时把候选终点顺延到下一个魔数再试，直到成功或到文件尾。
 * 末帧损坏时保留已解出的部分返回，绝不抛错拖垮调用方。
 */
export function decodeZstdFrames(buf) {
    const decompress = zlib.zstdDecompressSync;
    if (typeof decompress !== 'function') {
        throw new Error('当前 Node 不支持 zstd（需要 Node 22.22+ 的 zlib.zstdDecompressSync）');
    }
    const offsets = frameOffsets(buf);
    // 没有帧魔数：可能本来就是未压缩内容，或单个非标准封装；交给原生实现兜底。
    if (!offsets.length) return Buffer.from(decompress(buf));

    const parts = [];
    let idx = 0;                       // 当前帧起点在 offsets 中的下标
    while (idx < offsets.length) {
        const start = offsets[idx];
        let next = idx + 1;            // 候选终点：下一个魔数，或文件尾
        let advanced = false;
        while (next <= offsets.length) {
            const end = next < offsets.length ? offsets[next] : buf.length;
            try {
                parts.push(Buffer.from(decompress(buf.subarray(start, end))));
                idx = next;            // 下一帧从本次成功的终点开始
                advanced = true;
                break;
            } catch {
                next++;                // 疑似帧内伪魔数，扩大范围重试
            }
        }
        if (!advanced) break;          // 从 start 到文件尾都解不出，停止并保留已有结果
    }
    return Buffer.concat(parts);
}

/** 读一个 `*.jsonl.zstd` 会话文件，返回解析成功的 JSON 行（坏行跳过）。 */
export function readZstdJsonl(file) {
    const rows = [];
    let text;
    try {
        text = decodeZstdFrames(fs.readFileSync(file)).toString('utf8');
    } catch {
        return rows;                   // 读不到/解不开一律降级为空，绝不影响主链路
    }
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { rows.push(JSON.parse(line)); } catch { /* 半行或坏行跳过 */ }
    }
    return rows;
}
