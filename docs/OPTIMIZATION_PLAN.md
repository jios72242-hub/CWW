# 《海上翻身（Sea Comeback）》后续优化方案

> 生成日期：2026-12-06  
> 基线状态：Round 25 已合入（约 46,738 行源码与测试、31 个测试文件 / 213 项单元测试全通过、`dist/assets` JS+CSS 约 1.22MB、`public/art` 约 2.5MB）。  
> 勾选核对：2026-12-15 按 `main @ d3a7a66` 的代码逐项核对，除 #5 的 3D 模型/材质预热外均已落地。下文「现状定位」里的行号是生成方案时的旧行号。

---

## 总览与优先级规划

| 优先级 | 优化模块 | 核心收益 | 改动风险 |
| --- | --- | --- | --- |
| **P0** | 共享几何体误销毁修复、消除 60Hz 回流、动态分辨率、服务端异步落盘与空闲房间回收 | 消除 WebGL 隐藏崩溃/显存泄漏、提升移动端帧率稳定性、避免多人服务端周期性卡顿与内存膨胀 | 低 |
| **P1** | 服务端版本化快照与出海差量同步、WebSocket 健壮性、美术资源 WebP 瘦身 | 出海下行流量再降 50%–70%、服务端 CPU 显著下降、首屏图片体积缩减 ~80% | 低–中 |
| **P2** | 运行时特效池化、建筑模型原型缓存、接触影与昼夜色温、海战打击反馈 | 进基地/暴风雨零卡顿、彩漫立体感与昼夜氛围显著跃升 | 中 |
| **P3** | 出海圆形小雷达、基地一键运维、相邻组合高亮引导、超大核心文件模块化拆分 | 降低中后期与移动端操作负担、解决抽屉刷新跳滚动、长期可维护性提升 | 低–中 |

---

## P0｜高危隐患修复 & 立竿见影的稳定性/帧率优化

### 1. 修复共享几何体误销毁与合批中间体泄漏（WebGL 稳定性）

- **现状定位**：
  - `src/client/render/sceneRenderer.ts`（`disposeObject3D`，L621–L638）判断的是 `mesh.userData?.sharedGeo`，但 `src/client/render/modelLoader.ts`（L97）将标记写在 `obj.geometry.userData.sharedGeo` 上，键位不一致。
  - `src/client/render/buildingModels.ts`（L28–L41）的 `geometryCache` 缓存图元既未标记 `sharedGeo`，又被命名动画子部件（`spinner`、`pulse`、`jaw`、`radar`、`pedalWheel`、`turbine` 等）直接引用；设施升级或拆除触发 `disposeObject3D` 时，会直接销毁全局缓存中的 `BufferGeometry`，导致后续复用同一图元的设施渲染异常。
  - `buildingModels.ts` 中 `finalize()` 合并网格前克隆出的临时非索引 `geos` 数组在 `mergeGeometries()` 后未及时 `dispose()`，反复建/拆/升级会缓慢累积显存。
- **实施方案**：
  - [x] 统一规范为 `geometry.userData.sharedGeo = true`，在 `cachedGeo()` 与 `modelLoader` 中写入；`disposeObject3D` 同时兼容检查 `mesh.geometry.userData?.sharedGeo` 与 `mesh.userData?.sharedGeo`。
  - [x] `buildingModels.ts`、`wallModels.ts` 等合批流程中，在 `mergeGeometries()` 之后逐一 `dispose()` 临时克隆几何体（跳过共享几何体）。
  - [x] 新增回归单元测试，验证建筑反复创建 → 升级 → 拆除后缓存几何体不被销毁。

### 2. 消除 60Hz 强制回流 + 接入动态分辨率自适应（移动端稳帧）

- **现状定位**：
  - `src/client/render/sceneRenderer.ts`（L739–L745、L1280–L1281）每帧渲染读取 `canvas.clientWidth / clientHeight`，与每帧 HUD 的 DOM 写入交替时会触发浏览器同步 Layout Reflow。
  - `sceneRenderer.ts`（L201–L202）已预留 `frameTimeEma` 和 `qualityCooldownSec`，但尚未接入自动降/升画质逻辑；中低端手机开启 HD 档（DPR 上限 `1.95`）遇到重场景掉帧时无法自动退让。
- **实施方案**：
  - [x] 使用 `ResizeObserver` 监听画布尺寸变化并更新 `lastCanvasW / lastCanvasH`，渲染循环中移除同步 DOM 尺寸读取。
  - [x] 实现平滑 EMA 帧时间监控：HD 模式下若连续 2 秒平均帧率低于 42fps，按 `0.25` 步长下调有效 DPR（保底 `1.0`）并进入冷却；若连续 6 秒稳定 58fps+ 则逐步回升。
    - 2026-12-25 改写为 `src/client/render/adaptiveQuality.ts`：HD 上限在手机上为 `2`（大屏按约 400 万像素限制，不低于 `1.5`），保底 `0.85`。换场景后的前 3 秒和单次长帧不计入；连续 2 秒低于 48fps 才试着降，降了帧率不涨就恢复，并把该帧率记为这台设备的正常值（省电锁 30 帧、处理器瓶颈）；升档失败后等待时间逐次翻倍。
  - [x] 在设置面板提供「画质自动调节」开关与当前实际 DPR/FPS 诊断显示（可选开启）。

### 3. 服务端异步持久化 & 离线房间 LRU 卸载（多人服长期运行保障）

- **现状定位**：
  - `src/server/persistence.ts`（L30–L35）使用同步 `fs.writeFileSync` + `fs.renameSync`，由 `src/server/authoritativeCore.ts`（L1733–L1741）每 5 秒在 20Hz `stepTick` 内同步调用；多房间活跃时会直接阻塞 Node.js 事件循环，引发全服瞬时延迟尖峰。
  - `authoritativeCore.ts`（L149–L151）中的 `rooms`、`sessionsByPlayerId`、`tokenToPlayerId` 在玩家全部离线后不会自动清理，Railway 长跑进程存在内存只增不减风险。
- **实施方案**：
  - [x] 将 `FileRoomSaveStore` 改为按房间串行的异步原子落盘队列（`fs.promises.writeFile` + `fs.promises.rename`），并发写入时自动合并覆盖为最新快照，仅保存 `dirty === true` 的房间。
  - [x] 为无在线成员的房间增加空闲 TTL（默认 10 分钟）：超时前确认已落盘，再从内存 `rooms` 与过期离线会话索引中卸载（下次进房时由 `getOrLoadRoom` 自动从磁盘恢复）。
  - [x] 在 `src/server/index.ts` 注册 `SIGTERM` / `SIGINT` 钩子，停服前等待异步落盘队列全部刷完再退出，避免 Railway 滚动部署丢档。

---

## P1｜联机带宽 / CPU 深度优化 & 手机首屏瘦身

### 4. 服务端版本化快照与出海（`SEA_RAID`）差量同步

- **现状定位**：
  - `src/server/wsServer.ts`（L280–L307）在 `SHELTER` 模式下，每 50ms 对每个玩家都要执行一次全量 `JSON.stringify(snap.shelter, shelterStructReplacer)` 来判断结构是否变化，随后再执行一次 `JSON.stringify(msg, roundFloatReplacer)`，CPU 消耗随房间人数线性放大。
  - `SEA_RAID` 快照每 50ms 全量序列化并下发 AOI 内的 `lootNodes`、`pois` 等几乎静止的列表，占用大量下行带宽。
  - `wsServer.ts` 缺少服务端心跳超时踢除僵尸连接与单连接消息速率限制。
- **实施方案**：
  - [x] 在 `RoomRuntime` 维护单调递增的 `shelterVersion`（仅在甲板、建筑、围墙、仓库、俘虏、NPC、电力结构变更时递增），`wsServer` 直接比对整数版本号，免去每 tick 全量序列化比对。
  - [x] 同房间同 tick 的公共 `shelter` JSON 片段做一次序列化复用。
  - [x] 为 `SEA_RAID` 的 `pois`、`lootNodes` 引入差量/版本字段（静态列表仅在首次进海域、生成新节点或节点被采集时下发变更），预计出海下行流量再降 **50%–70%**。（以 `staticsSig` 签名比对实现）
  - [x] 补充 WS 服务端心跳超时（如 30s 无包断开）、异常高频包限流与连接数上限保护。

### 5. 美术资源 WebP 压缩与按需加载（首屏流量 -70%+）

- **现状定位**：
  - `public/art/` 总计约 **2.5MB**，包含 27 张 256×256 图标（50–90KB/张）、11 张 UI 按钮图（64–73KB/张）、3 张立绘（67–79KB/张）及 `hero_scene.png`（172KB），全部为未深度压缩的 PNG。
- **实施方案**：
  - [x] 新增资源压缩脚本，将 `public/art/` 批量转为 WebP（道具图标降至 128×128、按钮 128×128、立绘 256×256、背景图质量 82–86），总图片体积预计压至 **350–450KB**（减少 ~80%）。
  - [x] 同步更新 `src/client/ui/comicIcons.ts`、`src/style.css` 与 `index.html` 的引用路径，为抽屉内非首屏图标添加 `loading="lazy" decoding="async"`。
  - [ ] 结合 Vite 分包，在大厅页面空闲时异步预热 `game-render` 与常用材质，缩短点击「开始游戏」到首帧可玩的等待时间。
    - 部分完成：大厅空闲时已预热美术图片（`src/client/ui/artPreload.ts`）；渲染代码随入口静态加载，无需单独预热。**3D 模型与材质尚未预热。**

---

## P2｜画面质感与客户端渲染性能进阶

### 6. 运行时高频特效池化 & 建筑静态网格原型缓存

- **现状定位**：
  - `src/client/render/sceneRenderer.ts`（L1580–L1627）中甲板碎裂木屑 `updateShatterFx` 每次新建数十个独立 `BoxGeometry` 与 `MeshToonMaterial`；雷击 `updateLightningFx`（L1642–L1650）每次落雷都 `dispose()` 并重新 `new BufferGeometry()`。
  - 同类型同等级的建筑/围墙每次放置或重新加载基地时，都会重新走一遍零件拼装 + `mergeGeometries` + `expandNormals`。
- **实施方案**：
  - [x] 将碎裂木屑改为复用共享单位 `BoxGeometry`；雷击折线改为复用固定 9 顶点 `BufferAttribute`，落雷时原地写入坐标并设 `needsUpdate = true`。
  - [x] 为 `wallModels`（以及 `fishModels`）建立静态合批几何体原型缓存并标记 `sharedGeo = true`，复用只读 `BufferGeometry`（`buildingModels` 原型缓存可作为后续扩展）。

### 7. 彩漫立体感与海洋环境氛围精修

- **实施方案**：
  - [x] **低开销脚底接触影（Contact Shadow）**：为大本营、设施、停泊船、角色与 NPC 增加统一深青色柔边扁平接触影（可合并进 `InstancedMesh`），无需开启昂贵动态 ShadowMap 即可显著增强“踩实甲板”的体积感。
  - [x] **昼夜色温曲线升级**：升级 `src/client/render/oceanShader.ts` 与 `sceneRenderer.ts` 的光照/雾效曲线，从单纯明暗过渡改为「清晨暖金 → 午后亮青 → 黄昏琥珀 → 深夜靛蓝 + 设施暖光反射」。
  - [x] **海战打击反馈增强**：新增池化 3D/投影伤害飘字（区分普通命中、电鳗撞角暴击、围墙尖刺反伤、红螃蟹咬伤配色），并为移动端钩爪命中、开火、撞击、升级完成补充可选 `navigator.vibrate` 短震反馈。

---

## P3｜玩法体验打磨（QoL）& 代码架构治理

### 8. 高频玩法交互与移动端手感优化

- **实施方案**：
  - [x] **出海紧凑型圆形小雷达**：在出海 HUD 角落提供轻量迷你雷达，实时标注归航信标、POI 地标、队友、战术 Ping 标点、附近鲨鱼与锅盖雷达侦测到的海盗方向。
  - [x] **大基地后期一键运维**：
    - 「一键修复」：按当前仓库余量一键修补全部受损甲板与围墙（显示总消耗预估）；
    - 「一键收取」：在基地内一键收纳所有设施已就绪产出；
    - 「一键安抚/投喂」：在俘虏抽屉一键投喂所有低士气/饥饿俘虏。
  - [x] **荒诞相邻组合实时高亮引导**：选位建造或搬迁设施时，在 3D 场景中用连线/脉冲光环预览将触发的相邻组合（如马桶+菜圃、大喇叭+发电机、避雷针+晒盐架）与增益数值。

### 9. 超大单文件模块化拆分（提升迭代效率与稳定性）

- **现状定位**：
  - `src/client/ui/clientHud.ts`：3,852 行（包含大厅、顶栏、全部抽屉、建筑检查面板、移动端摇杆/技能条及 22 处 `innerHTML` 整块重绘）。
  - `src/style.css`：3,673 行。
  - `src/client/render/sceneRenderer.ts`：3,335 行。
- **实施方案**：
  - [x] 拆分 `clientHud.ts` → `lobbyView.ts`、`hudTopBar.ts`、`drawers/`（`bagDrawer.ts` / `buildDrawer.ts` / `workshopDrawer.ts` / `captivesDrawer.ts`）、`buildingInspector.ts`、`mobileControls.ts`，并将抽屉列表由整块 `innerHTML` 替换为局部更新，避免数据刷新时重置列表滚动条或吞掉触控点击。（拆分后 `clientHud.ts` 仍约 2,480 行）
  - [x] 拆分 `sceneRenderer.ts` → `cameraRig.ts`、`shelterRenderer.ts`、`raidRenderer.ts`、`fxManager.ts`、`worldOverlay.ts`。
  - [x] 拆分 `style.css` → `tokens.css`、`lobby.css`、`hud.css`、`drawers.css`、`mobile.css`（由入口 CSS `@import` 统一打包）。

---

## 分批落地与验证清单

### 建议执行节奏

1. **第一批（P0 全量）**：#1 共享几何体修复 + #2 无回流与动态分辨率 + #3 服务端异步落盘与空闲房间回收。
2. **第二批（P1 全量）**：#4 版本化快照与出海差量同步 + #5 美术资产 WebP 压缩与懒加载。
3. **第三批（P2 + P3 玩法 QoL）**：#6 特效池化与模型缓存 + #7 接触影/昼夜/飘字 + #8 小雷达与基地一键运维。
4. **第四批（P3 架构治理）**：#9 核心巨型文件模块化拆分与局部 DOM 更新。

### 每批完成后的必跑验证命令

```bash
# 1. 类型检查与生产构建（核对分包体积）
npm run build

# 2. 全量单元测试与新增回归用例
npm test

# 3. 端到端流程与移动端竖屏回归
npm run test:e2e
```
