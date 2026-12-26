# 「一车锡，复一炉铜」本机验收

这里的脚本只服务于副本。正式入口、存档格式和正常开局都不需要测试开关。验收须使用已安装项目依赖的 Windows 工作区。所有命令在项目根目录执行。

## 操作样板

双击本次交付目录下的 `试玩-一车锡.cmd`。程序从王都河岸暂停开始。点中央屋顶标「缺锡」的铜冶坊，点「查看粮锡商路」，核对货单并点「创建商路」。按 Esc 关闭商路，重新点铜冶坊，按数字 1 以正常速度前进。空格暂停和继续，滚轮放大，顶栏城名切邑。

相对第 0 日是实际启运日，画面日历是春 11 日。第 4 日锡到王都，当天没有补做生产。第 5 日工坊开炉，第 8 日粮回矿邑。首次启动使用无常备军的人工中期档，真实规则仍会产生人口变化、开销和次轮调度。重新打开该快捷入口会重新开始样板，测试存档单独存放在副本的 qa-profile 下。请保留项目目录、node_modules 和 .temp 中的试玩副本。正式游戏仍从原入口启动。

## 复测

1. 新建独立输入快照。参数只允许小写字母、数字和短横线。对比时在改代码前后分别执行一次，保留两个不同名称。脚本会把源码、素材和构建配置复制到 `.temp/<名称>`，仅在副本中隔离用户目录、固定窗口、挂载验收引用，最后使用 electron-vite 的生产构建并保留输入与构建 SHA-256 清单。请勿把原玩家存档放入副本。
2. 实机脚本通过 Node 版 Playwright 的 Electron 连接工作。可以从本地模块解析 playwright，或将环境变量 COPPER_PLAYWRIGHT 指向已有的 Playwright Node 包。本机使用 Python Playwright 安装随附的 driver/package。不会访问麦克风或桌面。
3. 每台机器同时运行一个图形测试。改动前后都应保留截图、帧数组和日志。时间紧时先做操作验收，短测不纳入正式五轮统计。测试窗口在进程期间阻止屏幕休眠，使用测试进程的前台模拟和防后台限速参数，不调整系统配置。
4. 日历和随机种子都固定。新局为 80×80 种子 42 的空图，暂停并跑镜头。两邑使用地形种子 50165/50166、游戏种子 1，王都 25 栋、矿邑 9 栋。三邑是每邑 150 栋的规则网格加六条驿路，游戏种子 17。三邑自动处理阻断日历的事件和派系要求。两邑保留原本会中断进程的弹窗，帧数组最后一列是镜头序号，倒数第二列可用于区分推进时段和弹窗停留时段。
5. 五轮默认各预热 10 秒再记 60 秒。第一轮新建 Electron 进程，后续重新加载整个渲染页面、重建游戏实例与场景。两次采样之间等待至少 2.1 秒。请勿在测速同时录像、运行打包或全量测试。

```powershell
node scripts/copper/prepare.mjs candidate
node scripts/copper/play.mjs candidate check 1440 900
node scripts/copper/play.mjs candidate check 1280 720
node scripts/copper/play.mjs candidate check 1920 1080
node scripts/copper/play.mjs candidate raid
node scripts/copper/edge.mjs candidate
node scripts/copper/measure.mjs candidate forge 5 60 10
node scripts/copper/measure.mjs candidate large 5 60 10
node scripts/copper/measure.mjs candidate new 5 60 10
```

`play.mjs` 用真实鼠标操作面板，按日调用游戏结算来断言时序。`edge.mjs` 加测预览、隔离文件存读、库存容量、停运、改道、遇劫和真实放置。下面的比较指令另需一份名为 baseline 的改动前副本。比较近远景时校验完整序列化状态，过滤保存时刻，保留经济与随机状态。报告脚本读取 `.temp/copper-art-source-check.log` 的 UTF-8 素材核对结果。

```powershell
node scripts/copper/compare.mjs baseline candidate
npm.cmd run art:source-check > .temp/copper-art-source-check.log
node scripts/copper/report.mjs baseline candidate
```

各场景报告单列异常样本。重复测量请在预热秒数后再加不同的标签，如 `large-extra`，防止原始记录重名。原始数组按帧依次为间隔、Phaser 步进耗时、渲染提交耗时、日号、镜头段。前 3 项单位均为毫秒。工作集之和含共享页。GPU 完成时间和物理呈现率未采集。

## 录像和本地试玩副本

```powershell
node scripts/copper/record.mjs candidate
node scripts/copper/movie.mjs candidate
node scripts/copper/demo.mjs candidate
node scripts/copper/verify-demo.mjs candidate
```

录像只采集游戏画布与 Phaser 主音量节点。使用真实键鼠输入，在 1× 运行时按日等待并通过空格暂停，不调用手动日结。MP4 转码依赖带 libass 和 libx264 的 FFmpeg，可把 FFMPEG 设置为可执行文件路径。字幕脚本按本样板的 1440×900 画布和核对过的货单编写，换剧本时须复核。demo 命令核对构建指纹，再复制程序与图标到独立的 `.temp/candidate-play`，保留原始验收构建。生成的启动文件依赖本仓库的 Electron，供本机使用。
