#!/usr/bin/env node

// 零成本GPT-SoVITS环境搭建脚本
// 用于自动安装必要的软件和库

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

console.log('🚀 开始零成本GPT-SoVITS环境搭建...');

// 检查Python是否已安装
function checkPython() {
    try {
        const version = execSync('python --version', { encoding: 'utf8' });
        console.log(`✅ Python版本: ${version.trim()}`);
        return true;
    } catch (error) {
        console.log('❌ Python未安装，请先安装Python 3.9');
        return false;
    }
}

// 检查pip是否可用
function checkPip() {
    try {
        const version = execSync('pip --version', { encoding: 'utf8' });
        console.log(`✅ pip版本: ${version.trim()}`);
        return true;
    } catch (error) {
        console.log('❌ pip不可用');
        return false;
    }
}

// 升级pip
function upgradePip() {
    try {
        console.log('🔄 正在升级pip...');
        execSync('python -m pip install --upgrade pip');
        console.log('✅ pip升级完成');
        return true;
    } catch (error) {
        console.log('❌ pip升级失败');
        return false;
    }
}

// 安装PyTorch
function installPyTorch() {
    try {
        console.log('🔄 正在安装PyTorch...');
        execSync('pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cpu');
        console.log('✅ PyTorch安装完成');
        return true;
    } catch (error) {
        console.log('❌ PyTorch安装失败');
        return false;
    }
}

// 安装GPT-SoVITS相关库
function installGPTSovits() {
    try {
        console.log('🔄 正在安装GPT-SoVITS相关库...');
        execSync('pip install gpt-sovits librosa soundfile');
        console.log('✅ GPT-SoVITS相关库安装完成');
        return true;
    } catch (error) {
        console.log('❌ GPT-SoVITS相关库安装失败');
        return false;
    }
}

// 安装音频处理库
function installAudioLibs() {
    try {
        console.log('🔄 正在安装音频处理库...');
        execSync('pip install ffmpeg-python pydub');
        console.log('✅ 音频处理库安装完成');
        return true;
    } catch (error) {
        console.log('❌ 音频处理库安装失败');
        return false;
    }
}

// 安装数据标注工具
function installAnnotationTools() {
    try {
        console.log('🔄 正在安装数据标注工具...');
        execSync('pip install label-studio');
        console.log('✅ 数据标注工具安装完成');
        return true;
    } catch (error) {
        console.log('❌ 数据标注工具安装失败');
        return false;
    }
}

// 安装youtube-dl
function installYoutubeDl() {
    try {
        console.log('🔄 正在安装youtube-dl...');
        execSync('pip install youtube-dl');
        console.log('✅ youtube-dl安装完成');
        return true;
    } catch (error) {
        console.log('❌ youtube-dl安装失败');
        return false;
    }
}

// 安装其他必要库
function installOtherLibs() {
    try {
        console.log('🔄 正在安装其他必要库...');
        execSync('pip install numpy pandas matplotlib seaborn jupyter notebook git');
        console.log('✅ 其他必要库安装完成');
        return true;
    } catch (error) {
        console.log('❌ 其他必要库安装失败');
        return false;
    }
}

// 创建项目目录结构
function createDirectories() {
    const dirs = [
        'data/raw',
        'data/processed',
        'data/annotations',
        'models',
        'scripts',
        'logs',
        'tmp'
    ];

    dirs.forEach(dir => {
        const fullPath = path.join(__dirname, '..', dir);
        if (!fs.existsSync(fullPath)) {
            fs.mkdirSync(fullPath, { recursive: true });
            console.log(`✅ 创建目录: ${dir}`);
        }
    });
}

// 创建配置文件
function createConfig() {
    const config = {
        "model": {
            "name": "gpt-sovits-singing",
            "version": "1.0.0",
            "language": "zh",
            "sample_rate": 22050,
            "audio_format": "wav"
        },
        "training": {
            "batch_size": 8,
            "learning_rate": 0.0001,
            "epochs": 100,
            "early_stopping": 10
        },
        "data": {
            "raw_data_path": "data/raw",
            "processed_data_path": "data/processed",
            "annotations_path": "data/annotations"
        },
        "paths": {
            "models_path": "models",
            "scripts_path": "scripts",
            "logs_path": "logs"
        }
    };

    const configPath = path.join(__dirname, '..', 'config.json');
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    console.log('✅ 配置文件创建完成');
}

// 验证安装
function verifyInstallation() {
    try {
        console.log('🔄 正在验证安装...');
        
        // 验证Python库
        const libraries = ['torch', 'librosa', 'soundfile', 'numpy', 'pandas'];
        libraries.forEach(lib => {
            try {
                require(lib);
                console.log(`✅ ${lib} 安装成功`);
            } catch (error) {
                console.log(`❌ ${lib} 安装失败`);
            }
        });

        // 验证项目结构
        const requiredDirs = ['data', 'models', 'scripts', 'logs'];
        requiredDirs.forEach(dir => {
            const fullPath = path.join(__dirname, '..', dir);
            if (fs.existsSync(fullPath)) {
                console.log(`✅ 目录 ${dir} 存在`);
            } else {
                console.log(`❌ 目录 ${dir} 不存在`);
            }
        });

        return true;
    } catch (error) {
        console.log('❌ 验证安装失败');
        return false;
    }
}

// 主函数
async function main() {
    console.log('🎯 开始环境搭建...\n');

    // 检查Python
    if (!checkPython()) {
        console.log('❌ 请先安装Python 3.9');
        process.exit(1);
    }

    // 检查pip
    if (!checkPip()) {
        console.log('❌ pip不可用');
        process.exit(1);
    }

    // 升级pip
    if (!upgradePip()) {
        console.log('❌ pip升级失败');
        process.exit(1);
    }

    // 安装PyTorch
    if (!installPyTorch()) {
        console.log('❌ PyTorch安装失败');
        process.exit(1);
    }

    // 安装GPT-SoVITS相关库
    if (!installGPTSovits()) {
        console.log('❌ GPT-SoVITS相关库安装失败');
        process.exit(1);
    }

    // 安装音频处理库
    if (!installAudioLibs()) {
        console.log('❌ 音频处理库安装失败');
        process.exit(1);
    }

    // 安装数据标注工具
    if (!installAnnotationTools()) {
        console.log('❌ 数据标注工具安装失败');
        process.exit(1);
    }

    // 安装youtube-dl
    if (!installYoutubeDl()) {
        console.log('❌ youtube-dl安装失败');
        process.exit(1);
    }

    // 安装其他必要库
    if (!installOtherLibs()) {
        console.log('❌ 其他必要库安装失败');
        process.exit(1);
    }

    // 创建目录结构
    createDirectories();

    // 创建配置文件
    createConfig();

    // 验证安装
    if (verifyInstallation()) {
        console.log('\n🎉 环境搭建完成！');
        console.log('📋 下一步：');
        console.log('1. 学习GPT-SoVITS基础知识');
        console.log('2. 开始数据收集');
        console.log('3. 配置云平台GPU');
        console.log('4. 开始模型训练');
    } else {
        console.log('\n❌ 环境搭建失败，请检查错误信息');
    }
}

// 运行主函数
main().catch(console.error);