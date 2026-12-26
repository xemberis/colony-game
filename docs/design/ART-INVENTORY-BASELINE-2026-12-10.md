# 《邦国录》运行时美术盘点

覆盖不等于质量通过。通用事件池并不表示故事模式禁止触发。

## 界面、验证路径

| 界面 | 图像覆盖/现状 | 验证路径 |
|---|---|---|
| 择途 | 专属全幅山水 | ModeSelectScene 实景1280×720与宽屏，卡片可点、缺图回退 |
| 立国 | 无专属图；引擎绘制与活字 | IntroScene 实景；键鼠、国名输入法，留交互净区 |
| 等距地图 | 5地形 + 8散布 | MapRenderer 固定种子，四季、缩放、对缝、透明轮廓与边缘 |
| 建筑 | 35/35自有 | BuildPanel缩略图 + MapRenderer底中心落脚；占地、遮挡、地表光向 |
| 军务 | 5/5 | MilitaryPanel 合成名册，50×75画像/90px步距，名字及出征字叠层 |
| 故事朝议 | 8/35 | EventModal，宽/紧凑、切换古今、真实点击区；7幅现代画的代表章已实绘 |
| 通用朝议 | 3/48 | EventModal 合成挂起事件；沙盒水灾独立 |
| 过场 | 4 已接：统一、三结局 | TransitionScene 合成载入、阅读/继续；原图最大宽560、高窗口46% |
| 零引用事件 | 冠礼、宴饮 | 有图有清单无当前消费者，先定用途再重绘 |
| UI 纸纹 | 宽幅朝议左栏 | EventModal 0.42 alpha，保持活字清楚 |
| 其他 UI | 引擎绘制 | HUD、资源/晋升、朝堂/邦交、大业、典册、建设、暂停与设置逐屏检验；不是缺PNG |
| Windows 图标 | resources/icon.ico | 检16/32/48/64/128/256；gen-icon.mjs 构建会重写，不能只替换ICO |

## 清单逐键

| 类别 | 纹理键 | 相对 public 路径 | 必需/存在 | 文件规格 |
|---|---|---|---|---|
| building | `bld_farm` | `art/buildings/bld_farm.webp` | 是/有 | 1024×1024 RGBA |
| building | `bld_well` | `art/buildings/bld_well.webp` | 是/有 | 1018×852 RGBA |
| building | `bld_house` | `art/buildings/bld_house.webp` | 是/有 | 951×895 RGBA |
| building | `bld_market` | `art/buildings/bld_market.webp` | 是/有 | 1006×785 RGBA |
| building | `bld_woodcutter` | `art/buildings/bld_woodcutter.webp` | 是/有 | 978×806 RGBA |
| building | `bld_quarry` | `art/buildings/bld_quarry.webp` | 是/有 | 973×816 RGBA |
| building | `bld_tin_mine` | `art/buildings/bld_tin_mine.webp` | 是/有 | 1024×672 RGBA |
| building | `bld_pottery_kiln` | `art/buildings/bld_pottery_kiln.webp` | 是/有 | 992×865 RGBA |
| building | `bld_loom_house` | `art/buildings/bld_loom_house.webp` | 是/有 | 996×816 RGBA |
| building | `bld_smithy` | `art/buildings/bld_smithy.webp` | 是/有 | 996×894 RGBA |
| building | `bld_ancestor_shrine` | `art/buildings/bld_ancestor_shrine.webp` | 是/有 | 1640×1396 RGBA |
| building | `bld_barracks` | `art/buildings/bld_barracks.webp` | 是/有 | 1575×1559 RGBA |
| building | `bld_academy` | `art/buildings/bld_academy.webp` | 是/有 | 974×771 RGBA |
| building | `bld_palace` | `art/buildings/bld_palace.webp` | 是/有 | 1022×794 RGBA |
| building | `bld_beacon_tower` | `art/buildings/bld_beacon_tower.webp` | 是/有 | 983×971 RGBA |
| building | `bld_post_road` | `art/buildings/bld_post_road.webp` | 是/有 | 1017×866 RGBA |
| building | `bld_water_mill` | `art/buildings/bld_water_mill.webp` | 是/有 | 1009×786 RGBA |
| building | `bld_iron_forge` | `art/buildings/bld_iron_forge.webp` | 是/有 | 1024×1024 RGBA |
| building | `bld_mulberry_grove` | `art/buildings/bld_mulberry_grove.webp` | 是/有 | 991×716 RGBA |
| building | `bld_hemp_field` | `art/buildings/bld_hemp_field.webp` | 是/有 | 1024×669 RGBA |
| building | `bld_stele_yard` | `art/buildings/bld_stele_yard.webp` | 是/有 | 1006×757 RGBA |
| building | `bld_village_school` | `art/buildings/bld_village_school.webp` | 是/有 | 1024×823 RGBA |
| building | `bld_envoy_lodge` | `art/buildings/bld_envoy_lodge.webp` | 是/有 | 1023×749 RGBA |
| building | `bld_training_ground` | `art/buildings/bld_training_ground.webp` | 是/有 | 1004×731 RGBA |
| building | `bld_stable` | `art/buildings/bld_stable.webp` | 是/有 | 990×720 RGBA |
| building | `bld_chariot_works` | `art/buildings/bld_chariot_works.webp` | 是/有 | 985×909 RGBA |
| building | `bld_city_wall` | `art/buildings/bld_city_wall.webp` | 是/有 | 1012×612 RGBA |
| building | `bld_imperial_guard` | `art/buildings/bld_imperial_guard.webp` | 是/有 | 987×648 RGBA |
| building | `bld_granary` | `art/buildings/bld_granary.webp` | 是/有 | 985×769 RGBA |
| building | `bld_watchtower` | `art/buildings/bld_watchtower.webp` | 是/有 | 952×914 RGBA |
| building | `bld_censor` | `art/buildings/bld_censor.webp` | 是/有 | 1021×842 RGBA |
| building | `bld_grand_temple` | `art/buildings/bld_grand_temple.webp` | 是/有 | 984×777 RGBA |
| building | `bld_observatory` | `art/buildings/bld_observatory.webp` | 是/有 | 1024×866 RGBA |
| building | `bld_relay_station` | `art/buildings/bld_relay_station.webp` | 是/有 | 1018×742 RGBA |
| building | `bld_nine_cauldrons` | `art/buildings/bld_nine_cauldrons.webp` | 是/有 | 998×733 RGBA |
| general | `portrait_gen_pei_shao` | `art/generals/gen_pei_shao.webp` | 是/有 | 720×1280 RGBA |
| general | `portrait_gen_hu_ben` | `art/generals/gen_hu_ben.webp` | 是/有 | 720×1280 RGBA |
| general | `portrait_gen_xie_changqing` | `art/generals/gen_xie_changqing.webp` | 是/有 | 720×1280 RGBA |
| general | `portrait_gen_tian_zhong` | `art/generals/gen_tian_zhong.webp` | 是/有 | 720×1280 RGBA |
| general | `portrait_gen_barbarian` | `art/generals/gen_barbarian.webp` | 是/有 | 720×1280 RGBA |
| event | `evt_art_unification` | `art/events/unification.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_coronation` | `art/events/coronation.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_battle` | `art/events/battle.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_flood` | `art/events/flood.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_story_dike_breach` | `art/events/story_dike_breach.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_feast` | `art/events/feast.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_diplomacy` | `art/events/diplomacy.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_rebellion` | `art/events/rebellion.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_story_public_stele` | `art/events/story_public_stele.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_story_mirror` | `art/events/story_mirror.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_story_workshop` | `art/events/story_workshop.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_story_coast` | `art/events/story_coast.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_story_council` | `art/events/story_council.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_story_charter` | `art/events/story_charter.webp` | 是/有 | 1280×720 RGB |
| event | `evt_art_ending_gong` | `art/events/ending_gong.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_ending_jia` | `art/events/ending_jia.webp` | 是/有 | 1280×720 RGBA |
| event | `evt_art_ending_huo` | `art/events/ending_huo.webp` | 是/有 | 1280×720 RGBA |
| ui | `ui_frontier_title` | `art/ui/frontier_title.webp` | 是/有 | 1600×900 RGB |
| ui | `ui_decision_paper` | `art/ui/decision_paper.webp` | 是/有 | 960×540 RGB |
| terrain | `terrain_forest` | `art/terrain/forest.webp` | 是/有 | 1024×1024 RGBA |
| terrain | `terrain_hills` | `art/terrain/hills.webp` | 是/有 | 1024×1024 RGBA |
| terrain | `terrain_mountain` | `art/terrain/mountain.webp` | 是/有 | 1024×1024 RGBA |
| terrain | `terrain_plain` | `art/terrain/plain.webp` | 是/有 | 1024×1024 RGBA |
| terrain | `terrain_river` | `art/terrain/river.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_tree_pine` | `art/scatter/tree_pine.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_tree_locust` | `art/scatter/tree_locust.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_tree_mulberry` | `art/scatter/tree_mulberry.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_tree_willow` | `art/scatter/tree_willow.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_rock_boulder` | `art/scatter/rock_boulder.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_bush_shrub` | `art/scatter/bush_shrub.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_reed_clump` | `art/scatter/reed_clump.webp` | 是/有 | 1024×1024 RGBA |
| scatter | `scatter_grass_tuft` | `art/scatter/grass_tuft.webp` | 是/有 | 1024×1024 RGBA |

## 故事事件逐条

| ID | 默认标题 | 类型 | 插画键 |
|---|---|---|---|
| `evt_s_ch1_dike` | 江堤溃决 | 故事、抉择 | evt_art_story_dike_breach |
| `evt_s_ch1_cadre` | 谁来办事 | 故事、抉择 | 无 |
| `evt_s_ch1_arrest` | 抓人，活着 | 故事 | 无 |
| `evt_s_ch1_oath` | 窝头分两半 | 故事 | 无 |
| `evt_s_ch1_stand` | 公道不是跪出来的 | 故事、抉择 | 无 |
| `evt_s_ch2_grievance` | 诉苦之会 | 故事、抉择 | evt_art_rebellion |
| `evt_s_ch2_stele` | 勒石于市 | 故事、抉择 | evt_art_story_public_stele |
| `evt_s_ch2_shen` | 囚车前的泥土 | 故事 | 无 |
| `evt_s_ch2_zhou` | 拆下的裹脚布 | 故事 | 无 |
| `evt_s_ch2_night_watch` | 碑下的土还在喘气 | 故事、抉择 | 无 |
| `evt_s_ch3_corruption` | 功臣之蠹 | 故事、抉择 | 无 |
| `evt_s_ch3_arrest` | 囚车里的信 | 故事 | 无 |
| `evt_s_ch3_wang` | 不容善意的例外 | 故事 | 无 |
| `evt_s_ch3_last_drink` | 一壶烧刀子 | 故事、抉择 | 无 |
| `evt_s_ch3_mirror` | 以人为镜 | 故事、抉择 | evt_art_story_mirror |
| `evt_s_ch4_patent` | 机巧之利 | 故事、抉择 | evt_art_story_workshop |
| `evt_s_ch4_smith` | 炸了七回的炉 | 故事 | 无 |
| `evt_s_ch4_spy` | 种子与粮仓 | 故事 | 无 |
| `evt_s_ch4_rail` | 会跑的车 | 故事、抉择 | 无 |
| `evt_s_ch4_frontier` | 北境抢矿 | 故事、抉择 | 无 |
| `evt_s_ch5_lighthouse` | 海上之灯 | 故事、抉择 | evt_art_story_coast |
| `evt_s_ch5_gu` | 守塔三日 | 故事 | 无 |
| `evt_s_ch5_ruan` | 异乡的稻穗 | 故事 | 无 |
| `evt_s_ch5_cabinet` | 偏殿一顿饭 | 故事、抉择 | 无 |
| `evt_s_ch5_watcher` | 少一笔的字 | 故事、抉择 | 无 |
| `evt_s_ch6_term_limit` | 惊蛰之议 | 故事、抉择 | evt_art_story_council |
| `evt_s_ch6_shen` | 从我沈逸尘起 | 故事 | 无 |
| `evt_s_ch6_yifa` | 议席把头 | 故事 | 无 |
| `evt_s_ch6_sickbed` | 病中一问 | 故事、抉择 | 无 |
| `evt_s_ch6_title` | 从天子到书记官 | 故事、抉择 | 无 |
| `evt_s_ch7_debate` | 七日七夜 | 故事、抉择 | 无 |
| `evt_s_ch7_charter` | 定稿之册 | 故事、抉择 | evt_art_story_charter |
| `evt_s_ch7_war_vote` | 归根之战 | 故事、抉择 | 无 |
| `evt_s_ch7_stele` | 不立功勋的碑 | 故事 | 无 |
| `evt_s_ch7_throne` | 空椅与一本书 | 故事、抉择 | 无 |

## 通用事件逐条

| ID | 默认标题 | 类型 | 插画键 |
|---|---|---|---|
| `evt_locust` | 飞蝗蔽天 | 负 | 无 |
| `evt_emissary` | 邻邦遣使 | 抉择 | evt_art_diplomacy |
| `evt_drought_grain` | 旱魃肆虐 | 抉择、负 | 无 |
| `evt_river_flood` | 河决泛滥 | 抉择、负 | evt_art_flood |
| `evt_neighbor_starve` | 弱邻告饥 | 抉择 | 无 |
| `evt_old_scholar` | 老儒来献 | 抉择、正 | 无 |
| `evt_bandit_raid` | 盗贼出没 | 抉择、负 | evt_art_battle |
| `evt_artisan_offer` | 工师献艺 | 抉择、正 | 无 |
| `evt_a_flood_relief` | 洪水泛滥 | 抉择、负 | 无 |
| `evt_a_foreign_envoy` | 远邦来使 | 抉择、正 | 无 |
| `evt_a_rebel_leader` | 民变首领 | 抉择、负 | 无 |
| `evt_a_iron_technique` | 铸铁新法 | 抉择、正 | 无 |
| `evt_a_heir_dispute` | 嫡庶之争 | 抉择 | 无 |
| `evt_a_drought_prayer` | 旱灾祈雨 | 抉择、负 | 无 |
| `evt_a_scholar_sect` | 学派论争 | 抉择、正 | 无 |
| `evt_a_general_defect` | 将领叛投 | 抉择、负 | 无 |
| `evt_bronze_vein` | 铜矿新脉 | 抉择 | 无 |
| `evt_plague_cattle` | 牛疫 | 抉择、负 | 无 |
| `evt_b_harvest_bumper` | 丰年 | 正 | 无 |
| `evt_b_merchant_caravan` | 商队过境 | 正 | 无 |
| `evt_b_mine_collapse` | 矿坑塌方 | 负 | 无 |
| `evt_b_silk_demand` | 绢帛热销 | 正 | 无 |
| `evt_b_granary_fire` | 粮仓失火 | 负 | 无 |
| `evt_b_tax_dispute` | 征税争议 | 抉择 | 无 |
| `evt_b_trade_route` | 新商路开通 | 正 | 无 |
| `evt_b_refugee_influx` | 流民涌入 | 抉择 | 无 |
| `evt_b_tribute_demand` | 邻邦索贡 | 负 | 无 |
| `evt_b_border_skirmish` | 边境冲突 | 负 | 无 |
| `evt_b_hostage_exchange` | 质子互换 | 抉择 | 无 |
| `evt_b_spy_caught` | 捉获细作 | 负 | 无 |
| `evt_b_talent_exam` | 野有遗贤 | 正 | 无 |
| `evt_b_festival` | 春祭大典 | 正 | 无 |
| `evt_b_road_repair` | 官道失修 | 抉择 | 无 |
| `evt_b_corruption` | 贪墨案 | 负 | 无 |
| `evt_b_deserters` | 士卒逃亡 | 负 | 无 |
| `evt_b_weapon_cache` | 古兵器出土 | 正 | 无 |
| `evt_b_eclipse` | 日食 | 抉择 | 无 |
| `evt_b_strange_beast` | 异兽出没 | 抉择 | 无 |
| `evt_c_good_weather` | 风调雨顺 | 正 | 无 |
| `evt_c_minor_quake` | 轻微地动 | 负 | 无 |
| `evt_c_auspicious_cloud` | 瑞云呈祥 | 正 | 无 |
| `evt_c_wolf_sighting` | 狼迹 | 负 | 无 |
| `evt_c_folk_song` | 民歌传唱 | 正 | 无 |
| `evt_c_well_dried` | 井涸 | 负 | 无 |
| `evt_c_baby_boom` | 添丁之喜 | 正 | 无 |
| `evt_c_shooting_star` | 流星划夜 | 正 | 无 |
| `evt_c_heavy_snow` | 大雪封路 | 负 | 无 |
| `evt_c_wild_bloom` | 野花遍野 | 正 | 无 |

## 验收

- 4个 public/art/manifest_portraits_*.json 为历史生成清单，不是运行时图片；art-library 为来源/备份，dist 为构建产物。
- 核查 npm run art:exists-check、窄范围 Vitest、npm run type-check、npm run build、构建后本地贴图实际存在与按图层截图，再考虑隔离环境安装验证。未使用真实存档。
- 任何画面不烧录按钮或粒子状态，事件配图勿泄露选择结局。通用通知可合理复用题材，不要求大量无意义近重复图。
