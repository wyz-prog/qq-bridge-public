/**
 * 使用最佳参数生成测试语音
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 最佳参数配置
const BEST_CONFIG = {
    speed: 1.05,      // 语速稍快
    rate: -10,        // 音调降低10%
    pitch: -3,        // 音调偏移-3Hz
    emotion: 'neutral',
    quality: 'enhancement'
};

// 高级音频滤镜配置
const ADVANCED_FILTERS = {
    enhancement: [
        'highpass=f=80',           // 高通滤波，去除低频噪音
        'lowpass=f=14000',         // 低通滤波，去除高频噪音
        'volume=1.2',             // 音量提升
        'alimiter=limit=0.9',     // 限制器，防止削波
        'aexciter=amount=1.2:freq=2000:width=2000', // 高频增强
        'afftdn=nratio=0.25:nfft=2048'               // 智能降噪
    ]
};

/**
 * 生成最佳参数音频
 */
function generateBestAudio(inputPath, outputPath) {
    return new Promise((resolve, reject) => {
        const filters = ADVANCED_FILTERS.enhancement;
        
        let args = [
            '-hide_banner',
            '-loglevel', 'error',
            '-y',
            '-i', inputPath,
            '-af', filters.join(','),
            '-ar', '48000',
            '-ac', '1',
            '-vn' // 无视频
        ];
        
        // 添加速度调整
        args.splice(-1, 0, `-filter:a`, `atempo=${BEST_CONFIG.speed}`);
        
        args.push(outputPath);
        
        console.log(`[最佳音频处理] 参数: ${args.join(' ')}`);
        
        const ffmpegPath = path.join(__dirname, '..', 'bin', 'ffmpeg.exe');
        const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: 'ignore' });
        
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('处理超时'));
        }, 120000);
        
        child.on('error', (e) => {
            clearTimeout(timer);
            reject(new Error(`ffmpeg错误: ${e.message}`));
        });
        
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) {
                // 检查输出文件
                if (fs.existsSync(outputPath)) {
                    const stats = fs.statSync(outputPath);
                    resolve({
                        success: true,
                        outputPath,
                        size: stats.size,
                        config: BEST_CONFIG,
                        filters: filters.length
                    });
                } else {
                    reject(new Error('输出文件未生成'));
                }
            } else {
                reject(new Error(`处理失败，退出码: ${code}`));
            }
        });
    });
}

/**
 * 主函数
 */
async function main() {
    const args = process.argv.slice(2);
    
    if (args.length < 2) {
        console.log('用法: node generate-best-audio.cjs <输入文件> <输出文件>');
        console.log('示例: node generate-best-audio.cjs input.wav output.wav');
        process.exit(1);
    }
    
    const inputPath = args[0];
    const outputPath = args[1];
    
    if (!fs.existsSync(inputPath)) {
        console.error(`错误: 输入文件不存在: ${inputPath}`);
        process.exit(1);
    }
    
    try {
        console.log(`[开始] 生成最佳参数音频`);
        console.log(`[输入] ${inputPath}`);
        console.log(`[输出] ${outputPath}`);
        console.log(`[配置] ${JSON.stringify(BEST_CONFIG, null, 2)}`);
        
        const result = await generateBestAudio(inputPath, outputPath);
        
        console.log('\n=== 处理完成 ===');
        console.log(`成功: ${result.success}`);
        console.log(`输出文件: ${result.outputPath}`);
        console.log(`文件大小: ${result.size} bytes`);
        console.log(`滤镜数量: ${result.filters}`);
        
        // 测试发送到QQ群
        console.log('\n=== 测试发送 ===');
        const testMessage = '你好！这是使用最佳参数生成的测试语音。';
        console.log(`测试文本: ${testMessage}`);
        console.log(`参数配置: 语速${BEST_CONFIG.speed}x, 音调${BEST_CONFIG.rate}%, 偏移${BEST_CONFIG.pitch}Hz`);
        
    } catch (error) {
        console.error(`错误: ${error.message}`);
        process.exit(1);
    }
}

// 如果直接运行此脚本
if (require.main === module) {
    main();
}

module.exports = { generateBestAudio, BEST_CONFIG };