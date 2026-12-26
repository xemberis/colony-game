# 2026 年 12 月 12 日优化记录

## 存读档、商路与素材核验

- `src/main/index.ts`、`src/main/saveSnapshot.ts`、`src/main/saveImport.ts`、`src/main/saveRotation.ts` 统一存档读取边界和结构检查。主档异常时尝试读取备份，避免损坏快照替换有效备份。
- `src/renderer/state/saveLoad.ts`、`src/renderer/ui/SaveLoadPanel.ts` 将槽位读取错误隔离，支持手动刷新。关闭面板后迟到的读档结果不再替换当前局。
- `src/renderer/state/gameStore.ts`、`src/renderer/state/tradeRouteSystem.ts`、`src/renderer/ui/TradeRoutePanel.ts` 增加商路预演、容量与资源缺口反馈，合并同一批事件引起的界面更新，修正旧档小数库存边界。
- `src/renderer/index.html` 清理未附带字体请求。`scripts/art-coverage-reconcile.mts`、`scripts/art-exists-check.mts`、`scripts/art-source-check.mts`、`scripts/artSourceAudit.ts`、`package.json` 与 `README.md` 提供只读素材核查。运行时 114 项中 106 项齐备，8 项借用。母稿目录 71 个文件中 50 个可匹配，1 张概念图，20 份历史副本。文件名和图片头核对不能判断画面内容是否准确。
- 新增或扩展 `src/main/__tests__/saveMetaIpc.test.ts`、`src/renderer/state/__tests__/{replaySnapshotContent,tradeRouteStore,tradeRouteSystem}.test.ts`、`src/renderer/ui/__tests__/{SaveLoadPanel,TradeRoutePanel}.test.ts` 与 `scripts/__tests__/artSourceAudit.test.ts`。

## 首轮验证

`npm.cmd run type-check`、素材脚本单独类型检查、`npm.cmd test -- --maxWorkers=4`（212 文件 2416 项）、`npm.cmd run test:perf`（2 项）、`npm.cmd run art:check` 与 `npm.cmd run art:source-check` 均通过。隔离构建通过，输出位于 `.temp/verify-76024f3c99dd4e8d882cc6366c8418ac`。未改发行包、真实存档和原始素材，未在真实游戏窗口试玩。

## 大城生产计算

`src/renderer/state/classNeeds.ts`、`src/renderer/state/domains/{populationDomain,resourceDomain,constructionDomain}.ts` 与 `src/renderer/state/productionSystem.ts` 让同次预演或结算共享阶层需求快照和按类型归组的在役建筑。每次重新计算，避免跨日复用过期状态。

`src/renderer/state/__tests__/productionCost.test.ts`、`vitest.config.ts`、`vitest.perf.config.ts` 加入串行性能检查。固定 768 栋样本，预热 5 次后测 20 次，单次预演和结算合计中位耗时由 14.937 毫秒降至 2.302 毫秒。此测量仅涵盖生产计算，不代表整帧或完整游戏日耗时。

## 地图、时间与经营界面

- `src/renderer/scenes/GameScene.ts`、`src/renderer/render/MapRenderer.ts` 合并同一帧推进期间的建筑完工、升级与换季重绘。自动化场景中 12 栋完工与换季共重绘建筑层 1 次，每栋仍有独立反馈。移除建筑和切换城邑时不残留旧反馈。
- `src/renderer/state/timeSystem.ts` 与场景读档接线保留切换倍速时已过的当日比例。补算多日期间遇到暂停或速度变化，当前日结算后即停止。读档清除之前的零碎进度，切换同一局内城邑保留进度。无效帧时间不会污染后续日历。
- `src/renderer/ui/ProductionPanel.ts` 在「国计」加入本邑库存和「只看净亏」。优先列出最早见底的资源，同日按净耗从大到小排列。可点提示进入选址。民足百分比使用本邑需求，王都的每日基础名望不再重复算入其他城邑。
- `src/renderer/state/gameStore.ts`、`src/renderer/state/housingEvolution.ts`、`src/renderer/ui/PopulationPanel.ts` 在「民」展示闲置劳力、缺房人数、超员回落与本邑两项主要晋升障碍。逐户达标按同一份现有库存核算，实际开工依次扣料。同一栋房子可以同时缺少多项条件。读取新存档不会显示旧局人口趋势。
- `src/renderer/ui/panelDecoration.ts` 统一「民」「国计」遮罩命中区域。点框内空白不会误关，点框外关闭。两个面板都在一天的出入库处理完后合并刷新。
- 测试覆盖 `src/renderer/scenes/__tests__/GameSceneBuildTools.test.ts`、`src/renderer/state/__tests__/{classNeeds,housingEvolution,timeSystem}.test.ts`、`src/renderer/ui/__tests__/{PopulationPanel,ProductionGradePanels,panelDecoration}.test.ts`。

## 复查界面

在隔离的 Edge 会话用内存打包的真实 Phaser Canvas 面板和合成城邑，验证 1366×768 与 1024×640 两种尺寸。测试场景中两张表没有文字越框，「只看净亏」及点击农田提示选址、框内保持、框外关闭均通过。未在发行版 Electron 中做全程试玩，未验证完整城市场景的 GPU 帧率。

## 大城与经营界面回归

`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（212 文件、2429 项）、`npm.cmd run test:perf`（3 项）通过。最后一轮大城样本为 2.158 毫秒，31 栋路网样本按 720 游戏日平均为 0.0963 毫秒每日。Electron Vite 的主进程、预加载、渲染进程内存构建均通过，使用 `write: false` 且未清空输出目录。首轮隔离输出仍保留，未另行生成第二份。

## 从开局到读档的完整操作

- 标题页可点「继续游戏」或按 `L`。默认选中最近保存的槽，方向键跳过空槽，三秒内双回车确认，`Esc` 取消。标题页仅允许读取。主档损坏时保留原文件，进入地图后提示使用了备份。涉及 `src/renderer/scenes/{ModeSelectScene,GameScene,UIScene}.ts` 与 `src/renderer/ui/SaveLoadPanel.ts`。
- 在立邦页输入一至三个汉字后，可按上下方向键选身份，回车立邦。开局时的邦名与身份成为 v13 存档的可选展示信息，槽位预览显示邦名和模式。没有记录邦名的旧档继续可读，恢复时不重复发放身份加成。涉及 `src/renderer/scenes/IntroScene.ts`、`src/renderer/state/{gameStore,saveLoad}.ts`、`src/shared/saveMeta.ts` 与 `src/main/index.ts`。
- 入门说明支持回车关闭。打开期间误按数字、空格不会误选下层事件或取消玩家原有暂停。欢迎页高度按实际字高计算。实测 1366×768 下，原正文覆盖底部提示 27 像素，调整后两者间距 22 像素。涉及 `src/renderer/ui/{TutorialModal,EventModal}.ts` 与游戏场景的空格处理。
- 修复「档」「史官」浮层第一次鼠标命中时的 `input.hitAreaCallback is not a function`。通过 `src/renderer/ui/panelHitArea.ts` 向 Phaser 提供完整命中配置，`SaveLoadPanel.ts`、`InfluencePanel.ts` 和 `SettingsPanel.ts` 共用。点击框内空白处保持打开，点击遮罩关闭。
- 「设」支持点击与拖动音量条，按百分比显示。1366×768 切换为 1920×1080 后，原静音状态按钮中心偏左 240 像素，现已居中。默认音乐音量字样原越框 8 像素，现距右边 33 像素。重复排版不会中断拖动。错误缓存字段独立回退，连续移动到同一百分比时只保存并通知一次。涉及 `src/renderer/ui/{SettingsPanel,settingsStore}.ts` 及 `UIScene.ts`。

## 新一轮验收

- 重新执行 Electron Vite 三端内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（214 文件、2445 项）、`npm.cmd run test:perf`（3 项）与本轮文件的 `git diff --check`，均通过。末次 768 栋生产预测与结算中位用时 2.470 毫秒，31 栋路网推进 720 日平均每日 0.1050 毫秒，属于本机单轮样本。
- 回归覆盖 `src/main/__tests__/saveMetaIpc.test.ts`、`src/renderer/state/__tests__/saveLoad.test.ts`、`src/renderer/scenes/__tests__/{IntroScene,keyboardFlowFocusOrder,keyboardThreeEntries,speedKeyModalGuard}.test.ts`、`src/renderer/ui/__tests__/{SaveLoadPanel,SettingsPanel,TutorialModal,settingsStore,panelHitArea,fakeSceneConsumerSentinel}.test.ts`。
- `package.json`、`scripts/smoke-onboarding.mjs` 与 `README.md` 新增独立验收命令 `npm.cmd run test:onboarding`。使用本机已有的 Playwright 与无头 Edge，内存构建实际渲染器，拦截页面网络请求。分三次启动共加载 387 次本地资源，覆盖键盘开局、入门、史官、缩放后拖动音量、存入合成局、空槽提示、双确认继续、主档损坏回退，页面未报错。验收视口为 1366×768、1920×1080 与 1280×720。
- 浏览器验收使用内存槽模拟 IPC，实际文件处理另用临时目录进行单元测试。未使用真实存档，未改素材或发行包，未在 Electron 桌面窗口手工验证原生中文输入法或实际音频输出。旧存档未记录的邦名和身份无法追溯。

## 首日人口与备粮决策

- 在 Edge 使用真实开局与三倍速，不做建设推进至第 4 日。原沙盒开局 20 人，但户籍中无人，国计初始日耗为零，首日人口同步时覆盖了起始人数，到第 4 日仅 4 人。修复后开局口粮日耗 16，第 4 日为 24 人、存粮 176。`src/renderer/main.ts` 在构造时初始化库存和户籍，`src/renderer/state/gameStore.ts` 同步故事模式的 30 人起始户籍。未修改平衡表。旧档的空户籍沿用既有反序列化补齐逻辑，已推进并丢失的人数无法从现值追溯。
- `src/renderer/state/farmPlan.ts`、`src/renderer/ui/{ProductionPanel,FarmPlanView,TutorialModal}.ts` 提供「粮 → 每日出入 → 备粮试算」。居民口粮按整仓扣减，建筑日耗单列。已付款的在建农田用原址预演，蓝图不计。可增减拟建数量，检查整批用料、占劳、缺口和每日净变，点击选址不直接扣料。外邑只算本地收支，木料可用王都库存。估算固定当前人口与用粮，不含未来人口增长、在途调拨、施工等待和事件。
- `src/renderer/state/roadNetwork.ts` 复用原有距离场为待选位置测算运输，`src/renderer/scenes/GameScene.ts`、`src/renderer/render/MapRenderer.ts` 在可用农田位置显示预计日产。实点一块地势减产的地块，提示约 7.4 粮每日，底层预测与完工后日产均为 7.425。试算中的普通田默认运输顺畅且无地形、邻接加成。
- 回归涉及 `src/renderer/scenes/__tests__/{IntroScene,GameSceneBuildTools}.test.ts`、`src/renderer/state/__tests__/farmPlan.test.ts`、`src/renderer/ui/__tests__/{ProductionGradePanels,BuildingPopover}.test.ts` 和 `scripts/smoke-onboarding.mjs`。`npm.cmd run test:onboarding` 已扩至四次启动、516 次本地素材请求，覆盖双模式初始户籍、实际选田、连跑 4 日、读档后农田和日期保留。Electron Vite 内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（215 文件、2455 项）、`npm.cmd run test:perf`（3 项）通过。768 栋生产预测与结算中位 2.777 毫秒，31 栋路网 720 日平均 0.1204 毫秒每日。

## 借用素材复查

`npm.cmd run art:check` 与 `npm.cmd run art:source-check` 均通过。另按 `src/renderer/data/artManifest.ts` 的 `BUILDING_ART_REUSE` 与 `getBootLoadList('building')` 逐项检查，8 项在 `public` 和相邻母稿目录均没有同名独立文件。每个实际加载目标都已在必需清单登记，文件头及长度符合 WebP 格式。清单中 114 个键全部有加载入口，独立原画仍有 8 项复用。保留原有核验规则和图片。

| 借用项 | 实际加载文件名 |
| --- | --- |
| `bld_charcoal_kiln`、`bld_brewery` | `bld_pottery_kiln.webp` |
| `bld_stone_plaza` | `bld_stele_yard.webp` |
| `bld_willow_pavilion`、`bld_manor` | `bld_envoy_lodge.webp` |
| `bld_ward_arch` | `bld_city_wall.webp` |
| `bld_bamboo_garden` | `bld_mulberry_grove.webp` |
| `bld_tile_house` | `bld_house.webp` |

## 地图视野与输入

在 1366×768 的 Edge 沙盒开局里，用滚轮放大 6 档、拖动到 (22, 41)。此前仅横滑触控板就会把 0.488 的缩放降为 0.407，折叠建造栏则重置到 0.166、(41, 40)。中键从 (650, 370) 单次移动到 (735, 430) 后松开，原来镜头位移为零。

- `src/renderer/render/MapRenderer.ts` 用相对于地图原点的连续坐标记录手动焦点。面板折叠及窗口改变时恢复视野，超出范围时限制到可用边界。最远档继续显示全图，新局和「⊙」仍按默认比例居中。焦点只留在当前地图，不写存档。
- `src/renderer/scenes/GameScene.ts` 从中键按下位置计算首段位移，忽略纯横向滚动和非有限滚动值，避免从面板滑入时误拖。覆盖 `src/renderer/render/__tests__/MapRenderer.test.ts` 与 `src/renderer/scenes/__tests__/GameSceneBuildTools.test.ts` 的 68 项定向测试通过。
- `scripts/smoke-onboarding.mjs` 在独立 Edge 临时页面实测中键平移、横向滚动、两次折叠切换、窗口放大到 1512×810 后恢复、点「⊙」归位。复查折叠和改尺寸前后均为 0.488、(22, 41)，其余开局、试算、建造与读档路径也通过。没有覆盖实体触控板和多显示器跨屏拖动。
- 内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（215 文件 2459 项）、`npm.cmd run test:perf`（3 项）、`npm.cmd run test:onboarding` 均通过。

## 居民供养与缺粮提示

- 沙盒不建田，第 4 日有 24 人，库存由 196 减到 176。原供需表显示日耗 19.2，人口面板报约 9 日。居民按整仓扣减，每日实际扣 20，照当日人数单供居民够 8 整日，第 9 日见底。`src/renderer/state/populationClassSystem.ts`、`domains/resourceDomain.ts`、`gameStore.ts`、`farmPlan.ts` 共用整仓预览。先合并各阶层需求再取整，作坊小数结转、成长及缺粮结算维持原样。
- `src/renderer/ui/PopulationPanel.ts` 显示每日口粮、连续缺粮日数、距风险还有几日及下次仍缺粮时的预计减员和民心损失。王都「民 → 备粮试算」可直接对比方案，分邑提示回王都。入口接入 `src/renderer/scenes/UIScene.ts` 和 `src/renderer/ui/ProductionPanel.ts`，不自动切换城邑或建造。
- 隔离 Edge 中按日调用原结算，未建田的第 12 日开始缺粮。第 15 日提示次日可能流散 1 人，第 16 日确由 34 降至 33。第 25 日预告若持续缺粮还会损失 3 民心。强制推进到第 72 日验证最低人口 5 时仅提示民心风险。该压力场景跨过了需用户选择的事件，不等同于实时操作 72 日。第 15 日点击入口成功打开试算，显示居民口粮 28。
- `src/renderer/state/__tests__/farmPlan.test.ts`、`src/renderer/ui/__tests__/PopulationPanel.test.ts` 含五项新测试，覆盖混合阶层整仓、四日断粮存读档、恢复供粮等。三组定向 29 项、内存构建、类型检查、215 文件 2464 项、性能 3 项均通过。`scripts/smoke-onboarding.mjs` 加入真实点击王都人口页、检查按钮和文本范围、直达试算并关闭。隔离 Edge 四次开局完整通过。预估以当前人口为准，实际变动仍受次日生产、人口及事件影响。

## 面板与地图的操作顺序

- 在备粮试算中点选址，随后打开「民」。原先鼠标移至面板内部时，地图预览格号仍从 23 变为 25。按 Esc 会清除农田选择，面板却保持打开。
- `src/renderer/scenes/GameScene.ts` 在面板打开时隐藏选址、阻止地图快捷拾取并清除未提交的拖动。Esc 先收起当前经营面板，回到地图后再按一次才能取消选址。需要用户选择的事件仍优先。`src/renderer/ui/TradeRoutePanel.ts` 与 `PolicyTreePanel.ts` 阻止同一次按键传到底层地图。
- `src/renderer/scenes/__tests__/GameSceneBuildTools.test.ts` 和 `src/renderer/ui/__tests__/TradeRoutePanel.test.ts` 验证遮挡、长按、软暂停和图层切换。`scripts/smoke-onboarding.mjs` 在「民、粮、设置、存档、史官、漕运、朝堂」七个面板逐一检查覆盖、返回原址、选址后实际建造。隔离 Edge、四组定向测试 54 项、内存构建、类型检查和 215 文件 2466 项通过。
- 同时运行浏览器和其他项目检查时，路网性能门限有一次超时，720 日均值 0.2186 毫秒，高于 0.2 毫秒。单独运行 `npm.cmd run test:perf` 三项通过，路网 0.0807 毫秒/日，768 建筑预测与结算中位数 1.699 毫秒。保留原门限，计时受本机负载影响。

## 读档、调整窗口与日历终点

- 开局暂停时在「档」中双击确认保存，再连续两次点击同槽读取。原先状态已经恢复运行，第 0 日到第 1 日的过程中，暂停文字和遮罩始终可见。调整窗口至 1512×810，文字也留在旧坐标 (683, 744)。`src/renderer/scenes/UIScene.ts` 在换档和重新排版时按实际状态刷新，停用场景时解除订阅。
- 原先载入第 3600 日仍可反复切换 2×、3×，但日历不会再前进。`src/renderer/state/calendar.ts`、`saveLoad.ts`、`gameStore.ts` 共用原有上限。最后一天结算完即显示停止原因，之后不再空跑日结，也不响应无效变速。载入较早存档可正常恢复，存档格式和普通读档默认继续计时的行为均不变。
- `src/renderer/state/__tests__/dayClamp.test.ts` 新增两项测试，覆盖一次跨越 90 天的延迟帧、最终结算、通知次数、上限读档和恢复普通存档。四组时间及存档测试共 60 项通过。`scripts/smoke-onboarding.mjs` 在隔离 Edge 中实测暂停字样随窗口居中、同局双确认读档后遮罩消失并跨日、内存上限状态拒绝变速。上限场景使用合成状态，没有实际等待 3600 个游戏日。
- 此轮最终验证通过内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（215 文件 2468 项）、`npm.cmd run test:perf`（3 项，路网 0.1085 毫秒/日，768 建筑预测与结算中位数 3.053 毫秒）和 `npm.cmd run test:onboarding`（四次启动，516 次资源加载）。仍未运行真实存档、正式发行包或跨屏硬件测试。

## 辨认同名存档与恢复上一版

在 Edge 临时槽中放入两份同名、同模式、同日、同一保存时间的进度。更新前，20 人与 32 人两行的文字完全相同。另一个空槽在第一次确认后才写入 32 人的样例，旧界面第二次点击仍把它覆盖成 20 人。即使上一版完好，也只有主档坏掉后才能读备份。

- `src/main/saveSlotPreview.ts`、`src/main/index.ts`、`src/preload/index.ts`、`src/shared/saveMeta.ts` 在主进程中分别检查两份文件，按实际读档规则解析。写入前验证新增内容能读回，比较预览时的两代内容摘要。指定版本读取也要匹配当次选择的文件摘要。遇到内容变化，保留磁盘文件和当前局，刷新列表后重新确认。高版本主档或备份禁止覆盖，任一代超大、无法读取或无法解码时，当前界面也不会提交覆盖。另一代若可用，仍能读取。
- `src/renderer/state/gameStore.ts`、`src/renderer/state/saveLoad.ts`、`src/renderer/ui/SaveLoadPanel.ts`、`src/renderer/scenes/ModeSelectScene.ts` 同时展示当前进度、开局身份、人口、王都粮储和精确到秒的存档时间，并提示跨邦名、跨模式及较早进度覆盖较晚进度。游戏内点「上一版」或标题页按 ← 预览，按 → 回当前。切换取消上次确认。读取上一版只恢复到游戏中，两版磁盘文件都保留。下一次覆盖健康主档仍只轮换一代。
- 在 80×80 样例上，六份 476 KB 左右的 JSON 解析与摘要计算共耗时约 22 毫秒（本机 14 轮中位附近，仅计算部分）。列表现在按文件内容缓存最多 12 份标量摘要，仍会重新读取和校验文件。临时目录内 3 槽 6 份测试中，首次刷新调用反序列化 6 次，原样刷新为 0 次，仅改一份后为 1 次。
- `src/main/__tests__/saveMetaIpc.test.ts` 直接运行已注册的主进程处理器，覆盖同名冲突、排队写入、坏档、未来版本、缓存和两代文件字节不变。`src/renderer/ui/__tests__/SaveLoadPanel.test.ts`、`src/renderer/scenes/__tests__/keyboardFlowFocusOrder.test.ts`、`keyboardThreeEntries.test.ts` 核查操作顺序、迟到请求、键盘绑定与解绑。`scripts/smoke-onboarding.mjs` 覆盖真实 Edge 点击和键盘场景。此脚本使用内存桥，文件摘要和暂存文件轮换单独在临时目录测试。
- 当前主进程内同槽操作串行。内容比较可识别本次检查前已落盘的更改，不提供独立进程之间的全程文件锁。旧版桥接没有摘要时仍走基本列表和原读档流程。保留存档格式 v13，未读取个人存档、运行安装包或修改原始素材。
- 此批验证通过内存构建、三组类型检查、5 组定向 112 项、全量 215 文件 2478 项、3 项性能测试（路网 0.1012 毫秒/日，768 建筑预测与结算中位数 1.993 毫秒）及隔离 Edge 四次开局 516 次资源加载。

## 典册、新手存档提示和经营入口

临时开局推进到第 5 日，三个槽均为空。实际写入入口只有手动存档，但旧典册写着“存档自动保存”。在 1366×768 的 Edge 中，「操作与界面」正文最右边为 x=1578，越过面板右侧 545 像素。按 Esc 无反应，点击面板内空白反而会退出。

- `src/renderer/ui/TutorialModal.ts`、`CodexPanel.ts`、`README.md` 说明必须手动存档，列明空槽、三秒确认与标题页选择上一版的步骤。继续保留三个手动槽，不新增自动写入。上手指引、经济与供养、操作与界面三页提供备粮试算和手动存档入口。「经济与供养」按现有人口显示王都每日实扣口粮及当前库存能支持的整日数，重开时重新读取，口粮为零时省略天数。
- `src/renderer/scenes/UIScene.ts`、`GameScene.ts`、`src/renderer/state/gameStore.ts` 处理面板跳转和键盘退出。存在其他需要处理的暂停弹窗时忽略典册快捷操作。关闭或跳转时只释放典册的暂停，不改变玩家自己选择的暂停状态。试算、存档面板沿用原本的计时方式。
- 典册支持连续中文换行。以调色板漆面底色 `#2B231C` 为准，正文从 `#2B2118` 换为 `#F5ECD7`，两色理论对比度从约 1.02 提高至 13.13，未计入实际叠色和抗锯齿。面板内空白可正常点按而不误关。在同一视口实测全部 11 页，正文最右边为 x=1004，仍在面板右边 x=1033 以内。另用 4 条长标题及长选项填满本局纪事，最下方到 y=618，面板下边为 y=654。
- `src/renderer/ui/__tests__/CodexPanel.test.ts`、`TutorialModal.test.ts` 与 `scripts/smoke-onboarding.mjs` 核查文案、点击区域、暂停、跳转不写档、换页、口粮复查及 8 类面板返回选址。内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（215 文件 2481 项）、`npm.cmd run test:perf`（3 项）、`npm.cmd run test:onboarding`（516 次资源加载）均通过。启动引导正文与底注间距为 12 像素，试算及实建日产均为 7.425，第 4 天 24 人。未核验其他操作系统的字体。

## 升格缺口与危机恢复

从入门第三步点国格徽章。实测开局 20 人、40 钱，原面板只写“尚欠人口或资财”，点击条件表中空白处会退出。危机恢复到第 12 日、晋阶条件全绿的样例仍提示“诸般已备”，而实际判定要恢复满 30 日才能继续。另在同一轮推进 4 日，面板重复刷新 16 次。

- `src/renderer/state/countryGrade.ts`、`gameStore.ts` 提供统一的资源顺序和按现有规则计算的恢复余日。未修改晋升、日结或经济参数。每日结算时钱或粮有一个为正即继续恢复，两者都不大于零时从头计天。
- `src/renderer/ui/GradePanel.ts`、`src/renderer/scenes/UIScene.ts` 区分全国人口、住房、王都库存和标志成就。开局直接显示缺 10 人、40 钱、市集需建成运作。点「查看人口」查口粮和住房，点「本邑出入」固定进入所在城邑的总览。危机恢复、日历上限会优先说明受阻原因。点击条件表不退出，按 Esc 或点框外关闭。
- `src/renderer/ui/panelRefresh.ts` 让 `GradePanel.ts`、`PopulationPanel.ts`、`ProductionPanel.ts` 共用刷新处理。同轮多日结算完成后统一刷新，玩家单独操作仍同步更新。换档、关闭和销毁取消排队任务。相同 Edge 隔离样例一次推进 4 日，升格面板刷新从 16 次减至 1 次，人口均显示 24 / 30。正常逐日推进时每次结算各刷新一次。
- `src/renderer/ui/__tests__/ProductionGradePanels.test.ts` 用工作中的市集、足额人口和钱粮核查危机最后两日。第 1 日仍是聚落，第 2 日按实际结算晋级。另覆盖单项有结余、双零重置、日历上限、关闭与重开、住房缺口和按钮操作。
- 通过内存构建、三组类型检查、全量 215 文件 2485 项和性能 3 项（路网 0.1613 毫秒/日，768 建筑预测与结算中位数 2.866 毫秒）。随后在第 5 格发现标志文字与下一列间距为零，已将数值列右移 32 像素。挪列后重跑内存构建、三组类型检查、5 组定向 59 项与 `npm.cmd run test:onboarding`。隔离 Edge 四次开局、516 次资源加载、9 类面板返回选址和六个国格排版均通过。实测各列及底部提示与按钮之间最小间距 19 像素。各国格排版用内存快照切换，只有第一阶晋升经过实际日结。未模拟完整百年发展。

## 日历上限前后的存读一致性

24×24 平原上建成 4 座伐木场，开局 20 人，仓内无粮，持续结算到第 40 日。存档列表显示 5 人，读入后总口为 8，户籍仍为 5。次日才会回到 5。缺粮样例在 3600 天中的 42 个检查点均复现，第 3600 日读入后因日历停止无法自行恢复。原因是旧档补救逻辑把每份档案的岗位需求都当成人口下限。

- `src/renderer/state/gameStore.ts` 只在总口已空或缺少户籍的旧数据上补救，并使补齐后的总口与各类人数一致。已有正常总口和户籍时保留实际缺工。没有调整生产、饥荒或就业规则。人口摘要复用同一次用工计算，同时给出闲置和缺工数。
- `src/renderer/ui/PopulationPanel.ts` 显示总用工缺口。单类岗位数多人少时，改为列出岗位需求和缺工数，避免把岗位当成实际在岗人数。`src/renderer/state/__tests__/gameStore.test.ts`、`src/renderer/ui/__tests__/PopulationPanel.test.ts` 核查旧档补齐、正常人口保留、界面口径。相关五组 161 项通过。
- `package.json`、`scripts/check-economy-continuity.mts`、`README.md` 新增 `npm.cmd run test:continuity`。两组各以同一种子创建两座城，一座连续经营，一座在第 40 日、每隔 89 日及最后一天执行 JSON 序列化和载入。逐日比较库存、户籍、劳力、粮食、住房与国格，并在读档时核对建筑、危机与小数余量。两组各 3600 天，相当于各 30 个游戏年，共 84 次读档，修正后无差异。粮足组最后 55 人、粮 9947，缺粮组最后 5 人、粮 0、用工缺 1。日结使用合成城邑、固定种子和单城经营，未包含离线收益、多城物流或完整交互剧情。
- `scripts/smoke-onboarding.mjs` 在临时 Edge 中从真实鼠标开局保存的副本构造第 3600 日、两块在役农田、5 名农户的样例。打开列表预览 5 人，两次点击读档后打开「民」，仍显示 5 人、8 个岗位、缺工 3 人，且无法越过日历上限。内存构建、三组类型检查、全量 215 文件 2487 项、性能 3 项（路网 0.0851 毫秒/日，768 建筑预测与结算中位数 1.994 毫秒）、Edge 四次启动 516 次资源加载均通过。

## 离线入仓与读档回执

在合成城中建造仓廪、加粮、拆仓后，粮食可暂时高于基础上限 9999。模拟离线足够久应得 14 粮的四份快照。原来库存 12450 时读档反而扣至 9999，库存 9998 时只加 1 却通知加了 14。另用固定的未来测试时钟调用两次结算，库存 150 → 164 → 178，原因是计算和记录时间戳各用了不同的时钟。

- `src/renderer/state/offlineReward.ts`、`gameStore.ts`、`saveLoad.ts` 先按照原有公式计算产量，再检查每城每种资源的余量，只把能入仓的部分写入库存并发送通知。超过容量的存量在本次离线结算中保留。结算时间和时间戳共用同一时钟，回拨和非数值时间不发放奖励。没有调整离线上限、折算率、可结算的资源种类或日常库存规则。
- `src/renderer/ui/SaveLoadPanel.ts`、`src/renderer/scenes/ModeSelectScene.ts`、`GameScene.ts`、`UIScene.ts` 和 `README.md` 增加按城展示的实际入仓与满仓未收提示。标题页继续游戏时提示传到新场景，上一版或备份恢复仍会说明来源。没有可结算产出时保留原提示。
- `src/renderer/state/__tests__/offlineReward.test.ts`、`src/renderer/ui/__tests__/SaveLoadPanel.test.ts` 复查余量 1、满仓、超储、多城、未解锁城邑、同一时钟、回拨、损坏时间戳和主档损坏后的备份回执。修复后 12450 保持不变，9998 只加 1 并通知 1，150 → 164 → 164。重读同一份未改写的文件仍以保存时的快照为起点。
- `scripts/smoke-onboarding.mjs` 在标题页使用 12 小时前的临时快照，正常载入和主档损坏时从备份恢复都显示 8 小时上限、入仓 1 和其余满仓未收。核对主备文件内容均未变化。按原规则，回执只表示加载当刻的离线结算，后续推进游戏日仍会结算正常生产与消耗。
- 隔离验证通过内存构建、三组类型检查、全量 215 文件 2492 项、性能 3 项（路网 0.1009 毫秒/日，768 建筑预测与结算中位数 2.183 毫秒）、两组 3600 日经营连续性测试及四次 Edge 启动共 516 次资源加载。

## 母稿和历史素材完整性

- 用内存构造仅有 24 字节的截断 PNG，以及只有空数据块、长度自洽的 WebP，原校验函数都返回通过。`scripts/artFileIntegrity.ts` 改用只读文件描述符和单次最多 64 KiB 的缓冲区。检查 PNG 数据块边界、逐块 CRC、尺寸及结束块，检查静态 WebP 帧头、填充、长度和画布尺寸。未做像素解码、图像相似度或转码质量判定。
- `scripts/art-source-check.mts`、`README.md` 将完整性检查覆盖到概念图、未匹配 PNG 和历史 WebP。相邻母稿目录内 71 个文件中，51 个 PNG（50 份匹配母稿、1 份概念图）及 5 份历史 WebP 均通过，另 15 份 TypeScript 历史文件不属于图像。50 个对应运行时 WebP 也均通过。未写入母稿目录、图片或发布目录。
- `scripts/__tests__/artFileIntegrity.test.ts` 覆盖两个旧误判、逐字节截断、跨缓冲区校验、内容篡改、空数据及错误尺寸等。`npm.cmd test -- --maxWorkers=2 artSourceAudit artFileIntegrity` 两文件 7 项、脚本独立严格类型检查、`npm.cmd run art:check`、`npm.cmd run art:source-check` 均通过。

## 建造栏重绘和民怨倒计时

- 临时 Edge 中连续载入相同场景 12 次，地图对象数、交互对象数和纹理数均稳定。继续剖析日结时发现更明显的瓶颈。20 日内，建造栏仅反复写同一批文字颜色就触发了 2394 次 Phaser 文本纹理更新。一个 120 日样例中，全部文字重绘原为 9949 次，改后为 536 次。两次采样的事件数分别为 743 和 745，属于诊断数据。该样例直接调用日结函数，不能推算实际帧率。
- `src/renderer/ui/BuildPanel.ts` 仅处理视口内的行，按国格限制、选中、可建和资源不足区分外观。只有外观变化时才改文字颜色，滚动和调整窗口时仍重绘行背景与裁剪区。展开动画结束后恢复缩略图明暗。每批刷新只查询一次闲置用工，材料需求与劳力占用分别计算。悬停说明继续跟随实际缺口刷新。
- `src/renderer/ui/HUD.ts` 避免反复设置相同颜色和字号。另实测危机期间民怨停留在 90 时，日期 12 → 17，期限 7 → 2 天，但顶栏持续显示 7 天。现有期限时逐日更新，不改变原有民怨、民心或期限规则。见 `README.md` 的顶栏说明。
- `src/renderer/ui/__tests__/{BuildPanel,HUD}.test.ts` 和 `scripts/smoke-onboarding.mjs` 验证视口进出、折叠、劳力不足、造价恢复、选中、资源与国格变化。Edge 中直接拦截 Phaser 文本更新，100 次内容不变的资源通知触发 0 次建造行文字重绘，真实滚轮滚出再返回时背景、文字、点击区均同步。倒计时验证要求可见文字依次为 7、6、5、4、3、2 天。
- 内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（216 文件 2500 项）、`npm.cmd run test:onboarding`（4 次启动、共 516 次加载）与 `git diff --check` 通过。并行运行浏览器时，性能检查曾有单项 6899.98 微秒超过 6200 微秒阈值，之后单独执行 `npm.cmd run test:perf` 两次均通过，未改阈值。最后一轮路网 0.1912 毫秒/日，768 建筑生产预测与结算中位数 4.975 毫秒。整机负载会影响时间读数，重绘次数为独立断言。

## 建造扣料、分城出资和拆除返还

- 合成开局实测，拆除农田发送木材 +10 事件，但库存 355 → 355。另建成仓廪、储木、拆仓后，用库存 12365 建造标价 20 木的农田，库存直接降至 9999。旧实现仅通知返还，未写库存。国库扣料时还会重新套用仓容上限，造成额外损失。
- `src/renderer/state/gameStore.ts`、`domains/resourceDomain.ts`、`offlineReward.ts` 共用按城邑仓容计算的入库回执。拆除非蓝图时将原规则规定的半价材料实际退回建筑所在城邑。按拆除后的仓容判断，先写库存、再通知实际入仓数，满仓部分不入库。保留既有超储，建造仅扣实际用量。原先布尔返回的拆除接口仍保留，通过 `stateEvents.ts` 现有拆除事件传递回执。没有调整仓廪加成、日结或离线折算率。
- `src/renderer/ui/BuildPanel.ts`、`CodexPanel.ts`、`src/renderer/scenes/GameScene.ts`、`README.md` 说明分城建造先用本邑材料，再由王都补足。悬停与扣款使用同一分配函数。拆除提示说明各项实际入仓和满仓未收。复查库存 355 → 365，建造 12365 → 12345。分城 7 木、王都 100 木时，开工后分别剩 0、87，拆除后分别为 10、87，第三城不变，JSON 往返仍然一致。
- `src/renderer/state/__tests__/{gameStore,settlementStoreRegression}.test.ts`、`src/renderer/ui/__tests__/BuildPanel.test.ts` 复查库存、先写后通知、重复拆除、仓容不足、劳力和跨城扣料。`scripts/smoke-onboarding.mjs` 在临时 Edge 中实际点击建好第一块农田并使用拆除工具，地块移除、库存增加 10 木和提示「本邑入仓 木10」均已核验。之后用内存副本继续原有流程。
- 初次全量检查中，试加的第二个拆除入口与已有接口清单不一致。已去掉第二个入口，保留原检测要求。最终内存构建、三组类型、216 文件 2503 项、性能 3 项（路网 0.1530 毫秒/日，768 建筑预测与结算中位数 4.224 毫秒）、两组 3600 日连续性、临时 Edge 四次共 516 加载和 `git diff --check` 均通过。

## 暂停时的故事进度

- 临时 Edge 中用故事开局的内存副本进入第一章，保持玩家手动暂停。第 9 日用数字键和回车提交首件朝议，处理数已为 1，原顶栏仍为 0/5，直到推进至第 10 日才显示 1/5。
- `src/renderer/ui/StoryBar.ts` 监听朝议打开、处理完成和结局事件，同步进度和倾向条。提示尚待处理、下一件最早可出现的日期间隔、全章办结后的推进操作和剩余日历不足。深色栏的进度文字改用已有浅纸色，按色板纯色计算的对比度从 3.11 提升到 13.37。实际底图透明度可能影响屏幕对比度。
- `src/renderer/state/eventTempo.ts`、`domains/storyDomain.ts` 与 `gameStore.ts` 让展示和触发使用同一等待条件。朝议处理事件早于冷却起点写入，当次刷新直接使用当日。保存后重新载入使用已记录的处理日。未改最短间隔、章节目标、事件内容或结局判定。
- `src/renderer/ui/__tests__/StoryBar.test.ts`、`scripts/smoke-onboarding.mjs` 与 `README.md` 补齐键盘处理、暂停时即时进度、日历上限、提示和监听解绑。实际验收在临时故事开局中跳过序章，未通过浏览器逐章手动完成七卷全部分支。
- 第 9 日确认后保持暂停，顶栏立即显示 1/5 和最早 8 日后，第 10 日显示最早 7 日后。章节和节奏相关 4 文件 53 项、内存构建、三组类型、全量 216 文件 2505 项、性能 3 项（路网 0.0959 毫秒/日，768 建筑生产中位数 2.336 毫秒）、四次 Edge 启动 516 次加载和 `git diff --check` 均通过。

## 三城商路的库存、撤路和列表刷新

- 复现合成王都超储 12365 木、驿车建路费 20 木并装载 10 木，旧版发车后库存变为 9999。矿邑原有 9997.5 木，到货 10 木实际只能收整箱 1 木，旧版将仓内写成 9998，另有 9 木在途。锡 15.5 装走 10 后也只剩 5。修复后分别为 12335、9998.5 和 5.5，暂停、换城和存档 JSON 往返均保留。
- `src/renderer/state/gameStore.ts` 与 `tradeRouteSystem.ts` 分开处理整箱货物和旧档库存余量，扣费只扣实际差额，正向入仓仍受仓容限制。撤路显示本程出发仓收回量、整箱转退王都量、实际建路费退款与王都需腾出的各项仓位。提交时复算，明细变动或仓容不足时不扣款、不移除商路。未调整发运规则、费用、运力和存档版本。
- `src/renderer/ui/TradeRoutePanel.ts` 和 `README.md` 新增按暂停、待卸、缺货筛选及分页，计划空载不会误报缺货。页面只拷贝当前可见的商路，列表复用未变的文字和按钮，翻页后旧按下动作不能作用到新行。「删除」先显示返仓预览，`Esc` 返回列表，预览过期需更新后再次确认。
- 合成 25 条商路在 1366×768 临时 Edge 中重复 60 次布局，创建文字对象 3300 → 0，单次合计约 829 → 14 毫秒。另在 450 条合成压力样例中保留复用后，整表拷贝改为只拷贝当页，60 次布局约 63 → 19 毫秒。压力样例仅用于测量列表，未按正常流程建设 450 条商路。时间受系统负载影响，不代表游戏帧率。
- `src/renderer/state/__tests__/tradeRouteStore.test.ts`、`src/renderer/ui/__tests__/TradeRoutePanel.test.ts` 和 `scripts/smoke-onboarding.mjs` 覆盖跨城、撤路冲突、翻页换行、失效预览与退款。在临时 Edge 内点击 25 路分页、暂停、筛选、取消删除，模拟仓位变化后更新明细并确认，余 24 路，王都 3510 木、2632 钱、20 锡，保持手动暂停。重复 60 次布局断言无新增文字对象。
- 内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=4`（216 文件 2511 项）、`npm.cmd run test:perf`（3 项）、`npm.cmd run test:continuity`（两组各 3600 日，分别读档 42 次）、`npm.cmd run test:onboarding`（临时 Edge 四次启动、516 项加载）均通过。仅用合成进度、内存存档，未接触实际存档与发布包。

## 三城的通商费用和名望预估

- `src/renderer/ui/DiplomacyPanel.ts` 让同批卡片共用一份王都资金快照，合并同轮资源变化。`InfluencePanel.ts` 订阅名望与日期变化，列出当前名望、按现有条件明日预计入账、国格及逢十日雅致加成、到顶少收。日结和操作仍即时更新。调整标题与首行间距，消除临时 Edge 检出的 3 像素交叠。
- `src/renderer/ui/__tests__/{DiplomacyPanel,InfluencePanel,panelHitArea}.test.ts` 与 `scripts/smoke-onboarding.mjs` 覆盖展开、日结、重复刷新和布局。首次全量测试发现旧的模拟场景缺少事件订阅接口，补齐后 3 文件 18 项通过。临时 Edge 打开 4 张卡片并连发 6 次资金通知，完整状态读取从 28 次降至 0 次，轻量资金快照在打开和通知后各取一次。该次交互采样从约 326 毫秒降至约 29 毫秒，耗时随负载变化，自动验收仅约束读取次数。史官页日结时名望现从 5 同步到 9。

## 三城经营对账、人口趋势与调粮

- `scripts/check-freight-continuity.mts`、`package.json` 提供 `npm.cmd run test:freight`，使用三个 16×16 合成城邑、12 栋建筑和 3 条商路。王都常驻、每日切城、每日切城且每 17 天经 JSON 存读三组同种子样本，逐日对比人口、建筑、生产余数、商路与库存。第 17 日首次读档即发现当日人口「居室已满」显示成「平稳」。
- `src/renderer/state/gameStore.ts`、`domains/populationDomain.ts`、`saveLoad.ts` 与 `__tests__/timeSystem.test.ts` 将本日结算趋势作为可选显示信息保留，不参与次日计算，不改变存档版本。新开局、旧档、日期不符、原因与增减符号冲突时忽略提示。即时缺粮警告优先。三城样本现已逐日核对至 360 日，累计 21 次恢复无差异。
- 第 360 日王都为 0 粮，另两城有 5703、9999 粮。`src/renderer/state/tradeRouteSystem.ts`、`gameStore.ts`、`src/renderer/scenes/UIScene.ts`、`src/renderer/ui/{PopulationPanel,TradeRoutePanel}.ts` 与 `README.md` 新增「民 → 调粮至王都预览」和漕运预设。按可装整粮、王都余仓与驿车运力填单。已有供粮线数包括暂停线，在运量只统计未暂停且当前运向王都的粮食。预览显示建路成本、首程可装量、满运平均速度与王都每日口粮。仅点击「创建商路」才会扣款。返回空载，循环发车，不保留分城自用存粮。
- 同一第 360 日样本，仅一组确认建路，途中再读档一次。第 364 日首批 40 粮如数入仓，日结后剩 26 粮、连续缺粮清零，对照组缺粮已持续 45 日。按现有驿车速度该线满运平均每天补 5 粮，无法保证长期自给。试验只验证这组固定场景，未改变运量、运费、耗粮或其他平衡。
- `src/renderer/state/__tests__/tradeRouteStore.test.ts`、`src/renderer/ui/__tests__/{PopulationPanel,TradeRoutePanel}.test.ts` 覆盖分城选择、仓位和首程报价。复现取消改道后新建货单从江南供粮变为原路货单，现改道结束恢复之前的草稿，载入别的存档时清空。含时间和存读档的 5 文件 139 项针对性测试通过。
- 首次临时 Edge 复验中，鼠标按下打开调粮预览，抬起后面板却已关闭。改为在入口按下并原地松开才打开，拖出取消。`scripts/smoke-onboarding.mjs` 验证入口不挡标题、预览正常停留、未确认时 0 条商路且王都 300 木 200 钱、江南 9999 粮，确认后 1 条商路、在运 40 粮、王都 280 木 185 钱、江南 9959 粮，手动暂停保持。开局验收共 4 次临时启动、516 项资源请求，未连接正式存档。
- `scripts/check-economy-continuity.mts` 增加当日人口原因和增减值核对，粮足和缺粮两组各至第 3600 日、42 次恢复一致。内存构建、三个 TypeScript 项目检查、`npm.cmd test -- --maxWorkers=2`（216 文件 2519 项）、`npm.cmd run test:perf`（3 项）通过。

## 各邑仓储对照和点击穿透

- 临时 Edge 切至山野矿邑后，全国人口 150、名望 47，点击原「本地仓」只有一条 6 秒提示，其中显示民 0、名望 0，5703.75 粮被截为 5703。原仓储点击区域还覆盖了从城邑按钮右侧直至窗口右边的大片空白。
- `src/renderer/state/warehouseLedger.ts`、`gameStore.ts` 直接读取已开辟各邑的 11 种物资，按目的地汇总去返程实际在途货物，分开列示暂停数量，跳过计划装车量。当前在运货物若同时到达，按整件计算各仓应腾出的空间。使用现有仓廪倍率，保留超储数值。对照不复制地图、建筑或商路，也不改当前城邑。
- `src/renderer/ui/WarehouseView.ts`、`ProductionPanel.ts`、`HUD.ts`、`src/renderer/scenes/UIScene.ts` 和 `README.md` 提供「各邑仓储」入口与库存、余仓、在途三种视图，点击「查看漕运」可继续处理。人口和名望单独列为全国数值，库存显示到小数点后两位，入仓仍按原精度结算。切档重置仓储视图，关闭后点资源回到每日出入。仓位提示按当前库存计算，不预测途中各城产耗或停运变化。
- `src/renderer/ui/panelClick.ts`、`HUD.ts`、`PopulationPanel.ts` 和 `WarehouseView.ts` 要求在同一按钮按下和松开，移出即取消。临时 Edge 原先关闭人口页时，遮罩下方是粮食或仓储按钮会误开供需页，下方为王都按钮会从矿邑误切回王都。三次重试均只关闭人口页，未切城。
- 仓储第一版在 1366×768 临时 Edge 反复刷新相同数据 60 次，调用文字贴图重绘 2400 次。跳过未变内容和颜色后重绘为 0 次，同机采样从约 34 毫秒降为 2 毫秒。自动验收约束绘制次数，耗时仅作参考。
- `src/renderer/state/__tests__/tradeRouteStore.test.ts`、`src/renderer/ui/__tests__/{HUD,ProductionGradePanels,PopulationPanel}.test.ts`、`scripts/smoke-onboarding.mjs` 覆盖去程、返程、暂停、最大仓容、超储、切档、跨面板按下抬起和按住后移出。临时 Edge 4 次启动、516 次加载通过，仓储预览当前城邑仍为山野矿邑，显示存粮 5703.75、余仓 4295.25，调粮后在王都列显示在运 40、暂停 0，进入漕运页仍未换城。另对 0.01 至 0.99 的 99 种余仓逐项核对，消除十进制相减后向下截位造成的 48 处百分位低报。没有把不足一个仓位的余额显示为整件。
- 首次全量测试发现仓储统计新用了对象键枚举，触发既有事件顺序门禁。改用固定物资顺序，未修改门禁。5 文件 60 项针对性检查和后续全量检查通过。

## 多城存档缺少顶层副本时的恢复

- `src/renderer/state/saveLoad.ts`、`src/renderer/state/__tests__/saveSettlements.test.ts` 与 `scripts/check-freight-continuity.mts`。临时三城第 12 日停在矿邑，原读档在缺少顶层建筑时将 4 栋变为 0 栋，缺少资源时王都 326 粮消失、总人口从 75 变成 30，地图值为空时 16×16 被换成 80×80。多城档丢失当前城邑标识还可能将分城地图错误套到王都。
- v12、v13 的顶层资源或地图缺少、为 null，或顶层建筑数组缺少时，使用同一文件中可核验的王都库存与当前城邑记录。若多城缺少当前城邑标识、指定城邑却没有城邑记录，或存留的副本校验失败，拒绝该版本。没有改变已有的顶层手动编辑优先规则，未尝试在两份均合法却数值不同的记录中猜测哪一份更准确。未变更存档版本。
- 第 12 日恢复样本保留 4 栋建筑、326 粮、75 人和 16×16 地图，立即再存再读，之后到第 360 日与完整开局逐日对账一致。内存构建、三组 TypeScript、216 文件 2523 项单测、3 项性能检查、`npm.cmd run test:freight` 和 `npm.cmd run test:continuity` 均通过。
- `src/shared/saveMeta.ts`、`src/main/saveSlotPreview.ts`、`src/renderer/ui/SaveLoadPanel.ts`、`README.md` 提供「城邑记录补齐」提示。仅标识对应的文件，切换到正常一代时撤掉，标识不写入游戏状态。`src/main/__tests__/saveMetaIpc.test.ts`、`src/renderer/ui/__tests__/SaveLoadPanel.test.ts` 与存档回归合计 7 文件 208 项通过，核对缓存前后摘要一致、读取后主档和上一版字节均未变化。
- `scripts/smoke-onboarding.mjs` 临时 Edge 1280×720 的标题页可切换完整当前版和需补齐的上一版，提示不压住切换按钮。主档损坏时，点上一版补齐进度进入游戏，农田、开局身份与离线实际入仓均正确，内存主备原文未变。4 次启动、516 项加载通过。

## 大地图保存时的同步开销

- `src/renderer/state/gameStore.ts`、`saveLoad.ts` 在写入前同步生成独立的 JSON 字符串。取消整份世界的额外深拷贝，普通 `getState()` 仍返回隔离副本。捕获时间同时用于存档时间和上次在线时间，只有写入成功后才更新当前会话的上次在线时间。将默认地图大小移至 `mapGen.ts`，保持原导出位置兼容，读档模块不再需要导入整个经营模拟模块。内存构建的主进程转换模块从 82 个变为 34 个。
- `scripts/check-save-cost.mts`、`package.json` 和 `README.md` 增加 `npm.cmd run test:save-cost`。以三城 25 条商路、两种地图各交替执行 9 轮，固定时钟下旧路径和新路径逐字节相等，重新读取仍为三城 25 路。80×80 样本 1,009,551 字节，原中位 10.86 毫秒，新中位 3.10 毫秒。160×160 压力样本 3,994,073 字节，45.20 毫秒降为 11.22 毫秒。该计时只涵盖内存生成 JSON，排除硬盘、IPC、备份和文件校验延迟，受本机负载影响。
- `src/renderer/state/__tests__/saveIoSemantics.test.ts` 延迟模拟写入，确认捕获过程不调用全量快照、写入期间切城和过日不会改变已捕获的建筑、资源、日期或商路。含存档矩阵和字段对账在内的 10 文件 239 项针对性检查通过。三个经营回归脚本单独用 TypeScript 严格检查通过。
- 最终复跑内存构建、`npm.cmd run type-check`、`npm.cmd test -- --maxWorkers=2`（216 文件 2526 项）、`npm.cmd run test:perf`（3 项）、`npm.cmd run test:freight`、`npm.cmd run test:continuity`、`npm.cmd run test:onboarding`（临时 Edge 4 次启动、516 项加载）和 `git diff --check` 均通过。浏览器只验证临时渲染场景和模拟 IPC，未用玩家资料目录或操作发行包。

## 跨城铺路、撤回和建筑归属

- 以三城各 16×16、每城 4 栋建筑的临时样例，在山野矿邑依次选择里巷、驰道、两格空地。全部铺成驰道实际只改 3 格，本邑石料从 3 降至 0，王都从 20 降至 17。原界面仅提示单价，用拆路补救时会清除全部 4 格且不退石料。
- `src/renderer/state/{gameStore,roadPlacement}.ts` 让预览和实际扣费共用净改格数和本邑优先的出资计算。每城只记当日最后一笔确实改变路面的操作。失败或重复描画保留上一笔。撤回前逐格查占用，逐仓查容量。任一仓放不下或拆路后已有建筑、蓝图占位，整笔保持原样。允许退回原本超储的金额，不能借此增加超储。撤回只恢复原路面、返还该笔实际出资，不倒转时间，不改变普通拆路的返还规则。换城保留各自的机会，跨天、重新读档后清空，撤回记录不写入存档。
- `src/renderer/ui/{BuildPanel,registry}.ts`、`src/renderer/scenes/{GameScene,UIScene}.ts` 和 `README.md` 增加拖动时的两仓报价、缺口提示及撤回入口。可先用空格暂停，在道路工具下点击撤回或按 Ctrl+Z。新场景下从地图拖到侧栏控件松手时，原先地图仍保留起点，快捷键会失效。现在依据实际按键状态丢弃未提交笔画。按钮需要同一指针在按钮内按下及抬起。
- `scripts/smoke-onboarding.mjs` 在 1366×768 临时 Edge 实际拖动两轮，验证混铺、报价的占位、面板遮挡、拖至侧栏后松手、键盘和鼠标撤回。每次撤回后保留原里巷和驰道，两仓恢复为 3 和 20。完整 `npm.cmd run test:onboarding` 的 4 次启动、516 项加载通过。
- 另在同一三城样例，向 `removeBuilding` 传王都的农田引用或快照，原来会删除另外两座城同坐标的农田，两城均从 4 栋减为 3 栋。现将同一仓储实例产生的快照通过弱引用表关联到原建筑，只允许对本城仍存在、类型、状态和位置相符的原对象操作。两次均拒绝，分城各保留 4 栋。原本仅持坐标的外部对象无法再触发拆除。此项复现在状态接口，未观察到正常切城 UI 直接调用旧引用。
- `src/renderer/state/__tests__/{roadPlacement,settlementStoreRegression}.test.ts`、`src/renderer/ui/__tests__/{BuildPanel,registry}.test.ts`、`src/renderer/scenes/__tests__/GameSceneBuildTools.test.ts` 覆盖占位、仓满重试、分摊小数、超储、按键、触摸移出、过日、载入和同址重建。合并相关存档、建造、场景以及事件顺序回归，单线程 13 文件 226 项通过。三组 TypeScript 和 `git diff --check` 通过。

## 本邑蓝图批量开工

- 1366×768 临时 Edge 第 17 日，32 张农田蓝图、485 木、145 人。原先按钮没有预计用量，右键也会开工 24 处、扣 480 木。现在悬停可预览动工与暂缓数、两仓出料、民力、未解锁或选址有误的数量和下一处的缺口。仅当主键在同一按钮内完成一次点击才执行。拖出、换档、切城或折叠都会取消按下中的操作。
- `src/renderer/state/{gameStore,domains/constructionDomain}.ts` 复用实际开工的资格、地块、费用与两仓出资规则，按放置顺序预演。跳过项目不占材料，后续较便宜的建筑仍可开工，最终缺口按扣除这些项目后计算。三城合成样例中，分城农田和水井总价 30 木，预览与实际均由分城出 12.25、王都出 17.75。预览不冻结库存，执行仍逐张重查当下条件。
- `src/renderer/state/stateEvents.ts`、`src/renderer/scenes/GameScene.ts`、`src/renderer/ui/BuildPanel.ts` 保留逐项付款和开工事件，批次结束统一刷新地图及建造栏，同次排版共享解锁快照。对同一 32 张样例直接调用开工方法，地图和侧栏各从 24 次刷新降到 1 次，解锁查询从 2,496 次降到 43 次，仍触发 24 次开工反馈。该步前后各一次观测约 206 / 50 毫秒，仅供参考，未计入悬停预览。
- `src/renderer/state/__tests__/blueprintRelocation.test.ts`、`src/renderer/scenes/__tests__/GameSceneLifecycle.test.ts`、`src/renderer/ui/__tests__/BuildPanel.test.ts` 与 HUD 刷新回归合计 4 文件 52 项通过，包含劳力与材料同时短缺、事件顺序、异常释放、读档取消。未改存档格式、配方、平衡、素材或发行包。
- `scripts/smoke-onboarding.mjs` 新增 32 张蓝图实际悬停、右键、拖出再移回、主键开工及刷新次数断言。隔离 Edge 完整流程 516 项加载、三组 TypeScript、内存构建通过。全量 216 文件首轮 2,535 / 2,537 通过。按失败结果，在 `gameStore.ts` 拦截缺位置的拆除参数，在 `src/renderer/scenes/__tests__/keyboardFlowFocusOrder.test.ts` 将道路撤回 Z 的注册及解绑纳入清单。修正后重跑含两项失败的 6 文件 107 项全过，`git diff --check` 通过。随后工作区统一收尾再次运行 `npm.cmd test -- --maxWorkers=2 --no-cache --reporter=dot`，216 文件、2,537 项全部通过，用时 94.51 秒。
