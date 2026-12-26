// 入口转发：核对的实现放在 src/live-check.mjs（要 import 真模块做行为探针，必须同目录可解析），
// 但对外统一从 scripts/ 调起——和项目里其它门禁脚本一致，免得记两个位置。
//
// 注意：`import '../src/live/live-check.mjs'` 只执行模块、不会调用 main（那个文件里 main 靠
// `import.meta.url === argv[1]` 自触发，从别的路径导入时这个条件不成立）。所以这里显式调。
import { main } from '../src/live/live-check.mjs';

main();
