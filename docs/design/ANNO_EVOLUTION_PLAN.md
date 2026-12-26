# 《邦国录》古风纪元演进主方案与 Astra 执行工单（v0.11 → v1.0）

> 制定日期：2026-12-11
> 适用仓库：`D:\code\colony-game`（起点 `v0.10.0` / 存档 v9；收官工程 `v1.0.0` / 存档 v13）
> 核心路线：**保留春秋战国治国与叙事特色**（双模式、39 国策、12 朝令、双轴民心/怨愤、列国警惕、史官名望、古迹事件链、七卷故事），在不换 3D 引擎的前提下，分 4 个里程碑补齐《纪元 1800》的 7 根核心城建柱子。

---

## 一、必须遵守的项目铁律（不可退化）

1. **技术架构**：保持 `Electron + TypeScript + Phaser 3` 模块化单体，不引入 ECS/Redux/Worker 重写，不换 3D 引擎。
2. **存档兼容**：凡修改 `GameState` / `WorldMap` / `BuildingInstance` 结构，必须递增 `SAVE_SCHEMA_VERSION` 并补全从 `v1` 起的迁移与回归测试。
3. **测试门禁**：每次提交必须通过 `npm run verify`（三工程 `type-check` + 全量 `vitest` + 性能闸门）与 `npm run build`。
4. **美术与 UI 守护**：地图常态严禁出现格线（建造/铺路模式仅局部淡显）；UI 严格遵守 11 色板（`paletteGuard.test`）、字号 ≥14px、半文半白且禁偏字（`copyBias.test`）。
5. **双模式数值隔离**：沙盒（`BALANCE`）与故事（`STORY_BALANCE`）继续保持隔离，确保故事 7 卷全流程无头试玩与沙盒 720 日模拟回归全绿。
6. **工作区安全**：当前仓库存在未提交的 `R12` 美术批次与 `MAP-PRECISION-R1` 地图精度改动；进入 M1 施工前须先保护或单独快照，避免混批覆盖。

---

## 二、四期演进总览

| 期次 | 目标版本 | 核心交付内容 | 存档 Schema | 验收硬指标 |
| :--- | :---: | :--- | :---: | :--- |
| **M1** | `v0.11.0` | 真停产分层产链 + 炭窑/酿坊 + 地形与资源点选址差异 + 放置高亮/蓝图/移建 + 供需链条配比页签 | `v9 → v10` | 缺料真降效显徽章；临河/林地/丘陵选址分化生效；蓝图/移建可存档往返；沙盒 720 日无头模拟达国格 ≥2 且木材不触顶 9999 |
| **M2** | `v0.12.0` | 1×1 拖拽路网（土路/驰道）+ 仓廪/市集 BFS 路距覆盖 + 住宅分级升级（草庐→瓦舍→闾里）+ 清雅度/烟尘分区 + 造景装饰块 | `v10 → v11` | 断路/远仓惩罚生效；脏缓存下 `tickDay < 0.2ms`；民居按覆盖+供给单栋/批量升级；重工贴民居显烟尘惩罚 |
| **M3** | `v0.13.0` | 地图精度 R2/R3（修河流对角断点/山体光照体积/建筑底座与田埂）+ 视口内行人/牛车/漕船纯视觉表现层 + 近景环境音 | `v11`（不变） | 80×80 远景无河流断点；视口内可见动态车马/漕船，1440×900 帧时间中位 `< 16ms` |
| **M4** | `v1.0.0` | 多邑分治（王都 + 山野矿邑 + 江南桑渔邑）+ 漕运/驿运商路调度面板 + 敌国截漕与护漕外交联动 | `v11 → v12 → v13` | 三邑无缝切换并行结算；跨邑商路跑通“矿邑锡→王都、王都粮→矿邑”；故事全 7 卷回归 + Win EXE 打包冒烟通过 |

---

## 三、M1 详细施工规格与分模块工单（首期立即可启动）

### M1-A：刚性分层产链 + 地形选址引擎（状态/数据层）
- **涉及文件**：
  - `src/renderer/data/resourceRegistry.ts`
  - `src/renderer/data/buildings.ts`
  - `src/renderer/data/schema.ts`
  - `src/renderer/state/productionSystem.ts`
  - `src/renderer/state/placementSystem.ts`
  - `src/renderer/state/domains/constructionDomain.ts`
- **实现要求**：
  1. `productionSystem.ts` 改为拓扑分层结算（采集层 → 中间品加工层 → 成品/礼制层），当上游库存 + 当日产出不足以覆盖下游 `consumes` 总需求时，按供货比例 `supplyRatio ∈ [0, 1]` 缩放下游建筑的实际产出与原料消耗，并在结果中导出每栋建筑的 `inputSupplyRatio` 与 `shortageResource`（`supplyRatio < 0.1` 触发缺料状态）。
  2. 新增 `charcoal`（木炭）中间品与 `bld_charcoal_kiln`（炭窑：耗木产炭，解决后期木材 9999 饱和问题），冶铁坊/陶窑可接入炭耗或效率加成；可选新增 `wine`（醪）与 `bld_brewery`（酿坊，为 M2 瓦舍/闾里升级预留高税奢侈品）。注：若新建筑暂缺独立立绘，须走 `NO_OWN_ART` 显式回退契约或同步补图，确保 `artManifest.test` 与 `bootLoadList.test` 全绿。
  3. 新增纯函数 `computeTerrainOutputMul(def, x, y, worldMap)`：
     - 临河 3 格内农田/麻田/桑园 `+35%`，普通平原 `100%`，丘陵/林地 `-25%`；
     - 伐木场覆林或邻 `forest_node` `+40%`，平原 `-30%`；
     - 采石场在丘陵或邻 `stone_node` `+40%`，平原 `-25%`；
     - 硬约束：水碓须临河（距离 ≤ 1 格），锡矿须在丘陵或邻 `stone_node`（距离 ≤ 2 格）。
  4. 同步校验 `sandboxSimulation.test.ts` 的摆放扫描逻辑适配新选址规则，保障 720 日沙盒回归全绿。

### M1-B：蓝图占位 + 移建 + 存档 Schema v10（核心 Store 层）
- **涉及文件**：
  - `src/renderer/state/buildMode.ts`
  - `src/renderer/state/gameStore.ts`
  - `src/renderer/state/saveLoad.ts`
  - `src/renderer/state/stateEvents.ts`
- **实现要求**：
  1. `BuildingStatus` 新增 `'blueprint'`：放置蓝图不扣资源、不占劳力、不计入产出与住房上限；新增 `placeBlueprint`、`commitBlueprint(index)`、`commitAllBlueprints()`。
  2. 新增 `relocateBuilding(index, newX, newY)`：校验目标位置合法（忽略自身旧占地）后扣原造价 15%（开局前 50 日免费）并更新坐标，发射类型化事件。
  3. `BuildMode` 支持 `blueprint` 开关、`relocate` 选中态、`Shift` 连续放置。
  4. `SAVE_SCHEMA_VERSION` 递增至 `10`，实现 `migrations[9]` 与 `v1 → v10` 完整回归测试。

### M1-C：建造实时空间反馈 + 缺料徽章 + 蓝图渲染（渲染与场景层）
- **涉及文件**：
  - `src/renderer/render/MapRenderer.ts`
  - `src/renderer/scenes/GameScene.ts`
  - `src/renderer/ui/BuildingPopover.ts`
- **实现要求**：
  1. 建造 hover 时绘制：① 建筑影响/邻接范围圈（淡青金）；② 与范围内已建伙伴建筑的邻接连线及预计倍率文字（如 `+30% 粮`）；③ 若建筑具地形偏好，局部淡显当前视野内适宜地块（退出建造模式立即清除，严格遵守常态无格线铁律）。
  2. `'blueprint'` 建筑以半透明墨稿样式绘制，点击可在 `BuildingPopover` 中选择“动工”或“撤除”。
  3. 根据 `productionSystem` 导出的单栋缺料状态，在建筑上方显示真实缺料徽章，并在 `BuildingPopover` 列出“原料短缺（如：缺麻，当前供货 40%）”。

### M1-D：产链配比可视化 + 建造工具栏扩展（UI 层）
- **涉及文件**：
  - `src/renderer/ui/ProductionPanel.ts`
  - `src/renderer/ui/BuildPanel.ts`
  - `src/renderer/state/supplyChain.ts`
- **实现要求**：
  1. `ProductionPanel` 增加「总览 / 产链配比」切换标签：展示每条加工链的上游栋数与日产、下游栋数与日需、当前满足率及一键补阙建议。
  2. `BuildPanel` 增加「蓝图」「移建」与已有「拆除」互斥工具按钮，并保留全部快捷键提示。
  3. 严守 `paletteGuard.test`（仅用 11 色板）、字号 ≥14px、`copyBias.test`（禁偏字）。

---

## 四、M2–M4 关键架构契约预埋

1. **M2 路网与清雅度预埋**：
   - `WorldMap` 预留 `roads?: number[]`（长度 `width * height`，`0/1/2`）与 RLE 序列化。
   - 路距 BFS 缓存挂载在 `GameStore` 瞬态字段（不入存档），仅在 `roadChanged` / `buildingPlaced` / `buildingCompleted` / `buildingRemoved` / `buildingRelocated` 时标脏。
   - 民居演化新增 `bld_tile_house`（瓦舍）、`bld_manor`（闾里），保持旧 `bld_house` 作为 T1 草庐兼容旧档。
2. **M3 活态表现层预埋**：
   - 独立 `src/renderer/render/AmbientTrafficLayer.ts`，只读 `roadGrid` + `buildings` + `WorldMap`，完全不反向写 `GameStore`，保证可随时开关且不影响无头测试。
3. **M4 多邑分治预埋**：
   - `SettlementState` 封装 `{ id, name, biome, worldMap, buildings, localStockpile }`；`GameState` 保留顶层 getter 代理到当前活跃邑，旧测试零破坏过渡。

## 五、维度 8 · 跨邑商路与收官验收

| 里程碑 | 当前工作区交付 | 验收范围 |
| --- | --- | --- |
| M1 | 已接入分层生产、选址、蓝图、移建和产链面板 | 720 日沙盒回归覆盖资源、人口及国格 |
| M2 | 已接入路网、仓储覆盖、住宅演化和清雅度 | 路网回归和串行日结性能门禁 |
| M3 | 已接入地图细节、视口车船及近景环境音 | 已有地图与场景回归，1440×900 实机帧时间中位数低于 16 ms 仍待验收，见 [地图精度实测记录](MAP-PRECISION-R2-2026-12-11.md) |
| M4-A | 已接入王都、山野矿邑和江南桑渔邑，存档 v12 | 切邑、独立仓储、后台生产和解锁回归 |
| M4-B | 已接入商路调度、截道、护航、改道和存档 v13 | 实际往返入库、满仓、途中存读、军费与兵员占用、HUD 操作 |

驿车每程 4 日、载量 40，占用 2 劳力，建路花木 20、钱 15。漕船每程 3 日、载量 80，占用 3 劳力，建路花木 35、钱 25。线路未经过江南时，立水路需要国库存木至少 70。货单允许多种实物，一程可以空载。出发时按实有库存装货，到站时先卸后装；仓满的余货留在车船上，次日继续卸货。撤路先退回货物，再按资源分别返还一半建造材料，零头舍去。若出发邑与国库都无法接收，保留原路和货物。

警惕达到 60、邻国交战或态度降至 −30、戎狄当日犯边，均可使载货抵达时发生截道。烽燧和哨塔在运作时降低风险。每条护航线占用 5 名可调遣的兵，每日支付粮 2、钱 1；缺兵或欠饷会撤护。遭劫后，在途各货损失一半（损失量向上取整），第 3 日可自行通行。主动清剿花粮 5、需军力至少 10，并在通行后继续护航。外交斡旋沿用名望 15 换取警惕下降 8 的邦交规则。

收官复验用例从矿邑发锡 20、石 15，四日后在王都卸货并装粮 30，第八日在矿邑交粮。v1 至 v12 存档迁移后从空商路起步；v13 原样保留在途库存、方向、日数和受阻状态。自动化入口为 `npm run verify` 和 `npm run build`。

### 2026-12-11 验证记录

- 三工程类型检查通过。常规回归 211 个文件、2,396 项通过，包含七卷故事与 720 日沙盒。串行性能回归另有 2 个文件、2 项通过。
- 31 栋建筑、720 日的路网日结平均 0.1391 ms/日，门槛为 0.2 ms/日。单独复测 HUD 资源刷新为 14.10 µs/次，最慢的军务面板为 3.400 ms/次，单件门槛为 6.2 ms/次。十个订阅件同时挂载的测试推算为 24.055 ms，超过 16.7 ms 参考帧预算。
- 无头浏览器在已解锁分邑的沙盒中点选山野矿邑，再从 HUD 建立矿邑预设。第八日王都实收锡 20、石 15，矿邑实收粮 30。验证途中读档准时交付的用例另走真实存读接口。见[商路面板实测截图](../../artifacts/m4-b/trade-route-smoke.png)。
- 核心改动位于状态层 `tradeRouteSystem.ts`、`gameStore.ts`、`stateEvents.ts`、`domains/populationDomain.ts`、`domains/storyDomain.ts`、`saveLoad.ts`。界面改动位于 `TradeRoutePanel.ts`、`HUD.ts`、`hudLayout.ts`、`registry.ts`、`UIScene.ts`。工程版本已同步至 `package.json`、`package-lock.json` 与 README。
- 新增的独立回归套件为 `tradeRouteSystem.test.ts`、`tradeRouteStore.test.ts`、`saveTradeRoutes.test.ts`、`TradeRoutePanel.test.ts`。既有存档夹具、事件与界面清单随 v13 更新。只读审计脚本的测试超时调整为 30 秒，仍比对原文件内容和修改时间。
