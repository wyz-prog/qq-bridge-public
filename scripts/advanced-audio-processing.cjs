/**
 * 高级音频处理脚本 - 方案二增强版
 * 包含：情感调优 + 高级音频增强 + 智能降噪
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 音频处理配置
const AUDIO_CONFIG = {
    // 情感参数配置
    emotionalParams: {
        speed: [0.85, 0.9, 0.95, 1.0, 1.05], // 语速倍数
        rate: [-10, -5, 0, 5, 10], // 音调变化（%）
        pitch: [-3, -2, -1, 0, 1, 2, 3], // 音调偏移（Hz）
        emotion: ['neutral', 'happy', 'sad', 'angry', 'warm'] // 情感模式
    },
    
    // 高级音频滤镜配置
    advancedFilters: {
        // 基础处理
        basic: [
            'highpass=f=80',           // 高通滤波，去除低频噪音
            'lowpass=f=14000',         // 低通滤波，去除高频噪音
            'volume=1.2',             // 音量提升
            'alimiter=limit=0.9'      // 限制器，防止削波
        ],
        
        // 增强处理
        enhancement: [
            'highpass=f=80',
            'lowpass=f=14000',
            'volume=1.2',
            'alimiter=limit=0.9',
            'aexciter=amount=1.2:freq=2000:width=2000', // 高频增强
            'afftdn=nratio=0.25:nfft=2048'               // 智能降噪
        ],
        
        // 高保真处理
        hifi: [
            'highpass=f=60',
            'lowpass=f=16000',
            'volume=1.3',
            'alimiter=limit=0.85',
            'aexciter=amount=1.3:freq=2500:width=2500',
            'afftdn=nratio=0.2:nfft=4096',
            'equalizer=f=100:width=2:g=2',    // 低频增强
            'equalizer=f=2000:width=1:g=3',   // 中频增强
            'equalizer=f=8000:width=2:g=2'    // 高频增强
        ],
        
        // 情感处理
        emotional: {
            happy: [
                'highpass=f=80',
                'lowpass=f=14000',
                'volume=1.1',
                'alimiter=limit=0.9',
                'aexciter=amount=1.1:freq=3000:width=2000',
                'equalizer=f=3000:width=1:g=2'
            ],
            sad: [
                'highpass=f=80',
                'lowpass=f=12000',
                'volume=0.9',
                'alimiter=limit=0.8',
                'lowpass=f=8000',
                'equalizer=f=200:width=2:g=-1'
            ],
            warm: [
                'highpass=f=70',
                'lowpass=f=13000',
                'volume=1.15',
                'alimiter=limit=0.9',
                'equalizer=f=200:width=3:g=1',
                'equalizer=f=1000:width=2:g=1'
            ]
        }
    },
    
    // 输出配置
    output: {
        sampleRate: 48000,
        channels: 1,
        format: 'wav',
        quality: 'high'
    }
};

/**
 * 生成情感参数组合
 */
function generateEmotionalCombinations() {
    const combinations = [];
    const { speed, rate, pitch, emotion } = AUDIO_CONFIG.emotionalParams;
    
    // 生成所有组合
    speed.forEach(s => {
        rate.forEach(r => {
            pitch.forEach(p => {
                emotion.forEach(e => {
                    combinations.push({
                        speed: s,
                        rate: r,
                        pitch: p,
                        emotion: e,
                        name: `s${s}_r${r}_p${p}_${e}`
                    });
                });
            });
        });
    });
    
    return combinations;
}

/**
 * 获取音频滤镜链
 */
function getFilterChain(emotion = 'neutral', quality = 'enhancement') {
    let filters = [];
    
    // 基础滤镜
    if (AUDIO_CONFIG.advancedFilters[quality]) {
        filters = [...AUDIO_CONFIG.advancedFilters[quality]];
    } else {
        filters = [...AUDIO_CONFIG.advancedFilters.basic];
    }
    
    // 情感滤镜
    if (AUDIO_CONFIG.advancedFilters.emotional[emotion]) {
        filters = [...AUDIO_CONFIG.advancedFilters.emotional[emotion]];
    }
    
    return filters;
}

/**
 * 处理音频文件
 */
function processAudio(inputPath, outputPath, options = {}) {
    return new Promise((resolve, reject) => {
        const {
            emotion = 'neutral',
            quality = 'enhancement',
            speed = 1.0,
            rate = 0,
            pitch = 0
        } = options;
        
        // 构建ffmpeg命令
        const filters = getFilterChain(emotion, quality);
        
        let args = [
            '-hide_banner',
            '-loglevel', 'error',
            '-y',
            '-i', inputPath,
            '-af', filters.join(','),
            '-ar', AUDIO_CONFIG.output.sampleRate.toString(),
            '-ac', AUDIO_CONFIG.output.channels.toString(),
            '-vn' // 无视频
        ];
        
        // 添加速度调整
        if (speed !== 1.0) {
            args.splice(-1, 0, `-filter:a`, `atempo=${speed}`);
        }
        
        args.push(outputPath);
        
        console.log(`[音频处理] 参数: ${args.join(' ')}`);
        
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
                        filters: filters.length,
                        emotion,
                        quality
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
 * 批量测试不同参数组合
 */
async function testCombinations(inputPath, testDir) {
    const combinations = generateEmotionalCombinations();
    const results = [];
    
    // 确保测试目录存在
    if (!fs.existsSync(testDir)) {
        fs.mkdirSync(testDir, { recursive: true });
    }
    
    console.log(`[测试] 开始测试 ${combinations.length} 种参数组合...`);
    
    for (let i = 0; i < combinations.length; i++) {
        const combo = combinations[i];
        const outputPath = path.join(testDir, `${combo.name}.wav`);
        
        try {
            const result = await processAudio(inputPath, outputPath, {
                emotion: combo.emotion,
                speed: combo.speed,
                rate: combo.rate,
                pitch: combo.pitch
            });
            
            results.push({
                ...combo,
                ...result,
                index: i + 1
            });
            
            console.log(`[测试] ${i + 1}/${combinations.length} 完成: ${combo.name} (${result.size} bytes)`);
            
        } catch (error) {
            results.push({
                ...combo,
                success: false,
                error: error.message,
                index: i + 1
            });
            console.log(`[测试] ${i + 1}/${combinations.length} 失败: ${combo.name} - ${error.message}`);
        }
    }
    
    return results;
}

/**
 * 生成测试报告
 */
function generateReport(results, outputPath) {
    const successful = results.filter(r => r.success);
    const failed = results.filter(r => !r.success);
    
    const report = {
        total: results.length,
        successful: successful.length,
        failed: failed.length,
        successRate: (successful.length / results.length * 100).toFixed(2) + '%',
        
        // 按情感分类的成功结果
        byEmotion: {},
        byQuality: {},
        
        // 最佳结果
        best: null,
        smallest: null,
        largest: null
    };
    
    // 分类统计
    successful.forEach(result => {
        // 按情感分类
        if (!report.byEmotion[result.emotion]) {
            report.byEmotion[result.emotion] = [];
        }
        report.byEmotion[result.emotion].push(result);
        
        // 按质量分类
        if (!report.byQuality[result.quality]) {
            report.byQuality[result.quality] = [];
        }
        report.byQuality[result.quality].push(result);
    });
    
    // 找出最佳结果（文件大小适中，质量高）
    if (successful.length > 0) {
        report.best = successful.reduce((prev, current) => {
            const prevScore = prev.filters * 10000 + prev.size;
            const currentScore = current.filters * 10000 + current.size;
            return currentScore < prevScore ? current : prev;
        });
        
        report.smallest = successful.reduce((prev, current) => 
            current.size < prev.size ? current : prev
        );
        
        report.largest = successful.reduce((prev, current) => 
            current.size > prev.size ? current : prev
        );
    }
    
    // 写入报告文件
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));
    console.log(`[报告] 已生成: ${outputPath}`);
    
    return report;
}

/**
 * 主函数
 */
async function main() {
    const args = process.argv.slice(2);
    
    if (args.length < 2) {
        console.log('用法: node advanced-audio-processing.cjs <输入文件> <测试目录> [组合数量]');
        console.log('示例: node advanced-audio-processing.cjs input.wav test-output 10');
        process.exit(1);
    }
    
    const inputPath = args[0];
    const testDir = args[1];
    const limit = args[2] ? parseInt(args[2]) : null;
    
    if (!fs.existsSync(inputPath)) {
        console.error(`错误: 输入文件不存在: ${inputPath}`);
        process.exit(1);
    }
    
    try {
        // 生成所有组合
        let combinations = generateEmotionalCombinations();
        
        // 如果限制了数量，随机选择
        if (limit && limit < combinations.length) {
            combinations = combinations.sort(() => Math.random() - 0.5).slice(0, limit);
            console.log(`[限制] 随机选择 ${limit} 个组合进行测试`);
        }
        
        console.log(`[开始] 音频处理测试`);
        console.log(`[输入] ${inputPath}`);
        console.log(`[输出] ${testDir}`);
        console.log(`[组合] ${combinations.length} 种参数组合`);
        
        // 执行测试
        const results = await testCombinations(inputPath, testDir);
        
        // 生成报告
        const reportPath = path.join(testDir, 'test-report.json');
        const report = generateReport(results, reportPath);
        
        // 输出摘要
        console.log('\n=== 测试完成 ===');
        console.log(`总测试数: ${report.total}`);
        console.log(`成功: ${report.successful}`);
        console.log(`失败: ${report.failed}`);
        console.log(`成功率: ${report.successRate}`);
        
        if (report.best) {
            console.log(`\n最佳组合: ${report.best.name}`);
            console.log(`  文件大小: ${report.best.size} bytes`);
            console.log(`  滤镜数量: ${report.best.filters}`);
            console.log(`  情感: ${report.best.emotion}`);
            console.log(`  质量: ${report.best.quality}`);
        }
        
    } catch (error) {
        console.error(`错误: ${error.message}`);
        process.exit(1);
    }
}

// 如果直接运行此脚本
if (require.main === module) {
    main();
}

module.exports = {
    processAudio,
    testCombinations,
    generateReport,
    getFilterChain,
    generateEmotionalCombinations
};