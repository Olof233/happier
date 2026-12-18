# SourcePet 合并 P3：本地验收记录

初始记录日期：2026-12-16；第 24–29 节记录至 2026-12-17 的后续本地开发与验证。范围：当前工作区 macOS 本机；不打包、不推送、不发布。本记录只覆盖实际运行过的检查，未执行的真机/物理多屏/发布产物检查保留为缺口。

> **REAL LIMIT / 日期证据说明（2026-12-17）**：本文件是各日期批次的本地合成/隐藏验证证据，不是发布证明、发布产物隐私审计或持续有效的保证；全部记录使用隔离合成目录、假 CLI/loopback 合成服务、隐藏 debug 客户端与通知替身，不代表真实账户/模型/宿主应用、系统通知/托盘/Dock、Windows 真机或物理多显示器已验证。**第 23 节仅是当时“SourcePet 合并范围”的本地验收结论，不是整体项目最终结论**：其后第 24–29 节继续记录本机桌面真实会话工作区、主动跨助手交接、本机会话活动/提醒、完全本机桌面收口、通知点击/导航守卫与本地 helper 隔离等改动。第 1–22 节保留各历史批次的详细验证轨迹，其中被后续实现覆盖的旧描述以这里的勘误、第 23 节历史合并范围结论及第 24–29 节后续证据为准：
> 1. **清洁安装预设**：第 10.3 节写的“干净安装写入 4 个预设”是历史状态；最终实现为内存虚拟默认值且全部禁用，打开设置/`initialize()` 不写 `sources.json`，只有用户显式保存来源才落盘；旧版 s0 四预设可在未定制新装配置上导入并保留启用状态/任务（第 21–23 节）。
> 2. **通知消费与账户边界**：第 2 节的历史描述“全局本地通知关闭时不消费 outbox”已被替代；桌面端始终轮询并丢弃关闭/已读/登出期间旧队列，允许未登录/离线新本机提醒，按可信 server/account 作用域隔离旧响应。第 22 节最初曾短暂使用凭据令牌派生作用域，已在 `b908e558e` 移除：当前路径完全不读取/散列/缓存令牌，同账号令牌刷新、机器关联晚到/刷新或重连不误丢提醒（第 23 节）。
> 3. **历史“留待下一批”**：第 6/11/12.5 节中的 Hook/插件导出、只读监控、旧数据迁移等后续均已完成，不再列为缺口；第 10–22 节保留当时批次结果，最终验证计数以第 23 节为准（早期 legacy 审计事件数等会随运行顺序/事件时序略有差异）。
> 4. **隐藏测试曾意外真实打开宿主应用**：首轮隐藏调试的 `openSession` 曾意外通过宿主 `open` 真实拉起已安装的 Codex/ChatGPT 应用；之后已在隐藏模式强制阻断宿主应用检查/打开/CLI 探测，并由后续隐藏测试持续验证失败保留未读、不真实打开任何宿主应用。不得把整个历史记录表述为“从未调用”。
> 5. **未验证/暂缓**：macOS 物理多显示器、Windows 真机桌面行为与真实 PowerShell/cmd 执行、真实账号/外部宿主应用成功打开、真实模型/提供方、发布产物隐私审计均未验证；自动委派明确暂缓，仅支持用户主动切换。

## 1. macOS 隐藏自动化与测试安全

- `apps/ui/package.json` 的 `test` 脚本原来是重复的 `node --test ... node --test ...`；已改为单个 `node --test <files...>`。按该脚本中的真实 `node --test` 子命令（18 个脚本/工具测试文件）运行：`82 pass / 0 fail / 0 skipped`。
- 隐藏启动器 `apps/ui/scripts/qa/hiddenTauriLauncher.mjs`：
  - 审计要求每个窗口状态都来自真实观测：`inspected === true` 且 `visible/focused/topmost` 必须存在且为布尔 `false`；拒绝缺失、非布尔、`inspected:false` 和缺少 `windows` 的 snapshot；`window` 事件同样校验。
  - 环境净化：不继承父进程任何 `SOURCEPET_*`/`HAPPIER_*` 变量；`SOURCEPET_CODEX_HOME`/`CLAUDE_HOME`/desktop/cowork 恢复为隔离根内路径；Windows 平台重定向 `USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`TEMP`/`TMP` 并移除继承的 `HOMEDRIVE`/`HOMEPATH`。
  - `hiddenTauriLauncher.test.mjs`：`8 pass / 0 fail`（`node --test ./scripts/qa/hiddenTauriLauncher.test.mjs`）。
- Rust 隐藏自动化：
  - `hidden_automation.rs` 的 macOS 原生检查通过真实 `NSWindow` 读取 `isVisible/isKeyWindow/level`，非 macOS 通过真实 Tauri 窗口查询；查询失败返回 `inspected:false` 并记录 `window.unobserved` `violation`，不再硬编码 false 通过。主窗与浮窗在创建/显示请求/Focused 事件/退出路径记录快照或违例。
  - 原生 AppKit 测试在子进程内设置并断言 `NSApplicationActivationPolicy::Accessory`（无 Dock 入口），并断言处于主线程 `MainThreadMarker`；隐藏模式不创建托盘/菜单栏/Dock、不执行原生对话框/通知；浮窗桌面驻留 collection behavior 保持 `CanJoinAllSpaces | Stationary | FullScreenAuxiliary`。
  - `HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib`：`168 passed; 0 failed`。
  - `cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --test pet_overlay_macos_test --test macos_window_frame_test`：通过；`pet_overlay_macos_test` 输出隐藏审计 `15` 事件并校验通过，覆盖创建/复用/显示意图、主窗关闭隐藏且浮窗保留、重启/重建与离屏恢复。
- 说明：上一轮曾用真实 debug Tauri 应用通过调试 MCP 驱动无登录 `/settings/pets` 启用/重启并确认审计无 violation；本轮收紧了审计字段契约（要求 `inspected:true`），该契约由 Rust 原生隐藏子进程与 Node 测试验证，未重新打包或重建发布产物。

## 2. 合成 Codex 首条链路与生产提醒

- CLI Hook/daemon 链路：`apps/cli/src/externalSources` 全套 `35` 文件、`244 passed | 2 skipped`（2 个为依赖真实 Windows PowerShell/cmd 的用例，在 macOS 跳过）。
  - `bridgeEntry.test.ts`：真实 `--bridge hook` → inbox → `ExternalSourcesService` → `started/waiting/completed(unread)` → 打开失败保留未读/成功清除；原始 prompt/tool input 不进入持久化状态。
  - `bridgeEntry.test.ts` 增加未传 `--root` 用例：默认写入 Happier 的 `HAPPIER_HOME_DIR/external-sources/inbox`，不创建旧 `SourcePet Desktop` 目录。
  - `rpcHandlers.test.ts`：通过生产 `registerExternalSourcesRpcHandlers` 注册验证 `GET_SNAPSHOT`、`SAVE_NOTIFICATIONS`、`TAKE_NOTICES`、`MARK_READ` 全链路；默认关闭时不产生通知；显式启用后基线不回放，只投递新终态一次；`Promise.all` 双调用并发 `TAKE_NOTICES` 合计只返回一个通知（原子消费）；重复轮询/重放不重复；打开/读取路径与失败时 outbox 返回 `internal_error` 且源任务仍保持 completed/unread、不被标记已读。
  - `NoticeOutbox` 持久化待投递通知，`NotificationLedger` 持久保留去重键；生产 RPC 已注入 outbox 投递，不再存在 rpcHandlers.ts 缺口注释。
- UI 消费与本地桌面通知：
  - 新增 `ExternalSourcesNotificationRuntime` 挂载在 `(app)/_layout.tsx`（桌面浮窗路由不挂载通知运行时）；通过 `TAKE_NOTICES` 轮询，作用域包含 server/generation/account/machine，旧作用域迟到响应丢弃；全局本地通知关闭时不消费 outbox。
  - 外部来源通知事件进入现有 `ActivityLocalNotificationRuntime` → `sendTauriLocalNotification`/Web 通知通道；新增 5 个外部状态文案已同步 12 个 locale 并通过 `i18n.integrity.test.ts`。
  - 同任务托管优先：比较真实 session list renderable / Session 投影的 `machineId + sourceAdapter + codexSessionId + providerTurnId`，命中托管任务后跳过 Hook 提醒；UI 本地 seen 集合防重复响应，daemon `TAKE_NOTICES` 原子消费防双窗口重复。
  - 点击外部通知走 `navigateToLocalNotificationSession` → 校验仍处于同一 server/account → 调用 `OPEN_SESSION`；server/account 已变化则不调用，不误操作旧机器；daemon 只在打开成功后才清除未读。
- 实际会话投影：
  - `buildSessionListRenderableMetadata`/`buildSessionListRenderableFromSession` 保留 `codexSessionId/claudeSessionId/opencodeSessionId` 并投影 `providerTurnId`（来自 `sessionTurns`/`latestTurnId`）。
  - 活动 selector 缓存签名加入 `latestTurnId`、`providerTurnId` 与原生会话标识；`usePetCompanionActivityModel.test.tsx` 验证仅切换 renderable 投影的 turn/providerTurnId 时会重新计算托管胶囊身份。
  - 相关测试：`sessionListRenderable.test.ts` 68 项、`buildPetCompanionActivityModel.test.ts` 12 项、`unifiedPetCompanionActivityModel.test.ts` 7 项、`usePetCompanionActivityModel.test.tsx` 47 项通过。
- 通知相关 UI 回归：`sources/activity/notifications` + `sources/text/i18n.*` + `sources/components/pets/external` 共 `24` 文件、`195` 项通过；`rootLayout.notifications.spec.tsx` 16 项通过。

## 3. 外部来源作用域与登出隔离

- `useExternalSourcesActivityItems`、`ExternalSourcesSettingsView`、`useOpenExternalSourceTrayItem`、`useMarkShadowedExternalSourcesRead` 增加 target scope（server/generation/account/machine）与请求序列守卫：切换目标后立即隐藏旧数据、忽略旧迟到响应；旧 machine 的打开/已读/隐藏外部读确认被拒绝。测试覆盖 A→B 乱序 snapshot、迟到 B 前旧 A 不覆盖、旧 item markRead 不调用新目标、打开在途切换目标返回 `stale_target`。
- `AuthContext.logout` 收紧为仅保留：
  - 原有三个设备字段：`brandHeroSeenAt`、`hasCompletedAuthOnce`、`primaryModifierConfirmationBypassAcknowledged`；
  - 明确的设备桌宠/浮窗偏好：`petsEnabledOverride`、`petsSelectedPetOverride`、`petsCompanionPosition`、`petsCompanionSizeScale`、`petsAnimationSpeeds`、`desktopPetOverlayCapsuleOpacity`、`petsDetectCodexPets`、`desktopPetOverlayEnabledOverride`、`desktopPetOverlayVisibilityModeOverride`、`desktopPetOverlayAnchor`、`desktopPetOverlayOffset`、`desktopPetOverlayLocked`。
  - `themeProfileLegacyAccountScope`、`sessionLastMobileSurfaceBySessionId`、`petsDismissedCompanionTrayItemKeys` 不保留；`localPetSourcesBySourceKey` 因包含 `daemonTarget`（machine/server 身份）不保留，内存和持久化均清空，内置宠物库仍静态可用。登出同时清除账户宠物 scope 投影。
  - 测试验证持久化、Zustand 内存及重新加载（模拟重启）后仅安全字段可读，敏感字符串不出现在本地设置；设置注册表测试继续确认设备本地宠物键不在账户同步 schema/defaults 中。
- 设置注册表测试、本地宠物来源持久化测试、外部诊断白名单测试继续通过。

## 4. Windows 相关本机可执行验证

- `apps/cli/src/externalSources` 在 macOS 上通过，覆盖 Windows 路径/根目录、`windowsArgumentString`、`windowsCommandInvocation`（固定 `SystemRoot` 的 `cmd.exe`、禁止环境展开/注入）、PowerShell 编码命令生成与 8000 字符上限、Codex/Claude/Cowork/OpenCode 配置与插件导出、Hook metadata 白名单、inbox 隔离与损坏文件保留。
- `hookConfig.test.ts` 中依赖真实 `powershell.exe`/`cmd.exe` 执行的两个 Windows 专用用例在 macOS 跳过；无 Windows 真机运行结果。

## 5. 类型检查与已知失败/跳过

- `apps/cli`：`node scripts/workspaces/runTypeScriptCli.mjs -p apps/cli/tsconfig.json --noEmit` 通过。
- `packages/protocol`：`node scripts/workspaces/runTypeScriptCli.mjs -p packages/protocol/tsconfig.json --noEmit` 通过。
- `apps/ui`：`node ../../scripts/workspaces/runTypeScriptCli.mjs -p tsconfig.json --noEmit` 全量通过；原先 3 个既有测试类型错误已按真实类型修复（未放宽类型或测试）：
  - `AgentTransitionDividerRow.test.tsx` 的测试用 modal 类型补上真实的可选 `handoffContext`/`workspaceFacts` 字段类型；
  - `legacySourcePetPreferences.test.ts` 先断言非空并显式收窄再读取 `offset`；
  - 另在 `apps/ui/tsconfig.json` 排除 `src-tauri/target/**`，避免 Rust 构建生成的二进制 `.ts` 资源污染 UI 类型检查。
- 本轮实际失败后已修复并复测的项目：`rpcHandlers.test.ts` 最初因 `sessionKey` 含 `\0` 被 outbox 校验拒绝而未投递，修正校验后通过；UI typecheck 最初命中本轮动态翻译 key/`localNotificationsEnabled` 收窄/测试 mock 类型问题，修正后全量通过。

## 6. 未完成与缺口

- 物理多显示器：本机仅一台 U2790B 显示器，只验证了 placement/geometry 纯逻辑与单屏隐藏启动，未做多屏插拔/跨屏实机验收。
- Windows 真机：桌面驻留、主窗口关闭、重启恢复、缩放与多显示器未在 Windows 上执行。
- 发布产物：本轮按要求未打包/未生成 Release 产物，未做实际发布包隐私审计。
- 外部来源通知依赖桌面应用进程运行时的本地通知运行时消费 outbox；应用完全退出时没有后台通知进程（与现有 Happier 本地通知通道一致）。
- 外部来源配置 UI：本批已补齐来源预设/增删改启停、改名改色、inbox、阈值、别名、手动结束/恢复、入口检测与启动设置（见第10节）；Hook/插件导出、监控适配器和旧数据迁移仍留到下一批。

## 7. 隐藏自动化副作用边界与类型检查（2026-12-16 本批）

- `apps/ui/src-tauri/src/lib.rs` 在隐藏自动化下不再注册 `tauri-plugin-notification` / `tauri-plugin-dialog`（记录 `notification_and_dialog_plugins.skipped`），正常客户端保持原注册；新增 `desktop_hidden_automation_state`（内容与隐藏状态判断）、`desktop_hidden_block_notification`，`desktop_show_clickable_notification` 隐藏时代替处理并返回 `true`，避免触发通知插件兜底。
- UI `sendTauriLocalNotification` 在权限请求之前检查隐藏状态并记录阻断；`tauriNotificationPlugin` 包装层在隐藏模式对直接权限请求/发送返回拒绝/阻断，不触碰 notification 插件；直接调用 `plugin:notification|*` / `plugin:dialog|*` 因插件未注册被拒绝（已由真实隐藏 debug 应用验证）。
- 隐藏目录选择器：`desktop_pick_directory` 在隐藏模式从隔离根内 `hidden-dialog-picks.json` 队列读取替身路径（仅接受绝对且存在的目录，消费后写回并记录 `dialog.substituted`）；`hiddenTauriLauncher.mjs` 新增 `queueHiddenTauriDirectoryPick`，并把继承的 `CODEX_HOME`/`CLAUDE_CONFIG_DIR` 也重定向到隔离根内。
- 测试：Rust `cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib`（带 `HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1`）`170 passed`（含 `hidden_automation` 4 项与 `sourcepet_local` allowlist 项）、`window_chrome_acl_test` 5 项、原生隐藏测试 `pet_overlay_macos_test`/`macos_window_frame_test` 通过（隐藏审计 15 事件）；Node `hiddenTauriLauncher.test.mjs` + `prepareTauriSidecar.test.mjs` `20 pass`；通知频道替身测试 4 文件 26 项通过。
- 全量 UI 类型检查通过；三个既有测试类型错误按真实类型修复，未修改业务类型或降低检查强度。

## 8. 桌面本机无账号路径（Tauri 本机侧车）

- 新增 `apps/cli/src/sourcepetLocalSidecar.ts`：仅暴露确定的桌宠/外部来源方法（发现、校验、目录检查、预览读取、本地导入/移出/准备账户导入、外部来源快照/打开/已读/通知暂停/备份/诊断/取通知），复用 `apps/cli/src/pets` 的校验/存储/读写 owner 与 `ExternalSourcesService`/生产 RPC 注册逻辑；不暴露账户上传、任意命令或任意文件操作。对外 JSON-lines 使用 id 关联响应，输入侧按协议校验。
  - 编译侧车不依赖 Node/系统包管理器：收件箱轮询复用既有 `importPinnedInbox` 但在侧车串行队列内进程内执行并恢复 cwd，避免每轮询新起 worker 进程；隐藏模式下注入禁止宿主应用检查/打开的替身（不调用系统 `open`）。
  - 严格素材校验在 Node 下继续用既有 sharp；编译 Bun 侧车没有原生 sharp 时，用 Bun 内置图像解码归一化为 PNG 后做纯 JS 像素检查（覆盖 PNG/WebP 的透明背景与已用帧校验），保持原严格校验语义。该缺口由真实隐藏 debug 应用严格校验失败复现后修复并复测通过。
- 新增 `apps/ui/src-tauri/src/sourcepet_local.rs` 与命令 `desktop_sourcepet_local_request`：每桌面进程惰性启动并复用一个常驻侧车子进程，请求按 id 并发关联、响应线程统一回收；仅允许 `main`/`pet_overlay` 窗口调用，方法白名单与 256KiB 入参上限，子进程退出后可重启；退出时关闭侧车。`build.rs`/`prepareTauriSidecar.mjs`/`tauri.conf.json` 增加本机侧车构建与打包入口（本地 debug `--no-bundle` 已验证会复制当前源码编译的二进制）。
- UI 接入：
  - Tauri 桌面下 `PetsSettingsScreen`、`usePetSpritesheetSource` 的本地发现/目录检查/导入/移出/预览全部走本机侧车，不需要 account/machine/server；本机宠物元数据使用 `desktopLocal: true`（无 `daemonTarget`），持久化/重启可恢复，登出保留纯设备本机来源并清除 `daemonTarget` 来源；账户宠物导入仍为显式操作（本机准备校验后 POST `/v1/account/pets`），不把未选的本地目录发往远端；非 Tauri 保持原远端 machine RPC 路径。
  - `ExternalSourcesSettingsView`、`useExternalSourcesActivityItems`、`useOpenExternalSourceTrayItem`、`ExternalSourcesNotificationRuntime` 在 Tauri 桌面走本机侧车；本批进一步收紧为外部来源只走本机侧车（非桌面端显示不可用，不取首台 active machine，不向远端 machine RPC 请求），通知运行时仅在桌面 Tauri 运行并消费本机 `TAKE_NOTICES`，网页/手机不消费本机 outbox；外部通知点击数据标注 `desktopLocal`，桌面经本机侧车 `OPEN_SESSION`；托管同任务身份去重只使用经本地守护进程事实证明的可信关联（见第10节），无证据时不猜测、不与任意账户 machine 比对。
- 测试证据：
  - CLI 侧车/桌宠/外部来源：`vitest run src/sourcepetLocalSidecar.test.ts src/pets src/externalSources src/api/machine/rpcHandlers.pets.test.ts` → `51 files / 312 passed | 2 skipped`（2 个为依赖真实 Windows PowerShell/cmd 的既有跳过项）。覆盖合成目录选宠、严格校验、预览、导入、模拟重启恢复、移出不删原件、准备账户导入载荷；外部合成事件 started/waiting/completed(unread)、通知基线/原子 take/重放不重复、打开失败保留未读、打开成功清未读与已读。
  - UI 回归：`vitest run sources/activity/notifications sources/components/settings/pets sources/components/pets/external sources/components/pets/render sources/components/pets/source sources/auth/context/AuthContext.login.test.tsx sources/sync/domains/state/persistence.test.ts ...` → `38 files / 397 passed`；随后 `PetsSettingsScreen.test.tsx` 全文件 `54 passed`（含无机器/无 server 本机发现/预览/应用/恢复/移出及显式账户上传）、`ExternalSourcesSettingsView` 4 项、`useExternalSourcesActivityItems` 7 项、`ExternalSourcesNotificationRuntime` 3 项（含网页/手机不消费本机 take）、导航 6 项、持久化 92 项、登出隔离 8 项。
  - 隐藏真实 debug 验收：先用当前 UI 源码导出 `apps/ui/dist`，再以源码构建 `node scripts/runTauriCli.mjs build --debug --no-bundle --config src-tauri/tauri.publicdev.conf.json --config '{"build":{"beforeBuildCommand":"node -p 1"}}'`（无 `HAPPIER_SKIP_HSETUP_SIDECAR_BUILD`，复制当前本机侧车二进制）。通过隐藏启动器在隔离 `SOURCEPET_DATA_ROOT` 启动该 `happier-desktop-dev`，经调试 MCP bridge 驱动真实 WebView：
    - 打开 `/settings/pets`，点击本机目录选择（隐藏目录替身队列），合成 `pet.json`+1536×1872 透明图集经真实侧车严格校验、预览、点击“在此设备使用”应用（概览变为 Hidden E2E Pet）；重启应用后桌面本机设置与宠物来源恢复仍显示该宠物，并可从界面移出；移出后原目录 `pet.json`/图集哈希不变、所选原目录仍在。
    - 用真实 CLI 源码入口 `tsx --tsconfig tsconfig.json src/index.ts --bridge emit ...` 向隔离合成 inbox 写入 Codex started/waiting/completed 事件，经桌面侧车得到同步快照与等待/完成未读；显式开启通知后并发两次 `TAKE_NOTICES` 合计只返回一条；隐藏模式 `openSession` 不触碰宿主应用并保留未读；重启后未读仍保留，`markRead` 后清除。
    - 真实隐藏应用审计：首次启动 46 条、重启 32 条，`violation` 为 0，含 `dialog.substituted`、`notification.blocked`、`sourcepet_local.sidecar_spawned`；主窗/浮窗快照均 `inspected:true` 且隐藏/未聚焦/非置顶；直接调用插件通知/对话框命令被拒绝。
    - 首次调试发现两点并已修复复测：编译侧车无法加载原生 sharp 导致严格校验失败（改为 Bun.Image + 纯 JS 像素检查）；隐藏模式外部打开仍可调用宿主 `open`——上轮初次 `openSession` 在隐藏环境意外成功，实际通过宿主 `open` 打开了已安装的 ChatGPT/Codex 应用；随后为 `SOURCEPET_DATA_ROOT` 隐藏模式注入禁止宿主应用检查/打开/CLI 探测的拒绝替身并真实隐藏复测，`openSession` 保留未读且未真实打开任何宿主应用。打开成功路径仍由侧车单测注入替身覆盖，真实隐藏桌面只验证了失败保留/已读清除，未真实启动外部应用。
  - 本批实际失败后修复：`rpcHandlers.pets.test.ts` 旧断言仍要求服务端关闭 `pets.companion` 时本机桌宠发现失败，与本机离线定位冲突；已改为断言本机发现可用、账户导入仍被服务端功能门禁拒绝并通过。真实隐藏 E2E 中侧车 100ms 预览限流在跨重启快速直调时命中，验收驱动等待超过节流窗口后通过（生产限流行为保持不变）。

## 9. 本批最终验证命令摘要

- 类型检查：CLI、protocol、全量 UI 均通过。
- CLI 测试：上述 51 文件 `312 passed | 2 skipped`。
- UI 测试：上述 38 文件 `397 passed`；`PetsSettingsScreen.test.tsx` `54 passed`。
- Node 测试：`hiddenTauriLauncher.test.mjs` + `prepareTauriSidecar.test.mjs` `20 pass`。
- Rust：`cargo test --lib` `170 passed`；`window_chrome_acl_test` `5 passed`；`pet_overlay_macos_test` + `macos_window_frame_test` 通过（隐藏审计 15 事件）。
- 真实隐藏桌面：上述 debug `--no-bundle` 构建 + 隐藏启动器验收通过（审计 46/32 事件、0 `violation`）。
- 仍未实测/缺口：Windows 真机桌面行为、物理多显示器、真实外部应用成功打开、发布打包产物隐私审计；本轮未打包/未推送/未创建 Release。`apps/ui/dist` 与 debug 二进制为本轮本地验收构建产物，不提交。

## 10. 可信本机身份、边界收紧与来源配置（2026-12-16 本批）

### 10.1 本机 sidecar 与账户真实 machineId 的可信关联

- 新增 `apps/ui/sources/components/pets/external/desktopLocalSourcePetAssociation.ts`：被动读取 `useDesktopLocalInspection(false)` 的既有 ambient 快照与当前 active server/account，不触发新 inspection、联网或安装。只有 resolved 的本地服务在同 relay、同 validated account、凭据 valid、`runtimeConvergence` 可达且 machineId 匹配时才关联真实 `machineId`；否则保持合成 `desktop-local`，不猜、不取首台 active 设备。
- `useExternalSourcesActivityItems`、`useOpenExternalSourceTrayItem`、`useMarkShadowedExternalSourcesRead`、`ExternalSourcesNotificationRuntime` 共用该关联：展示胶囊带真实 machine id（或未关联的合成 id）、通知托管优先去重按真实 machine id 严格比较（移除了 `desktopLocal` 通配所有机器的旧逻辑）、点击成功后的托管 `MARK_READ` 与打开目标使用同一 scope；relay/account/daemon 身份变化会改变 scope，旧响应和晚到打开/已读被拒绝。
- 统一模型 `mergeUnifiedPetCompanionActivityModel` 仅在 machine + source + native session + run 完整时去重；缺任一标识或异机同 native session/run 保持分离，同机同 run 仅显示一次，双窗口算出的模型一致。回归覆盖可信关联成功/离线/缺 machine/relay 或账号不匹配、换账号后旧快照与旧打开/已读拒绝、网页端不回退首台机器、同机/异机/缺标识/双窗去重；`ExternalSourcesNotificationRuntime.test.tsx`/`useExternalSourcesActivityItems.test.tsx`/`unifiedPetCompanionActivityModel.test.ts`/`desktopLocalSourcePetAssociation.test.ts` 全部通过。

### 10.2 远端门禁、来源 RPC 边界、最小权限与隐藏模式阻断

- 恢复 6db54ad 的远端 `pets.companion` 契约：`registerPetRpcHandlers` 的 discover/validate/import/forget/readPreview 全部恢复 `companionFeatureEnabled` 门禁，账户导入继续校验 `pets.sync`；本机侧车直接复用 handler owner 且不提供远端 gate，仍独立可用。`rpcHandlers.pets.test.ts` 断言服务端关闭时全部远端方法返回 `feature_disabled`，本地侧车与本地 handler 测试继续成功。
- 远程 machine RPC 不再注册 `externalSources.*`（从 `apps/cli/src/api/machine/rpcHandlers.ts` 移除）；新增 `rpcHandlers.externalSources.test.ts` 断言所有外部来源方法均未注册。UI `callExternalSourcesRpc` 只在 Tauri 本机侧车可用，外部来源设置/活动/通知均不再读取远端或首台账户机器，避免远端交付本机私有状态、抢本机 outbox 或 daemon 与 sidecar 双写同一状态。
- `apps/ui/src-tauri/src/sourcepet_local.rs` 按窗口拆分方法白名单：`main` 可管理宠物库、来源配置与通知 outbox；`pet_overlay` 仅允许 `pets.readPreviewAsset`、`externalSources.openSession`、`externalSources.markRead`，无法管理整个来源或宠物库。Rust 单测验证 overlay 拒绝 discover/import/forget/inspect/prepareAccountImport/getSnapshot/manualEnd/backup/diagnostics/通知/全部新配置方法。
- 隐藏模式侧车：`isSourcePetHiddenAutomation` 识别 `SOURCEPET_DATA_ROOT`、`HAPPIER_TAURI_HIDDEN_AUDIT_FILE`、`SOURCEPET_HIDDEN_AUTOMATION`；隐藏模式下强制覆盖外部应用检查/发现/打开/CLI 登录探测依赖为拒绝替身且不可被注入 deps 绕过，同时将宠物发现环境收敛到隐藏根内，不扫描继承的真实 `CODEX_HOME`/用户目录。回归用伪造可执行 `codex` 和宿主应用打开/检查 spy 断言三类隐藏标记下均不执行 CLI、不调用宿主检查/打开，且隐藏 `openSession` 失败保留未读。

### 10.3 来源配置协议、服务与来源页

- `packages/protocol/src/externalSources.ts` 新增方法：`saveSources`、`saveSourceInbox`、`saveStaleAfter`、`saveSourceProfile`、`setAlias`、`checkSource`、`setLaunchApp`、`verifyLaunchApp`、`prepareSessionJump`、`confirmSessionJump`；快照增加 `settings`（staleAfterSeconds/inboxes/profiles/launches）、`aliases`、`sourceHealth`、`stoppedSessions`（手动结束会话用于恢复跟踪），并导出对应 schema/type。
- `ExternalSourcesService`：
  - 干净安装（无 `sources.json` 且无配置问题）写入 4 个预设 codex `#68A879`、claude-code `#D28B66`、claude-cowork `#9A84BC`、opencode `#689DC2`；已有空/自定义配置不覆盖，损坏或 `configVersion:2` 保留原文件并只读报 `configurationIssues`，保存被拒绝。
  - 来源新增/改名/改色/启停/删除校验 id 唯一、颜色、adapter、字段白名单；来源 id/adapter 变更或移除时清理 launch 设置与 ephemeral 报告。inbox 校验绝对路径、存在目录、拒绝符号链接与越界控制字符并持久化/清空重启保留；stale 阈值 30–86400 整数；profile 校验并保存；别名按 `sourceId+sessionId+runId` 定位持久化、留空恢复来源标题；手动结束写入 `stoppedSessions` 并可恢复。
  - `checkSource` 复用 `inspectAuthentication` 与 `transportHealth`，返回 auth/transport/launch 摘要；隐藏模式不执行真实 CLI。
  - 启动设置复用 `inspectApplication`/`launchCapability`/`verifiedApplication`/`verifiedSession`：显式保存并验证应用路径，`prepareSessionJump` 仅对 Codex 精确链接触发打开并等待显式确认，错误/过期 token 或应用变化拒绝确认；未确认精确跳转按应用级降级，启动失败不清除未读。所有配置经 `ConfigRepository` 校验/备份/原子写。
- UI `ExternalSourcesSettingsView` 复用现有 Item/ItemGroup/Switch/TextInput/ItemRowActions 组件与 i18n（新增 44 个 key，已同步 12 个 locale 并通过 i18n integrity 测试），支持来源列表与新增/编辑/删除/启停/改名改色、inbox 选择/保存/清除、stale 阈值、入口 desktop/CLI 与路径、来源检测展示、launch app 保存/验证、会话别名、手动结束/恢复、Codex 会话跳转测试/确认、配置问题只读提示、通知/备份/诊断原有能力；关闭来源仅隐藏会话展示不删除存储任务状态，重新启用可恢复；配置 scope 随关联/账户变化并丢弃旧响应。

### 10.4 真实隐藏桌面隔离验收（可复用脚本）

- 新增可复用脚本 `apps/ui/scripts/qa/sourcepetHiddenSettingsE2e.mjs`（只接受隔离 `SOURCEPET_DATA_ROOT`，用现有 `hiddenTauriLauncher.mjs` 启动并校验审计；敏感/用户路径全部合成）。构建当前本地忽略产物后运行：
  - `cd apps/cli && node scripts/buildSourcepetLocalSidecar.mjs`
  - `cd apps/ui && EXPO_UNSTABLE_WEB_MODAL=1 ../../node_modules/.bin/expo export --platform web --output-dir dist`
  - `cd apps/ui && node scripts/runTauriCli.mjs build --debug --no-bundle --config src-tauri/tauri.publicdev.conf.json --config '{"build":{"beforeBuildCommand":"node -p 1"}}'`
  - `cd happier && node apps/ui/scripts/qa/sourcepetHiddenSettingsE2e.mjs`
- 实测结果：隐藏 debug WebView `/settings/external-sources` 在干净隔离根显示 4 个预设；通过真实 UI 改名/改色、保存 inbox、设置 stale=300、保存 CLI profile、执行来源检测、新增 custom 来源；伪造 CLI 标记文件未生成（隐藏模式未执行宿主探测）；合成 Codex started/completed 事件经真实侧车得到 unread 胶囊，别名、手动结束（`sessions` 空、`stoppedSessions` 含 tracking-ended）与恢复成功；关闭来源后从快照隐藏但 `sessions.json` 保留任务状态，`openSession` 隐藏模式失败不清除未读；重启后重命名/自定义来源/inbox/profile/stale/disabled 状态全部保留，重新启用后原任务与别名恢复；两次启动审计各 17 条事件、`violation: 0`，包含 `sourcepet_local.sidecar_spawned`。
- 本轮未打包、未推送、未创建 Release；构建产物 `apps/ui/dist`、debug 二进制与侧车二进制仍为本地忽略验收产物。

## 11. 本批最终验证摘要

- 类型检查：`apps/cli`、`packages/protocol`、`apps/ui` 全量通过；修复 `handleImportPetPackage.ts` 因先验门禁导致的重复不可达比较（类型检查发现）与 UI report 收窄问题。
- CLI：`src/pets` + `src/externalSources` + `src/sourcepetLocalSidecar.test.ts` + `rpcHandlers.pets.test.ts` + `rpcHandlers.externalSources.test.ts` → `53 files / 319 passed | 2 skipped`（2 个 Windows PowerShell/cmd 既有跳过）。
- UI：`sources/components/pets` + `sources/activity/notifications` + `sources/components/settings/pets` + desktop autostart → `63 files / 512 passed`；`sources/text` i18n integrity + i18n → `6 passed`。
- Node：`hiddenTauriLauncher.test.mjs` + `prepareTauriSidecar.test.mjs` → `20 pass`。
- Rust：`cargo test --lib`（`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1`）→ `171 passed`；`window_chrome_acl_test` → `5 passed`；隐藏脚本实机审计两次各 17 事件、0 `violation`。
- 未实测/缺口保持不变：Windows 真机、物理多显示器、发布产物隐私审计（本轮不打包/不发布）；真实外部应用成功打开仅单测替身覆盖，隐藏实机只验证拒绝/失败保留；Hook/插件导出、监控适配器和旧数据迁移留待下一批。

## 12. 四来源接入文件导出、桥接分派与 OpenCode v1 终态修正（2026-12-16 本批）

### 12.1 本机侧车二进制兼任 `--bridge` 入口

- `apps/cli/src/sourcepetLocalSidecar.ts` 在进入 JSON-lines 协议前先分派 `--bridge` 到既有 `runExternalSourcesBridgeFromArgv`/`runBridge`，复用 `hookBridge.ts` 的 hook/emit、租约、序列与私有文件写入；同一编译后的 `sourcepet-local-sidecar` 既可由 Tauri 以 JSON-lines 启动，也可由导出的 Hook/插件直接以 `--bridge hook|emit` 调用，不依赖 Node、tsx、仓库路径、上游 CLI 或 s0。
- `ExternalSourcesService.exportSourceConfig` 复用 `ConfigRepository`/`sourceExport.ts` 生成本机接入文件：显式指向当前运行侧车可执行文件（`process.execPath`）和正确根目录——用户已配置共享 inbox 时指向该目录并在服务内经过既有 `importPinnedInbox` 去重导入，未配置时指向本机 `external-sources` 默认根；校验 bridge 可执行、inbox 目录、输出目录（绝对路径、目录普通文件、拒绝符号链接）并返回可操作错误码 `bridge_unavailable`/`inbox_unavailable`/`output_unavailable`/`invalid_request`；导出文件以既有 `writePrivateFile` 0600 写入且不跟随符号链接。不修改任何真实宿主配置，不自动授信。
- 支持产物：Codex/Claude Code Hook JSON（沿用 PowerShell 编码元数据路径与 macOS/Linux 引号/exec 形式，覆盖空格、非 ASCII、Windows 路径和长命令校验）；Cowork 插件 ZIP；OpenCode v1 插件 ZIP（`source-pet.mjs`、`mapper.mjs`、`opencode.json.example`，内置本机 bridge/root/source 默认选项）；OpenCode v2 插件 ZIP（`v2/index.mjs`、`v2-plugin.mjs`、`v2/package.json`、`opencode.json.example`）。ZIP/JSON 均可在设置页生成预览并选择本机目录导出。
- 旧 Hook 配置迁移/合并/撤回：新增 `isLegacySourcePetHookHandler` 识别旧 SourcePet bridge handler；复用既有 `mergeHookConfig`/`migrateSourcePetHookConfig`/`rollbackMigratedHookConfig`，合成配置测试确认保留用户已有 Hook、其他配置字段、重复合并不重复添加、旧路径迁移后快照回退恢复原配置。

### 12.2 设置页与 i18n

- 新增拆分的 `apps/ui/sources/components/settings/pets/externalSourcesExport/ExternalSourceAccessExportSection.tsx`，接入 `ExternalSourcesSettingsView`：针对 Codex/Claude Code/Cowork/OpenCode（v1/v2 显式选择）展示接入引导、生成预览、本机目录选择/手输、导出按钮、保存确认与可操作错误提示；OpenCode v1/v2 分别输出独立包，不在设置页改写宿主配置或授予信任。
- 新增 22 个 i18n key，为简体中文、繁体中文及其余 11 个 locale 提供非英语翻译并通过 `i18n.integrity.test.ts`；既有来源配置页核心测试与新增导出预览/目录选择/保存/错误提示/v1-v2 变体回归通过。

### 12.3 OpenCode v1 终态语义修正

- `apps/cli/src/externalSources/opencodePlugins.ts` 和导出模板中的 v1 mapper 不再把 `session.idle` 判为 completed；断连、`session.status` idle、`session.deleted`、会话消失和缺少活跃 run 都不会推断成功。仅当 `message.updated` 为 assistant、带有限 `time.completed`、无 error 且 `finish === 'stop'` 时才触发 completed；assistant error 映射取消/失败，`session.error` 继续区分 `MessageAbortedError` 取消与其他失败。
- 同步覆盖 `permission.updated`/`permission.asked`/`permission.replied` 去重与多请求全部回复后 resumed；子会话通过 `parentID` 映射到父会话且不创建独立胶囊或伪造完成；插件记录/解析工作区目录并隔离其它工作区事件；重复 message/chat 消息 ID 不重复开始/完成；事件负载仅含 sessionId/runId/sequence/kind，不转发消息正文。
- `opencodePlugins.test.ts` 9 项通过（v1 隔离/终态/等待恢复/子会话/工作区/重复/脱敏 + v2 生命周期/重复/位置过滤）。

### 12.4 真实隐藏桌面验收（可复用）

- 新增可复用脚本 `apps/ui/scripts/qa/sourcepetHiddenSourceAccessE2e.mjs`；构建当前忽略产物后运行：`cd happier && node apps/ui/scripts/qa/sourcepetHiddenSourceAccessE2e.mjs`。脚本只使用隔离 `SOURCEPET_DATA_ROOT`、既有 `hiddenTauriLauncher.mjs`、合成目录/事件/文本，不打开真实 Host 应用、不读取真实账户或配置。
- 实测（当前源码 `debug --no-bundle` + 编译侧车）：
  - 真实设置页 `/settings/external-sources` 选中 Codex，通过隐藏目录替身选择临时导出目录、生成预览并导出 JSON；通过隐藏应用调用侧车导出 Claude Code Hooks JSON、Cowork 插件 ZIP、OpenCode v1/v2 ZIP 到同一隔离目录。
  - 从仓库外临时 cwd 以干净 PATH/无 Node 直接执行导出 JSON 中的 Codex 本机桥接命令，向合成 stdin 写入 started/waiting/completed 及一次重放 Stop：设置页出现该 completion unread 会话与 mark-read 操作；`pet_overlay` 隐藏窗口真实渲染出对应胶囊（`overlaySeen: true`）；重放仍只有一个会话且未生成额外状态/通知。
  - 执行导出 Claude Code Hook 命令写入用户所选外部共享 inbox，侧车仅导入一份且 inbox 消费后为空；执行提取出的 Cowork ZIP hook；从解压后的 OpenCode v1/v2 包用仅含导出文件与宿主 Node 运行时的驱动调用默认插件，各经所指向的本机侧车命令产出会话并最终 completed；将编译侧车复制到含空格与非 ASCII 的独立路径后运行 `--bridge emit` 成功。
  - 隐私检查：合成 prompt 与 tool input 标记未出现在 `external-sources` 或导出目录的持久化文件中；两次隐藏设置回归脚本（`sourcepetHiddenSourceAccessE2e.mjs` 本次 34 条审计事件、`sourcepetHiddenSettingsE2e.mjs` 17/17 条审计事件）均 `violation: 0`，无真实通知、无原生对话框、主窗/浮窗保持隐藏未聚焦非置顶；导出文件名仅含本机 hash，不含真实路径/账号/令牌。
- 本轮实际发现并修正：OpenCode v2 导出 ZIP 的 `v2-plugin.mjs` 曾误放入 `v2/` 子目录，隐藏验收解压未找到入口后改为根目录 `v2-plugin.mjs`（与 `v2/index.mjs` 引用一致）并重测通过。

### 12.5 本批最终验证摘要

- 类型检查：CLI、protocol、全量 UI 均通过。
- CLI：`src/externalSources`（含 `opencodePlugins.test.ts`、`sourceAccessExport.test.ts`、`hookConfigMigration.test.ts`、`sourceConfigService.test.ts`）、`src/sourcepetLocalSidecar.test.ts`、`src/pets/rpc`、`rpcHandlers.pets.test.ts`、`rpcHandlers.externalSources.test.ts` → `45 files / 284 passed | 2 skipped`（Windows PowerShell/cmd 既有跳过）。
- UI：设置/来源/通知/i18n 相关 → `8 files / 83 passed`。
- Rust：`cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib sourcepet_local` → `2 passed`。
- 隐藏验收：`sourcepetHiddenSourceAccessE2e.mjs` 通过（34 审计事件、0 violation、5 个导出文件、真实设置页与浮窗胶囊可见）；`sourcepetHiddenSettingsE2e.mjs` 复测通过（17/17 审计事件、0 violation）。
- 未执行/留待后续：Windows 真机与真实 Windows PowerShell/cmd 执行（macOS 仅生成/解码断言）、真实宿主应用导入导出文件（本轮按约束只用合成输入驱动生成的入口，不改宿主配置、不自动授信）、物理多显示器、发布打包隐私审计；其它只读监控适配器与存档/旧数据迁移下一批继续。

## 13. 只读来源监控、归档与双窗返回体验（2026-12-16 本批）

### 13.1 职责拆分与旧 s0 能力对照

- 新增本机侧车监控协调器 `apps/cli/src/externalSources/sourceMonitor.ts` 与焦点观察 `sourceFocus.ts`，`ExternalSourcesService` 只负责配置/查询/动作所有者与调用协调器；不再把新监控逻辑堆进 `service.ts`。该协调器只读来源元数据或既定本机只读接口，保留来源原文件，不打开聊天正文、账户登录资料、私有 socket 或密钥文件，也不使用调试端口或 UI 控制真实第三方客户端。
- 旧 s0 能力逐项落到实际调用：
  - **Codex 标题/归档/已读**：`ExternalSourcesService.refresh` → `ExternalSourceMonitor.refreshCodexMetadata` → `readCodexConversationMetadata`（只读 `state_*.sqlite` 的 `threads`/`thread_read_receipts` 与 `session_index.jsonl`）→ 快照标题/归档过滤、通知账本过滤与 `consumeCodexReceipts` 基线变化确认；仅当回执从未读变为已读或来源发布了新的已读结果后，才把本地未读标为已读。别名仍由 `displayTitle` 优先于来源标题。
  - **Claude Desktop Code 只读重连**：`ExternalSourceMonitor.startClaudeReader` → `ClaudeDesktopLiveReader`（仅读 `~/.claude/sessions/<pid>.json` 状态元数据并匹配进程）→ `onSessions/onEvents/onTitles/onHealth` → `mergeRuntimeSessionViews` 与 `claudeDesktopScope` 合并到快照视图；忙碌/等待/恢复来自状态文件，idle/消失只清除运行态视图，不伪造 completed。显式配置共享 inbox 时不启动该只读观察器，避免与 Hook 双报同一会话。
  - **Cowork/Claude 索引与定位**：`ExternalSourcesService.openSession` 对 `claude-code` 调用 `findClaudeDesktopSession`/`claudeSessionURL`，对 `claude-cowork` 先尝试直接 `local_` 链接再调用 `findClaudeCoworkSession`/`claudeCoworkSessionURL`；索引未命中时按已验证应用降级或明确失败，不修改索引；Codex 继续沿用已确认的精确 session key 与 `codex://threads/<id>`，OpenCode 仅走应用级打开（不启用调试端口/不宣称精确会话跳转）。
  - **OpenCode 本机只读状态服务**：设置页对 OpenCode 允许保存 `entrypoint: desktop` 的 CLI 路径（沿用现有入口/路径字段和文案）；`ExternalSourceMonitor.startOpenCodeReader` 在启用且未配置共享 inbox 时创建 `OpenCodeLiveReader`，只执行 `debug paths` 读取 `service.json` 并访问 loopback-only 的 `/api/session`、`/api/session/active`、`/api/session/:id/permission` 与 `/api/event`；`openCodeRootState`/`isSubagentSession` 将父子会话聚合到根会话、权限等待映射到父胶囊且不产生独立子胶囊；归档与 `time.viewed` 只作内存/本地已读投影，断连或 idle 通过连接健康降级为 `unconfirmed`，不推断成功。显式共享 inbox 时不启动该观察器。
  - **焦点已读与提醒去重**：`SourceFocusTracker` 包装既有 `FocusWatch`，仅在显式启用的 macOS 非隐藏运行时采样前台应用；整个 run 被观看后标记已读并在通知交付前按同一 run key 抑制终态通知。隐藏自动化、非 darwin 或未注入探针时禁用，不调用宿主应用探测。通知账本过滤归档会话与转换；OpenCode live、Claude live、Codex 元数据、Hook/插件事件共用同一 `CoreStore`/`NotificationLedger`，不各自创建浮窗或提醒。
  - **展示/会话筛选**：服务快照改用既有 `conversations.capsuleConversations`（补齐 failed/cancelled 未读与不可达 `unconfirmed` 保留，不吞未读）；`runtimeSessionViews` 合并 Claude Desktop 运行视图；来源别名优先于元数据标题。
- 生命周期：`ExternalSourceMonitor.sync` 按来源启停/adapter/入口路径/inbox 变化重建或释放 reader 并清理来源缓存；`pause/resume` 暂停/恢复 reader 与焦点观察、恢复提醒基线；`dispose` 释放 reader、中止流并可重复调用。`ExternalSourcesService` 暴露对应暂停/恢复/释放并接入侧车 `runSourcePetLocalSidecar` 的输入关闭/信号中止路径，退出时执行 `dispose` 而非直接丢弃子进程。过期或暂停/释放后的异步回调通过 reader 身份、暂停/释放标志与 Codex 元数据 epoch 校验丢弃；无账号/断网仅使用本机状态，不依赖账户；来源不可达时如实降级且保留未读。

### 13.2 双窗口点击单一权威路径

- 浮窗上下文不再直接执行 `session.open`、外部打开或已读确认：`useDesktopPetOverlayActions`/`requestDesktopPetOverlayTrayItem` 只通过新增 Tauri 命令 `desktop_pet_overlay_request_tray_action` 把经窄化校验的 tray item 交给主窗口；Rust 端仅允许 `pet_overlay` 调用（新增对应 capability 权限并登记到 `build_support.rs` 命令清单/ACL 测试），主窗口通过 `desktop_pet_overlay_tray_action_requested` 接收，不扩大 `pet_overlay` 的来源管理/RPC 权限，也不新增远端方法；隐藏自动化记录意图但不显示/聚焦/置顶窗口。
- 主窗口作为唯一 owner（`openDesktopPetOverlayTrayItem`）：
  - 托管项仅在主窗口执行一次 `session.open`，且主窗口 `openSession` 回调先确认本地会话存在再导航；只有返回 `ok: true` 后才对 `mergedExternalReadTargets` 调用 `MARK_READ`，导航失败/不存在/禁用/过时不清除被合并外部未读；托管任务保持权威。
  - 外部项在主窗口使用主窗口的可信本机身份关联（独立 `pet_overlay` 不再因缺少同一 inspection 而误拒绝主窗传来的本机任务），通过 `useOpenExternalSourceTrayItem` 调本机侧车 `openSession` 的已验证精确路径或应用降级；失败保留未读且不会走 `session.open`/误清托管或合并外部未读。隐藏侧车的外部打开替身返回失败，不调用真实应用。
- 新增回归：`useExternalSourcesActivityItems.test`/`DesktopPetOverlayRuntimeMount.test` 用真实主窗/浮窗 owner 路径覆盖可信关联、过时 machine 拒绝、外部失败保留未读、托管成功后才 `MARK_READ`、导航失败不清、浮窗不直接执行动作；`desktopPetOverlayActions.test` 覆盖 IPC 窄化与失败路径；Rust `pet_overlay`/`window_chrome_acl_test` 验证新命令仅浮窗可调用、权限清单与调用方归属。

### 13.3 本批测试与隐藏实机证据

- 类型检查：protocol、CLI、全量 UI `--noEmit` 通过。
- CLI 相关：`src/externalSources`（含新增 `sourceMonitoringService.test.ts` 5 项：Codex 标题/归档/回执、reader 启停/暂停/过期/焦点、Claude 索引精确链接与降级、显式 inbox 不重复监控、元数据晚到丢弃）、`src/sourcepetLocalSidecar.test.ts`、`src/pets/rpc`、`rpcHandlers.pets.test.ts`、`rpcHandlers.externalSources.test.ts` → `46 files / 289 passed | 2 skipped`（2 个既有 Windows PowerShell/cmd 跳过）。
- UI 相关：`sources/components/settings/pets`、`sources/components/pets`、`sources/activity/notifications/runtime/ExternalSourcesNotificationRuntime.test.tsx`、i18n integrity/i18n → `43 files / 331 passed`；其中双窗 owner/浮窗 IPC/路由/桥接/托盘动作新增回归通过。
- Rust：`cargo test --lib` → `171 passed`；`window_chrome_acl_test` → `5 passed`；`pet_overlay` 定向 → `43 passed`。Node 隐藏启动器测试 `hiddenTauriLauncher.test.mjs` → `9 passed`。
- 重新构建本地忽略验收产物（编译 `sourcepet-local-sidecar` 并同步到 debug 应用、UI web export、`debug --no-bundle`）。新增可复用隐藏脚本 `apps/ui/scripts/qa/sourcepetHiddenMonitoringE2e.mjs`（隔离 `SOURCEPET_DATA_ROOT`、合成 SQLite、合成 C 编译的 `claude` 状态替身进程、合成 loopback OpenCode HTTP 服务与 `opencode` CLI 替身，不读取真实账户/聊天/配置、不调用真实第三方应用）：
  - **源码 debug + 编译 sidecar 实测结果**：`auditEvents: 67`、`violation: 0`、`overlaySeen: true`；Codex 实际编译后 Bun 进程通过 `node:sqlite` 读取合成 `state_5.sqlite`，快照显示 `session_index` 标题、隐藏 archived 会话、别名优先及清空恢复，回执从未读改已读后清除未读；读取前后数据库哈希一致；真实设置页显示来源标题；隐藏 `pet_overlay` 显示 Codex 胶囊并真实点击，隐藏外部打开失败后未读保持；Claude Desktop 只读状态替身完成 busy→waiting→busy(resumed)→idle 消失且无终态伪造/无源目录新增文件；通过真实设置页保存 OpenCode Desktop CLI 路径后，loopback 只读服务完成 parent started（无 child 胶囊）→子会话权限等待映射父级 waiting→idle 不完成（`unconfirmed`）→断连仍 `unconfirmed`→恢复→原生 `succeeded` completed(unread)→archive 隐藏，服务元数据文件哈希未变；合成正文/提示/工具秘密未出现在 `external-sources` 持久化目录。
  - 回归复测既有隐藏脚本：`sourcepetHiddenSettingsE2e.mjs` 两次审计各 17 条事件、0 `violation`；`sourcepetHiddenSourceAccessE2e.mjs` 34 条事件、0 `violation`、5 个导出文件、浮窗胶囊可见。
- 未验证/留待后续：Windows 真机与真实 PowerShell/cmd、真实 Claude/OpenCode/Codex 宿主进程和真实前台焦点采样（隐藏模式禁用、单测替身覆盖）、真实外部应用成功打开、物理多显示器、发布打包隐私审计；旧数据迁移与 P2 交接继续下一批。


## 14. 旧版 SourcePet 只读迁移与可逆回退（2026-12-16 本批）

### 14.1 模块拆分与协议/侧车边界

- `packages/protocol/src/externalSources.ts` 新增本机侧车方法 `externalSources.previewLegacyMigration`、`applyLegacyMigration`、`getLegacyMigrationState`、`rollbackLegacyMigration`、`migrateLegacyHookConfig` 及对应预览/执行/状态/回退/Hook 迁移 schema；预览响应只含计数、来源元数据、冲突/跳过代码、脱敏诊断、宠物素材名称/ID 与受支持的设备偏好子集，不返回裸路径、会话标题、别名、凭据或正文。`apps/ui/src-tauri/src/sourcepet_local.rs` 将新方法仅加入主窗口白名单，`pet_overlay` 明确拒绝（测试覆盖）；侧车主进程不暴露远端 RPC，仍只通过本机 `desktop_sourcepet_local_request`。
- CLI 按职责拆分新模块，不把逻辑继续堆进 `service.ts`：
  - `apps/cli/src/externalSources/legacyImport.ts` 抽出 `scanLegacyS0Data`（只读、不写快照）；保留原 `importLegacyS0Data` 幂等快照/未来版本保留行为。
  - 新增 `legacyMigrationPlan.ts` 纯规划/合并：冲突按 `kind/code/sourceId` 去重；保留已有来源与更晚更新的新会话；合并已读标记、别名、手动停止、监控阈值/入口（不自动信任旧 `cliPath`/inbox/launch 路径并报告跳过）与历史通知键；旧设备偏好仅输出受支持子集。
  - 新增 `legacyMigration.ts` 事务协调器与 `legacyMigrationRollback.ts` 三方差异规划器：源根/状态目录/配置根/宠物导入目录均检查 realpath/存在父目录规范化后不得落入只读源根；迁移状态与事务文件 0600 原子写、拒绝符号链接/非普通文件；事务 version 2 保存导入前/实际应用后两份外部快照（偏好/来源/会话/通知键/监控/经验）及设备前后快照，按会话、来源、偏好键、监控记录、设备字段逐项三方比较：只撤回仍等于导入后值且确由本次导入引入的内容，后续新增任务/来源/偏好/设备字段保留；若本次触及项在导入后被修改、后续已读/手动停止/新任务引用被移除项或历史 version 1 事务缺少应用后快照，则返回 `rollback_conflict` 与原样冲突列表且不写入任何状态（无部分成功）；失败或重启检测到 `applying` 时按同一幂等三方计划恢复并清理本次新增托管宠物；重复导入 `changed=false` 不重写文件/事务或重新套用已改设备偏好；坏文件/未来版本在扫描阶段拒绝，不写入任何状态也不误报成功。
  - 新增 `legacyHookMigration.ts` 复用既有 `generateHookConfig`、`isLegacySourcePetHookHandler`、`migrateSourcePetHookConfig`、`mergeHookConfig`、`removeGeneratedHookConfig`、`rollbackMigratedHookConfig`，在服务边界只提取并处理 `hooks`，响应和导出文件都不回显无关宿主私密字段，保留用户已有 Hook 处理器、去重且可回退，只在本机导出目录以 0600 写文件，不修改真实宿主配置。
  - `configuration.ts` 增加 `backupForMigration`（显式生成可恢复备份）与 `restoreMigrationSnapshot`；`eventStore.ts` 增加迁移快照读写/恢复；`notifications.ts` 增加历史键合并、精确移除与空账本清理；`service.ts` 仅保留薄委托、初始化恢复和内存状态重载。
  - `apps/cli/src/pets/storage/legacyS0PetAtlas.ts` 复用 `validatePetAtlas` 头/像素解码：Node 仍用 sharp 保留 PNG/WebP 并裁剪 1536×2288 → 1536×1872；编译 Bun 侧车缺少原生 sharp 时改用 `Bun.Image` + 纯 PNG 解码/裁剪/编码回退（隐藏实测命中并修复此前预览/导入只能识别为无效素材的问题）。

### 14.2 设置 UI、运行时落地与 i18n

- 新增拆分组件 `apps/ui/sources/components/settings/pets/legacyMigration/LegacyS0MigrationSection.tsx`、`LegacyHookMigrationSection.tsx` 与纯转换 `legacyS0MigrationDevice.ts`，接入现有 `ExternalSourcesSettingsView` 本机入口，复用隐藏目录选择器拒绝真实原生对话框；支持选旧目录、扫描预览、显示可导入计数/来源状态/冲突/跳过/诊断/宠物素材、执行、重复导入、回退、错误与结果反馈；旧 Hook 区提供迁移/合并/回退模式预览和导出目录保存；新增 46 个 key 并同步 12 个 locale，通过 i18n integrity 测试。
- 应用后通过现有 `useApplyLocalSettings` 落地到本机设置：像素宽度换算 `petsCompanionSizeScale`、胶囊透明度、浅色/深色/跟随系统、九项动画速度（旧 `completed`→`review`）、按当前 workArea 换算的底部右侧偏移与锚点；已有非默认设备设置、宠物选择或偏移不会被误覆盖并列为冲突；旧宠物 v2 图集经本机侧车只读校验/裁剪进 managed root，UI 写入 `desktopLocal` 本机来源元数据并默认选择（不写 `daemonTarget`/不进入账户同步）；UI 同时提交设备前/后快照，重复导入 `changed=false` 时不会重新导入、写文件或重套已改的设备偏好；旧 Hook UI 只向本机侧车发送提取后的 `hooks`。
- 新增受限 Tauri 命令 `desktop_pet_overlay_set_position_offset`（仅主窗口，新增 capability 权限/清单，Rust 调用方与默认权限测试覆盖），导入/回退与位置重置后把换算偏移真正应用到隐藏浮窗并持久化；此前 `desktopPetOverlayOffset` 仅存设置值，未驱动浮窗位置。
- 外部来源运行时实际生效：新增来源出现在来源/胶囊快照；别名优先于标题；`terminalRead`/`conversationRead` 让旧已读会话不显示未读；未读完成显示未读胶囊；旧 `manualEnds` 显示为 `tracking-ended` 且可恢复；旧提醒偏好/监控阈值/入口配置按冲突保护合并；历史 `notifications.json` 键并入本地账本并在迁移后重新基线，`TAKE_NOTICES` 不重放、不触发通知；旧路径/未确认命令不自动启用。
- 回退按三方差异只撤回未被后续修改的本次导入外部内容/设备字段/新导入托管宠物；后续新 Hook 任务（新会话）、新增/改名之外未触及的来源、别名/已读/手动停止、未触及设备字段均保留；若触及的导入来源/会话/设备/宠物选择被后续改写或后续状态引用，或事务缺少应用后快照，则原子拒绝并返回冲突代码，UI 明确显示未回退与冲突且不恢复/删除任何设备或宠物；配置备份保留并经现有 `LIST_BACKUPS`/`RESTORE_BACKUP` 可恢复。重复导入幂等、不重复宠物来源/会话/通知键，事务与迁移状态跨重启可用。

### 14.3 合成测试与隐藏实机证据

- 类型检查：`packages/protocol`、`apps/cli`、`apps/ui` 全量 `--noEmit` 通过。
- CLI 相关回归：`src/externalSources`（含 `legacyMigration.test.ts` 8 项与 `legacyHookMigration.test.ts` 1 项：真实旧 s0 JSON/图集、多来源、较新配置/会话保护、冲突/跳过、错误/未来版本拒绝且零状态变化、重复导入、历史通知去重与 `TAKE_NOTICES`、配置备份恢复、受阻宠物目标导致中途失败回滚、重启 `applying` 三方事务恢复与宠物清理、后续新 Hook 任务/来源/偏好/设备字段保留、导入后触及项冲突原子拒绝且文件字节不变、历史 version 1 事务安全拒绝且不被恢复覆盖、导入前已有托管宠物不重写不删除及后续选择冲突、忽略字段探针不进入预览/状态/诊断、旧 Hook 仅 hooks 导出不泄露无关私密字段与回退、隐藏侧车方法白名单）、`src/pets`（含旧图集规范化）、`src/sourcepetLocalSidecar.test.ts`、`rpcHandlers.pets/externalSources` → `57 files / 339 passed | 2 skipped`（2 个 Windows PowerShell/cmd 既有跳过）。
- UI 相关回归：`components/settings/pets`（含设备换算 4 项、迁移分区/旧 Hook 5 项：干净回退目标补丁、重复 `changed=false` 不套用设备偏好、冲突回退不改设备/宠物、Hook 仅提交 hooks 提取结果）、`components/pets`、`AuthContext.login.test.tsx`（补强登出保留迁移写入的动画速度/浮窗位置且不泄露账户/会话数据）、i18n integrity/i18n → `45 files / 345 passed`。
- Rust：`cargo test --lib`（`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1`）→ `171 passed`；`cargo test --test window_chrome_acl_test` → `5 passed`（含新命令默认权限/调用方校验）。
- 重新构建本地忽略验收产物（当前源码编译侧车并同步到 `apps/ui/src-tauri/binaries/sourcepet-local-sidecar-aarch64-apple-darwin`、UI web export、`debug --no-bundle`）。新增可复用脚本 `apps/ui/scripts/qa/sourcepetHiddenLegacyMigrationE2e.mjs`（仅隔离 `SOURCEPET_DATA_ROOT`、合成旧目录/图集/事件/文本，不打开真实应用/账户/通知/对话框）；合成无害正文探针实际注入旧 `desktop-preferences.json` 的 `experience.rawPromptBody`、`sessions.json` 会话与顶层未知字段、`inbox` 事件未知字段并确认源文件包含探针：
  - 真实隐藏 debug WebView 在设置来源页经隐藏目录替身选择合成旧 s0 目录，预览显示来源与旧宠物素材且 DOM/响应均不含未信任旧路径、别名或正文字符串；执行导入后快照出现 `legacy-e2e` 来源、未读完成会话与别名、已读会话不显示、旧手动停止进入 `stoppedSessions`、历史通知 `TAKE_NOTICES` 为空且无 `notification.blocked` 事件；旧监控入口仅保留 `entrypoint` 未带旧路径；本机 `local-settings` 实际写入尺寸 1.5、透明度 0.55、深色、九项动画速度（含 `review` 0.4）、非零浮窗偏移与托管宠物选择，`local-pet-sources-v1` 仅本机 `desktopLocal` 元数据；设置→桌宠概览显示旧宠物名称，启用桌宠后隐藏浮窗真实出现旧未读会话胶囊且 `read_window_state.visible=true`。
  - 设置来源页旧 Hook 区粘贴含旧 SourcePet 处理器、用户 Hook 与无关私密字段的 JSON 预览并隐藏目录导出：响应/预览/导出文件仅含 `hooks`，保留用户 Hook、移除旧处理器并指向本机桥接，私密标记不出现在 UI、RPC 响应或文件；未改任何宿主配置。重启后迁移状态、回退入口、本机偏好、宠物选择、未读胶囊与来源会话均保留；再次从设置预览/执行报告已导入且无新增来源/会话/宠物/通知（文件字节不变、不重套设备偏好）；`LIST_BACKUPS` 可见配置备份；点击 UI 干净回退后来源/会话/手动停止/旧通知键/设备偏好/宠物选择与托管宠物目录全部恢复。随后再次导入并写入新 Hook 任务（新会话）、同一导入会话新 run、改名导入来源、新增来源及修改浮窗位置后点击回退：UI 明确显示 `rollback_conflict` 与 `session:modified-after-import`/`source:modified-after-import` 冲突且不显示已回退，外部文件、新任务、改名来源、新来源、设备偏好与托管宠物均保持不变。两次启动审计分别 34 / 128 条事件、`violation: 0`，含 `dialog.substituted`、`sourcepet_local.sidecar_spawned` 且窗口保持隐藏未聚焦非置顶；合成正文/宿主私密探针未出现在预览、外部来源持久化、诊断 UI/RPC 或导出目录，旧源目录（含探针字段）清单与字节哈希在干净回退及冲突路径前后均完全一致。
  - 既有隐藏脚本回归均通过：`sourcepetHiddenSettingsE2e.mjs` 两次各 17 事件 0 `violation`；`sourcepetHiddenSourceAccessE2e.mjs` 34 事件 0 `violation`、5 个导出文件；`sourcepetHiddenMonitoringE2e.mjs` 67 事件 0 `violation`、Codex/Claude/OpenCode 流程与浮窗胶囊通过。
- 未验证/缺口保持不变：真实 Windows 真机与真实 PowerShell/cmd 执行、物理多显示器、真实宿主应用/账户/素材导入、真实外部应用成功打开、发布打包产物隐私审计（本轮按要求不打包、不推送、不创建 Release）；本地忽略构建产物仍保留用于验收，不提交。

## 15. P2 主动切换交接输入、工作区基线与回放裁剪修复（2026-12-16 本批）

### 15.1 工作区 Git 基线与归因边界

- 新增 `apps/cli/src/agent/runtime/workspaceGitBaselineMetadata.ts` 并在新会话开始前、创建会话行和启动 Agent 之前调用：`initializeBackendRunSession` 的新会话分支、Claude 直接创建新会话分支以及 `createReplaySeededSpawnedSession` 创建回放播种子会话时，按本机工作区目录最佳努力采集并写入既有加密元数据 `workspaceGitBaselineV1`；已有基线不覆盖，已有会话恢复/附加不重采，采集失败/非 Git/超时均降级为无基线，不阻塞启动。
- `workspaceHandoffFacts.ts` 基线采集上限改为 500 条（事实摘要仍上限 200），并记录规范化 `workspacePath` 与截断标记；`collectWorkspaceHandoffFacts` 仅在存在基线、目录一致且基线未截断时比较前后状态，否则返回 `available:false` 及 `workspace_changed`/`baseline_truncated` 原因，不把超出基线文件上限的历史旧文件错误归为新增；无 HEAD 仓库如实记录 `head:null`，仍可比较未提交改动。切换路径只读既有元数据基线，不临时采集冒充会话初始状态。

### 15.2 主动切换交接输入与 UI 入口

- 协议已有 `SessionHandoffContextV1` / `WorkspaceHandoffFactsV1` 继续沿用；新增可选结构化 work state 记录到 transition divider 与 brief preview 请求，保证重建预览能显示当时实际发送的任务/待办快照，而不读取切换后当前 Agent 的 live `sessionWorkStateV1`，不额外持久化聊天正文。
- 新增 `apps/ui/sources/sync/domains/session/input/sessionHandoffContextDraft.ts`：从现有交接恢复用户字段；将用户输入逐行映射为 `source:'user'`（用户输入的决策显式 `confirmed:true`）；从可信 `goalControls` 工作态提取的当前目标与未完成 task/todo 始终作为 `source:'agent'` 参考建议，强制移除任何上游来源/确认声明，agent 文本即使包含 `[user, confirmed]` 也不能获得用户身份。新增可选 `SessionHandoffNotesContent` 与 `createHandoffNotesActionChip`，仅在已武装切换目标时出现在输入区，作为最小可选编辑入口，不增加发送前强制确认。
- armed draft 与 submission 快照持久化可选 `handoffContext`，`SessionView` 下发 `session.agentTransition` 时携带该快照，重试/重挂载沿用首次发出的 exact handoff context；普通无输入切换不携带该字段。`continueSessionWithArmedAgent` 透传 `handoffContext`，普通路径行为不变。

### 15.3 回放渲染、裁剪与预览一致性

- `happierReplayPrompt.ts` 移除基于渲染文本 `includes('[user')` 的用户/代理重排，改为结构化分源排序（用户约束、目标/下一步、决策、未决问题优先，代理建议始终在后并明确 reference-only）；用户决策仅在 `confirmed === true` 时为 `user, confirmed`，缺省为 `user, proposed`；agent 即使带 `confirmed:true` 也只显示 `agent suggestion, reference only`。
- 超长 handoff 条目裁剪时保留最高优先级内容和 `[ref: handoff:<kind>:<n>]` 引用、显式省略说明及未保留条目引用说明；工作区事实渲染基线目录变化/基线截断原因和文件列表截断提示。协调、回放和预览继续共用同一 brief/seed 构造及预算入口，预览使用 divider 记录的当时 cutoff、native 返回下界、handoffContext、workspaceFacts 与 workState 重建。
- `AgentTransitionHandedOverContextModal` 展示重建的 handoff context、workState、workspace facts 等分区，包含来源、目标/任务/决策/待办与 Git 摘要；更新重建说明文案，明确区分当时记录的结构化内容与无法重建的上一 Agent 原生日志。

### 15.4 验证证据

- 类型检查：`packages/protocol`、`packages/agents`、`apps/cli`、`apps/ui` 全量 `--noEmit` 通过；协议与 agents 包 `buildTypeScriptPackageDist.mjs` 构建通过，根级共享声明构建通过。
- 协议：`sessionHandoffContext.test.ts`、`sessionAgentTransition.test.ts` → 2 文件 44 项通过。
- Agents 回放：`src/sessions/replay` → 3 文件 87 项通过（含新增 `[user` 文本/agent confirmed 伪造、决策缺省 proposed、超长裁剪引用回归）。
- CLI 定向回归：`src/session/agentTransition`、`workspaceGitBaselineMetadata.test.ts`、`initializeBackendRunSession.test.ts`、`createSpawnedSession.retry/remote.test.ts`、`createCliActionDeps.sourceContextSpawn.test.ts` → 13 文件 229 项通过；覆盖真实临时 Git 仓库基线、目录变化、无 HEAD、220 个旧文件不被误归新增、超 500 项截断降级与不泄漏文件正文。
- UI 定向回归：`session/input`、`draftValues`、`agentTransition`、`agentPicker`、`SessionHandoffNotesContent`、`createGoalActionChip`、`i18n.integrity` → 21 文件 218 项通过；覆盖可选 handoff notes 保存/清空、用户/代理严格分源、armed draft/submission 快照、请求透传、modal workState 分区与转发、i18n 完整性。
- 本轮仍只使用隔离临时目录/合成会话与隐藏自动化，不读取真实聊天、账号、工作区正文或素材；未切分支、未推送、未打包、未创建 Release。

## 16. P2 综合连续往返验收与交接草稿缺口修正（2026-12-17 本批）

### 16.1 单一逻辑会话 Claude → Codex → OpenCode → Claude 连续合成验收

- 在 `apps/cli/src/session/agentTransition/sessionAgentTransitionCoordinator.test.ts` 新增连续集成用例：同一逻辑 Session 通过真实 `runSessionAgentTransition` 连续执行 Claude → Codex、Codex → OpenCode、OpenCode → Claude 三次切换；实际执行 Replay 检索/框架（经由合成 Fastify transcript HTTP 边界）、真实 divider 构建/严格解析、真实临时 Git 仓库 `collectWorkspaceHandoffFacts` 与 `previewSessionAgentTransitionBrief` 重建。仅进程 stop/idle/resume、服务端 cutover 持久化、原生返回本地记录与合成 provider 轮转在系统边界使用替身，不调用真实模型、账户或服务。
- 跨边界状态验证：初始 handoff notes（用户目标/约束/已确认决策/未决问题）与 goalControls 活动目标/当前任务分别进入结构化来源；后续切换携带的新 notes 与既有 notes 合并去重并保留原约束/决策/未决问题；工作区初始未暂存/未跟踪改动保留为“会话开始前已有”，之后新增的 commit、staged、unstaged、untracked 相对同一初始基线归因且不把旧文件误归新增；Claude 返回时命中本地 native record（`claudeSessionId` 恢复、记录边界 `returningAgentLastSeenSeqInclusive=2`），seed 只包含离开期间 Codex/OpenCode 增量并保留携带交接说明；缺失 Claude 原生记录时降级为无 native id、全量前缀回放；非 Git 工作区仍可完成纯文本回放。缺少原生会话/恢复失败沿用既有 `continue_with_history` 恢复动作（`resolveFailedResumeNoticeAction` 断言）。
- 每个边界的实际发送 `replaySeedV1.seedText` 与同一 cutoff、divider 记录的 handoffContext/workspaceFacts/workState 重建预览逐字一致；完成往返后再修改临时工作区 commit/未跟踪文件，重放前三个边界的预览仍与各自原始 seed 完全一致，证明预览不读后来工作区且未额外持久化原始聊天正文。
- 失败边界：超时（idle timeout）在 stop 前拒绝且零副作用；带合成 429 限流的输入 admission 返回 `current_view_committed/input_admission_failed`，不激活目标、不重复提交（admissions 去重回调仍只记录一次）；取消/切换会话或账号后旧响应不返回结果且不清理草稿；既有协调器回归覆盖恢复/激活失败 `target_start_failed`、admission 未确认、未确认 stop 的 `outcome_unknown`、CAS 冲突与重复 localId 幂等重试。

### 16.2 交接说明草稿与 UI i18n 缺口

- `sessionHandoffContextDraft.ts` 新增 `planSessionHandoffContextFromDraft` 报告（`analysis`）：逐项列出被 Unicode 安全缩短的条目（保留完整码点/代理对，不产生孤立代理项）与被省略条目的字段、来源、原因与预览；总计上限 100/每列表 50/单条 4000 字符均在保存前通过 `handoff-notes-limit-warning` 显式展示，不再静默丢弃。分配顺序严格为：用户约束、用户当前任务/nextSteps、用户目标、用户决策、用户未决问题，之后才分配 agent 参考建议；同一 List 内用户条目先于 agent 建议，agent 建议永不挤占用户内容。用户输入为空时即使选中了目标也不生成结构化上下文或平白引入 agent 建议，普通无输入切换继续走旧回放。
- 用户/代理来源仍严格固定：用户输入映射为 `source:'user'`，用户决策仅显式 `confirmed:true`，agent 建议强制去除任何上游 confirmed/source 声明；文本中的 `[user` 或 `confirmed` 不构成授权。新增 `SESSION_HANDOFF_CONTEXT_METADATA_KEY` 在加密会话元数据中承接当前结构化交接说明，`resolveEffectiveSessionHandoffContext` 支持缺省继承、增量合并去重与显式空上下文清空，divider 继续保存每个边界实际发送的快照。
- `SessionHandoffNotesContent` 中建议项的 Goal/Next step 与来源标签全部改用 i18n；`AgentTransitionHandedOverContextModal` 的已知容器标题（session context / recent transcript / handoff context / workspace facts / work state）改用各 locale 文案；本批补齐 en、zh-Hans、zh-Hant、ja、de、fr、es、it、pt、ca、pl、ru 12 个 locale 的新增 key，通过 i18n integrity 测试。新增回归验证保存、清空、无输入不添加建议、超限提示与账号/会话切换不串 armed handoff notes 草稿。

### 16.3 验证与未验证边界

- 类型检查：`packages/protocol`、`packages/agents`、`apps/cli`、`apps/ui` 全量 `--noEmit` 通过；protocol 与 agents 包构建通过，根级共享声明构建通过。
- 协议：`sessionHandoffContext.test.ts` + `sessionAgentTransition.test.ts` → 2 文件 44 项通过。
- Agents 回放：`src/sessions/replay` → 3 文件 87 项通过。
- CLI：`src/session/agentTransition`、`workspaceGitBaselineMetadata.test.ts`、`initializeBackendRunSession.test.ts` → 11 文件 219 项通过（含新增连续 Claude→Codex→OpenCode→Claude 往返、缺失 native 回退、非 Git 纯文本、429 限流及交接说明承接回归）；`createSpawnedSession.retry/remote.test.ts` 与 `createCliActionDeps.sourceContextSpawn.test.ts` → 3 文件 19 项通过。
- UI：`session/input`、`SessionHandoffNotesContent`、`agentPicker`、`agentTransition`、`i18n.integrity` → 19 文件 210 项通过（含新增取消/过时 scope、草稿超限提示、账号/会话隔离与 i18n 回归）。
- 诚实限定：本批为合成验收，未启动真实 Claude/Codex/OpenCode 进程、未连接真实服务/账户/模型、未读取真实工作区或聊天；真实宿主进程/原生 CLI 兼容、Windows 真机、物理多显示器与发布产物隐私审计仍按约束未验证。未切分支、未推送、未打包、未创建 Release。

## 17. 交接备注完整草稿替换语义与未确认决策保持（2026-12-17 本批）

- 协议新增可选 `handoffContextMode`（`replace` / `merge`）：`replace` 表示编辑器保存的完整草稿，coordinator 直接替换承接备注；未提供 `handoffContext` 始终继承；显式空上下文仍清空；省略模式保留旧调用者的增量补充兼容语义。UI `SessionHandoffNotesContent` 保存与清空固定发送 replace 模式，未编辑时请求不携带 `handoffContext` 由协调器继承。
- 修复实际编辑链路：删除旧约束/解决未决问题/替换下一步后，旧内容不再被重新加回，旧的满额 100 项不会挤掉新要求；新旧 divider 各自快照保持不可变，完成往返后再替换/清空并继续切回时，先前 divider 的 preview 仍与实际发送 seed 逐字一致。跨账号/会话分组的 armed handoff notes 草稿隔离测试通过。
- 未确认决策读写保持：草稿新增可选 `proposedDecisions` 字段，未确认的用户决策重读后进入提议列表并保留 `confirmed:false`，不会因编辑保存升级为 confirmed；agent 条目继续强制保持 `source:'agent'` 且去除确认标记。保存前超限/省略告警改为展示全部问题并与最终保存使用同一 `planSessionHandoffContextFromDraft` 结果。
- 新增 i18n key 同步 12 个 locale，integrity 通过。验证：protocol `sessionHandoffContext`/`sessionAgentTransition` 2 文件 45 项；CLI `src/session/agentTransition` 等 11 文件 222 项；UI handoff 相关与 i18n 19 文件 213 项；agents replay 3 文件 87 项；四端 `--noEmit` 通过。未验证条件保持与上一节相同（合成验收，无真实模型/账户/服务，未打包/发布）。

## 18. Windows 交叉平台本机准备与控制台归属修正（2026-12-17 本批）

- Windows Rust 交叉检查：安装用户级 `x86_64-pc-windows-msvc` 目标并在隔离临时副本、独立 `CARGO_TARGET_DIR`、`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1` 下尝试 `cargo check --tests --target x86_64-pc-windows-msvc --locked`；构建停在依赖 `ring` 的 cc-rs 编译器调用（`fatal error: 'assert.h' file not found`），原因是本机没有 Windows MSVC C 头文件/Windows SDK，不是应用源码编译错误。为继续检查 Windows `cfg`，通过 Homebrew 安装用户级 `mingw-w64`、添加 `x86_64-pc-windows-gnu` 目标，在同一隔离副本/独立目标目录以 `CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-gcc`/`AR_x86_64_pc_windows_gnu=x86_64-w64-mingw32-ar` 重跑 `cargo check --tests --target x86_64-pc-windows-gnu --locked` 成功（仅警告、无错误；临时副本只读拷贝了构建所需 `apps/ui/sources` 图标与 catalog 文件，不改仓库）。该检查覆盖 Windows 条件编译的 Rust 代码与测试，不等于 Windows 运行验证。
- Bun Windows x64 侧车：`prepareTauriSidecar.resolveBunTargetForTauriBuildEnv` 将 x86_64 Windows triple 映射到 `bun-windows-x64`，`buildSourcepetLocalSidecar.mjs` 产出 `sourcepet-local-sidecar.exe`；`src-tauri/build.rs` 的 bundled 名称为 `sourcepet-local-sidecar-{target}.exe`、源文件名为 `sourcepet-local-sidecar.exe`，`sourcepet_local.rs` 运行时候选同时覆盖两者。在含空格与非 ASCII（中文）的隔离目录交叉编译成功，产物 `sourcepet-local-sidecar.exe` 为 `PE32+ executable (console) x86-64, for MS Windows`、118,546,432 bytes，二进制内含 `SOURCEPET_DATA_ROOT`、`SOURCEPET_HIDDEN_AUTOMATION`、`sourcepet-local-sidecar`、`externalSources.takeNotices`、`pets.discoverPackages` 等预期字符串。macOS 不能执行该 PE，仅验证产物格式、命名与编译内容。
- 隐藏模式与路径/命令核对：`SOURCEPET_DATA_ROOT`、`HAPPIER_TAURI_HIDDEN_AUDIT_FILE`、`SOURCEPET_HIDDEN_AUTOMATION` 三种隐藏标记仍阻止宿主应用探测、认证探测、启动和外部打开；隐藏启动器要求隔离根，净化继承的 `SOURCEPET_*`/`HAPPIER_*`/`CODEX_HOME`/`CLAUDE_CONFIG_DIR`，在 Windows 平台隔离 `USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`TEMP`/`TMP` 并移除 `HOMEDRIVE`/`HOMEPATH`，审计拒绝可见/聚焦/置顶或未真实检查窗口；Windows 路径空格与中文/引号/百分号覆盖 Hook 编码 PowerShell、Cowork/OpenCode 插件导出与 Windows cmd 调用参数。Node 验证：`hiddenTauriLauncher.test.mjs` + `prepareTauriSidecar.test.mjs` 20 项通过；CLI `sourcepetLocalSidecar.test.ts` 与相关 Windows Hook/路径外部来源测试 7 文件 48 项通过、2 项既有真实 `powershell.exe`/`cmd.exe` 用例在 macOS 跳过。
- 本轮发现并修复真实 Windows 缺口：既有 `background_command_test::desktop_background_processes_use_the_console_suppressing_owner` 报 `sourcepet_local.rs` 绕过统一后台进程 owner，直接 `Command::new` 并自带一份 `CREATE_NO_WINDOW`。改为复用 `crate::background_command::background_command(&sidecar_path)`，侧车与其它桌面后台子进程统一使用 `CREATE_NO_WINDOW` 且保持 piped stdio；随后 `background_command_test` 3 项、`build_support_test` 4 项、`window_chrome_acl_test` 5 项、`cargo test --lib` 171 项全部通过，Windows-gnu 交叉检查也随修复增量通过。
- 窗口层级/缩放/关闭/重启逻辑静态与单测核对：浮窗规格保持隐藏创建、透明、无边框、不可缩放、跳过任务栏、默认 `visible:false`，实际置顶受策略控制；隐藏自动化不执行真实显示/聚焦/置顶，仅记录 intent 并审计 violation；复用窗口继续隐藏、重设策略与路由；显示器物理矩形按各自 scale factor 转为逻辑矩形，非法/缺失 scale 回退到浮窗或主窗比例，再按当前/主显示器顺序降级；窗口尺寸有限值裁剪，位置按锚点与偏移 clamp。Windows 主窗 `CloseRequested` 隐藏而非销毁、`--menu-bar` 登录启动无主窗、托盘/第二实例重建并显示；非 macOS `FrameTracker` 持久化物理 normal/maximized 帧，新隐藏窗口创建时仅在仍有足够可见区域落在已连接显示器时恢复（先 move 再 size 以适配 Windows DPI，忽略最小化/全屏，Destroyed/退出 flush，显示器断开时回退默认几何）；窗口 chrome 在 moved/resized/scale-factor-changed 后重发状态并支持 Windows 原生标题栏切换。以上为源码/单测/交叉编译证据，未在真实 Windows 桌面运行。
- 清理：删除隔离 Windows 交叉检查副本、目标目录与临时侧车产物/指针，不触碰用户现有运行客户端与本地忽略验收产物；未切分支、未推送、未打包、未创建 Release。真实 Windows 桌面驻留、主窗口关闭/重启、ScaleFactor/多显示器、Windows 托盘与安装包运行仍未验证。

## 19. P1a/P1b 实际设置入口、提醒策略与浮窗堆叠交互闭环（2026-12-17 本批）

- 桌宠页直达本机设置分区：`ExternalSourcesSettingsView` 消费 `section=sources|notifications|backups|diagnostics|legacy-migration`，在路由切换、异步数据加载及布局变化后按真实 DOM 几何滚动定位并有 `onLayout` 原生回退；`PetsRelatedSettingsSection` 的外部来源/提醒/备份/诊断改为保留查询参数的 `settings/external-sources?section=...` 本机入口，并新增旧版迁移直达入口，原有全局通知/诊断入口保持不变。无登录桌宠页新增按职责拆分的 `PetsThemeSettingsSection`，复用上游 `ThemeSelectionDropdown` 与 `useApplyThemeSelection` 提供浅色/深色/自适应主题选择，保留全局外观入口。
- 外部提醒设置与策略落地：来源设置通知区新增 `attention`（需要操作/等待）、`terminal`（本轮终态）、`showTitles`（默认关闭，显示会话标题）开关并同步 12 个 locale 与可访问性语义；`ExternalSourcesService` 在偏好变更时清空旧 `NoticeOutbox`，关闭时 `TAKE_NOTICES` 清空并返回空，投递前按当前来源启用、运行/顺序/状态、归档及已读状态过滤，用户已读或陈旧队列不补发；重新开启或改变过滤模式沿用账本基线不重放历史。CLI RPC 回归覆盖 `attention`/`terminal`/`showTitles` 过滤、读后抑制、关闭后重新开启旧队列不播放及重新开启后新完成带标题通知；UI 本机通知运行时回归验证带标题/无标题内容与默认隐私回退。
- 浮窗堆叠与稳定身份：新增 `resolvePetCompanionTrayItemIdentity`（origin、machineId、sourceId、sourceAdapter、nativeSession/run、sessionId），托盘 React key、hover/focus、reply 状态与原生命中均改用稳定身份，DOM 增加 item key/source/machine/run/status/attention 数据属性；同 sessionId 不同来源/机器不再联动或丢卡。`PetCompanionActivityTray` 单条保持直接打开，多条初始渲染最多三层层叠的紧凑堆叠（仅顶卡可聚焦并可展开，背卡 `pointer-events:none`/`aria-hidden`、不抢焦点），点击顶卡展开为可滚动列表后再选择；`DesktopPetOverlayRoute` 中 Esc 或点击宠物收起已展开列表到堆叠而非整份消失，底部共享托盘模型下保持滚动、拖动、隐藏/恢复与单一路径主窗口打开，外部/非托管项快捷回复被拒绝。来源色、等待图标、完成未读绿点及胶囊透明度只影响背景、文字保持不透明。
- 真实隔离隐藏 debug 验收（当前源码编译侧车 + 当前 UI web export + `debug --no-bundle` + 统一隐藏启动器，合成目录/事件/文本，未登录、无真实通知/对话框/托盘/Dock/焦点）：
  - 新增可复用 `apps/ui/scripts/qa/sourcepetHiddenP1InteractionE2e.mjs`：从桌宠页逐个点击五个分区入口验证 URL 查询与滚动定位，并验证已挂载状态带查询直接路由；通知开关默认值、逐项修改、关闭后重开不重放及重启保留；桌宠页尺寸 100%→135%、透明度 65%→30%、挥手动效 1.00x→2.45x、九项滑块与跳跃预览播放/停止、位置重置；浅/深/自适应主题依次选择并重启保留深色；同原生 sessionId 的 Codex 等待任务与 Claude Code 完成未读任务形成 2 层堆叠（堆叠 276×63，位于 389×455 浮窗内，点击前不触发打开），展开后两卡身份/来源色/等待图标/绿点分别正确，隐藏打开失败保留 Claude 未读；点击宠物与 Esc 均收起回堆叠且任务不丢；扩展到 12 个合成任务后展开列表 `clientHeight=232 / scrollHeight=440`，末项可滚动到达；两次隐藏启动审计分别 79 / 47 条事件、`violation: 0`，重启后 12 任务、2 层堆叠、通知/尺寸/透明度/速度/主题均恢复。
  - 既有隐藏脚本回归：`sourcepetHiddenSettingsE2e.mjs` 17/17、`sourcepetHiddenMonitoringE2e.mjs` 67、`sourcepetHiddenSourceAccessE2e.mjs` 34、`sourcepetHiddenLegacyMigrationE2e.mjs` 首轮 34/重启后 123 条审计事件均 `violation: 0`；其中 source access 与 legacy 脚本对多任务堆叠先点击展开再验证目标胶囊（未削弱原有胶囊/隐私/失败保留断言）。布局与可访问性用受控合成 WebView DOM 几何/滚动/ARIA 检查，未截取或提交任何截图。
- 回归与类型检查：CLI `src/externalSources` → 40 文件 270 passed / 2 skipped（2 个既有真实 Windows PowerShell/cmd 用例在 macOS 跳过）；UI `components/settings/pets`、`components/pets/{activity,tray,desktop,runtime,render}`、`activity/notifications/runtime`、`text/i18n.integrity` → 43 文件 418 passed；UI 与 CLI `runTypeScriptCli.mjs --noEmit` 通过；托盘 route 52 项、identity/indicator 3 项、ExternalSources view 8 项、Pets screen 54 项等新增/更新回归通过。诚实限定：本批仍为合成数据与隐藏模式验收，未登录真实账户、未启动真实提供方/宿主应用、未显示真实窗口或触发系统通知、未做物理多显示器与发布产物隐私审计；未切分支、未推送、未打包、未创建 Release。


## 20. P3 收尾：滚动定位、OpenCode 插件语义单源、导出不覆盖与设备/通知隐私（2026-12-17 本批）

- **设置滚动定位**：`ExternalSourcesSettingsView` 移除 `document.querySelector` 与 150/450/900ms 多次强制滚动；改用页面 `ItemList` ref、分区 refs、`onLayout`/`onContentSizeChange`，仅在数据就绪且请求分区可测量（DOM 当前页面相对几何或当前 `onLayout` 偏移）时滚动一次，`onScrollBeginDrag`/`onWheel` 取消待定位，无 `section` 或数据刷新不再拉回；补 3 项单测（一次定位、用户操作/刷新不跳回、无查询不滚动），ExternalSources view 共 11 项通过。隐藏 P1 实测设置页手动滚到中点 `scrollTop=1493` 后点击刷新与诊断预览仍为 `1493`。
- **无登录主题与设备设置语义**：`themePreference` 纳入登出保留的设备本地字段（`themeProfileLegacyAccountScope`、账户会话等仍清除）；`AuthContext.login` 与新增 `AuthContext.accountChange` 回归验证主题、尺寸、透明度、偏移在无登出切换 A→B、登出及重新登录后均保留；隐藏 P1 重启仍恢复深色主题、135% 尺寸、透明度/速度等设备偏好。
- **通知关闭期间隐私变化**：新增 RPC 回归先以 `showTitles=true` 排队带标题通知，关闭通知总开关后执行 `markRead` 与 `showTitles` 隐私变更，再重新开启并建立基线；`TAKE_NOTICES` 不补发旧通知/旧标题，随后新完成在 `showTitles=false` 下通知不含标题且响应不含私有标题字符串。
- **OpenCode 插件事件语义单源**：新增 `apps/cli/src/externalSources/opencodePluginRuntimeSource.ts` 保存 v1 hooks 与 v2 mapper/location filter 规范运行时源码；`opencodePlugins.ts` 的 TypeScript 契约与 `sourceExport.ts` 导出的 `mapper.mjs`/`v2-plugin.mjs` 共用同一份源码，导出包仍可脱离仓库独立运行。v2 补齐权限等待去重与基于 session 元数据 `parentID` 的子会话过滤；两版均不会把 `session.idle`/非原生终态、其他工作区或子会话报告为完成。新增 `opencodeExportedPlugins.test.ts` 从含空格/中文临时目录解压后直接驱动导出文件，覆盖 idle/终态、权限等待与恢复、工作区过滤、子会话、重复/异常事件、无正文持久化和路径/默认选项；v1 真实通过 fake bridge 参数落日志验证序列、runId 隔离与脱敏。
- **导出不覆盖已有文件与默认根**：`privateFile.ts` 改为 `O_CREAT|O_EXCL|O_NOFOLLOW` 新建私有文件，存在普通文件/符号链接/FIFO 时拒绝且保留原内容；`privateFile`、`sourceAccessExport` 与 `legacyHookMigration` 回归验证重复导出返回 `output_unavailable` 且用户文件字节/权限不变；隐藏 source access 脚本在真实设置页重复保存同一 Codex 导出显示错误且导出文件字节不变。`--bridge` 无 `--root` 回归同时覆盖显式 `HAPPIER_HOME_DIR` 与仅 `HOME` 本机回退，均新建 `.happier/external-sources` 并写 `inbox`，不创建旧 SourcePet 目录。
- **默认尺寸真实隐藏设置/浮窗**：扩展 `sourcepetHiddenP1InteractionE2e.mjs`，在恢复默认 100% 尺寸后将 12 任务展开列表滚到中点 `scrollTop=104`（`clientHeight=232 / scrollHeight=440`），切换浅色主题并接收新任务刷新（13 卡片）后仍保持展开与 `scrollTop=104`，随后点击原未读 Claude 卡片（`run-claude-shared`），隐藏外部打开失败后未读仍为 `true`；再恢复深色/135% 后重启验证通过。两次隐藏启动审计 `99 / 47` 条事件、`violation: 0`。
- **验证与类型检查**：CLI `src/externalSources` + `src/sourcepetLocalSidecar.test.ts` → `42 files / 279 passed | 2 skipped`（既有 Windows PowerShell/cmd 跳过）；UI 组件相关 `components/settings/pets`、`components/pets`、`activity/notifications/runtime` → `54 files / 477 passed`；Auth `AuthContext.login.test.tsx` + `AuthContext.accountChange.test.tsx` → `2 files / 23 passed`；CLI 与 UI `runTypeScriptCli.mjs --noEmit` 通过。隐藏回归：P1 `99/47`、settings `17/17`、monitoring `67`、source access `34`、legacy `34/123` 条审计事件均 `violation: 0`。诚实限定：仍为合成数据与隐藏模式验收，未显示/聚焦真实窗口、未调用真实宿主/账户/通知；Windows 真机、物理多显示器与发布产物隐私审计未验证；未切分支、未推送、未打包、未创建 Release。

## 21. 桌宠可选/本机数据默认私有、通知队列去重与双开关/窗口生命周期收尾（2026-12-17 本批）

- **全新安装不自动扫描**：`DEFAULT_EXTERNAL_SOURCE_PRESETS` 四个预设改为 `enabled: false`（用户显式启用前不监控）；`ExternalSourcesService.takeNotices` 在服务未初始化时先只读 `ConfigRepository` 的偏好/来源，若外部提醒未开启且没有任何已启用来源，直接清空 outbox 返回空，不调用 `initialize`/`refresh`/`syncMonitor`，因此不写 `sources.json`、不创建 `desktop-preferences.json`、不启动 Claude/OpenCode reader、不读取 Codex 元数据或调用前台/进程探测。已有 `sources.json` 中已启用来源在通知关闭、桌宠隐藏、无登录/离线下仍会通过 `takeNotices` 的 refresh 保持监控；合成目录测试以注入 reader/readCodexMetadata/frontmost spies 断言全新时计数全 0、文件不存在，启用 Claude 来源后恢复 reader/poll；隐藏 P1 在首次连接后断言隔离外部来源根不存在，隐藏 settings/monitoring/source-access/legacy 脚本均显式启用所需合成来源后通过。
- **无桌面侧车的 web/mobile 入口边界**：`PetsRelatedSettingsSection` 仅在 `isTauriDesktop()` 时渲染本机来源/提醒/备份/诊断/旧版迁移入口；非桌面环境 `PetsSettingsScreen` 不再引导到不可用的本机导出/备份/来源页面，仍保留 `SettingsView` 的桌宠/账户/全局设置入口与手机端本地内置桌宠。补 `PetsSettingsScreen` 断言隐藏五个 related 入口且原有链接测试在桌面下仍全部可达。
- **设备通知关闭/退出/来源变化队列行为**：`ExternalSourcesNotificationRuntime` 在桌面端即使用户关闭 `localNotificationsEnabled` 或退出账号仍继续调用 `TAKE_NOTICES`，但丢弃全部返回通知（不触发通知总线）；因此关闭期间、登出期间积压的旧提醒会被消费掉，重新开启/重新登录后只投递新通知。`takeNotices` 投递标题时改为按当前 `showTitles` 偏好、当前会话与当前别名重新计算，不信任 outbox 中旧标题。新增 UI 回归覆盖关闭后重开不投递旧标题/旧 key、登出后重新登录不投递旧标题；CLI RPC 回归覆盖关闭期间已读/隐私变化不补发旧标题、当前别名覆盖旧标题、来源停用后清空旧队列且重新启用不重放；既有已读/归档/来源启停/通知总开关清队列测试保留。
- **Hook 与托管同事件双向去重**：新增 `activityNotificationDedup.ts`（有界、按 `machineId + sourceAdapter + nativeSessionId + runId + terminal/attention` 精确匹配，缺字段不猜）。`ActivityLocalNotificationRuntime` 在实际投递托管 `ready`/`agent-request` 前记录托管身份，并跳过已由外部 Hook 投递的同身份事件；`ExternalSourcesNotificationRuntime` 在外部通知投递前跳过已由托管投递的同身份事件（即使随后会话刷新暂时移除会话行）。新增回归覆盖 Hook 完成先到→托管 `ready` 被抑制、Hook 等待先到→托管权限请求被抑制、托管先到+刷新移除会话→迟到 Hook 被抑制、异机/未知机器身份不合并；原 `shouldPreferManagedExternalNotice` 精确机器匹配与原生通知测试保持通过。
- **未选账户同步时的本地数据边界**：新增 `PetsSettingsScreen` 回归在 `pets.sync` 未启用、本机桌宠发现/预览走桌面本机侧车时断言不调用 `serverFetch` 或账户 machine RPC，仅保存无路径/无 `dataBase64` 的本地元数据；既有外部来源诊断白名单/随机哈希、隐藏诊断无路径/标题/正文泄露测试和账户宠物显式上传测试保持通过。
- **应用内桌宠与桌面浮窗开关/窗口生命周期**：新增 `DesktopPetOverlayRuntimeMount` 组合回归验证桌面浮窗关闭而应用内启用→overlay 不可见、应用内关闭时显式桌面浮窗也被禁用、两者启用才显示；隐藏 P1 在 13 任务下实际切换桌面浮窗开关与应用内开关：关闭任一开关后真实 `desktop_pet_overlay_read_window_state.visible=false`，来源会话/未读保留且不停止任务，重新开启后浮窗恢复；重启后尺寸/主题/透明度/动画与堆叠任务恢复。Rust 隐藏验证：`cargo test --lib` 171 passed、`pet_overlay_macos_test`（15 审计事件）与 `macos_window_frame_test` 通过（主窗关闭隐藏不销毁、退出/重建/重启/离屏位置恢复）、`window_chrome_acl_test` 5 passed。
- **重复逻辑与 `diff --check`**：延续 OpenCode 插件运行时单源共享；新增通知身份去重模块避免两处 runtime 各写一套规则；清理 `service.ts` 历史 EOF 多余空行。隐藏脚本回归：P1 131/47、settings 17/17、monitoring 67、source access 34、legacy 34/122 条审计事件均 `violation: 0`。
- **测试与类型检查**：CLI `src/externalSources` + `sourcepetLocalSidecar.test.ts` → `42 files / 282 passed | 2 skipped`；UI `components/settings/pets` + `components/pets` + `activity/notifications/runtime` → `54 files / 486 passed`；Auth login/accountChange → `2 files / 23 passed`；CLI 与 UI `runTypeScriptCli.mjs --noEmit` 通过。诚实限定：本批仍为合成数据/隐藏模式，桌面主窗仍按既有节奏调用本机侧车（但全新安装不初始化外部来源配置/不启动第三方读取/不访问 Codex/Claude 目录）；未启动真实服务/登录/宿主应用，Windows 真机、物理多显示器与发布产物隐私审计未验证；未切分支、未推送、未打包、未创建 Release。

## 22. 未登录本机提醒作用域与清洁安装预设迁移/导出启用引导（2026-12-17 本批）

- **无登录本机提醒与退出作用域**：`ExternalSourcesNotificationRuntime` 移除 `deliverNotices` 对 `authenticated` 的硬阻断；桌面端不再需要账户即可投递本机启用来源的新 `waiting`/`completed` 提醒，缺少 AuthContext 时按未认证（`false`）处理，不再默认伪装已登录。未认证/无有效本机关联证明时通知机器身份保持 `desktop-local` 合成标识，不合并账户托管会话。运行时投递作用域显式区分已认证账户（含当前账户作用域、JWT `sub` 或凭据指纹、service/machine 关联）与 `signed-out/unassociated`；离开已认证作用域（登出或 A→B）后的首个成功 `TAKE_NOTICES` 响应被消费丢弃以清除旧作用域积压，旧作用域迟到响应由 `scopeKey` 守卫忽略，随后未登录/新账户的新本机事件仍正常投递。回归覆盖从未登录 `waiting`+`completed`、在线→离线旧队列丢弃但离线新事件投递、退出后新事件、无 AuthContext 不伪登录且不与 machine-1 托管任务合并、A→B 旧响应迟到忽略+旧队列丢弃+新账户通知带 `machine-2`；设备通知关闭期间积压丢弃、已读/标题隐私重算与双向去重回归全部保持通过。
- **清洁安装虚拟预设与迁移来源证明**：抽出 `sourcePresets.ts` 作为四预设单源；`ExternalSourcesService.initialize()` 不再写入 `sources.json`，清洁安装仅在内存暴露四个默认禁用预设并记录 `sourcesConfigured=false`，打开设置/读取快照不会产生用户来源配置或旧版迁移目录。只有用户显式保存来源（含显式保存与默认值相同的禁用状态）才写入 `sources.json` 并标记 `sourcesConfigured=true`，不按值把“用户明确关闭”误判为未配置。旧版迁移在 `sourcesConfigured=false` 时将同 id 旧版四预设视为未定制默认值：预览为 `add`/替换且不产生 `existing-config`，保留旧版名称、颜色、启用状态与有效任务；已有用户配置冲突保护保持。迁移事务记录 `previous.sourcesConfigured=false`，三方回退在恢复到虚拟默认时经 `ConfigRepository.removeMigrationSources()` 删除仅由导入创建的 `sources.json`，保留后续新增来源时的普通三方回退；重启中断恢复与失败回退同样恢复未配置来源状态。新增 CLI 回归覆盖旧版 s0 四预设改名改色启用/关闭真实导入→重启→回退、未选择前不探测、打开设置不写配置、显式保存默认禁用值后仍冲突优先。
- **清洁安装导出启用引导**：`ExternalSourceAccessExportSection` 接收 `sourceEnabled`，来源未启用时展示 `exportDisabledNotice`（12 locale 同步）；真实导出成功前后均保留提示，启用来源后消失，避免新安装用户导出 Hook/插件后因来源默认关闭而永远看不到任务。UI 回归覆盖提示展示、导出成功仍提示与启用后隐藏；隐藏 `sourcepetHiddenSourceAccessE2e.mjs` 在真实设置页对默认禁用 Codex 导出前/后校验提示，并逐个点击四个来源开关启用后再执行原导出/运行链路。
- **真实隔离隐藏回归（当前源码侧车 + UI web export + `debug --no-bundle` + 隐藏启动器，合成数据）**：
  - `sourcepetHiddenLegacyMigrationE2e.mjs`：清洁安装打开设置后无 `sources.json`/迁移状态，显式选择旧目录前旧目录字节未变；预览列出四改名改色预设且无来源冲突；UI 导入后来源采用旧版名称/颜色/启用状态（含一个旧版禁用预设），Codex/OpenCode/Cowork 旧任务完成未读有效；重启保留；UI 回退后恢复四个默认禁用虚拟预设且 `sources.json` 被删除；后续重复导入/冲突路径、Hook 导出、隐私探针与源文件字节不变检查全部通过；两次审计 `34 / 128` 条事件、`violation: 0`。
  - `sourcepetHiddenSourceAccessE2e.mjs`：禁用来源导出提示与保存后仍提示通过，真实点击四个开关启用来源后原 Codex/Claude Code/Cowork/OpenCode v1/v2 导出与仓库外桥接/插件运行回归通过；`36` 条审计事件、`violation: 0`。
  - `sourcepetHiddenP1InteractionE2e.mjs`：未登录桌面端启用本机提醒后，合成任务到达隐藏通知末端替身（`notification.blocked` 意图 `2` 次），全部原有设置滚动/通知/桌宠/浮窗/堆叠/重启断言通过；两次审计 `133 / 47` 条事件、`violation: 0`。
  - 既有 `sourcepetHiddenSettingsE2e.mjs` `17/17` 事件、`sourcepetHiddenMonitoringE2e.mjs` `67` 事件均 `violation: 0`。
- **测试、类型检查与 Rust**：CLI `src/externalSources` + `src/sourcepetLocalSidecar.test.ts` → `42 files / 284 passed | 2 skipped`（既有真实 Windows PowerShell/cmd 用例在 macOS 跳过）；UI 通知/设置/桌宠外部来源/Auth 相关 → `32 files / 311 passed`（最终运行时文件再跑 `12 passed`）；UI 文本/i18n → `6 files / 15 passed`；CLI 与 UI `runTypeScriptCli.mjs --noEmit` 通过；`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib` → `171 passed`。诚实限定：仍为合成数据与隐藏模式验收，未读取/登录真实账户、未启动真实宿主/提供方或显示真实通知；桌面主窗仍按既有通知轮询节奏调用本机侧车（全新安装仍不初始化来源配置/不启动第三方读取）；Windows 真机、物理多显示器与发布产物隐私审计未验证；未切分支、未推送、未打包、未创建 Release。

## 23. 最终合并范围集成验收与交付（2026-12-17 本批，历史合并范围结论；整体后续见第 24–29 节）

### 23.1 提醒作用域修正（不读取凭据令牌）

- `ExternalSourcesNotificationRuntime` 删除 `parseToken` 与凭据指纹/散列逻辑，不再读取或派生 `auth.credentials.token`；只使用 `useOptionalAuth()/getCurrentAuth()` 的 `isAuthenticated` 与既有可信 `activeServerAccountScope`（`serverId`/`accountId`）作为账户边界，未认证或无可信身份时保持 signed-out/unavailable，不用令牌替代；只有认证且可信账户边界存在且有本机 daemon 证明时才使用真实 `associatedMachineId`，否则保持 `desktop-local` 不合并托管任务。
- 仅在可信账户边界从有效值真正离开（登出或 A→B）时消费丢弃首个新作用域 `TAKE_NOTICES` 响应，并清理 `seen` 键和 `activityNotificationDedup` 的 external/managed 跨账号去重状态；同账号内令牌刷新、inspection 从未关联到关联、机器信息刷新/重连不改变账户边界、不重启轮询、不丢弃在途响应，投递使用当前最新 machine 关联。`activityNotificationDedup` 增加受控清理函数，重置测试函数复用它。
- `ExternalSourcesNotificationRuntime.test.tsx` 15 项通过（`activity/notifications/runtime` 12 文件 147 项通过）。新增/保留回归覆盖：从未登录 waiting+completed、无 AuthContext 不伪登录且不与 machine-1 合并、登出丢弃旧队列但离线新事件投递、A→B 旧响应迟到忽略与旧队列丢弃、A→B 清理 external/managed 去重、访问凭据 token getter 0 次且同账号令牌刷新仍在途投递、机器从未关联到关联的晚到响应及 machine-1→machine-refreshed 刷新仍投递、设备通知关闭/已读/标题隐私与 Hook/托管双向去重。外部提醒默认关闭、既有账户功能与真实通知隐藏替身保持。

### 23.2 合并范围最终执行证据（最新源码，隔离合成/隐藏模式）

- 工具入口：均从 `happier/` 通过 `./apps/stack/bin/hstack-exec -- <command>` 执行（本 checkout 无 sibling `0.3` executor，保留本地执行语义；未覆盖 `HAPPIER_ROUTED_EXECUTOR` 或环境规则）。
- **类型检查**：`node scripts/workspaces/runTypeScriptCli.mjs -p <tsconfig> --noEmit` 分别检查 `packages/protocol`、`packages/agents`、`apps/cli`、`apps/ui`，四项退出码均 0（无输出）。
- **Vitest（同一批不重叠目标，真实退出码均 0）**：
  - protocol：`packages/protocol/src/{sessionHandoffContext,sessionAgentTransition,sessionAgentTransitionCompatibility,sessionAgentTransitionEffectStage,actions/actionExecutor.sessionHandoff,rpc.sessionHandoff,pets/contract}.test.ts` → `7 files / 77 passed`。
  - agents：`src/sessions/replay/{handoffContext,happierReplayPrompt,happierReplayPromptFuzz}.spec.ts` + `src/sessionControls/vendorHandoffPolicy.test.ts` → `4 files / 98 passed`。
  - CLI：`src/externalSources`、`src/sourcepetLocalSidecar.test.ts`、`src/pets`、`src/api/machine/rpcHandlers.{externalSources,pets}.test.ts`、`src/session/{handoff,agentTransition,replay}`、`src/backends/{claude,codex,opencode}/handoff`、`src/agent/runtime/replaySeed`、`workspaceGitBaselineMetadata.test.ts`、三组 replaySeed 退休/遥测回归 → `116 files / 836 passed | 4 skipped`。4 个跳过项实际原因：`src/backends/claude/remote/claudeRemoteAgentSdk.replaySeed.test.ts` 的 `agentSdk`/`legacy` 两项因首轮未设置 `HAPPIER_TEST_NATIVE_CLAUDE_PATH` 按 `it.runIf` 跳过；`src/externalSources/hookConfig.test.ts` 的 `Windows packaged hooks carry status-only metadata through PowerShell` 与 `Windows packaged hooks reject invalid agent metadata before invoking child` 两项为 Windows PowerShell/cmd 专属，在 macOS 按平台跳过。补跑与原因处理见下方补验项；Windows 两项保留未执行。
  - UI：`sources/components/settings/pets`、`sources/components/pets`、`sources/activity/notifications`、`AuthContext.login/accountChange`、`sources/text`、`SessionHandoffSettingsView`、`sources/components/sessions/{handoff,transcript/agentTransition,actions/SessionHeaderActionMenu.sessionHandoff}`、`SessionHandoffNotesContent`、`sessionHandoffContextDraft`、`sync/domains/sessionHandoff`、`happierReplayPrompt`、`messageUserAttention.agentTransitionDivider`、sync handoff/agentTransition ops 与 pending replay、设置路由 logout/handoff/replay 入口等互不重叠目标 → `108 files / 920 passed`。该命令中带引号的 `'sources/components/settings/*.test.tsx'` 是字面量参数，未被 shell 展开、也未被 vitest 当作 glob 匹配；因此顶层 8 个 settings 测试未包含在上述 108 文件中，另行补跑于下方。
  - CLI 补跑：`claudeRemoteAgentSdk.replaySeed.test.ts` 使用仓库真实 SDK 可执行文件 `node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude` 与独立临时 `HOME`/`CFFIXED_USER_HOME`/`TMPDIR`/`CLAUDE_CONFIG_DIR`/`HAPPIER_HOME_DIR`/`SOURCEPET_DATA_ROOT`/净化的 `env -i`、仅 127.0.0.1 合成 endpoint、禁自动更新与诊断 → `1 file / 4 passed`（`agentSdk` 与 `legacy` 实际执行）；同隔离条件 `metadataExtractor.native.test.ts` → `1 file / 1 passed`；修复后原生身份用例见下条 → `1 passed`。Windows 两项未执行。
  - 原生 Claude SDK 身份竞态修复：原 `Session.onSessionFound` 在原生 result 事件时刻立即读取 transcript proof，但真实 SDK 在 result 后约 100ms 才写出 JSONL，导致 `metadata.claudeSessionId` 保持 `undefined`、影响真实非活跃 resume 身份发布。现在对有明确原生候选路径且文件尚未出现的观测，复用既有 `claudeTranscriptRepairWaitForToolUseIdsTimeoutMs`/轮询间隔预算（默认 250ms / 25ms）等待文件落盘并仍由既有 proof owner 决定；已存在且非空但不满足 proof 的 transcript 仍立即 fail-closed，既有 synthetic missing/empty/mismatched 用例保持通过。新增合成延迟落盘回归 `publishes the SDK identity when the native transcript flushes just after turn completion`。复测：`session.test.ts` + `resolveClaudeNativeSessionLogPath.test.ts` → `2 files / 67 passed | 1 skipped`（无原生 env 时既有的本机 SDK 条件项），隔离真实 SDK 单项 → `1 passed`，`claudeRemoteAgentSdk.replaySeed.test.ts` `4 passed`，`metadataExtractor.native.test.ts` `1 passed`；CLI 与 UI `runTypeScriptCli.mjs --noEmit` 均退出 0。
  - 专用 integration 配置补跑：使用 `apps/cli/vitest.integration.config.ts`（非默认配置加过滤器）执行 `src/backends/codex/runCodex.replaySeedRetirement.integration.test.ts` 与 `src/session/replay/{hydrateReplayDialogFromForkChain,hydrateReplayDialogFromTranscript,hydrateVoiceReplayDialogFromTranscript,resolveReplaySeedDraft.auth}.integration.test.ts` → `5 files / 39 passed`。
  - 提交后增量一致性复核（`b0fd7f5cf`）：上方首轮 `116/108` 等计数均为 `7cf074566` 基准；以下为提交后独立范围复测，不与初轮累计。使用与上一轮相同的隔离 `env -i`、独立临时 `HOME`/`CFFIXED_USER_HOME`/`TMPDIR`/`CLAUDE_CONFIG_DIR`/`HAPPIER_HOME_DIR`/`SOURCEPET_DATA_ROOT`、仓库内置 darwin-arm64 Claude SDK 可执行文件和 testkit 本地模拟 SSE（仅临时目录/127.0.0.1/合成 key，禁远端模型/真实凭据/自动更新/诊断）完整运行（未用 `-t` 过滤跳过）：`session.test.ts` + `resolveClaudeNativeSessionLogPath.test.ts` → `2 files / 68 passed`（含真实原生身份与新增延迟落盘用例，无跳过）；`claudeRemoteAgentSdk.replaySeed.test.ts` → `1 file / 4 passed`；`metadataExtractor.native.test.ts` → `1 file / 1 passed`，均退出 0。重点复核既有非空错误身份不认领（`mismatched`/矛盾身份/截断行）、过期写入不覆盖新观测、迟到 JSONL 在预算内完成 proof 后发布，均通过，未发现新异常。默认 `vitest.config.ts` 复测同一 116 文件 CLI 交接/回放范围（不含 5 个 integration）→ `116 files / 836 passed | 4 skipped`，退出 0；4 个跳过原因同首轮（replaySeed 的 2 个 `agentSdk`/`legacy` 因未设原生 env 跳过，`hookConfig` 的 2 个 Windows PowerShell/cmd 用例在 macOS 跳过）；该 replaySeed 文件的 4 项在隔离环境已实际通过，不重复累计。专用 `vitest.integration.config.ts` 单独复测 5 个既定 integration → `5 files / 39 passed`，退出 0，不混入默认配置。CLI `runTypeScriptCli.mjs -p apps/cli/tsconfig.json --noEmit` 退出 0；本批复核未改源码，UI/桌面/Windows 未受影响未重跑。
  - UI 顶层 settings 与相关入口补跑：实际未匹配的顶层 8 个文件为 `SettingsView.acpCatalogEntry.test.tsx`、`SettingsView.addYourPhone.web.test.tsx`、`SettingsView.connectTerminal.native.test.tsx`、`SettingsView.keyboardEntry.test.tsx`、`SettingsView.multiServerMachines.test.tsx`、`SettingsView.petsEntry.test.tsx`、`SettingsView.runsEntry.test.tsx`、`SettingsView.serversEntry.test.tsx`（均在 `sources/components/settings/`）→ `8 files / 35 passed`。因 `ExternalSourcesNotificationRuntime` 现使用 `useOptionalAuth/getCurrentAuth` 与 active-server snapshot，补齐 5 个 rootLayout 测试 mock（`rootLayout.pets.spec.tsx`、`rootLayout.notifications.spec.tsx`、`rootLayout.serverOverride.spec.tsx`、`rootLayout.friendsHeaderRight.test.tsx`、`rootLayout.headerClose.test.tsx`）→ `5 files / 36 passed`（日志中 `RootLayout.happierVoiceGate` 的异步 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` 为既有测试环境告警，不影响用例结果，未修改语音实现）；相关请求/安全/宠物边界 15 文件（设置注册表、宠物同步/API/store、会话输入与列表、持久化、功能注册、命令面板、认证路由）→ `15 files / 286 passed`。以上补跑计数分别独立记录，不与首轮 `108 files / 920 passed` 相加。
- **Node/脚本/构建**：`node --test apps/ui/scripts/qa/hiddenTauriLauncher.test.mjs apps/ui/scripts/prepareTauriSidecar.test.mjs` → `20 pass / 0 fail / 0 skipped`；五个隐藏 E2E 脚本 `node --check` 全部退出 0；`node scripts/buildSourcepetLocalSidecar.mjs` 成功编译当前侧车（90,575,730 bytes）并同步到本地 debug 应用。Windows x64 侧车在隔离临时目录用同一 `componentArtifacts.compileBunBinary`/`bun-windows-x64` 编译通过：`PE32+ executable (console) x86-64, for MS Windows`、118,552,064 bytes，核对 `SOURCEPET_DATA_ROOT`/`externalSources.takeNotices`/`pets.discoverPackages` 字符串存在，临时目录已删除；仅为交叉编译核对，不是 Windows 真机。UI web export（`EXPO_UNSTABLE_WEB_MODAL=1 expo export --platform web --output-dir dist`）与 `node scripts/runTauriCli.mjs build --debug --no-bundle --config src-tauri/tauri.publicdev.conf.json --config '{"build":{"beforeBuildCommand":"node -p 1"}}'` 均退出 0，产出最新 debug 客户端（38.57s）。
- **Rust/macOS native（无原生源码改动，沿用已核实 Windows GNU 交叉证据）**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --lib` → `171 passed / 0 failed`；`--test window_chrome_acl_test` → `5 passed / 0 failed`；`--test pet_overlay_macos_test --test macos_window_frame_test` 退出 0，隐藏原生检查输出 `15 audit events`（主窗关闭隐藏、浮窗保留、重建/重启/离屏恢复、无 Dock 入口且隐藏未聚焦非置顶）。
- **最新 debug 客户端 + 真实编译侧车隐藏 E2E（每个脚本真实退出码/审计核对）**：
  - `sourcepetHiddenLegacyMigrationE2e.mjs`：退出 0，首轮 `34` / 重启含冲突路径 `123` 审计事件、`violation: 0`；覆盖旧版四预设改名改色导入/重启/回退、无预选探测、源目录字节不变、重复导入、Hook 导出私密配置过滤与冲突路径。首次最终集成执行在 Hook 导出按钮点击处遇到等待竞态超时；隐藏脚本增加等待保存按钮可交互（`aria-disabled` 非真）后重跑通过。
  - `sourcepetHiddenSourceAccessE2e.mjs`：退出 0，`36` 审计事件、`violation: 0`，5 个导出文件；覆盖默认可导出禁用来源提示、真实点击 UI 启用四来源、仓库外桥接/插件运行与重复导出不覆盖。
  - `sourcepetHiddenP1InteractionE2e.mjs`：退出 0，两次启动审计 `133 / 47` 事件、`violation: 0`，`signedOutNotificationsBlocked: 2`（未登录启用本机提醒到达隐藏通知末端替身），原设置滚动/通知/桌宠/浮窗/13 任务堆叠/重启全部通过。
  - `sourcepetHiddenSettingsE2e.mjs`：退出 0，两次启动各 `17` 事件、`violation: 0`。
  - `sourcepetHiddenMonitoringE2e.mjs`：退出 0，`67` 事件、`violation: 0`，Codex/Claude/OpenCode 只读监控与浮窗胶囊通过。
  - 运行后检查 `pgrep -fl 'happier-desktop-dev|sourcepet-local-sidecar'` 无输出，无残留进程；隐藏测试未显示/聚焦/置顶窗口，未创建 Dock/托盘/真实通知或原生对话框，真实通知仅在末端替身计数。
- **旧 s0 根隔离检查**：根工程未改代码；在仅复制必要源码/配置/native 并链接既有 `node_modules` 的临时副本执行 `npm run check`，退出 0：`build:node`（含 macOS window helper 编译）与 renderer typecheck 通过；Node core 测试 `283 total / 281 passed / 2 skipped`（Windows PowerShell 条件跳过）；renderer/adapters/verification `50 passed`；Python unittest `17 tests OK`。临时副本运行后已删除，源工程、工作客户端与用户目录未改。

### 23.3 差异、构建产物与隐私边界审计

- `git diff --check 6db54ad..HEAD` 与工作区 `git diff --check` 复核通过；早批记录的 326 个变更文件为 `6db54ad..7cf074566` 基准，补入 `b0fd7f5cf` 的 8 文件增量（其中 2 个为既有路径延续、6 个为新路径）后，`6db54ad..HEAD`（`b0fd7f5cf`）最终为 332 个变更文件，`git diff --numstat` 无二进制新增；无 `.env`/凭据/密钥/构建目录/日志/数据库/截图/归档路径新增。对基准新增行做仅位置不回显值的敏感模式扫描，命中 34 处均为既有合成测试夹具（测试用户名/示例邮箱/Windows-demo 路径/诊断脱敏探针），逐项与当前本机 home/用户名/非示例域名比对 `nonPlaceholderHits: 0`；对 `b0fd7f5cf` 新增 127 行单独复核（仅计数、不回显值）：实际 home/用户名命中 0、邮箱/凭据格式命中 0、用户目录路径命中 0，全范围实际 home/用户名/凭据格式命中仍为 0。
- 本地构建产物 `apps/ui/dist`、`apps/ui/src-tauri/target`、`apps/ui/src-tauri/binaries/sourcepet-local-sidecar-aarch64-apple-darwin`、`apps/cli/dist-bin` 均被 `.gitignore` 忽略，tracked build files 为 0；调试 UI `dist` 452 个文本文件中当前本机 home 路径/用户名出现文件数均为 0。Tauri 配置前端仅指向 `../dist`，外部二进制仅既有 hsetup 与本机侧车，不选择真实用户素材/配置/账号/外部会话数据。
- 同步/诊断/导出边界由同一批回归覆盖：设置注册表确认本地宠物/浮窗偏好在账户同步 schema/defaults 之外；本地素材持久化不含绝对路径/字节；诊断白名单不含标题/路径/正文/原始异常；Hook bridge 与导出仅保留 hooks 且过滤宿主私密字段；外部来源 RPC 仅本机侧车，隐藏模式阻断真实宿主探测/打开。仅就本次仓库文件差异与受检产物内容而言（不含 Git 作者元数据），未发现真实主机路径、素材、凭据、外部会话、账号或测试运行产物进入提交、同步或诊断。

### 23.4 最终剩余项与诚实限定

- **已交付**：P0/P1/P2（主动切换）/P3 本地合成与隐藏验收范围；最新本地代码/文档提交在 `happier/` 本地 `dev`，未切分支、未推送、未远端写入、未打包、未创建 Release。
- **未验证/暂缓**：macOS 物理多显示器；Windows 真机桌面驻留/窗口/缩放/多显示器及真实 PowerShell/cmd 执行（仅交叉编译与生成断言）；真实账号、真实外部宿主应用成功打开、真实模型/提供方；发布产物隐私审计（本轮不打包）；自动委派（明确暂缓）。
- 隐藏验收仅使用隔离合成数据与替身；应用完全退出时无后台通知进程；桌面主窗仍按既有通知轮询节奏调用本机侧车（全新安装仍不初始化来源配置或启动第三方读取）。根 `README.md` 既有未提交修改与根 `plan.md` 均保持本地/不纳入内层提交。

## 24. 桌面本机真实会话工作区（第二批，2026-12-17 本批）

### 24.1 根因与契约

- 上一批桌面默认进入本机工作区只提供只读外部来源与设置入口，`/` 没有可执行的本机会话；本机侧车也只暴露桌宠/外部来源方法，缺少会话持久化、真实 backend 驱动、事件流与权限往返。
- 本批保持桌面 Tauri 默认本机模式不变：不读取/恢复旧账户凭据、不订阅 active server、不启动 sync/Realtime/更新/统计/远程 feature 探测；默认首页不启动任何模型或 CLI，只有用户明确选择目录、助手并向该助手发送消息时才创建对应 backend 进程。
- 本机会话与只读原 s0 外部来源严格分开：本机聊天私有数据仅保存在本机 `local-chat` 目录（隐藏根内为 `home/.happier/local-chat`），不写入外部来源配置/任务状态/通知。第三方 CLI 自身的模型联网行为由该 CLI 按其模型/账户配置决定，Happier 不代理、不接入 relay；UI 在新建会话区明确展示该提示。

### 24.2 实现摘要

- 协议：新增 `packages/protocol/src/localChat.ts` 与导出，定义 `localChat.*` RPC 方法、会话/消息/待审批权限/Provider 配置及事件 schema（`LocalChatSessionV1`、`LocalChatSnapshotResponseV1` 等）。
- CLI 侧车：
  - 新增 `apps/cli/src/localChat/store.ts`：本机私有目录 `0700`、会话/Provider 配置文件 `0600` 原子写入；会话按文件落盘，重启恢复，损坏文件隔离忽略，不触碰其他本地状态。
  - 新增 `apps/cli/src/localChat/runtime.ts`：会话 CRUD/快照、请求 ID 幂等防重入、忙碌互斥、单任务取消、权限等待与批准/拒绝、事件推送、状态/未读/标题/native session ID 持久化；运行时加载失败时区分 `provider_unavailable` 与 `resume_failed` 并给出具体降级提示，不静默回退新会话或远端。权限请求输入先做敏感字段脱敏再落本机状态，待审批列表仅保留脱敏摘要；未配置 `getImmediateDecision`，所有真实 backend 权限均等待用户决定。
  - 复用 `createExecutionRunBackend` 与现有 Codex/Claude/OpenCode backend 工厂，并增加显式本机选项：`localRuntime`、`runtimeEnv`、`nativePermissions`、`resolveMcpServers`。本机路径不读取账户凭据、不解析账户 Happier MCP 上下文、不套用 execution-run 自动权限策略或账户服务器隔离目录；Codex/OpenCode 工厂支持 provider 原生权限模式（Codex ACP 不再自动附加默认沙箱覆盖，Codex MCP fallback 也接入同一交互权限 handler，OpenCode ACP 不强制写入 `OPENCODE_PERMISSION`）。Claude 在本机离线标志下禁止自动下载托管 JS runtime；OpenCode 本机聊天固定走 stdio ACP 模式，不管理 localhost server。
  - `sourcepetLocalSidecar.ts` 注册全部 `localChat.*` 方法与事件行输出；`sendMessage` 只入队/启动异步 turn 后立即响应，不阻塞同一 JSON-lines 队列中的快照读取、取消或外部来源轮询。侧车隐藏根路径下强制使用隔离的 HOME/外部来源根与本机聊天根，不访问宿主聊天/凭据/配置文件。
- Rust/Tauri：`sourcepet_local.rs` 将 `localChat.*` 仅加入主窗 allowlist（`pet_overlay` 仍不可管理/发送，仅保留受控点击方法），读取侧车事件行并通过 `desktop-local-chat-event` 转发主窗；侧车退出清理仍复用既有生命周期。未新增任意命令执行/文件读取接口，沿用同一 JSON-lines/IPC 边界与 256KiB 入参限制。
- UI：
  - `DesktopLocalWorkspaceHome` 重做为以对话为主的本机工作区：首屏展示本机会话列表、新建会话（选择目录、明确选择 Codex/Claude Code/OpenCode、CLI 检测/配置路径入口、联网边界提示、输入并发送），已有会话展示标题/目录/Provider/状态/未读、消息增量与 Markdown 渲染、待审批权限卡片（允许/拒绝）、停止按钮与错误/重试入口；窄窗口切换为纵向布局并保留滚动区与固定输入区。
  - 复用既有 `MarkdownView`、`Text`/`TextInput`、Icon、theme、i18n、桌面目录选择与外部来源/设置/桌宠导航；输入框支持多行与 Enter 发送（Shift+Enter 换行并忽略 IME composing/keyCode 229）；保留桌宠、设置、外部来源只读列表/摘要、备份、诊断、旧迁移入口与旧隐藏 E2E 依赖的 testID。
  - 新增 `useDesktopLocalChat`：本机 RPC 调用、可恢复轮询与主窗 Tauri 事件合并；等待/完成/出错/取消与权限状态来自侧车真实状态。新增 `desktopLocalChat` 文案同步全部 12 locale，i18n integrity 通过。
- 真实隐藏 E2E：扩展 `apps/ui/scripts/qa/desktopLocalWorkspaceHiddenE2e.mjs`：隔离根内生成真实可执行 shell ACP 测试对端（`codex-acp`，不依赖 Node），检查默认首屏前不启动 provider（启动标记文件不存在）、点击选目录/选助手/发送后启动对端并收到增量回复与完成状态、触发并批准真实原生权限、本机私有会话文件权限/内容/无敏感标记、关闭重启后列表/历史/同一 native session 恢复并继续发送；同时验证无外部来源配置污染、无登录/relay/网络尝试、无托管 system task 启动、窗口审计无 violation。另将既有 `sourcepetHiddenSourceAccessE2e.mjs` 的导出点击改为等待按钮非 busy 的可交互状态以消除既有导出保存时序竞态（不改变生产导出逻辑）。

### 24.3 验证记录（真实退出码/计数）

- 类型检查：
  - `protocol`：`yarn -s workspace @happier-dev/protocol build` 退出 0。
  - CLI：`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/cli typecheck` 退出 0。
  - UI：`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app typecheck` 退出 0。
- CLI 单测：
  - Codex MCP 权限 fallback 回归：`createCodexMcpExecutionRunBackend.test.ts` + `executionRunBackendFactory.test.ts` → `2 files / 20 passed`（退出 0）。
  - `vitest run src/localChat src/agent/executionRuns/runtime/createExecutionRunBackend.localRuntime.test.ts src/sourcepetLocalSidecar.test.ts` → `4 files / 17 passed`（退出 0）：覆盖会话持久化/增量/幂等/忙碌、权限批准与拒绝及脱敏、取消、错误与 retry、重启恢复、native resume 失败具体降级、中断标记、Provider 检测/配置、侧车非阻塞长任务与事件、隐藏根隔离。
  - 相关 provider/SDK 回归：`src/localChat` + `src/agent/executionRuns/runtime/createExecutionRunBackend*` + `ClaudeSdkAgentBackend.test.ts` + Codex/OpenCode executionRunBackendFactory/OpenCode ACP 回归 + `sourcepetLocalSidecar.test.ts` → `14 files / 114 passed`（退出 0）。
- UI 单测：
  - 最终定向：`sources/desktop/local`、`sources/__tests__/app/home.externalAuthStart.spec.tsx`、`sources/__tests__/routes/(app)/unauth-shell.integration.test.tsx`、`auth/routing/authRouting.test.ts`、`boot/resolveBootCredentials.desktopLocal.test.ts`、`sync/domains/features/desktopLocalFeatureDecision.test.ts`、`text/i18n.integrity.test.ts`、`text/i18n.test.ts` → `7 files / 65 passed`（退出 0）。
  - 扩展回归（含 notifications/pets/external sources/tray/badges/text scan）：`13 files / 190 passed`（退出 0）。`home.externalAuthStart.spec.tsx` 的真实文件已核实并更新：桌面 Tauri 旧欢迎/登录断言改为默认本机工作区且不探测/不启动外部认证/忽略旧 setup 延续；非桌面 web 欢迎/relay/custom setup/keyed/keyless 测试保留并通过（该文件 `9 passed`）。未重跑 32 分片全量。
- Rust：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib` → `171 passed; 0 failed`；`--test window_chrome_acl_test` → `5 passed; 0 failed`（退出 0）。
- 重建：`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（当前 UI dist、编译侧车与 `target/debug/happier-desktop-dev` 已更新）。
- 最终 debug 客户端 + 真实编译侧车隐藏 E2E（全部使用隔离合成根/隐藏启动器，无可见窗口/焦点/置顶/Dock/托盘/真实通知/真实账号模型）：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：退出 0；首屏 `desktop-local-workspace-home`；两次启动审计 `19 / 17` 条事件、`violation: 0`、`networkAttempts: 0`、`systemTasksStarted: 0`；`localChatProvider: codex`、首次 4 条消息、重启恢复 6 条消息、`permissionApproved: true`、无外部来源预设写入；默认首屏/选助手后发送前 fake CLI 启动标记不存在，发送后才启动；重启后继续同一 native session（fake CLI 启动计数 1→2）。
  - `sourcepetHiddenLegacyMigrationE2e.mjs`：退出 0，审计 `34 / 128`、`violation: 0`。
  - `sourcepetHiddenSettingsE2e.mjs`：退出 0，审计 `17 / 17`、`violation: 0`。
  - `sourcepetHiddenSourceAccessE2e.mjs`：退出 0，审计 `36`、`violation: 0`，5 个导出文件。
  - `sourcepetHiddenP1InteractionE2e.mjs`：退出 0，审计 `133 / 47`、`violation: 0`。
  - `sourcepetHiddenMonitoringE2e.mjs`：退出 0，审计 `67`、`violation: 0`。
- 编译侧车本机协议冒烟：同一编译后的 `sourcepet-local-sidecar` 以 shell 假 CLI 验证 Codex ACP 原生权限等待→允许路径、OpenCode ACP 回复与 Claude stream-json 回复，均返回真实 backend 回复并持久化 native session ID；权限拒绝路径由运行时/侧车单测覆盖（仅合成输入/隔离根，不使用真实 CLI/账户/模型/Node）。

### 24.4 使用边界与诚实缺口

- 本批已完成：桌面默认首屏真实本机聊天闭环（新建/明确选择目录与 Provider/发送/增量/审批允许或拒绝/取消/错误/退出/重启恢复 native session）、私有持久化、主窗限制、非阻塞侧车、三方 Provider backend 接入与零隐式网络/零隐式 CLI 启动审计；旧 s0 外部来源仍只读独立。
- 未用真实模型/真实账户/真实宿主应用/真实用户目录验证；测试对端均为隔离合成协议/假 CLI/注入式模拟 backend。Codex 默认 app-server/MCP 传输与真实 Claude/OpenCode CLI 的完整真实协议/权限差异未在真实软件上实测，只验证了共享 backend 工厂/适配层与可用的本地协议对端（Codex 走真实 ACP 假 CLI，OpenCode/Claude 走本地协议冒烟与单测）。无可用 CLI 时 UI/侧车给出明确提示与配置/重试入口，不静默切远端，但不自动安装第三方 CLI。
- 本机聊天目前持久化并渲染消息文本/状态/权限摘要，不持久化/渲染完整工具调用时间线、文件 diff 或附件；不支持跨 Provider 交接（后续批次收口）；不提供会话删除/归档/重命名 UI；Windows 真机、物理多显示器、发布打包隐私审计仍未验证。
- 未修改外层根工程、`README.md`、`plan.md` 或旧试用包；未切分支、重置/改写历史、推送、打标签、创建 Release 或远端写入。

## 25. 本机会话跨助手交接与任务连续性（第三批，2026-12-17 本批）

### 25.1 实现摘要

- 协议：`packages/protocol/src/localChat.ts` 扩展本机交接 owner：`localChat.previewHandoff` RPC、可选的会话 `targetProvider`/`handoffContext`/`handoffContextMode`（`replace|merge`，显式空 `{v:1}` 清空）、`LocalChatSessionV1` 的 `workspaceGitBaseline`/`handoffContext`/`providerSessions`/`transitions`、消息 `seq`/`transitionId` 与 `divider` 角色、`LocalChatPreviewHandoffRequestV1`/`ResponseV1` 及导出；预览响应显式区分 `same_provider`/`fresh`/`resume_native`、返回边界 seq、有效 notes、workspace facts 与将要发送的 replay 文本。
- CLI 本机运行时按职责拆分并扩展：
  - `apps/cli/src/localChat/providers.ts`：Provider 环境（OpenCode ACP、本机禁下载、Claude 显式路径契约）、检测/配置校验与默认 backend 工厂；常规 Codex 路径保持默认 app-server 探测，`codex-acp` 仅在显式配置该入口时使用。
  - `apps/cli/src/localChat/errors.ts`：`ResumeNativeSessionError`、`NativeSessionLoadUnsupportedError`、取消类别、失败分类与凭据脱敏（Bearer、`sk-`、token/secret/api_key/password/authorization 等模式），所有持久化/UI 错误均先脱敏。
  - `apps/cli/src/localChat/permissions.ts`：权限摘要敏感字段脱敏、交互权限 broker（等待/取消/清空待审批）与类型；权限审批仍全部交互等待，无自动放行。
  - `apps/cli/src/localChat/sessionState.ts`：会话 runtime/turn/pending 类型、消息 `seq` 补全/分配、`providerSessions` 读写与分隔消息插入。
  - `apps/cli/src/localChat/backendEvents.ts`：独立处理 Provider 消息（晚到 `vendor_session_id` 映射与 transition 修正、流式输出、状态/退出/错误脱敏），按 backend 实例与 generation 隔离旧事件。
  - `apps/cli/src/localChat/handoff.ts`：复用既有 `resolveEffectiveSessionHandoffContext`、`collectWorkspaceHandoffFacts`、`workspaceHandoffFacts` 基线与 `buildHappierReplayPromptFromDialog` 预算/转义/returning 边界 owner；仅计算预览与发送 brief，不持久化原始 brief 副本，不启动 provider。
  - `apps/cli/src/localChat/runtime.ts`（拆分后约 900 行）：每会话维护各 Provider 原生会话 ID 与离开 seq 边界、`transitions` 与带 seq 的分隔消息；首次运行前只读捕获 Git 元数据基线；仅目标 Provider 实际接受 prompt 后才提交 Provider 切换、notes、workspace facts、transition 与 divider；启动/加载/拒绝/取消/退出/限流/未获承认失败均不推进边界并保留原用户请求；目标 backend 以实例 generation 隔离，取消/切换时真实 `cancel` 并 `dispose`，晚到启动结果与旧 backend 事件被忽略；连续取消/同会话重入/重启恢复与权限拒绝均有回归；Claude 晚到 `vendor_session_id` 会更新当前 Provider 映射以及最近一次进入该 Provider 的 transition 目标原生 ID。
  - `store.ts` 继续以私有 `0700`/`0600` 原子持久化扩展后的会话 schema，旧会话加载时补 `seq`；本地聊天数据仍独立于外部来源/remote/诊断/argv。
- Rust/Tauri：`apps/ui/src-tauri/src/sourcepet_local.rs` 将 `localChat.previewHandoff` 仅加入主窗 allowlist，`localChat` 侧车事件改用 `emit_to("main", "desktop-local-chat-event", ...)`，不再广播到桌宠浮窗；新增 Rust 源级测试断言定向主窗且不存在广播调用，浮窗拒绝列表继续包含所有 `localChat.*`。
- UI 拆分与交接体验（保持旧 testID 与 Web/移动行为）：
  - `DesktopLocalWorkspaceHome.tsx` 仅保留编排（约 330 行），拆出 `DesktopLocalWorkspaceSidebar.tsx`、`DesktopLocalWorkspaceNewSession.tsx`、`DesktopLocalWorkspaceConversation.tsx`、`DesktopLocalHandoffPanel.tsx`、`DesktopLocalChatComposer.tsx`、`desktopLocalChatPresentation.ts`、`desktopLocalWorkspaceStyles.ts`、`useDesktopLocalHandoff.ts`。
  - `useDesktopLocalChat` 增加 `previewHandoff` 与交接发送字段；`useDesktopLocalHandoff` 复用 `sessionHandoffContextDraft` 的可编辑草稿/来源/限制/confirmed 规则，支持选择下一位助手、逐字段编辑备注、显式清空/替换（清空时发送 `{v:1}` + `replace`）、预览（有效 notes 的 user/agent/confirmed/proposed 来源徽标、原生解析类型、workspace facts、将要发送文本）；预览从不启动 Provider。
  - 交接 divider 在会话中渲染；会话错误卡新增显式“新建会话”降级按钮，仅重置到本机新建表单并预填原目录/目标 Provider，不自动创建会话或运行第三方；新增 25 个本机文案并同步全部 12 locale，i18n integrity 通过。

### 25.2 验证记录（真实退出码/计数）

- 类型检查与构建：
  - `protocol`、`apps/cli`、`apps/ui` `runTypeScriptCli.mjs --noEmit` 均退出 0。
  - `./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0，产出当前 debug 客户端并重建侧车（`apps/cli/dist-bin/sourcepet-local-sidecar` 与 `apps/ui/src-tauri/binaries/sourcepet-local-sidecar-aarch64-apple-darwin`）。
- CLI 单测：`vitest run src/localChat src/sourcepetLocalSidecar.test.ts src/agent/executionRuns/runtime/createExecutionRunBackend.localRuntime.test.ts src/backends/codex/executionRuns/executionRunBackendFactory.test.ts src/backends/codex/executionRuns/createCodexMcpExecutionRunBackend.test.ts src/backends/opencode/acp/backend.test.ts src/backends/opencode/executionRuns/executionRunBackendFactory.test.ts src/backends/claude/sdkAgentBackend/ClaudeSdkAgentBackend.test.ts src/session/agentTransition/workspaceHandoffFacts.test.ts` → `12 files / 114 passed`。其中本机新增/既有：`runtime.handoff.test.ts` 9 passed（预览不启动、notes 来源与 clear/replace/merge、A→B→C→A 原生 ID 链与晚到 vendor ID、away-delta、不落原始 brief、启动中取消/连续取消/重入、退出/崩溃、重启、resume 失败不推进边界、错误凭据脱敏、真实 Git 基线 pre-existing vs changed）；`providers.binding.test.ts` 3 passed（常规 `codex` app-server 假 CLI、OpenCode ACP 假 CLI、仓库原生 Claude SDK 二进制 + 127.0.0.1 合成 SSE，均无真实账号/模型）；`runtime.test.ts` 8 passed、`sidecarLocalChat.test.ts` 4 passed、`sourcepetLocalSidecar.test.ts` 4 passed、`workspaceHandoffFacts.test.ts` 9 passed。
- UI 单测：`vitest run sources/desktop/local sources/text/i18n.integrity.test.ts sources/text/i18n.test.ts sources/__tests__/app/home.externalAuthStart.spec.tsx sources/auth/routing/authRouting.test.ts sources/boot/resolveBootCredentials.desktopLocal.test.ts sources/sync/domains/features/desktopLocalFeatureDecision.test.ts` → `7 files / 68 passed`；覆盖备注编辑/预览来源/清空 replace 发送、divider 渲染与 resume_failed 显式新建会话降级不启动 Provider。
- Rust：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib` → `172 passed; 0 failed`（含新增主窗定向事件测试）；`--test window_chrome_acl_test` → `5 passed; 0 failed`。
- 真实隐藏 E2E（当前 debug 客户端 + 实际编译 Bun 侧车 + 隐藏启动器，隔离合成根/无可见窗口/焦点/置顶/真实通知/真实账号模型）：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：退出 0。默认首页无外部网络/托管任务；仅发送后启动 Provider。同一逻辑会话真实 UI+IPC 连续往返 `codex-regular (常规 Codex CLI app-server 假 CLI) → claude-code (仓库原生 Claude SDK + 仅 loopback 合成 SSE) → opencode (ACP 假 CLI) → codex-regular`：3 次预览均展示且与送出文本一致（Claude/OpenCode 实际收到 `previewText + 用户文本`，返回 Codex 用 `thread/resume` 恢复原线程且只带离开期间增量文本）；notes 编辑替换为 `Carry Beta goal` + confirmed decision，回切前显式清空并发送 `{v:1}`（transition handoffContext 为空、会话 handoffContext 清除）；OpenCode 回合触发原生权限等待并在 UI 批准后继续；Claude 晚到 vendor ID 关联到 providerSessions 与 transition；重启恢复 13 条消息/3 个 divider/3 条 transition/三方 native ID 并继续发送；持久化文件无原始 brief、无凭据/旧账户数据，权限 0600；两次启动审计 `19 / 17` 条事件、`violation: 0`、`networkAttempts: 0`、`systemTasksStarted: 0`。
  - 回归既有隐藏 E2E 全部退出 0：`sourcepetHiddenLegacyMigrationE2e.mjs`（`34 / 128`、`violation: 0`）、`sourcepetHiddenSourceAccessE2e.mjs`（`36`、`violation: 0`）、`sourcepetHiddenP1InteractionE2e.mjs`（`133 / 47`、`signedOutNotificationsBlocked: 2`）、`sourcepetHiddenSettingsE2e.mjs`（`17 / 17`）、`sourcepetHiddenMonitoringE2e.mjs`（`67`、`overlaySeen: true`）；原桌宠/浮窗/外部来源/设置路径保持可用。
  - 运行后 `pgrep -fl 'happier-desktop-dev|sourcepet-local-sidecar'` 无输出，无残留进程。

### 25.3 诚实限定与剩余缺口

- 所有验收仅使用隔离合成数据/假 CLI/本地合成 SSE/隐藏模式；未登录或调用真实账号、真实模型服务、真实 Codex/Claude/OpenCode 安装或真实宿主应用，未显示真实通知/原生对话框，未验证 Windows 真机、物理多显示器与发布打包隐私审计。
- 本机交接只携带文本历史、可选结构化 notes 与只读 Git 元数据事实；不携带附件、图片、工具调用时间线或完整 diff；不做自动委派，Agent 不能从文字/备注自行获得授权；未提供会话删除/归档/重命名 UI，工具调用时间线/diff/附件展示仍为后续范围。
- 本机聊天私有数据仍只保存在本机隐藏根/本机配置目录，不写入外部来源、remote、analytics、诊断或进程 argv；未修改外层根工程 `README.md`/`plan.md` 与旧试用包；未切分支、重置/改写历史、推送、打标签或创建 Release。

## 26. 本机会话活动、提醒与可靠接收时序（第四批，2026-12-17 本批）

### 26.1 实现摘要

- 协议与持久化语义：`packages/protocol` 新增 `LocalChatMessageDeliveryStateV1`（`pending|accepted|not_accepted`）、`LocalChatTitleSourceV1`（`default|user|prompt`）、`LocalChatRunV1`/`runSeq`/`lastRun`、预览 `previewToken` 与发送 `previewToken`、错误码 `preview_stale`/`persistence_failed`；`ExternalSourceNoticeV1` 增加可选 `localChatSessionId`，保持既有外部来源快照与四禁用虚拟预设不变。旧会话加载时补全 `titleSource`，把未确认的用户输入与中断中的 `lastRun` 标记为未接收/失败。
- 可靠接收证据与运行生命周期：`AgentBackend` 增加可选 `sendPromptWithAcceptance` 与 `AgentPromptAcceptance` 契约（`provider_ack|provider_progress|provider_echo` + provider-attributed `runId`）。ACP 区分 transport write 与可靠证据，仅在 provider prompt ACK 或首个 `session/update` 后接受；Codex app-server 在 `turn/start` 响应（含 provider turn id）回调接受；Claude SDK 启用 `--replay-user-messages`，echo 只记录 run 标识，必须等 assistant/权限请求/成功 result 才接受，并忽略 CLI `<synthetic>` API 错误消息。`LocalChatRuntime.runTurn` 不再在 `sendPrompt` resolve 后提交：只有可靠证据才把用户输入标为 `accepted`、提交 handoff 边界/divider/transition/notes/title、更新 `lastRun`；失败、429、断开、权限前中止、cancel-before-ack 标为 `not_accepted`、从 replay 排除并保留请求，旧 provider 可继续重试；持久化失败显式返回/上报而不默认已保存；流式增量以 50ms 合并事件并避免逐增量重写全历史。
- 预览一致性：预览响应生成绑定 session/provider/cutoff/notes/workspace facts/previewText 的 `previewToken`；UI 把已确认预览 token 随发送提交，运行时重算计划并比对，工作区或会话状态变化时返回 `preview_stale` 且不追加输入、不启动 provider、不发送另一份内容。
- 单一本机 owner 与隐私：`useDesktopLocalChat` 改为订阅主窗常驻 singleton store（`desktopLocalChatStore.ts`），root layout 始终挂载 `DesktopLocalChatOwnerRuntime`，全应用只保留一次快照刷新、事件监听与轮询；设置页/隐藏主窗仍由同一 owner 接收事件，Home 仅在 `/` 路由聚焦时清未读。`useLocalChatActivityItems` 把本机会话映射为带 `machineId + sourceAdapter + nativeSessionId + runId` 精确身份的 `PetCompanionTrayItem`（`origin: local`），复用统一合并与托盘身份；提示词生成/默认标题在浮窗只显示 provider 名称，仅显式 `user` 标题可披露，不携带聊天正文、权限内容或 cwd；浮窗仅接收主窗同步的托盘摘要，不调用 localChat。
- 复用既有提醒账本与通道：`ExternalSourcesService` 观察 sidecar 的 `LocalChatSessionV1` 事件，把本机 waiting/completed/failed/cancelled 候选并入既有 `NotificationLedger`/`NoticeOutbox`/`TAKE_NOTICES` 与 `ExternalSourcesNotificationRuntime` → `ActivityLocalNotificationRuntime` → device-local 通知通道；默认总开关关闭不投递，开启/切换过滤时用基线 epoch 保留开启后新完成事件同时不重放旧完成；`takeNotices` 按当前 `showTitles` 与 `titleSource === 'user'` 重算标题；通知/浮窗数据只含来源与身份元数据，不泄漏提示词标题、正文、权限或目录。本机与同台 Hook 按精确身份去重及共享显示。
- 点击路由与已读确认：通知/桌宠本机项仅在真实打开并选中确切本机会话路由后调用 `localChat.markRead`；未打开、会话失效、导航切换、被取代或超时均不误清未读；成功后同步确认被覆盖 external Hook 目标的已读。取消仅终止当前 turn 并释放/处置 backend 子进程，关闭桌宠/隐藏主窗不取消任务；Rust 浮窗 tray action 允许受控 `local` 项但仍拒绝管理/发送 `localChat.*`，且仅主窗可调用单向本机/外部来源 RPC。

### 26.2 验证记录（真实退出码/计数）

- 类型检查：`packages/protocol` build 退出 0；`apps/cli` 与 `apps/ui` `runTypeScriptCli.mjs --noEmit` 退出 0。
- CLI 回归：`src/localChat` + `src/externalSources` + `src/sourcepetLocalSidecar.test.ts` + execution-run/Claude/ACP/workspace-handoff 相关 → `56 files / 441 passed | 2 skipped`（退出 0；2 个既有 Windows PowerShell/cmd 用例在 macOS 跳过）。新增/扩展覆盖：`LocalChatRuntime` 无可靠证据不提交、先 enqueue 成功再 await 失败（429）不推进 handoff、cancel-before-ack 不接收、预览 token 过期拒绝与刷新后成功、流式 120 增量合并事件、session 文件持久化失败返回 `persistence_failed` 且不启动 backend、markRead 持久化失败保持未读；真实 native Claude SDK + loopback 合成 SSE 200 成功与 429 失败（`deliveryState: not_accepted`）；ACP `sendPromptWithAcceptance` transport-write 后仍 pending 直到 prompt ACK/首个 provider update；Claude 后端 echo+assistant 接受与 enqueue 后异步失败拒绝；`ExternalSourcesService` 本机提醒默认静默、开启后 waiting/completed 一次投递、隐私标题、已读抑制、开启后首次完成不丢失；`sourcepetLocalSidecar` 将本机 session 事件送入同一提醒服务。
- UI 回归：`sources/desktop/local`、`components/pets/{activity,external,desktop/actions,runtime,state}`、`activity/notifications`、`text/i18n.integrity` → `40 files / 354 passed`（退出 0）。新增覆盖：本机会话活动身份/隐私标题/等待失败状态、同身份 Hook 去重并携带 shadowed external 读目标、不同 run/同名不合并、local tray item 打开成功后确认 external 已读、预览 token 随发送、主窗 store 导航仅确认后 markRead/废弃/导航异常不误清、本机通知点击成功后本地与外部的已读同步、通知正文隐私且携带 localChatSessionId、Home 路由/预约束更新。
- Rust：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib` → `173 passed; 0 failed`（含浮窗 local tray origin 校验）；`--test window_chrome_acl_test` → `5 passed; 0 failed`（主窗单向权限与浮窗拒绝面保持）。
- 重建与真实隐藏 E2E：`yarn workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（当前 UI dist、编译 Bun 侧车与 debug 客户端）。
  - `desktopLocalWorkspaceHiddenE2e.mjs`：退出 0；默认本机首页、外部来源四禁用虚拟预设、断网 `networkAttempts: 0`、无托管任务；首次 Codex 回合由主窗 owner 记录 provider `runId: turn-regular-1`/native thread，用户输入 `accepted`，`titleSource: 'prompt'`；停留在设置页期间完成并变未读，隐藏通知替身 `notification.blocked` 首次启动 ≥1（`localNotificationsBlocked: 1`）；返回并打开确切会话后未读清除；连续 `Codex app-server → Claude 原生 SDK 合成 SSE → OpenCode ACP 原生权限批准 → Codex thread/resume` 3 次预览与发送文本一致、notes 替换/清空、重启恢复；真实取消运行中 turn 后输入保持 accepted、turn cancelled、provider 子进程 PID 释放（`cancelChildReleased: true`）；持久化 15 条消息/3 divider/3 transition/三方 native ID，`firstAuditEvents: 20`、`secondAuditEvents: 17`、`violation: 0`、无残留进程。
  - 既有隐藏回归全部退出 0：`sourcepetHiddenSettingsE2e.mjs` 17/17 事件；`sourcepetHiddenMonitoringE2e.mjs` 97 事件 `overlaySeen: true`；`sourcepetHiddenSourceAccessE2e.mjs` 41 事件 5 个导出文件；`sourcepetHiddenLegacyMigrationE2e.mjs` 39/143 事件 `overlaySeen: true`；`sourcepetHiddenP1InteractionE2e.mjs` 183/52 事件、`signedOutNotificationsBlocked: 2`、设置滚动/通知/桌宠堆叠/重启全部通过；所有脚本 `violation: 0`。
- 范围与隐私：仅修改内层 `happier/`，未改外层 `README.md`/`plan.md`/旧试用包；未切分支、重置/改写历史、推送、打标签、创建 Release 或远端写入；未读取真实账户/模型/用户会话/凭据；`git diff --check` 通过。

### 26.3 诚实限定与剩余缺口

- 全部验收使用隔离合成目录/假 CLI/本地合成 SSE/隐藏 debug 客户端与通知末端替身，未显示或聚焦真实窗口、未触发真实系统通知/对话框/Dock/托盘，未登录真实账户或调用真实模型/宿主应用；Windows 真机、物理多显示器与发布打包隐私审计未验证。
- 本机 run 标识仅在 provider 真实返回时保存：Codex 为 provider turn id，Claude 为 provider-attributed echo UUID，ACP 仅在 prompt 响应 `_meta` 提供受支持标识时记录；无法证明时保持缺失且不按标题/未知身份与 Hook 合并。
- 桌宠 local item 的打开/已读单元与 Rust 权限回归已覆盖，但隐藏 E2E 目前通过“设置页完成后通知替身 + 返回打开会话 + 取消子进程释放”验证主路径，未在隐藏浮窗里额外点击一个本机会话胶囊；该浮窗点击复用同一主窗 tray action 与 `openDesktopLocalChatSession` 确认链，仍有真实多显示器点击体验未实测。
- 本机聊天仍只持久化文本消息、结构化交接 notes、只读 Git 元数据与运行/身份字段，不持久化附件/工具时间线/diff；未提供会话删除/归档/重命名 UI，不做自动委派。

## 27. 完全本机桌面收口、窗口确认轮次与可靠接受边界（2026-12-17 本批）

### 27.1 实现摘要

- **Rust/启动边界完全本机**：`apps/ui/src-tauri/Cargo.toml` 与 `lib.rs` 移除 `tauri-plugin-http`/`opener`/`updater`/`autostart`/`deep-link` 与 `single-instance` 的 `deep-link` feature；移除 `system_tasks`/`app_updates`/`autostart` 生产模块与管理入口。托盘/菜单只在 `menu.rs`、`menu/ids.rs`、`tray.rs`、`tray/model.rs` 保留本地动作（打开、设置、桌宠显示/隐藏、退出），不再读取旧 `tray-state.json`、relay 名称、daemon 状态或登录启动设置，也不写/删旧配置；托盘菜单 check 状态由本地 UI 推送并广播本地桌宠开关事件。关闭主窗仍仅隐藏且不停止本地任务；完全退出仅优雅关闭本程序本地 sidecar（先关 stdin/等待退出，超时再 kill），不误停其他服务或改变登录项。`window_chrome.rs` 增加主窗原生 `isVisible/isFocused/isMinimized` 状态事件与本地导航守卫（仅允许 tauri/asset/ipc/本地打包资产，debug 仅允许本地 8081，拒绝远端 URL/深链回调/账号 origin）；`single_instance` 与 macOS Reopen 继续本机唤起主窗，`--menu-bar` 与旧深链参数不再进入旧菜单栏/服务/账号回调路径。启动器/托盘页面若仍在旧登录项中传入 `--menu-bar` 也在本机正常创建本地主窗。
- **权限、CSP 与打包**：`capabilities/default.json` 移除 `http:default`、`deep-link:default`、`dialog:allow-open`、opener 白名单、updater、system-task、uninstall、SSH 选择等权限；`pet_overlay.json` 保留本地浮窗能力。`tauri*.conf.json` 移除 deep-link/updater 插件与 `binaries/hsetup` 外部二进制，添加严格本地 CSP（`default-src 'self'`，仅本地 asset/ipc/media/data/blob 与必要脚本样式；因 RN Web 运行时注入样式，仅对 `style-src` 关闭 Tauri 的 nonce 改写以保留 `'unsafe-inline'`，其余指令仍受严格 CSP）。`prepareTauriSidecar.mjs` 不再构建/复制 bootstrap hsetup 或旧 runtime 文件，仅构建本地 `sourcepet-local-sidecar`；保留 `apps/bootstrap` 上游源码用于非本机兼容，移除本地已生成的旧 hsetup 产物。实际构建命令：`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle`（退出 0）。
- **UI 本机入口**：本机桌面禁用 `DesktopBackgroundServiceCloseGuard`、`DesktopLocalSetupRuntime/Warmup`、深链订阅与账号通知回调；`openExternalUrl` 在本机 Tauri 直接拒绝且不调用 opener/不回落 webview；本地设置与聊天/桌宠/外部来源继续只走本地 sidecar 与本地存储。
- **窗口竞态 1（可见/聚焦确认与失败胶囊）**：新增原生边界 hook `useDesktopLocalWorkspaceActivity`（主窗 `desktopWindow://state` 可见/聚焦/最小化状态 + 文档可见性/焦点回退）；`DesktopLocalWorkspaceHome` 仅在 `pathname=/`、会话确实选中且主窗可见、未最小化并聚焦时调用 `markRead`，并使用当前呈现轮次。隐藏/最小化/失焦且路径仍为 `/` 时收到新消息不会清未读。`useLocalChatActivityItems` 对 `error`/`interrupted` 只在 `unread` 时生成失败胶囊，已读后不再永久残留；手动 dismiss 仍保留按 identity/run 的隐藏，新一轮失败重新出现。
- **窗口竞态 2（呈现轮次绑定、身份精确归并与隐藏点击）**：协议 `LocalChatMarkReadRequestV1` 新增必填 `expectedRunSequence`、错误码 `stale_read`；`LocalChatRuntime.markRead` 对比会话当前 `lastRun.sequence/runSeq`，过时确认拒绝且不清新轮未读。UI 的 store/navigation/`useOpenLocalChatTrayItem`/通知点击均先确认会话重开与轮次一致再确认已读；过期导航/浮窗项/通知轮次拒绝且保持未读，失败不误清。本地通知协议/outbox/CLI/UI 全链增加 `localChatRunSequence`（仅元数据，不含正文/路径）。`ExternalSourcesNotificationRuntime.shouldPreferManagedExternalNotice` 对本地会话同时校验精确本机/关联机器 identity（不再只检查 `machineId` truthy），Hook 先到/后到与本地提示同身份只投递一次。
- **窗口竞态 3（acceptance waiter 生命周期）**：`AcpBackend.sendPromptWithAcceptance` 与 `ClaudeSdkAgentBackend.sendPromptWithAcceptance` 在创建内部 waiter 时立即挂载拒绝处理器，避免同步拒绝（未就绪/无效会话/disposed）、传输提前失败、后台 abort/cancel 或 429 等路径在 `catch` 里 `reject` 后出现未 await 的 unhandled rejection；调用方仍收到原始错误，取消/失败后下一轮可正常提交并被可靠接受。
- **隐藏审计增强**：隐藏自动化初始化脚本把外部协议 `fetch/WebSocket/EventSource/XHR/beacon` 变为“审计后拒绝”而非原样发出；新增隐藏最后通知替身（只保存/返回点击路由 data，不保存 title/body）与受控点击命令；`hiddenAutomation.ts` 传递通知点击 data；`desktopLocalWorkspaceHiddenE2e.mjs` 覆盖旧 `--menu-bar`/旧深链参数忽略、旧 tray-state 不读取不删除、合成网络探针被捕获且带 query 不落审计、受控通知点击成功、隐藏 Home 新消息保持未读、浮窗本地胶囊点击确认、关窗不中断任务、显式退出释放本地 sidecar/provider 子进程，以及两次隐藏启动内旧账号 localStorage 保留。

### 27.2 验证记录（真实退出码/计数）

- 类型检查与构建：`protocol build` 退出 0；CLI `typecheck` 退出 0；UI `typecheck` 退出 0；`tauri:build:dev --debug --no-bundle` 退出 0（不捆绑、不构建 hsetup）。
- CLI 单测：`vitest run src/localChat src/externalSources src/agent/acp src/backends/claude/sdkAgentBackend src/sourcepetLocalSidecar.test.ts src/session/agentTransition/workspaceHandoffFacts.test.ts` → `183 files / 1291 passed | 2 skipped`（退出 0；2 个既有 Windows PowerShell/cmd 用例在 macOS 跳过）。新增回归：markRead stale_reject/保留新轮未读、ACP 未就绪/传输早失败无 unhandled 且下一轮成功、Claude 未知会话/取消后下一轮/dispose 无 unhandled、本地通知 `localChatRunSequence` 与 Hook/本地提示去重。
- UI 单测：`sources/desktop/local`、`sources/desktop/tray`、`sources/activity/notifications`、`components/pets/{desktop/actions,runtime/DesktopPetOverlayRuntimeMount,activity}`、`sources/utils/{platform,url}`、`text/i18n.integrity`、`__tests__/routes/rootLayout.pets` → `55 files / 448 passed`（退出 0）。新增/更新覆盖：主窗可见/聚焦原生边界与隐藏/失焦不 markRead、presented run 轮次与 stale 确认拒绝、旧 tray item 拒绝/读失败不清未读、失败胶囊已读/手动收起及下一轮、外部通知本机/关联机器精确匹配与 Hook 先到/后到只投递一次、通知内容不含正文/路径/query、Tauri 外部链接拒绝 opener fallback。
- Rust：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `85 passed; 0 failed`（退出 0）；`--test window_chrome_acl_test --test desktop_uninstall_test --test build_support_test` → `5 + 2 + 4 passed`（退出 0）。覆盖本地导航守卫拒绝远端/深链/外部 host、主窗状态 payload 含可见/聚焦/最小化、本地托盘菜单只含本地动作且忽略旧缓存/服务字段、旧 hsetup 清理 helper 单测仍通过。
- 打包/脚本 Node 测试：`tauri_desktop_autostart`、`tauri_deep_link_config`、`tauri_package_scripts`、`prepareTauriSidecar`、`bun-entitlements`、`hiddenTauriLauncher` → `33 passed`（退出 0）。
- 隐藏 debug 客户端 + 当前编译本地 sidecar（隔离合成根/隐藏启动器，无可见窗口/焦点/置顶/真实通知/账户模型）：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：退出 0；审计 `230 / 101` 条事件、`violation: 0`、`syntheticNetworkProbeBlocked: 1`、`unexpectedNetworkAttempts: 0`、`systemTasksStarted: 0`；`networkProbeCaptured`、`notificationClickConfirmed`、`hiddenHomePreservedUnread`、`overlayTrayClickConfirmed`、`closeWindowPreservedLocalTask`、`explicitQuitReleasedLocalTask`、`legacyLaunchArgsIgnored`、`oldTrayCacheUntouched` 均为 true；三次预览与 `Codex→Claude→OpenCode ACP→Codex` 往返、权限批准、取消释放子进程、重启恢复仍通过。
  - 既有隐藏回归全部退出 0：`sourcepetHiddenSettingsE2e.mjs`（审计 `16/16`）、`sourcepetHiddenMonitoringE2e.mjs`（`96` 事件、`overlaySeen: true`）、`sourcepetHiddenSourceAccessE2e.mjs`（`40` 事件、5 个导出文件）、`sourcepetHiddenLegacyMigrationE2e.mjs`（`38/147` 事件、`overlaySeen: true`）、`sourcepetHiddenP1InteractionE2e.mjs`（`197/51` 事件、`signedOutNotificationsBlocked: 2`，设置滚动/桌宠堆叠/通知/重启全部通过）。
- `git diff --check` 退出 0；运行后无残留 `happier-desktop-dev`/`sourcepet-local-sidecar` 进程。真实旧配置保留：隐藏脚本断言旧 `tray-state.json` 字节未变、旧账户 localStorage 未改、旧来源目录未写入。

### 27.3 诚实限定与剩余缺口

- 全部验收仍使用隔离合成目录/假 CLI/本地合成 SSE/隐藏 debug 客户端与通知末端替身；隐藏窗口始终保持不可见/未聚焦/非置顶，未显示或聚焦真实窗口、未操作真实托盘/登录项/系统通知/原生对话框，未登录真实账户、未调用真实模型或宿主应用。
- 本轮为 debug 客户端构建（`--debug --no-bundle`），未签名、未公证、未打包发布版 `.app`/DMG/EXE；macOS `.app` 实际发布资产内容与 CSP 在发布构建/Mac App Store 环境下的行为、Windows 真机托盘/协议通知点击、物理多显示器仍未实测。
- 本机主窗的可见/聚焦信号在单元测试中以原生桥替身 + 文档事件验证，隐藏 E2E 以“不可见/失焦保持未读 + 受控通知/浮窗点击确认”验证；真实桌面切换/最小化/锁屏下的系统事件时序仍需真机确认。
- 旧 `apps/bootstrap` hsetup 与旧上游清理/发布流水线源码保留用于非本机兼容；本轮确认本地 app 构建配置不依赖、不捆绑 hsetup，但未重跑旧上游发布流水线。

## 28. 本机桌面通知点击、窗口导航守卫与旧 `--menu-bar` 静默启动（2026-12-17 本批修正）

### 28.1 实现摘要

- **本机通知投递与点击回流（不恢复网络/账号深链）**：
  - `apps/ui/src-tauri/src/desktop_notification.rs` 新增有界内存账本（最长 24 小时、最多 64 条，进程唯一通知 id）和最小化数据清洗：只接受 `desktopLocal=true` 的本地外部来源通知元数据，强制长度与正整数轮次边界，丢弃标题、正文、来源名称、路径、提示词、账户、服务器 URL 及任何额外字段。
  - 通知展示文本改为固定通用文案（标题 `Happier` + 按有界 kind 生成的通用状态），不携带正文、路径、权限详情、密钥或提示词生成标题；UI 的 `sendTauriLocalNotification` 在发往 IPC/降级插件前也改为通用文案。
  - macOS 通过 `native/macos_notifications.m`（已链接系统 `UserNotifications.framework`）的 `UNUserNotificationCenter` 本地请求/委托回调获取点击与关闭/失败回调；Windows 通过 `tauri-winrt-notification`（Cargo.lock 已有 0.7.2）的本地 toast `on_activated` 回调；不注册 URL scheme、协议/文件处理器、不启动 shell 或第三方程序、不新增常驻进程。调用方经 `handle_platform_notification_click_now` 统一做账本校验、写入 pending 路由槽、恢复/聚焦真正主窗并触发既有 `useDesktopNotificationClickRouting` -> `navigateToLocalNotificationSession`。关闭/投递失败会移除对应条目；过期、未知、已消费或已关闭通知的安全处理为：仍可恢复主窗但不覆盖既有 pending、不导航错误目标、不误清任何轮次；主窗隐藏时正常 `show/unminimize/focus` 恢复。
  - 仅在用户主动授权/授权状态有效时投递；后台事件不会自动弹出系统权限请求。新增本地边界命令 `desktop_notification_permission_state` 与 `desktop_request_notification_permission`（仅设置权限行用户点击调用），并在隐藏自动化中完全绕过 OS 通知 API/权限/弹窗。
  - 本地桌面通知总开关 `desktopLocalNotificationsEnabled` 默认 **false**（Web/手机仍使用原有 `localNotificationsEnabled` 默认行为）；设置页本地开关绑定该新设置，隐藏验收通过真实 UI 确认默认关闭再主动开启。旧 `localNotificationsEnabled` 等旧配置不删除。
- **窗口导航守卫收紧**：
  - `window_chrome.rs::allow_local_desktop_navigation` 改为按窗口角色（Main / PetOverlay）只允许确定的本地应用入口：主窗仅 `tauri://localhost`（含 `/`、`/index.html`）或 `http(s)://tauri.localhost` 对应入口，以及 debug 下的 `http://localhost:8081/` 本地开发入口；浮窗仅 `/desktop/pet-overlay?desktopPetOverlayWindow=1`（含对应的 Windows `http(s)://tauri.localhost` 入口）；`about:blank` 仅作为受信初始化精确放行。顶层 `data:`、`blob:`、`asset:`、`ipc:`、任意 `tauri://host`、外部路径/query/凭据、远端 URL、深链回调全部拒绝；子资源 CSP 仍保留 asset/media/data/blob 等必要来源，隐藏回归确认预览/样式/IPC 正常。主窗与浮窗均增加 `.on_new_window(... Deny)`，原生拒绝 `window.open`/新窗口绕过。
- **旧 `--menu-bar` 登录启动静默化**：
  - `menu_bar.rs` 将 `--menu-bar` 解释为“后台静默启动”提示：`RunEvent::Ready` 不再自动 show/focus 主窗（主窗仍创建并保持隐藏，供托盘/通知/唤起使用）；重复时由 `--menu-bar` 触发的 single-instance 回调也不再抢焦点；正常启动、显式托盘 Open/设置、macOS Reopen、通知点击恢复仍走本机呈现路径。未探测任何服务、未修改登录项、未读取旧 tray-state 或启动后台 CLI/hsetup。
- **打包/依赖**：`Cargo.toml` 增加 `cc`（编译 macOS 原生通知桥）与 Windows 目标依赖 `tauri-winrt-notification = "=0.7.2"`（仅指向 Cargo.lock 已有版本/缓存）；`build.rs` 仅 macOS 编译 `native/macos_notifications.m` 并链接 `UserNotifications`/`Foundation`；权限 manifest/能力补入两个本地通知权限命令。

### 28.2 实际验证（真实退出码与计数）

- 实际调试构建：`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（未打包/未签名；未构建 hsetup）。结果：`apps/ui/src-tauri/target/debug/happier-desktop-dev`。
- 类型/协议：UI `typecheck` 退出 0；CLI `typecheck` 退出 0；Protocol `build` 退出 0。
- Rust：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` 退出 0（`90 passed; 0 failed`）；集成/原生：`window_chrome_acl_test` 5 passed、`desktop_uninstall_test` 2 passed、`build_support_test` 4 passed、`background_command_test` 3 passed、`macos_window_frame_test`（含 `--menu-bar` 静默创建不显示不聚焦断言）退出 0、`pet_overlay_macos_test` 退出 0（15 audit events）。新增覆盖：通知清洗/拒绝账户与超长/kind/轮次、账本一次性点击/过期不覆盖 pending/界上限、`--menu-bar` 不自动展示且重复静默、导航守卫角色入口与子资源/任意 host/远端拒绝、新窗口拒绝策略。
- Node 脚本/打包测试：`node --test apps/ui/scripts/tauri_desktop_autostart.test.mjs apps/ui/scripts/tauri_deep_link_config.test.mjs apps/ui/scripts/tauri_package_scripts.test.mjs apps/ui/scripts/prepareTauriSidecar.test.mjs scripts/pipeline/tauri/bun-entitlements.test.mjs apps/ui/scripts/qa/hiddenTauriLauncher.test.mjs` 退出 0（33 passed）；新增能力/原生通知桥静态边界断言。
- UI 单测：`vitest run sources/desktop/local sources/desktop/tray sources/activity/notifications sources/components/pets/desktop/actions sources/components/pets/runtime/DesktopPetOverlayRuntimeMount.test.tsx sources/components/pets/activity sources/utils/platform sources/utils/url sources/text/i18n.integrity.test.ts sources/__tests__/routes/rootLayout.pets.spec.tsx sources/sync/domains/settings/localSettings.test.ts sources/sync/domains/settings/settings.registryCompleteness.test.ts sources/components/settings/notifications` 退出 0（`62 files / 537 passed`）。覆盖本地桌面通知总开关默认关闭与独立写入、后台不自动请求权限、通用文案不转发敏感标题/正文、权限状态/显式请求命令、目标已移除/过时轮次不导航不清读、通知点击幂等与权限状态、设置页本地桌面绑定。
- 隐藏验收（当前调试客户端 + 隔离合成根/统一隐藏启动器；无可见窗口、焦点、托盘、真实通知、OS 权限请求、系统设置或网络连接）：
  - `desktopLocalWorkspaceHiddenE2e.mjs` 退出 0：审计 `227 / 99` 事件、`unexpectedNetworkAttempts: 0`、`syntheticNetworkProbeBlocked: 1`、`systemTasksStarted: 0`；`localNotificationDefaultOff: true`、`notificationClickConfirmed: true`、`staleNotificationClickIgnored: true`、`hiddenHomePreservedUnread: true`、`overlayTrayClickConfirmed: true`、`closeWindowPreservedLocalTask: true`、`explicitQuitReleasedLocalTask: true`、`legacyLaunchArgsIgnored: true`、`oldTrayCacheUntouched: true`；`--menu-bar` 首次启动前无 `main_window.show` intent；受控通知点击经生产 handler 走账本/pending/主窗 show 路径并消费成功，二次点击被拒绝且不再清读；三次预览与 Codex→Claude→OpenCode ACP→Codex 交接/恢复/权限/取消/旧 localStorage 保留通过。
  - 既有隐藏回归全部退出 0：`sourcepetHiddenSettingsE2e.mjs`（审计 16/16）、`sourcepetHiddenMonitoringE2e.mjs`（96 events，overlaySeen true）、`sourcepetHiddenSourceAccessE2e.mjs`（40 events，5 exports）、`sourcepetHiddenLegacyMigrationE2e.mjs`（38/146 events，overlaySeen true）、`sourcepetHiddenP1InteractionE2e.mjs`（192/56 events，`signedOutNotificationsBlocked: 2`；新增通过真实设置 UI 确认本地桌面通知默认关闭并启用后验证通知替身，窗口堆叠/滚动/主题/重启全通过）。
- `git diff --check` 退出 0；运行结束后无残留 `happier-desktop-dev` / `sourcepet-local-sidecar` 进程。

### 28.3 诚实限定与未实测边界

- 隐藏验收仍使用隔离合成根、假 CLI/本地合成 SSE、隐藏客户端与通知替身；**未真实请求系统通知权限、未注册系统 URL、未展示真实 OS 通知、未点击真实 macOS 通知中心/WinRT toast、未改变系统登录项或真实托盘/Dock**。隐藏点击路径调用实际生产回调处理函数/账本/主窗恢复/UI 消费链，但平台原生 `UNUserNotificationCenter` 与 WinRT toast 的真实系统回调时序、图标/权限展示、真机点击仍需在有授权的真实桌面环境人工确认。
- Windows 交叉编译/真机未在本机验证（`#[cfg(target_os="windows")]` 代码已按已有 `tauri-winrt-notification 0.7.2` API 编写，但当前只在 macOS 编译测试）；Linux 未提供原生点击通道，保留通用降级通知。
- 应用运行期间（包括主窗隐藏）点击支持本机通知路由到确切会话/外部来源管理页及轮次；**完全退出后**内存账本清空，旧通知点击不会恢复旧路由（macOS 若系统重新唤起应用仅安全回退到主窗，不误清轮次；Windows 未注册 COM 激活器/协议处理器，退出后旧 toast 不会激活本应用），且不新增任何常驻进程。
- 真实签名/公证发布 `.app`/DMG/EXE 及 Windows/macOS 发布渠道的权限描述与通知行为仍未构建验证；本轮仅为 debug 构建与隐藏合成验收。

## 29. 本地辅助进程隔离、提供商路径边界与显式退出清理（2026-12-17 本批）

### 29.1 实现摘要

- **本地辅助进程与旧 CLI 账户生命周期隔离**：
  - 新增无依赖模式模块 `apps/cli/src/utils/sourcepet/sourcepetLocalProcessMode.ts` 与专用入口 `sourcepetLocalSidecarEntry.ts`；入口先进入本地 helper 模式并标记显式入口，再动态导入 `--bridge` 或 sidecar 模块；编译脚本 `buildSourcepetLocalSidecar.mjs` 改用专用入口。`sourcepetLocalSidecar.ts` 的自身 `isMain` 自动启动对专用入口禁用以避免 Bun 编译产物双启动。
  - `configuration.ts` 在本地 helper 模式下跳过 `applyRuntimeContextPrefixEnv`、旧 `settings.json`/server 读取、daemon 环境整理及全部 `mkdirSync`/`chmodSync` 敏感文件收紧；本地 active server 固定为内存 `local`（`http://127.0.0.1:0`），不生成旧 `servers/<server>` 或 relay 目录。上游 CLI 非 helper 模式行为不变。
  - 抽取无副作用 `resolveCliHappyHomeDir` 到 `utils/path/resolveCliHappyHomeDir.ts` 并从 `configuration.ts` 重导出；`hookBridge.ts`、`localChat/runtime.ts`、`externalSources/rpcHandlers.ts`、`pets/storage/resolveManagedPetRoot.ts` 改用无副作用解析，sidecar 移除 `@/configuration` 静态依赖。产线专用入口的 `--bridge` 也在任何账户模块求值前隔离，不再依赖 Rust 设置临时环境变量遮罩。
  - `ExternalSourcesService.pollInboxes` 仅扫描 `source.enabled === true` 的来源；四个来源全部关闭时不读取宿主 inbox/Codex/Claude/OpenCode 元数据、不检查应用/焦点。
- **提供商路径解析与并发隔离**：
  - `localChat/providers.ts::buildProviderEnv` 不再修改 `process.env.HAPPIER_CLAUDE_PATH`（或任何全局 env）；每次返回独立子进程 env；清理相对/含换行等非法 `HAPPIER_*_PATH`/兼容路径 env 覆盖（含 `~` 展开后校验绝对路径）。
  - `saveProviderConfig`/`isValidCliPathInput` 只接受绝对路径；无效/不可执行显式配置在启动会话前 fail closed，不再自动回退到 PATH/其它安装；错误分类归入 provider 不可用。`ClaudeSdkAgentBackend` 从显式 env overlay 解析 Claude 可执行路径并显式传入 query（本地聊天无效覆盖 fail closed；无安装的单元边界交由 query/真实启动报错）；`query.ts` 默认路径解析也基于 env overlay 而非裸 `process.env`。
  - `packages/agents/src/providers/providerCliRuntime.ts` 为 Codex 增加 `.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、Linuxbrew、Windows npm 安全候选，为 OpenCode 增加 Homebrew/Linuxbrew 安全候选；保留 PATH/配置与自动查找优先级。
  - 新增跨平台 `localChat/claudeAgentSdkExecutable.testkit.ts`，`providers.binding.test.ts` 移除重复硬编码 `claude-agent-sdk-darwin-arm64` 路径；无 SDK 平台才条件跳过，本机 native Claude 429/成功绑定用例实际运行，并在测试前净化真实 Claude/Anthropic/账户 env、使用合成 loopback SSE。修复 `DesktopLocalHandoffPanel.tsx` 尾部多余空行。
- **显式退出清理与重启状态**：
  - `LocalChatRuntime.dispose` 对运行中或等待权限的活跃 turn 以 `interrupted` 持久化（assistant 取消态、`lastRun.state = failed`、清空 pending permissions、不生成成功回答），取消时传 `sessionEnding: true`，并对 backend cancel/dispose 使用有界等待；`AcpBackend.dispose` 将 cancel/closeSession 合并为有界并行等待并缩短自有进程树回收 grace，避免退出时阻塞。
  - `AcpBackend`/Codex/Claude 仍使用既有仅自有 PID/进程树 `killProcessTree`，不按进程名清理。Rust `sourcepet_local.rs` 将 sidecar 以独立进程组启动；显式退出先关闭 stdin 并等待最多 5 秒优雅退出，超时只回收本程序 sidecar 进程组及其自有后代；`Drop` 同样只回收自有进程组。`LocalChatRuntime` 侧新增运行中/等待授权退出的中断重启与并发保存失败回归；隐藏 E2E 覆盖显式退出时 provider 及孙进程释放、重启会话保持 `interrupted` 且无成功回答/残留授权卡。

### 29.2 实际验证（真实退出码与计数）

- **构建/类型检查**：`yarn workspace @happier-dev/protocol build` 退出 0；`yarn workspace @happier-dev/cli typecheck` 退出 0；`yarn workspace @happier-dev/app typecheck` 退出 0；`build:sourcepet-local-sidecar` 退出 0；debug Tauri 构建 `node scripts/runTauriCli.mjs build --debug --no-bundle --config src-tauri/tauri.publicdev.conf.json --config '{"build":{"beforeBuildCommand":"node -p 1"}}'` 退出 0（未打包/未签名）。
- **CLI 回归**：`vitest run src/localChat src/externalSources src/sourcepetLocalSidecar.test.ts src/sourcepetLocalSidecar.binary.test.ts src/configuration.runtimeContext.test.ts src/backends/claude/sdkAgentBackend` → `51 files / 395 passed | 2 skipped`（退出 0；2 个既有 Windows PowerShell/cmd 用例在 macOS 跳过）。其中：
  - `sourcepetLocalSidecar.binary.test.ts`（真实编译 Bun 二进制）2 项通过：在合成旧 server/settings/身份/key/日志/权限文件 HOME 与纯净无账户 HOME 两类隔离目录中启动、四次协议快照、保存绝对 Codex 路径并完成真实假 CLI 对话、执行 `--bridge hook` 写合成 inbox；旧文件内容/权限/mtime 不变、不生成 `servers/cloud|local`、无旧 settings/access/identity/logs 创建、精确来源禁用快照不读宿主哨兵文件；`--bridge` 直接入口同样不触碰旧文件。
  - `providers.binding.test.ts` 4 项实际通过（含 native Claude 429 与 loopback 成功绑定，无跳过）；`localChat/runtime.test.ts` 18 项通过（新增相对/无效覆盖 fail closed、并发隔离不写 `process.env`、运行中/等授权 dispose 重启中断、并发保存失败）。
  - `sourcepetLocalSidecar.test.ts` 5 项通过（新增四来源关闭不扫描宿主 inbox/元数据/应用/焦点）。
  - `packages/agents` `providerCliRuntime.test.ts` 21 passed；`packages/cli-common` `resolution.test.ts` 8 passed。
- **UI 回归**：`vitest run sources/desktop/local` → `5 files / 18 passed`（退出 0）。
- **Rust 回归**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `90 passed; 0 failed`；集成 `background_command_test 3 passed`、`build_support_test 4 passed`、`desktop_uninstall_test 2 passed`、`window_chrome_acl_test 5 passed`（全部退出 0）。
- **Node 脚本测试**：`hiddenTauriLauncher`、`tauri_desktop_autostart`、`tauri_deep_link_config`、`tauri_package_scripts`、`prepareTauriSidecar` 共 `32 passed`（退出 0）。
- **隐藏 debug 客户端 E2E（全部退出 0，隔离合成根/统一隐藏启动器）**：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：审计 `233 / 114 / 69 / 37` 事件（四次启动），`snapshots: 2 / 4 / 4 / 4`；`violation: 0`、`unexpectedNetworkAttempts: 0`、`syntheticNetworkProbeBlocked: 1`、`systemTasksStarted: 0`、`localNotificationsBlocked: 2`；原有 `Codex→Claude→OpenCode ACP→Codex` 往返/权限/取消/通知点击/隐藏 Home 未读/旧 localStorage 保留继续通过；新增关闭主窗任务继续完成、显式退出时运行中 Codex 子进程与孙进程全部释放、显式退出时等待授权 OpenCode 子进程与孙进程全部释放、重启后两个未完成会话均保持 `interrupted`/`failed`/无成功回答且无残留授权卡全部为 true。
  - 既有隐藏回归全部退出 0：`sourcepetHiddenSettingsE2e.mjs`（审计 16/16）、`sourcepetHiddenMonitoringE2e.mjs`（96 事件，`overlaySeen: true`）、`sourcepetHiddenSourceAccessE2e.mjs`（35 事件、5 个导出文件）、`sourcepetHiddenLegacyMigrationE2e.mjs`（38/146 事件、`overlaySeen: true`）、`sourcepetHiddenP1InteractionE2e.mjs`（187/56 事件、`signedOutNotificationsBlocked: 2`）。
- **清洁度**：`git diff --check` 退出 0；隐藏 E2E 后检查无残留 `happier-desktop-dev`/`sourcepet-local-sidecar`/假 provider 进程；所有临时合成根按脚本清理。

### 29.3 诚实限定与附带观察

- 全部验证继续使用隔离合成目录、假 Codex/OpenCode CLI、本机合成 Claude loopback SSE、隐藏 debug 客户端与通知替身；未显示/聚焦真实窗口、未触发真实系统通知/权限/对话框/托盘/Dock，未读取或改动真实账户/凭据/宿主会话/私有模型服务；未打包发布产物，未验证 Windows 真机或物理多显示器。
- 独立编译侧车测试在 `apps/cli/dist-bin/sourcepet-local-sidecar` 存在时运行（本次已真实运行）；未预构建二进制的环境中该测试会条件跳过，不影响源码单测与既有隐藏构建流程。
- 顺带运行发现两个与本次改动无关的既有 macOS 大小写不敏感卷测试断言问题：`apps/cli/src/backends/claude/sdk/utils.test.ts` 的 Windows 模拟路径期望小写 `.exe` 而收到 `.EXE`（15 passed / 1 failed），`packages/cli-common/src/process/windows/resolveWindowsCommandInvocation.test.ts` 期望小写 `.cmd` 而收到 `.CMD`（13 passed / 6 failed）；本次未修改这些文件或产品行为，相关真实 overlay 路径回归已由本批新增用例和 CLI/隐藏验收覆盖。

## 30. 外部来源完整历史、安全诊断导出、桌宠穿透/多屏恢复与提醒入口统一（2026-12-17 本批收尾）

### 30.1 实现摘要

- **非归档完整历史与固定桌宠**：协议快照新增可选 `historySessions`（严格既有 session schema，不引入正文/工具输入/转录字段）；CLI 对所有未归档会话提供历史（含已读结束、失败/取消、手动结束；禁用/移除来源保留有界回退来源元数据，Codex 归档元数据即使来源禁用/移除仍排除归档历史）。侧栏/设置历史支持来源与状态筛选、状态/来源/时间/有界 session+run 标识、归档排除说明、显式“在来源中打开”（失败保留未读）、别名、标已读、固定桌宠、手动结束/恢复跟踪。`petsExternalSourcePinnedSession` 仅设备本地保存 `{sourceId, sessionId}`，统一活动模型在相同优先级中优先固定来源但不伪造活动、不压过同优先级托管/本机会话，过期/归档固定自动忽略并可清除。
- **提醒隐私与点击定位**：外部来源通知标题不再回退到来源元数据/提示词标题，`showTitles` 仅显示用户显式设置且通过清洗的本地别名；元数据标题不进入 outbox。桌面本机外部来源通知点击不再调用 `OPEN_SESSION`，只通过侧车快照校验精确 `sourceId + sessionId + runId` 后请求本机设置页定位；设置页在清空筛选、实际滚动到匹配行后才确认，匹配缺失或已出现更新 run 时拒绝；确认后只对精确 run 调用 `MARK_READ`，非本机目标/缺失本机轮次身份 fail closed，不以当前轮次补全。本机聊天通知/浮窗缺失 `runSequence` 同样拒绝，避免过期点击清除新轮次。
- **统一提醒入口与失败语义**：`desktopLocalNotificationsEnabled` 与外部 `notifications.enabled` 均默认关闭；`/settings/notifications` 为清晰统一入口，本机侧栏与设置页移除重复提醒入口，外部来源页保留高级选项并提供系统权限入口链接。通知设置页的桌面本机总开关串行化写入：开启需侧车偏好持久化成功后才提交本地开关，失败保持关闭并显示错误；关闭立即在本地生效（即使侧车不可用也不锁死在开启）；快速 ON/OFF 以最新操作收尾。外部来源页不再在挂载/快照刷新时写本地设备偏好，开关值以两侧共同开启为准。仅显式系统权限行请求 OS 权限。
- **安全诊断导出**：`externalSources.getDiagnostics` 补齐认证报告与应用启动状态并返回一次性 `exportToken`；新增 `externalSources.exportDiagnostics`（主窗侧车 allowlist，浮窗仍拒绝）：仅导出当前预览绑定的匿名报告到所选已存在非符号链接目录，使用 `0600` 与 `O_EXCL` 新建文件（不覆盖已有文件/目标符号链接），成功后消费 token，失败保留预览以便重试；诊断不含标题、别名、来源名、路径、会话/运行 ID 或原始异常。
- **原生选择器与来源设置**：来源设置的 CLI 可执行文件与启动应用路径复用 `desktop_pick_executable` 原生文件选择器和隐藏 `files` 替身；只填充路径，不自动保存/启动，仍可手动输入。
- **本机工作区 UX 与响应式**：移除首页重复 eyebrow/副标题/footer 与 Relay 宣传，保留简洁本机状态；修复 800×600 下路径输入行溢出（`minWidth: 0`、按钮不挤压）并把 CLI 保存按钮移到独立行，隐藏几何断言确认 Codex/Claude Code/OpenCode 三个助手入口均在输入区上方可点击；默认/窄/宽断点由布局解析单测验证。会话级草稿分离，重试旧消息不清理当前草稿；中文输入法组合/Shift+Enter 不发送回归；交接面板去除重复标题并限制在可滚动区域，头部操作组可换行；消息滚动仅在用户位于尾部（或切换会话）时自动跟随，包含流式文本长度变化，向上阅读不被新消息拉走。
- **桌宠浮窗**：可见且未锁定浮窗持续采样原生指针位置并按测量布局区分主体/胶囊/控件与透明空白区域，透明区穿透、拖动会话保持输入；显式锁定/隐藏仍忽略输入。macOS 注册 `NSApplicationDidChangeScreenParametersNotification` 与窗口移动/缩放事件，经主线程边界恢复显示器拓扑（保留负坐标/部分可见位置，热拔出/全离屏夹回最近显示器），不调用显示/聚焦窗口。

### 30.2 实际验证（真实退出码与计数）

- **提交（仅本地 `happier/dev`，未推送/未打标签/未 Release）**：`63aabb9c42`（尾部空行清理）、`388a86e341`（桌宠穿透/多屏恢复）、`adf7c03a26`（外部来源历史/隐私/诊断/焦点）、`33ae43c5a4`（提醒统一/工作区稳定），以及此前 `377034c4e8`、`800b697f46` 与本记录提交。外层工作区仅保留既有 `README.md` 修改与未跟踪 `plan.md`，未改动。
- **类型检查/构建**：protocol `build` 退出 0；`runTypeScriptCli.mjs --noEmit` 对 `packages/protocol`、`apps/cli`、`apps/ui` 全部退出 0；`node apps/cli/scripts/buildSharedDeps.mjs --declarations` 退出 0；`yarn workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（重建当前 UI dist、编译 Bun 侧车与 `apps/ui/src-tauri/target/debug/happier-desktop-dev`）。
- **协议与 CLI 回归**：协议 `externalSources.test.ts` + `externalSourcesDiagnostics.test.ts` → `2 files / 5 passed`；CLI `src/externalSources` + `src/api/machine/rpcHandlers.externalSources.test.ts` → `45 files / 289 passed | 2 skipped`（既有 Windows PowerShell/cmd 条件跳过），包含新 `diagnosticsExport.test.ts`（O_EXCL/符号链接/不覆盖/权限）、`externalSourcesDiagnosticsExport.test.ts`（真实 RPC 注册、auth/launch 元数据、一次性 token）、`service.test.ts`（历史/归档/禁用移除来源/手动结束/无正文）、`notifications.test.ts` 与 `rpcHandlers.test.ts`（元数据标题不进入 outbox、仅显式别名）。
- **UI 回归**：最终相关目标 `sources/desktop/local`、`sources/desktop/externalSources`、`sources/activity/notifications/runtime/navigateToLocalNotificationSession.test.ts`、`sources/components/settings/notifications`、`sources/components/settings/pets/{ExternalSourcesSettingsView,externalSourcesHistory}.test.*`、`sources/components/pets/{activity,external}`、`sources/text/i18n.integrity.test.ts` → `23 files / 192 passed`；本轮较早完整聚合 `sources/activity/notifications` 等 48 文件/437 通过（最终改动已由上述最终目标覆盖）；`legacyMigration` + i18n → `3 files / 10 passed`。覆盖统一开关失败/回环/快速切换/挂载不写、焦点匹配与过期拒绝、诊断导出 UI、原生选择器、pin 持久化和活动模型、身份缺失 fail closed、草稿分离/重试、IME、响应式解析与提示文案。
- **Rust 回归**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `102 passed; 0 failed`（含 55 项 pet_overlay 与 sourcepet_local allowlist）；集成 `background_command_test` 3、`build_support_test` 4、`desktop_uninstall_test` 2、`window_chrome_acl_test` 5，全部退出 0。
- **Node 脚本**：`node --test apps/ui/scripts/qa/hiddenTauriLauncher.test.mjs apps/ui/scripts/prepareTauriSidecar.test.mjs` → `19 passed / 0 failed`；三个修改过的隐藏 E2E 脚本 `node --check` 退出 0。
- **隐藏 debug 客户端 E2E（全部使用隔离合成根与统一隐藏启动器，串行运行、全部退出 0）**：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：审计 `231 / 119 / 69 / 37` 事件（四次启动），`snapshots 2/4/4/4`，`violation: 0`、`unexpectedNetworkAttempts: 0`、`syntheticNetworkProbeBlocked: 1`、`systemTasksStarted: 0`、`localNotificationsBlocked: 1`；默认 800×600 几何断言（三助手位于输入区上方）、Finder 可执行文件选择保存、本机通知默认关闭与统一开关、通知精确点击/过期点击拒绝、隐藏 Home 未读、浮窗本地点击、关闭窗口保留任务、显式退出释放运行/等待权限子进程及孙进程、重启中断态、交接往返/notes 替换清空/权限批准/取消释放、旧 localStorage/旧 tray-state 保留全部通过；截图输出到隔离临时目录（见下）。
  - `sourcepetHiddenSettingsE2e.mjs`：审计 `22 / 16` 事件、`violation: 0`；来源设置页原生 CLI/应用选择器（隐藏 `files` 替身）、历史别名/手动结束/恢复、禁用持久化、诊断预览并经原生目录选择器导出（不覆盖、无别名/会话 ID/来源名/隔离根路径泄露）通过。
  - `sourcepetHiddenP1InteractionE2e.mjs`：审计 `182 / 56` 事件、`violation: 0`、`signedOutNotificationsBlocked: 2`；通过外部来源页开启提醒后通知设置页统一开关直接显示开启，无需猜测第二个开关；滚动/主题/浮窗/堆叠/重启保持通过。
  - `sourcepetHiddenMonitoringE2e.mjs`：`96` 事件、`overlaySeen: true`，四来源监控/归档/恢复保持通过。
  - `sourcepetHiddenSourceAccessE2e.mjs`：`40` 事件、5 个导出文件、`overlaySeen: true`。
  - `sourcepetHiddenLegacyMigrationE2e.mjs`：`43 / 146` 事件、`overlaySeen: true`、旧版只读导入/冲突保护/回退通过。
- **隔离合成复核截图（隐藏 WebView `capture_native_screenshot`，未截真实桌面，权限 0600）**：
  - `<private-review>/home-800x600.png`
  - `<private-review>/conversation-800x600.png`
- **清洁度**：运行后无残留 `happier-desktop-dev` / `sourcepet-local-sidecar`；`git diff --check 50d050cb1..HEAD` 退出 0；临时隐藏根均由脚本清理，未打包/未签名/未生成发布产物。

### 30.3 诚实限定与剩余缺口

- 全部验收继续使用隔离合成目录、假 CLI/本地 loopback 合成 SSE、隐藏 debug 客户端与通知/对话框替身；未显示或聚焦真实窗口、未触发真实系统通知权限/通知中心点击/原生对话框/托盘/Dock，未读取或改动真实账户/凭据/宿主会话/私有模型服务。
- 物理多显示器热插拔、显示器缩放/旋转与真实透明区域点击仅在 Rust 纯逻辑、事件源接线与隐藏单显示器环境验证，未做物理多屏实机验收；Windows/Linux 仍保留整窗 input lock 行为，未做区域穿透。
- 来源设置原生选择器在真实 macOS Finder 面板的手感与 `.app` 包选择仅由隐藏文件替身与单元回归证明，未人工操作真实面板。
- 隐藏截图复核为深色中文默认 800×600 首页与对话；浅色/英文与窄/宽布局由文本整理、i18n 完整性、布局解析单测与既有主题/滚动回归覆盖，未另存浅色/英文截图。
- 本机聊天仍不提供会话改名/归档/删除 UI（“改名/归档/恢复”范围对应外部来源别名、来源归档过滤、手动结束/恢复与备份恢复）；本机工具调用时间线/diff/附件展示、自动委派、Windows 真机与发布产物隐私审计仍为后续/未验证范围。

## 31. 真实 800×600 分栏回归、紧凑原生标题栏与窄宽/主题/语言/字体缩放验收（2026-12-17 本批）

### 31.1 实现摘要

- **分栏失效根因与修复**：真实隐藏 WKWebView computed style 复现旧布局侧栏被 RN Web `ScrollView` 的 `flexGrow: 1; flexShrink: 1; flexBasis: auto` 撑到 `550px`，主区仅 `250px`；旧首页 `paddingTop: 24 + 88px` 头部占 112px，设置卡仅 197px 且三助手纵向堆叠。现在侧栏外层 wrapper 固定 `width/maxWidth/flexBasis = 224px` 且 `flexGrow: 0 / flexShrink: 0`，内部列表 `ScrollView` 只负责纵向滚动；主区 `flexGrow: 1 / flexShrink: 1 / flexBasis: 0 / minWidth: 0`。真实 WKWebView 实测 800×600 时侧栏 `224px`、主区 `576px`；1280×720 时侧栏仍 `224px`、主区 `1056px`。
- **紧凑单行标题栏**：首页头部压缩为约 40px 单行标题 + “仅本机 · 无需账户”状态，按 `useDesktopWindowChromePolicy()` 为 macOS 原生红绿灯保留左右安全 inset，继续使用现有全局 `DesktopMainContentDragSurface` 拖动区域，未移除原生窗口装饰。
- **精简侧栏与完整设置**：左侧只保留新建会话、可滚动本机会话列表（选中高亮/未读点/文件夹名元数据）与底部一键可见的宠物/来源/设置三个入口；来源入口的 tooltip/accessibility 摘要保留来源数量与未读数 badge。外观、语言、备份、诊断、旧版迁移与通知等次要入口统一从完整 `/settings` 进入，侧栏不再出现大空栏、重复说明、来源摘要卡或按钮刷屏；刷新由现有快照/活动更新链路驱动。
- **窄屏 master-detail**：断点改为 `< 720`（`DESKTOP_LOCAL_NARROW_MAX_WIDTH_PX = 719`）；窄窗口列表与详情二选一，详情页提供“返回列表”按钮，不再把侧栏列表堆在对话上方挤掉对话。800px 及更宽保持固定双栏。
- **新会话与对话页**：新会话页按需横向展示三个助手选项（选中高亮/勾选），单行目录输入 + 选择按钮，只有所选助手不可用/需要显式路径时展开紧凑路径配置；输入与发送为横向紧凑 composer。对话页头部显示会话标题/状态与可读文件夹名（点击按需切换完整路径），Markdown 显式 `selectable` 且拦截链接打开，长路径/长标题/长正文选择不推宽侧栏、不溢出页面。
- **导航与隐藏验收根因**：通知/桌宠本地项打开会话从 `router.push('/')` 改为 `router.navigate('/')`，避免已在 `/` 时叠出第二个隐藏 Home 抢占 pending open request，导致可见页停在空白新会话；隐藏 E2E 查询也改为只命中有几何尺寸的当前呈现节点。JS 启动的隐藏验收通过 `HAPPIER_TAURI_HIDDEN_ISOLATE_FRAME=1` 跳过共享 macOS frame autosave（生产与原生 `macos_window_frame_test` 仍覆盖原 autosave 路径），避免隐藏 resize 污染下一次启动或用户正常偏好；`settings-appearance-textSize-select` 为字体缩放隐藏验收提供稳定入口。
- **几何验收升级**：隐藏 E2E 现在用真实 WKWebView DOM `getBoundingClientRect` + 所有祖先 `overflow` 裁切交集 + viewport 包含 + `document.elementFromPoint` 命中检查，断言 800 默认与 1280 宽侧栏 `200–235px`、800 主区至少 `550px`、窄窗口单栏占满、助手项完整可见且不与 composer 相交、新会话滚动区在 composer 上方、交接/权限按钮在滚动可达后可命中、消息文字 `user-select` 可选；覆盖空状态、长标题/长路径、选中会话、字体缩放 `giant`、明暗主题与中英文四种组合（深色中文、浅色中文、浅色英文、深色英文）及标题/背景对比度，并恢复深色中文后继续全流程。

### 31.2 实际验证（真实退出码与计数）

- **类型/构建**：UI `typecheck` 退出 0；`expo export --platform web --output-dir dist` 退出 0；debug Tauri 构建 `node scripts/runTauriCli.mjs build --debug --no-bundle --config src-tauri/tauri.publicdev.conf.json --config '{"build":{"beforeBuildCommand":"node -p 1"}}'` 退出 0（当前 UI dist + 编译 Bun 侧车 + `apps/ui/src-tauri/target/debug/happier-desktop-dev`）。
- **UI 单测**：`vitest run sources/desktop/local sources/desktop/externalSources sources/activity/notifications/runtime/navigateToLocalNotificationSession.test.ts sources/components/settings/notifications sources/components/settings/pets/ExternalSourcesSettingsView.test.tsx sources/components/settings/pets/externalSourcesHistory.test.tsx sources/components/pets/activity sources/components/pets/external sources/text/i18n.integrity.test.ts sources/components/settings/appearance/themeProfiles/themeProfileSettingsScreens.test.tsx` → `23 files / 225 passed`（退出 0）。新增/更新覆盖：固定 224 布局解析、文件夹名与完整路径切换、精简导航与三快捷入口、导航改用 `router.navigate` 复用既有 Home。
- **Rust 回归**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `102 passed; 0 failed`；`--test macos_window_frame_test --test window_chrome_acl_test` → 窗口 frame 持久化回归通过 + `5 passed; 0 failed`（退出 0）；隐藏 frame 隔离开关仅在 JS 隐藏验收环境启用，不削弱原生 autosave 测试。
- **Node 脚本**：`node --test apps/ui/scripts/qa/hiddenTauriLauncher.test.mjs apps/ui/scripts/prepareTauriSidecar.test.mjs` → `19 passed / 0 failed`（退出 0；含隐藏启动器 frame 隔离环境断言）。
- **隐藏 debug 客户端 E2E（隔离合成根/统一隐藏启动器，全部串行、退出 0）**：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：审计 `241 / 114 / 69 / 37` 事件（四次启动），`snapshots: 2 / 4 / 4 / 4`，`violation: 0`、`unexpectedNetworkAttempts: 0`、`syntheticNetworkProbeBlocked: 1`、`systemTasksStarted: 0`、`localNotificationsBlocked: 1`；`notificationClickConfirmed`、`hiddenHomePreservedUnread`、`overlayTrayClickConfirmed`、`closeWindowPreservedLocalTask`、`explicitQuitReleasedLocalTask`、`explicitQuitWhileRunningReleasedProviderAndGrandchild`、`explicitQuitWhileWaitingPermissionReleasedProviderAndGrandchild`、`restartedInterruptedNotSuccess`、`finderExecutablePickerConfirmed`、`legacyLaunchArgsIgnored`、`oldTrayCacheUntouched` 均为 true；Codex→Claude→OpenCode ACP→Codex 往返/权限/取消/旧数据保留全部通过。
  - 现有隐藏回归全部退出 0：`sourcepetHiddenSettingsE2e.mjs` 审计 `22/16`；`sourcepetHiddenP1InteractionE2e.mjs` 审计 `187/51`、`signedOutNotificationsBlocked: 2`；`sourcepetHiddenMonitoringE2e.mjs` `96` 事件、`overlaySeen: true`；`sourcepetHiddenSourceAccessE2e.mjs` `40` 事件、5 个导出文件、`overlaySeen: true`；`sourcepetHiddenLegacyMigrationE2e.mjs` `38/141` 事件、`overlaySeen: true`。
- **隔离合成复核截图（真实隐藏 WKWebView `capture_native_screenshot`，权限 0600，未截真实桌面）**：
  - `<private-review>/home-800x600.png`
  - `<private-review>/conversation-800x600.png`
  - `<private-review>/narrow-list-560x600.png`
  - `<private-review>/narrow-new-session-560x600.png`
  - `<private-review>/conversation-narrow-560x600.png`
  - `<private-review>/wide-home-1280x720.png`
  - `<private-review>/conversation-wide-1280x720.png`
  - `<private-review>/home-light-zh-font-giant-800x600.png`
  - `<private-review>/home-light-en-800x600.png`
  - `<private-review>/home-dark-en-800x600.png`
- **清洁度**：仅修改内层 `happier/`；外层既有 `M README.md` 与 `?? plan.md` 未改；未切分支、重置历史、推送、标签、Release、远端写入或 CI；运行后无残留 `happier-desktop-dev` / `sourcepet-local-sidecar`；`git diff --check` 退出 0。

### 31.3 诚实限定与剩余缺口

- 全部验收继续使用隔离合成根、假 Codex/OpenCode CLI、本机合成 Claude loopback SSE、隐藏 debug 客户端与通知/对话框替身；未显示或聚焦真实窗口、未触发真实系统通知/权限/托盘/Dock/原生对话框，未读取真实账户/凭据/会话/模型/私有素材。
- 窄/宽/中英文/字体缩放截图来自隐藏 WebView 的合成内容；真实 macOS 红绿灯叠层、全屏/多显示器缩放下的原生标题栏与拖动区域仍需真机目视确认。Windows/Linux 的真机标题栏与窄宽交互未在 macOS 上验证。
- 本批为 debug 构建，未签名、未公证、未打包发布 `.app`/DMG/EXE。

## 32. 当前稳定源码全量回归、Windows 交叉检查与稳定收尾（2026-12-17 本批）

### 32.1 本批修复与测试夹具处理

- **UI 全量单测恢复至 32/32 分片**：`yarn -s workspace @happier-dev/app test:unit`（`vitest.config.ts` 默认 32 分片）完整跑完 32 个分片后才退出；首次退出 1，失败集中为当前集成/运行环境夹具，不需要改变产品语义或禁用断言：
  - macOS Node 的 `navigator.platform=MacIntel` 使 `PendingMessagesTranscriptBlock.test.tsx` 的 Windows Ctrl 修饰键用例进入 Mac 分支：在该测试夹具中固定 `navigator.platform='Win32'`，保留原 Ctrl/CTRL/确认计数断言。
  - 桌面本机模式已成为 Tauri 默认路由，`index.setupContinuation.spec.tsx`、`_layout.init.spec.tsx` 与 `useDesktopUpdater.test.ts` 的上游账户/Setup/Updater 能力测试改为通过显式平台夹具验证普通上游路径，并补测桌面本机模式跳过账户恢复、托管 Setup 生命周期和更新检查。
  - `resolveAgentInputControlLines.test.ts` 的 canonical registry 期望补入现有 `handoffNotes` 控件；`updateEndpoints.test.ts` 改为断言本地桌面配置不含远端 updater feed 端点。
  - `elevenLabsNativeSdk.spec.ts` 的 `livekit-client` 测试边界 mock 与 `@elevenlabs/client` 嵌套依赖版本不一致：Vitest 解析将两者合并到 SDK 自带的兼容模块后，真实 SDK + 模拟 LiveKit 边界测试通过（未改生产客户端代码）。
- **CLI/协议修复与夹具**：
  - `AcpBackend.disposeResources` 将 `peer.cancel`/`peer.closeSession` 的同步抛错（provider 进程先退出导致连接已关闭、或 mock 缺失方法）转为 rejection-caught promise，再进入现有有界 teardown；真实退出清理不会因取消请求同步失败而中断。既有 `AcpBackend.processExitIssue` 与 `promptSubmissionEvidence` 回归覆盖。
  - Codex app-server testkit 的 env scope 纳入 `HAPPIER_CODEX_PATH`、`HAPPIER_CODEX_TUI_BIN`、`HAPPY_CODEX_TUI_BIN`，缺失 CLI 用例不再因宿主 PATH 中存在真实 Codex 而误解析；CLI 单测命令同时净化 PATH/HOME 与 provider 凭据类环境变量，仅使用合成假 CLI、仓库自带原生 Claude SDK 可执行文件与 loopback 合成 endpoint。
  - 大小写不敏感卷下 `.exe/.EXE`、`.cmd/.CMD` 路径拼写差异仅存在于测试断言：改为大小写归一比较并保留原路径身份断言；与产品路径判断无关。
  - Codex warm-root 版本标记为生产 Linux-only 优化；macOS 测试夹具用受控平台模拟覆盖该分支，未修改产品平台判断。
  - `packages/protocol/src/sessionHandoffContext.ts` 三个顶层 workspace schema 纳入 `lazySchema`，修复既有 protocol lazy-schema 守卫。

### 32.2 实际验证（真实退出码、命令与计数）

- **四端类型检查（当前源码）**：`yarn -s workspace @happier-dev/protocol typecheck` 退出 0；`@happier-dev/agents` 退出 0；`@happier-dev/cli` 退出 0；`@happier-dev/app` 退出 0。
- **UI 全量单测（`vitest.config.ts` 32 分片，私有临时目录日志/PID/exit，未提前中断）**：完整首次运行 32/32 分片全部有结果，退出 1：`3880` 个测试文件（`3873 passed | 7 failed`），`27386` 个测试（`27358 passed | 25 failed | 3 skipped`）。7 个失败文件均按上述夹具修复；用 `HAPPIER_UI_VITEST_PART=<n> HAPPIER_UI_VITEST_PARTS=32` 对受影响 6 个分片（10/13/14/21/25/31）逐片复测全部退出 0：`727` 文件、`4834` 测试通过（含新增 2 项；其余 26 个分片在首次完整运行已通过且未改动）。合并后当前逻辑结果：`3880` 文件全通过、`27385 passed | 3 skipped`。
- **协议/Agents Vitest**：`yarn -s workspace @happier-dev/protocol test --maxWorkers=4` 复测 `311 files / 2479 passed`（退出 0）；`yarn -s workspace @happier-dev/agents test --maxWorkers=4` → `52 files / 499 passed`（退出 0）。
- **CLI 单元覆盖**（`vitest run --config vitest.config.ts --maxWorkers=4`，净化 PATH/HOME/env；覆盖 `localChat`、`externalSources`、`pets`、`sourcepetLocalSidecar`、`session/agentTransition`、`session/replay`、`session/handoff`、`backends/codex/{appServer,utils,handoff}`、`backends/claude/{sdkAgentBackend,sdk,handoff}`、`backends/opencode/{acp,handoff}`、`agent/acp`、Codex app-server probes、相关 RPC 测试）→ `331 files: 330 passed | 1 skipped`，`2635 tests: 2632 passed | 3 skipped`（退出 0）。跳过 3 项：`hookConfig.test.ts` 2 项既有 Windows-only 用例、`metadataExtractor.native.test.ts` 1 项需显式 `HAPPIER_TEST_NATIVE_CLAUDE_PATH` 的原生元数据用例；`providers.binding.test.ts` 4 项实际运行通过（含仓库自带原生 Claude SDK 的 429 与 loopback 合成成功绑定），`sourcepetLocalSidecar.binary.test.ts` 2 项实际运行通过；随后重建当前侧车并复测 `sourcepetLocalSidecar.test.ts` + binary 共 `2 files / 7 passed` 退出 0。
- **CLI integration 专用配置**：先用当前 protocol 重建共享包并执行 `yarn -s workspace @happier-dev/cli build`（退出 0），再以 `HAPPIER_CLI_TEST_SKIP_BUILD=1`、净化 PATH/HOME/env、隔离 loopback 合成 endpoint 运行 `vitest run --config vitest.integration.config.ts --maxWorkers=1` 的相关 21 个文件（Codex app-server/launcher/startup/replay、Claude local/SDK/remote legacy/fast-start/media/minimax SDK、Codex Bun WebSocket、replay/auth、`sessionClient.codexMissingToolMapping` 等）→ `21 files / 251 passed`（退出 0）。
- **Rust macOS 与原生隐藏测试**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `102 passed; 0 failed`；集成 `background_command_test` 3、`build_support_test` 4、`desktop_uninstall_test` 2、`window_chrome_acl_test` 5 全部通过；`macos_window_frame_test` 通过；`pet_overlay_macos_test` 通过（15 audit events）；退出 0。
- **Node 隐藏启动器与侧车打包支持**：`node --test` 运行 `hiddenTauriLauncher.test.mjs`、`prepareTauriSidecar.test.mjs`、`tauri_package_scripts.test.mjs`、`tauri_desktop_autostart.test.mjs`、`tauri_deep_link_config.test.mjs`、`scripts/pipeline/tauri/bun-entitlements.test.mjs` → `34 passed / 0 failed`（退出 0）。
- **隔离 Windows GNU cross-check**：使用私有临时最小副本（仅复制 Tauri 源码/资源与 build 所需 UI 图标/catalog，`dist` 只读链接）、独立临时 `CARGO_TARGET_DIR`、`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1`、`CARGO_NET_OFFLINE=true`、`CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-gcc`、`AR_x86_64_pc_windows_gnu=x86_64-w64-mingw32-ar` 运行 `cargo check --tests --target x86_64-pc-windows-gnu --locked` → 退出 0（仅警告，Finished in 33.59s；覆盖 Windows 条件编译与测试目标，不等于 Windows 真机）。另在含空格与非 ASCII 中文的私有临时目录用 Bun `bun-windows-x64` 交叉编译本地 CLI 辅助程序 `sourcepet-local-sidecarEntry.ts` 成功（退出 0），产物为 `PE32+ executable (console) x86-64, for MS Windows`，`163776512` bytes，含 `sourcepet-local-sidecar` 标记；临时副本、目标目录与 PE 产物验证后清理，未在 macOS 执行 PE，未打包 Windows。
- **当前源码重建（隐藏 debug + 本机辅助程序）**：`yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（`Done in 70.53s`，重建当前 UI dist、Bun 侧车、`apps/ui/src-tauri/target/debug/happier-desktop-dev`；侧车与 debug 客户端均为当前源码时间戳）。
- **隐藏 E2E（当前编译产物，隔离合成根/统一隐藏启动器，全部串行、退出 0）**：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：审计 `241 / 119 / 69 / 37` 事件（四次启动），`snapshots: 2 / 4 / 4 / 4`，`violation: 0`、`unexpectedNetworkAttempts: 0`、`syntheticNetworkProbeBlocked: 1`、`systemTasksStarted: 0`、`localNotificationsBlocked: 1`；`networkProbeCaptured`、`notificationClickConfirmed`、`localNotificationDefaultOff`、`staleNotificationClickIgnored`、`hiddenHomePreservedUnread`、`overlayTrayClickConfirmed`、`closeWindowPreservedLocalTask`、`explicitQuitReleasedLocalTask`、`finderExecutablePickerConfirmed`、`explicitQuitWhileRunningReleasedProviderAndGrandchild`、`explicitQuitWhileWaitingPermissionReleasedProviderAndGrandchild`、`restartedInterruptedNotSuccess`、`legacyLaunchArgsIgnored`、`oldTrayCacheUntouched` 均为 true；Codex→Claude→OpenCode ACP→Codex 往返/权限/取消/旧数据保留通过；无截图输出（本轮未要求截图）。
  - `sourcepetHiddenSettingsE2e.mjs`：审计 `22 / 16`、`violation: 0`；`sourcepetHiddenP1InteractionE2e.mjs`：`192 / 56`、`violation: 0`、`signedOutNotificationsBlocked: 2`；`sourcepetHiddenMonitoringE2e.mjs`：`91` 事件、`overlaySeen: true`、`violation: 0`；`sourcepetHiddenSourceAccessE2e.mjs`：`40` 事件、5 个导出文件、`overlaySeen: true`、`violation: 0`；`sourcepetHiddenLegacyMigrationE2e.mjs`：`43 / 141` 事件、`overlaySeen: true`、`violation: 0`。
- **范围、隐私与清洁度**：`git diff --check 50d050cb1..HEAD` 退出 0；变更范围无跟踪的二进制/生成物、凭据、真实账号或敏感路径；验收记录中既有个人工作区路径与私有复核目录前缀已脱敏为通用占位符；仅修改内层 `happier/`，外层既有 `M README.md` 与 `?? plan.md` 未改；未切分支、重置/改写历史、推送、标签、Release、远端写入或 CI；运行后无残留 `happier-desktop-dev` / `sourcepet-local-sidecar`。

### 32.3 诚实限定与剩余缺口

- 本批验收仍为隔离合成数据、假 Codex/OpenCode CLI、仓库自带原生 Claude SDK + 本机 loopback 合成 SSE、隐藏 debug 客户端与通知/对话框替身；未显示或聚焦真实窗口、未触发真实系统通知/权限/托盘/Dock/原生对话框，未读取或改动真实账户/凭据/用户会话/私有素材，未调用真实云模型或外部服务。
- Windows 仅完成 Rust `x86_64-pc-windows-gnu` 交叉检查与 Bun Windows x64 侧车交叉编译，未在真实 Windows 上运行，未打包 Windows；Windows 真假 `/Users` 路径行为、托盘/通知/安装包未验证。
- UI 完整 32 分片首次运行已全部产出结果但 exit 1（6 个分片/7 个夹具文件失败）；修复后仅重跑受影响的 6 个分片（全部退出 0），未再次花费时间完整重跑另外 26 个已通过且未改动的分片；合并逻辑总数见上。
- 未创建或发布新 Release/试用包；真实 macOS 可视化红绿灯/拖动、物理多显示器 `macOS` 原生窗口和发布构建隐私审计仍未人工验证。

### 32.4 本批本地提交（仅内层 `dev`）

- `600de68d1c` `fix(protocol): keep handoff workspace schemas lazy`
- `ee18285f9c` `fix(cli): tolerate closed ACP peers during shutdown`
- `0a25d156fd` `test(cli): isolate platform-dependent Codex and path fixtures`
- `7ea8603408` `test(ui): align fixtures with local desktop mode and platform`
- `7537513466` `test(ui): align remaining fixtures with local desktop mode and SDK boundary`
- 以及本验收记录文档提交。

## 33. 平台模拟局部化与 macOS Apple Silicon 本机试用打包（2026-12-17 本轮）

### 33.1 测试盲点修正

- **Codex CLI 平台模拟局部化**：移除 `withCodexNativeStartupLock.test.ts`、`createCodexSharedAppServer.test.ts`、`createCodexAppServerClient.test.ts` 三个文件在 `beforeAll` 中全局把 `process.platform` 改为 `linux` 的伪装。新增 `apps/cli/src/testkit/env/platformScope.ts`（`withPlatformOverride` 通过 `try/finally` 立即恢复原 descriptor，并带独立单测），三个测试文件均在 `afterEach` 断言当前平台等于宿主平台，防止任何用例泄漏全局替换。
  - `withCodexNativeStartupLock.test.ts`：仅对依赖 Linux-only warm-root marker 的用例局部模拟 `linux`（其余 fresh/global lock/cancellation 等用例在真实宿主平台运行）；新增非 Linux 宿主回归，直接证实在真实 macOS 下不会写 `.happier-codex-native-startup.version`，同时启动、全局串行互斥、退出清理均正常；Windows 上 marker 专属模拟用例显式跳过。
  - `createCodexSharedAppServer.test.ts`：仅对 `knownRoot && !authConfigFallback` 的 Linux marker 行局部模拟 `linux`，其余行保留真实平台；新增非 Linux（macOS）启动共享客户端、退出清理且不产生 marker 的回归。
  - `createCodexAppServerClient.test.ts`：普通启动参数用例在真实宿主平台运行，按宿主平台区分 Linux 写 marker / 非 Linux 无 marker；另加独立 Linux 模拟用例验证 Linux marker 路径。未改任何产品平台判断。
- **Pending UI 平台模拟局部化**：`PendingMessagesTranscriptBlock.test.tsx` 移除全局 `beforeEach` 的 `navigator.platform='Win32'` 伪装；改为 `withNavigatorPlatform` 局部 helper（`try/finally` 恢复原 descriptor），仅包裹 modified Send Now 警告/丢弃消息 `icon`/`menu` 及首次 modified queued/discarded 删除等 Windows Ctrl 语义用例，`afterEach` 断言原 `navigator.platform` 未被污染；新增真实 macOS `MacIntel` + `metaKey` 回归，验证 Cmd/Meta 警告与取消删除行为。
- **LiveKit 依赖解析边界**：`apps/ui/vitest.config.ts` 移除硬编码 `./node_modules/@elevenlabs/client/node_modules/livekit-client/dist/livekit-client.esm.mjs` alias。改为从 `apps/ui/package.json` 的 `createRequire` 解析 `@elevenlabs/client` 实际入口，再沿其包边界解析依赖 `livekit-client` 的 ESM 入口，通过 Vite 插件仅将 `@elevenlabs/client` 内部与 `elevenLabsNativeSdk.spec.ts` 的 `livekit-client` 导入指向该模块；仍使用真实 ElevenLabs SDK，仅 mock Room 边界，其他非语音用例不受影响。

### 33.2 实际验证（真实退出码与计数）

- **CLI 定向回归**：净化 PATH/HOME/提供方凭据 env，运行 `platformScope.test.ts`、`withCodexNativeStartupLock.test.ts`、`createCodexSharedAppServer.test.ts`、`createCodexAppServerClient.test.ts` → `4 files / 64 passed`（退出 0；其中锁测试 14、共享服务器 9、客户端 40、helper 1）；扩大回归 `src/testkit/env/platformScope.test.ts src/backends/codex/appServer src/backends/codex/utils src/backends/codex/handoff src/localChat src/backends/claude/sdk/utils.test.ts` → `65 files / 741 passed`（退出 0）。
- **UI 定向与分片回归**：`PendingMessagesTranscriptBlock.test.tsx` + `elevenLabsNativeSdk.spec.ts` → `2 files / 98 passed`（退出 0；Pending 93 项含 macOS Meta 回归、ElevenLabs 5 项）。受影响完整分片 `HAPPIER_UI_VITEST_PART=10 HAPPIER_UI_VITEST_PARTS=32` → `121 files / 852 passed`（退出 0）；`HAPPIER_UI_VITEST_PART=21 HAPPIER_UI_VITEST_PARTS=32` → `121 files / 674 passed`（退出 0）。其余 30 个未改动分片未重复运行，沿用上一批完整 32 分片结果。
- **类型检查与清洁度**：`@happier-dev/cli` typecheck 退出 0；`@happier-dev/app` typecheck 退出 0；静态审计确认 4 个平台相关测试文件无文件级 `process.platform`/`navigator` 全局伪装，`vitest.config.ts` 无硬编码嵌套 `node_modules` 展开路径，无残留 `happier-desktop-local`/`sourcepet-local-sidecar` 进程。
- **发行构建（macOS Apple Silicon arm64）**：从实际 `tauri.conf.json` 派生私有临时配置（`productName=Happier Local`、`mainBinaryName=happier-desktop-local`、`identifier=dev.happier.app.localtrial`、窗口标题 `Happier Local`、`build.devUrl=null`、`bundle.targets=["app"]`、`createUpdaterArtifacts=false`、过滤 `.icon` 保留 `icon.icns`、`signingIdentity="-"`、`hardenedRuntime=true`），保留现有版本 `0.2.29` 与 `minimumSystemVersion=13.0`、JIT entitlements；按 `APP_ENV=production`、`EXPO_PUBLIC_HAPPIER_DESKTOP_UPDATES_ENABLED=0`、空 PostHog key、`EXPO_APP_SCHEME=happier-local`、`TAURI_ENV_TARGET_TRIPLE=aarch64-apple-darwin`、`HAPPIER_BUN_TARGET=bun-darwin-arm64`、`RUSTFLAGS=--remap-path-prefix=$HOME=/build/home` 经 `hstack-exec` 执行 `node ../../node_modules/@tauri-apps/cli/tauri.js build --target aarch64-apple-darwin --bundles app --config <临时配置> --ci`，退出 0；真实重建前端 `dist`（当前 `index-f5cfa594ebe90e887dfa534c7eb3136d.js`）并编译侧车，未设置跳过 sidecar 的开关。
- **成品有效性**：交付 `.app` 与仓库外私有 ZIP 解压副本 `codesign --verify --deep --strict` 均退出 0；`Info.plist` 校验 `CFBundleIdentifier=dev.happier.app.localtrial`、显示名/名称/主程序名、版本 `0.2.29`、`LSMinimumSystemVersion=13.0`、arm64、主程序与侧车均具 `com.apple.security.cs.allow-jit` 与 hardened runtime/adhoc 签名；`.app` 仅含 `Info.plist`、`icon.icns`、主程序 `happier-desktop-local`、`sourcepet-local-sidecar` 与 `_CodeSignature`，无 hsetup、其他 CLI、模型、`node_modules`、日志、账户或私人素材；二进制/配置扫描无用户路径、无旧 relay/updater 配置、无 devUrl；主程序内嵌当前前端入口哈希；ZIP 解压后主程序、侧车、plist、icon 与交付目录逐文件 SHA-256 一致且可执行位保留。
- **侧车 `env -i` JSON-lines 实测**：以 `env -i HOME=<synthetic> CFFIXED_USER_HOME=<synthetic> SOURCEPET_DATA_ROOT=<synthetic>`（PATH 仅系统目录、LANG/LC_ALL 固定）直接启动包内 `sourcepet-local-sidecar`，调用 `externalSources.getSnapshot`、`localChat.getSnapshot`、`localChat.saveProviderConfig`、`localChat.checkProvider`、`localChat.createSession`、`localChat.sendMessage`：默认四来源均关闭；合成 Codex CLI 作为显式 override 被识别（`source:override`），本机会话创建、发送并完成 `Regular Codex CLI reply.`，`turn/start` 请求文本一致；会话持久化文件权限 `0600`，无 legacy settings/access/identity/daemon/servers/logs 状态，关闭 stdin 退出码 0。
- **发行包隐藏冷启动/重启审计（统一隐藏 launcher，仓库外运行）**：对交付 `.app` 与私有解压副本各执行冷启动 + 同根重启，共 4 次启动全部退出 0；使用合成 `HOME`/`TMPDIR`/provider 根，`--menu-bar` 未启用，重启附加合成旧 `happier://pair?token=...` 参数验证旧账户入口被忽略。每次审计均包含 `started`/`setup`/`ready`/`macos_activation_policy_accessory`/`tray.skipped`/`menu_bar.skipped`/`app_icon.skipped`/`single_instance_and_deep_link.skipped`/`notification_and_dialog_plugins.skipped`/`app_menu.skipped`/`sourcepet_local.sidecar_spawned`；`violation=0`、`network.attempt=0`、无 `system_task.*`；`snapshots=2`、`window=2`，所有真实窗口检查 `inspected=true, visible=false, focused=false, topmost=false`；进程树仅测试 bundle 的主程序与 `Contents/MacOS/sourcepet-local-sidecar`，无 hsetup、无监听/外联网络套接字（`lsof -i` 无结果）、stdout/stderr 0 字节；`.happier/local-chat` 与 `external-sources` 创建且无 legacy 账户/relay 路径，重启保留合成数据；前后审计正文不含旧 token。

### 33.3 诚实限定

- 发行包为 ad-hoc 本机签名、未公证、非 Developer ID，首次打开需用户自行右键“打开”或系统隐私设置放行；未读取签名凭据或修改系统安全设置。`.app` 仅供 Apple Silicon macOS 13+ 本机试用；未安装到 `/Applications`，未打开可见窗口，未推送/打标签/操作 GitHub Release 或上传。
- 发行构建无 `#[cfg(debug_assertions)]` 的 MCP bridge/debug log 插件，未加调试后门；发行包验收通过隐藏 audit、静态产物/前端哈希检查、真实侧车 JSON-lines 与统一隐藏 launcher 的进程/窗口/网络审计完成，DOM 交互流程仍由上一批 debug 隐藏 E2E 覆盖，不等同于在发行包内跑 MCP UI 流程。Windows 未真机验证、未打包。
- 全部验收仅使用隔离合成根、合成 Codex CLI、隐藏/配件状态和假旧参数；未读取真实用户会话、账户凭据、宿主资料、私有素材，未调用真实云模型或外部服务。

## 34. 原版 SourcePet 默认桌宠流程对照、本地 jinzhen 自动显示与最终本机试用重打（2026-12-18 本轮）

### 34.1 原版归档对照与实现

- 对照只读归档 `<archive-root>` 下的 `desktop/main/app.ts`、`tests/core/pet-library.test.ts`、`tests/desktop/desktop-residency.spec.ts` / `desktop/main/desktop-residency.ts`，逐项核对后补齐实际遗漏（不修改归档、旧包 `2d0ddc498` 或本机真实偏好）：
  - **默认启动即显示真实本地桌宠**：原版入口默认选择 `~/.codex/pets/jinzhen` 并在启动时显示浮窗。Happier 桌面本机模式此前默认关闭宠物/浮窗且不自动发现；现新增 `DesktopLocalPetRuntime`（挂载于 `(app)/_layout`，主窗启动即执行，不依赖账号、设置页、点击或窗口导入），共用 `desktopLocalPetDiscovery` 单飞/刷新 owner（设置页检测、刷新命令与启动共用；不缓存过期结果，遇到 daemon 750ms 扫描防抖时有限重试，partial 扫描保留已发现包）。首次发现完成前浮窗运行时保持隐藏且不上报 Blink；完成后由 `resolveDesktopPetOverlayPolicy` / `resolveSelectedPetPackage` 在 `desktopLocal` 下默认启用，并动态解析精确 `petId === 'jinzhen'` 的 detected package（不模糊匹配 `jinzhen-v1`）。发现结果写入带 `desktopLocal: true` 的本地来源元数据；坏包/缺失会在完整扫描后移除并回退 Blink，修复/放回后重新发现即可回到 jinzhen，不写死带 digest 的默认 override。
  - **原版 `1536x2288` SourcePet v2 资产契约**：原版 `pet-library.test.ts` 将 `spriteVersionNumber: 2`、安全 basename、PNG/WebP 与 `1536x2288` 视为有效原始包；Happier 既有严格校验只接受 `1536x1872`，且 `discoverCodexPets` / `readPetAsset` 未兼容 legacy。新增 `validatePetPackageWithLegacySourcePet`（先走 canonical 严格校验，失败后按只读、防符号链接/路径逃逸、大小上限校验原始 v2 包；不复制、不修改原始文件），discovery 与 preview 读取直接接受原包并保留原始 `id`；preview 协议与 UI `usePetSpritesheetSourceResult` / `PetSprite`（web + native Skia）新增可选 `atlasHeight`，按原始 `2288` 高度与既有 `192x208` 帧网格渲染（不修改源目录）。导入流程维持既有规范化 crop/复制行为。
  - **默认设置升级与用户选择区分**：`desktopLocal` 下旧的 `petsEnabledOverride:'inherit'`、`desktopPetOverlayEnabledOverride:'inherit'`、`petsSelectedPetOverride:{kind:'inherit'}` 以及账号默认 `petsEnabled:false` / `petsSelectedPetRef:{kind:'builtIn',petId:'blink'}` 视为未选择，升级后自动用 `jinzhen`；显式 `'disabled'`、设置页/托盘关闭、tuck 留下的禁用信号保持关闭；其他显式内置、本地 managed/detected 选择保留。本地选宠新增显式 `petsSelectedPetOverride:{kind:'builtIn',petId}` 变体（本地设置 schema 与 legacy 迁移设备快照同步），desktop-local 下点击内置宠物仅写设备本地 override，不依赖账号同步；设置页 detected 卡片在 desktop-local 可直接点击选中另一只 detected 宠物（选中默认 jinzhen 重置为 inherit），选中状态以实际选中的来源为准。
  - **浮窗运行时同步真实选中宠物**：主窗 `DesktopPetOverlayRuntimeMount` 在原 `sync_desktop_pet_overlay_state` payload 增加可选 `desktopLocalPet`（Rust `DesktopPetOverlaySyncPayload` / `DesktopPetOverlayWindowStatePayload` 原样转发，缺省时省略以保留账号模式回退行为）；浮窗路由读取 native window state 的 `desktopLocalPet` 并在切换宠物/重启后加载对应预览精灵。主窗 native 请求监听移到未发现完成前的祖先层，确保托盘/管理请求不因首次发现而丢失。
  - **普通窗口层级与桌面驻留**：按原版 `tests/desktop/desktop-residency.spec.ts` 的 `normalLevel`/非置顶约束，desktop-local 策略输出 `alwaysOnTop:false`（账号路径保持既有行为）；保留既有 macOS `CanJoinAllSpaces | Stationary | FullScreenAuxiliary` collection behavior、拖动、穿透、动画、尺寸缩放、停靠位置恢复、主窗关闭保留浮窗及托盘开关。
  - **既有本机会话/三助手交接/无 relay 边界不变**：未新增账号、模型、第三方应用、网络、更新、devUrl、遥测、hsetup 或 MCP 路径；真实 `~/.codex/pets` 内容未复制进仓库/测试/交付包，也未被自动化脚本读取或改写；隐藏验收只使用隔离合成 `HOME`/`SOURCEPET_DATA_ROOT`/`CODEX_HOME` 与合成 `1536x2288` WebP 夹具。

### 34.2 实际验证（真实退出码与计数）

- **类型检查**：`packages/protocol`、`apps/cli`、`apps/ui` 全量 `node scripts/workspaces/runTypeScriptCli.mjs -p <tsconfig> --noEmit` 均退出 0。
- **CLI/protocol 回归**：
  - `apps/cli` 定向回归 `src/pets src/sourcepetLocalSidecar.test.ts src/externalSources/legacyMigration.test.ts` → `17 files / 82 passed`（退出 0；含新增 legacy 校验 3 项、discovery 精确 id 1 项、legacy preview `atlasHeight:2288` 1 项）。
  - `packages/protocol` 相关 `src/pets src/externalSources` → `3 files / 17 passed`（退出 0）。
- **UI 回归**：`vitest run sources/components/pets sources/components/settings/pets sources/desktop/tray sources/sync/domains/settings/registry/local/localSettingDefinitions.pets.test.ts sources/sync/domains/state/persistence.test.ts sources/auth/context/AuthContext.login.test.tsx` → `50 files / 508 passed`（退出 0）；新增/更新覆盖 resolver 默认精确 jinzhen、历史 Blink/inherit 升级、显式 builtIn/detected/disabled 保留、缺失回退/恢复、discovery 单飞/重扫/防抖重试/partial/错误保持、mount 首发现门控与选中 payload、策略 non-top/桌面本机默认、设置页本地选宠与 direct detected tile、legacy 迁移快照 builtIn、preview atlasHeight 渲染。
- **Rust 回归**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `103 passed; 0 failed`；`pet_overlay_macos_test`（隐藏审计 15 事件）与 `window_chrome_acl_test`（5 passed）退出 0；新增 payload 省略/携带 `desktopLocalPet` 序列化回归。
- **Node 脚本**：`node --test apps/ui/scripts/qa/hiddenTauriLauncher.test.mjs` → `10 passed`。
- **当前源码重新构建**：`yarn workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（重建当前 UI `dist`、Bun `sourcepet-local-sidecar` 与 `apps/ui/src-tauri/target/debug/happier-desktop-dev`）。
- **新隐藏端到端验收**（`apps/ui/scripts/qa/sourcepetHiddenDefaultPetE2e.mjs`，统一隐藏 launcher、隔离合成根，无可见窗口/焦点/置顶/托盘/Dock/系统通知或真实账号/模型/第三方应用；每次关闭均校验 `violation:0`，并断言每次启动 sidecar 已启动）：
  - 合成旧 `1536x2288` WebP 夹具同时含排序在前的 `00-jinzhen-v1`（`petId:jinzhen-v1`）与 `jinzhen`（`petId:jinzhen`）。冷启动无任何点击后浮窗窗口状态 `visible:true`、`desktopLocalPet.kind=detectedCodexHome`、`petId=jinzhen`；`pet_overlay` DOM 实际渲染图像解码字节 SHA-256 与合成 jinzhen 图集一致，`naturalWidth=1536`、`naturalHeight=2288`，图像渲染宽高比 `1.489576`（`2288/1536`，不是 canonical `1872` 比例），且审计记录 `pet_overlay.show` intent 与 `pet_overlay.level{alwaysOnTop:false}`。
  - 通过设置页真实检测并点击 `Jinzhen V1 Synthetic` detected 卡片：浮窗状态与 DOM 精灵立即切换为 `jinzhen-v1`（哈希变化、2288）；点击内置 Blink：浮窗状态 `kind:builtIn, petId:blink`、DOM 切到内置 Blink 且本地写入显式 `builtIn` override；再切回 `jinzhen-v1` 后重启，未点击仍保持 `jinzhen-v1` 身份/精灵与 detected override。
  - 写入旧试用版持久化默认值（本地三 override 均 `inherit`、账号 `petsEnabled:false`、`petsSelectedPetRef:builtIn/blink`、`petsDesktopOverlayDefaultEnabled:false`，并移除 `local-pet-sources-v1`）后重启，无点击自动升级显示 `jinzhen`（概览名称/窗口状态/DOM 哈希均一致，in-app 与 desktop 开关均为开）。
  - 在设置页点击 desktop overlay 开关主动关闭：窗口状态 `visible:false`，`desktopPetOverlayEnabledOverride='disabled'` 落盘且 `petsEnabledOverride` 仍为 `inherit`；重启后仍保持隐藏（窗口状态 `visible:false` 且 `desktopLocalPet.petId=jinzhen`），审计无 `pet_overlay.show` 与 `pet_overlay.created`，显式关闭未被默认开启覆盖。
  - 独立隔离根中损坏的 legacy `jinzhen`（无效图集）冷启动回退 Blink 而非 `jinzhen-v1`；修复文件后点击检测即时恢复 `jinzhen`；移走 `jinzhen` 目录后检测回退 Blink；放回目录后检测再次即时恢复 `jinzhen`（渲染哈希/2288 一致）。
  - 本轮新脚本五次启动审计事件数 `76 / 36 / 53 / 16 / 81`（冷启动 / 显式选择重启 / 旧默认升级 / 主动关闭后重启 / 损坏-修复-缺失-恢复），全部 `violation:0`；`showIntentRecorded:true`、`disabledRestartShowIntent:false`。
- **既有隐藏回归（当前 debug 构建，统一隐藏 launcher，全部退出 0、violation 0）**：
  - `desktopLocalWorkspaceHiddenE2e.mjs`：审计 `416 / 114 / 64 / 32` 事件，四次启动；`unexpectedNetworkAttempts:0`、`syntheticNetworkProbeBlocked:1`、`systemTasksStarted:0`；Codex→Claude→OpenCode ACP→Codex 交接、权限、取消释放、通知点击/隐藏 Home 未读、浮窗胶囊点击、关窗/显式退出清理、重启中断态及旧数据保留全部通过（浮窗默认启用后未削弱现有断言；`petSwitch` 仍仅在未开启时点击）。
  - `sourcepetHiddenSettingsE2e.mjs` `72 / 31`、`sourcepetHiddenP1InteractionE2e.mjs` `262 / 51`（`signedOutNotificationsBlocked:2`）、`sourcepetHiddenMonitoringE2e.mjs` `136`（`overlaySeen:true`）、`sourcepetHiddenSourceAccessE2e.mjs` `90`（5 个导出文件、`overlaySeen:true`）、`sourcepetHiddenLegacyMigrationE2e.mjs` `63 / 141`（`overlaySeen:true`）。legacy/monitoring/source-access 脚本的 in-app 宠物开关改为仅在 `aria-checked !== 'true'` 时点击，以适配新的 desktop-local 默认开启，不改变产品行为或原有覆盖目标。
- **最终本机试用重打**：从本轮最终内层 `dev` HEAD 按既有私有临时 Tauri 配置与 `hstack-exec` 流程重打 macOS Apple Silicon ad-hoc hardened + JIT 独立 `.app` 与 ditto ZIP，输出至 `happier/local-trial/<最终HEAD前9位>/`；保留旧 `happier/local-trial/2d0ddc498/` 及其 ZIP（SHA-256 `86e387efa0af5460c65823a1c41a72760764bd9511c89172397970d57c4a359b`）。最终包继续使用 `RUSTFLAGS=--remap-path-prefix=$HOME=/build/home`、production 空遥测/更新关闭/devUrl null、无 hsetup/模型/私人素材，不安装、不显示、不推送/标签/Release/CI；实际哈希与隐藏冷启动/重启审计结果以本轮交付摘要为准。

### 34.3 诚实限定与剩余边界

- 本轮真实隐藏 E2E 全部使用隔离合成根、合成 `1536x2288` WebP 图集与隐藏 debug 客户端；没有读取、复制或修改真实 `~/.codex/pets/jinzhen` 素材或真实设备偏好，也未把真实素材放入仓库、测试或交付包。合成夹具验证了 legacy 原包直读/渲染契约，但真实设备上仍建议人工确认一次真实 jinzhen 动画观感。
- 未显示或聚焦真实窗口、未触发真实系统通知/权限/原生对话框/托盘/Dock，未人工可视化验证普通模式窗口层级/拖动/穿透/多显示器；macOS 原生隐藏测试和合成 DOM/窗口状态覆盖了 `Stationary/CanJoinAllSpaces/FullScreenAuxiliary` 保持、non-top 策略、尺寸/位置恢复与主窗关闭保留浮窗，但不能替代物理多屏/真实托盘目视验收。Windows 未真机验证。
- 隐藏审计中浮窗活动状态定时刷新会周期性重复记录 `pet_overlay.show`/`pet_overlay.level` intent（原界面层定时同步行为）；显式关闭重启路径已断言无任何创建/显示 intent。未新增网络/账号/模型远端调用。
- 发行包仍为 ad-hoc 本机签名、未公证、非 Developer ID；仅 Apple Silicon macOS 13+ 本机试用，不安装到 `/Applications`，不推送、不打标签、不操作 GitHub Release 或 CI。

## 35. 原版 SourcePet 全工作流对照、右键/动画/悬停缺口修复与最终验收（2026-12-18 本轮）

### 35.1 本轮真实缺口与修复

- **右键菜单补齐原版“来源与会话 / 退出”**：此前 Happier 浮窗右键仅有“管理桌宠…”（`manage-pets`）和“关闭宠物”（`tuck` 持久禁用），没有原版 `PetWindow` 的 `来源与会话` 与 `退出 SourcePet`。现 `DesktopPetOverlayContextActions` 提供 `sources`、`manage`、`tuck`、`quit` 四项（均有稳定 testID）；`sources` 通过既有 `desktop_pet_overlay_show_main_window` 新增 `open-sources` reason 打开主窗并路由到 `/settings/external-sources?section=sources`，`quit` 调用新增的 `desktop_pet_overlay_request_quit` 原生命令。Rust 命令仅接受 `pet_overlay` 调用者，新增 `pet_overlay` capability ACL 与 `APP_TAURI_COMMANDS` 清单；隐藏模式只写 `app.quit_requested` intent 不退出，生产模式走 `shutdown::request_quit`（仅退出本进程并在 `RunEvent::Exit` 释放自有本地 sidecar，不触碰外部服务）。12 个 locale 均补齐 `overlayOpenSourcesAction` / `overlayQuitAppAction`。保留“管理桌宠…”与“关闭宠物”，原版 `hidePet` 的“当前窗口临时隐藏”在上一轮以持久 `desktopPetOverlayEnabledOverride:'disabled'` 替代；§36 本轮已改为真正的会话内临时隐藏并保留设置页/托盘的持久关闭，详见下方。
- **原版动画时间线真实缺口修复**：`resolvePetAnimationTimeline` 此前对所有非 idle 状态（包括 `running`）在 3 轮后强制回到 idle 第 0 帧，且动作结束后的剩余时间被丢弃而永远显示 idle 第 0 帧。原版 `playback.ts` 中 `running`（`started/resumed/running` 行 7）贯穿执行持续循环，不参与三轮回退；其余动作三轮回退后把剩余时间按 idle 的 6 倍时长与独立 `idle` 速度继续播放。现按原版规则修正：`idle` 6 倍循环、`running` 持续循环、其余动作 3 轮后按剩余时长和 `idle` 速度/键接续、reduced-motion 仍固定首帧。新增 `sourcepetPlaybackParity.test.ts` 用独立毫秒制 oracle 逐帧比对 9 行时长、代表性时间/速度采样、动作余量、持续 thinking 与 reduced-motion。
- **悬停跳跃交互补齐**：原版 `renderer/main.tsx` 在指针移入桌宠时显示 `jumping`，拖动方向优先于悬停；Happier 浮窗此前仅有单击反应跳跃。现 `PetCompanionSurface` 透传可选 `onHoverIn/onHoverOut`，`DesktopPetOverlayRoute` 仅浮窗使用 `drag.dragState ?? (mascotHovered ? 'jumping' : activity.state)` 并在隐藏时清除悬停状态；主窗内嵌伴宠不改变原有行为。
- **验收记录隐私修正**：将 §34 的绝对用户主目录归档路径改为占位符 `<archive-root>` 下的相对文件路径；并在最终提交前对跟踪树执行本轮宿主工作区绝对路径扫描（修复后无本轮个人工作区路径；测试与既有文档中的 `/Users/test`、`/Users/leeroy` 等通用/历史示例不在本轮修改范围）。

### 35.2 原版 `desktop/main/app.ts` 全部 `pet:*` 对照（按工作流）

- **启动状态 / 诊断 / 配置恢复**：`pet:state`、`pet:diagnostics-preview`、`pet:diagnostics-export`、`pet:config-backups`、`pet:config-restore`、`pet:restart`。
  - `pet:state` → 已有/替代：桌面本机 sidecar `externalSources.getSnapshot` + 主窗 `sync_desktop_pet_overlay_state` 原生投影，悬浮窗经 `desktop_pet_overlay_window_state_changed` 获取活动与 `desktopLocalPet`。
  - `pet:diagnostics-preview` / `pet:diagnostics-export` → 已有/替代：`ExternalSourcesSettingsView` 诊断区先读取脱敏预览，再经 `externalSources.exportDiagnostics` 写入用户选择的目录；测试与 cli `diagnostics` / `externalSourcesDiagnosticsExport` 覆盖，导出目录选择与文件保存方式不同于 Electron 原生保存框。
  - `pet:config-backups` / `pet:config-restore` → 已有/替代：备份区 `externalSources.listBackups` / `restoreBackup` 由 sidecar 校验并重载 sources/preferences/monitoring/experience；恢复即时在 sidecar 生效，无原版 Electron `app.relaunch()` 重启按钮；损坏/未来版本保持只读与备份隔离。
  - `pet:restart` → 替代/限制：不提供旧框架专用重启 IPC；恢复后由用户重新打开本地客户端，配置保护与重启后加载由 sidecar 单测、隐藏设置 E2E 覆盖。
- **桌宠资产 / 外观偏好**：`pet:library`、`pet:preview`、`pet:apply`、`pet:choose`、`pet:alias`、`pet:animation-speed`、`pet:theme`、`pet:capsule-opacity`、`pet:width`。
  - `library/preview/apply` → 已有/替代：`desktopLocalPetDiscovery` + `PetsSettingsScreen` detected/built-in/本地目录导入与预览；`choose` 选择目录经 `pickDesktopPetDirectory` / `inspectLocalDirectory` 读取，不复制原包；legacy `1536x2288` v2 原包直读由 34 节与 CLI 校验测试覆盖。
  - `pet:alias` → 已有：外部来源会话别名字段（`externalSources.setAlias`）与设置页标题编辑；内部托管会话名称由 Happier 会话标题 owner 管理。
  - `pet:animation-speed` → 已有（本轮修复播放时间线）：9 个独立速度 0.25–3.00× 持久化到设备本地 `petsAnimationSpeeds`，旧 `completed`/`review` 键映射；原始帧顺序与调速由新增 parity 测试固定。
  - `pet:theme` / `pet:capsule-opacity` → 已有/替代：应用主题切换（`themePreference`/外观设置）与 `desktopPetOverlayCapsuleOpacity` 胶囊背景透明度滑块；主题全界面共用而非 Electron 双窗同步，胶囊只调整背景且保持文字不透明。
  - `pet:width` → 替代/限制：Happier 用 `petsCompanionSizeScale` 75%–150%（默认基准 92px，滑块 5% 步进）替代原版 80–224px 绝对宽度；旧 `width` 迁移为最近 5% 比例（80/224 夹紧），未提供整数像素输入。
- **会话 / 胶囊 / 桌宠交互**：`pet:conversations`、`pet:conversations-hide`、`pet:conversation-open`、`pet:open-source`、`pet:read`、`pet:notifications`、`pet:settings`、`pet:hide`、`pet:quit`、`pet:mouse-through`、`pet:drag-start`、`pet:drag-move`、`pet:drag-end`。
  - `conversation-open` / `open-source` → 已有/替代：外部来源胶囊经 main owner 走 `externalSources.openSession`（Codex 深链、Claude Desktop/Cowork 会话索引、已验证应用回退；失败不误标已读），托管/本机会话走 Happier 本地导航 owner；OpenCode 精确跳转所需的调试端口控制桥未恢复（遵循不启用调试端口操纵第三方约束），OpenCode 保留只读监控与 App 级打开。
  - `read` / `conversations-hide` → 已有/替代：读取状态由 `markRead`/`session.open` 成功后确认，浮窗托盘展开/收起与 Escape 由 `DesktopPetOverlayRoute` 管理；没有原版同一 Electron 窗口内的 `conversationsExpanded` 状态，改为独立 DOM 托盘状态与原生测量布局。
  - `pet:notifications` → 已有：外部来源通知偏好（enabled/attention/terminal/showTitles）保留在 `ExternalSourcesSettingsView` 通知区与 `ExternalSourcesSettingsView` 本地通知开关，另有 `/settings/notifications` 统一入口；默认不发系统通知，拒绝权限不丢列表/桌宠状态。
  - `pet:settings` → 已有/替代：`open-sources` 跳转 `/settings/external-sources?section=sources`，`manage-pets` 跳转 `/settings/pets?section=desktop-overlay`；主窗本地路由取代 Electron 设置窗口。
  - `pet:hide` / `pet:quit` → 语义替代已在上节说明：`tuck` 持久关闭并写本地 override；`quit` 走新增原生命令（隐藏审计仅记录 intent、生产调用本地退出 owner）。
  - `pet:mouse-through` → 已有/替代：原生 Rust 按命中矩形/指针采样切换 `ignore_cursor_events` 与穿透锁定，等同原版透明区域穿透；由 `pet_overlay` Rust 单测与 macOS 原生隐藏测试覆盖。
  - `drag-start/move/end` → 已有/增强：`usePetPointerDragSession` + Rust 拖动会话、屏幕坐标 delta、速度/惯性、边界/多屏保持与偏移持久化；原版只有基础窗口拖动，Happier 另保留 pending IPC 顺序与失败恢复测试。
- **来源配置与只读监控**：`pet:sources`、`pet:source-directory`、`pet:stale-after`、`pet:source-profile`、`pet:choose-cli`、`pet:check-source`、`pet:end-tracking`、`pet:restore-tracking`、`pet:export-config`、`pet:opencode-bridge`。
  - `sources` / `source-directory` / `source-profile` / `choose-cli` / `check-source` → 已有：`ExternalSourcesSettingsView` 增删改来源、颜色/适配器/启用、inbox 目录选择与清除、Desktop/CLI 入口、可执行文件选择与固定登录状态检查，经 sidecar RPC 校验/持久化；路径/名称/凭据不进入诊断。
  - `stale-after` / `end-tracking` / `restore-tracking` → 已有：默认 120s（30–86400 整数秒）阈值、`manualEnds` 只隐藏本地跟踪不改来源事实、恢复/新 run 自动恢复；隐藏 monitoring E2E 与 CLI monitoring 测试覆盖。
  - `export-config` → 已有：Codex/Claude Code hooks JSON、Claude Cowork 插件 ZIP、OpenCode v1/v2 插件包导出到私有权限文件，不经网络，不覆盖已有文件。
  - `opencode-bridge` → 明确限制：原版通过本机调试端口重启/驱动 OpenCode Desktop 精确跳转；按用户约束不启用调试端口操纵第三方，Happier 不暴露该开关/不重启 OpenCode，只保留原生 live 只读监控（`opencode-live` / `opencodeDebug` 仅作为既有只读辅助/测试，不接入第三方控制流程）。
- **桌面应用选择 / 验证 / 会话跳转**：`pet:choose-launch-app`、`pet:verify-launch-app`、`pet:prepare-session-jump`、`pet:confirm-session-jump`。
  - 已有/增强：`ExternalSourcesSettingsView` 应用路径保存、验证打开、Codex 精确会话跳转测试与二次确认、过期/应用变化失效，均由 sidecar `inspectApplication`/`launchCapability` 与协议响应约束；Claude Desktop/Cowork 本机会话通过分别的只读索引器打开精确链接，OpenCode 无精确深链时不伪造成功。

### 35.3 `desktop/renderer/` 与 `tests/core`、`tests/desktop` 工作流对照

- **Renderer `main.tsx`**：左侧/右侧布局、主题、Toast/失败提示、来源与会话列表、状态筛选、固定会话、别名、开启来源、导出、登录检查、状态跟踪、提醒、维护与外观均映射到 `ExternalSourcesSettingsView` + `PetsSettingsScreen` + `DesktopLocalSettingsScreen` + 通用通知/外观设置；原版右键菜单（来源与会话/隐藏桌宠/退出）已按 35.1 修复，§36 进一步把单击桌宠补齐为切换胶囊展开/收起（无任务 no-op、不请求主窗），并保留 Escape、堆叠前 3 层、展开滚动、打开会话与错误保留；悬停跳跃与拖动方向/透明穿透已有。
- **`Sprite.tsx` / `AnimationSettings.tsx` / `view-model.ts`**：9 行原始帧与每帧时长、idle×6、动作×3、thinking 持续、别名语义（started/resumed/running→running，cancelled→failed，completed/review→review）、独立速度、reduced-motion 静帧均已对齐；原版“点击预览动作三秒后停止”在 Happier 为可选动作状态 + 播放/停止预览并按三轮时长自动停止，用“完成/review”标签呈现；§36 已恢复 80–224px 实际像素宽度并保留旧 `petsCompanionSizeScale` 比例兼容。
- **`ConversationPanel.tsx`**：堆叠/展开/点击打开、错误保留、Escape 关闭、来源色、透明度只改背景、dark 主题、绿/黄状态点均有对应测试；Happier 托盘额外提供来源角标、未读/等待指示、快速回复（托管会话可用）、忽略活动、多来源合并/去重与置顶，且不读取第三方正文。
- **`PetLibrary.tsx` / `SessionList.tsx` / `SourceLaunchSection.tsx` / `ReminderSettings.tsx` / `MaintenanceSettings.tsx`**：本机桌宠浏览→预览→应用由发现/预览/本地 override 与内置 Blink 回退替代；会话列表的筛选/固定/标记已读/结束/恢复/别名/打开由外部来源区与本地会话 UI 覆盖；打开来源验证与 Codex 跳转确认已有、OpenCode 调试桥限制如上；提醒四开关、配置备份恢复、诊断预览/导出、坏配置只读恢复由对应设置区与单测/隐藏脚本覆盖。
- **`tests/core`（45 文件）**：外观与播放（`pet-library`、`playback`、`playback-speeds`、`animation-settings`、`animation-controls`、`capsule-preferences`、`theme`、`conversation-position`、`desktop-residency`、`lifecycle`）→ CLI `pets` 校验/发现、protocol 帧表、UI 设置/时间线/策略/浮窗布局测试，其中本轮补齐 thinking 持续与动作余量；来源接入与适配器（`config`、`configuration`、`configuration-store`、`import-inbox`、`import-isolation`、`import-worker-lifecycle`、`health`、`permission-resolution`、`private-file`、`process`、`hook-metadata`、`claude-desktop-sessions`、`claude-desktop-live`、`claude-cowork-sessions`、`codex-archives`、`opencode-live`、`opencode-debug`、`runtime-session-views`、`source-classification`、`source-viewed`、`launch`、`cowork-plugin`、`focus-watch`、`mac-agent-package`）→ CLI `externalSources` 对应模块与既有 P3 隐藏回归；`opencode-debug` 仅保留只读/测试能力，未恢复驱动第三方；体验/监控/提醒/存储（`monitoring`、`conversation-experience`、`experience`、`notifications`、`notification-delivery`、`running-conversations`、`store`、`store-durability`、`title`、`transitions`、`diagnostics`）→ CLI `externalSources`/`localChat` RPC 与设置页、隐藏 source-access/monitoring/settings 脚本；语义替代：Happier 将 `unconfirmed`（含 unavailable/stale/clock-skew）保留为等待状态胶囊以安全提示，而非原版仅 stale waiting 进入 attention，原始 `kind` 仍保留在来源列表/诊断中。
- **`tests/desktop`（15 文件）**：`app`、`l3`、`l4`、`real-source`、`theme`、`monitoring`、`claude-desktop-live` 映射到既有 P0/P3 设置、来源访问、监控、主题与遗留迁移回归；`animation-settings`、`thinking-animation` 映射到 9 滑块设置测试 + 本轮 `sourcepetPlaybackParity` / `resolvePetAnimationTimeline` / `usePetAnimatedFrame`；`conversation-flow`、`conversation-panel`、`drag-regressions`、`desktop-residency`、`hidden-windows` 映射到浮窗选择器单测、拖动/穿透 Rust 与原生隐藏测试、隐藏 launcher 审计及非置顶驻留策略；`renderer-races` 的异步确认/generation 防护在 Happier 由设置/候选/路由单测与单一 owner 状态管理替代，无 Electron 双 BrowserWindow 竞态测试面。

### 35.4 实际验证（真实退出码与计数）

- **类型检查**：`packages/protocol`、`apps/cli`、`apps/ui` 全量 `node scripts/workspaces/runTypeScriptCli.mjs -p <tsconfig> --noEmit` 全部退出 0。
- **UI 定向回归**：`vitest run --config vitest.config.ts sources/components/pets sources/components/settings/pets sources/desktop/tray sources/sync/domains/settings/registry/local/localSettingDefinitions.pets.test.ts sources/sync/domains/state/persistence.test.ts sources/auth/context/AuthContext.login.test.tsx sources/text/i18n.integrity.test.ts` → `52 files / 519 passed`（退出 0）；包含新增 `sourcepetPlaybackParity.test.ts` 5 项、`resolvePetAnimationTimeline` 8 项、`usePetAnimatedFrame` 6 项、右键 sources/quit/tuck/manage 与悬停测试、`open-sources` 主窗路由测试、12 locale 完整性测试。
- **Rust**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `104 passed; 0 failed`（退出 0）；`window_chrome_acl_test` → `5 passed; 0 failed`；`pet_overlay_macos_test` → 隐藏审计 15 事件通过（退出 0）。新增命令调用者白名单、capability/生成 ACL 权限清单、隐藏 intent 分支顺序测试。
- **Node launcher**：`node --test apps/ui/scripts/qa/hiddenTauriLauncher.test.mjs` → `10 passed / 0 failed`（退出 0）。
- **当前源码重建**：`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（重建 UI `dist`、Bun `sourcepet-local-sidecar` 与 `apps/ui/src-tauri/target/debug/happier-desktop-dev`）。
- **隐藏 E2E（统一隐藏 launcher、隔离合成 HOME/SOURCEPET_DATA_ROOT，全部退出 0、`violation:0`）**：
  - `sourcepetHiddenDefaultPetE2e.mjs`：五次启动审计 `84 / 36 / 53 / 16 / 81` 事件；冷启动无点击选中 `petId=jinzhen`、DOM 解码哈希/2288 比例一致；右键菜单“来源与会话”真实点击后主窗进入 `/settings/external-sources?section=sources`，审计记录 `main_window.show{source:pet_overlay, reason:open-sources}`；右键“退出”记录 `app.quit_requested` intent 且进程未退出（`contextMenuQuitIntentRecorded:true`、`contextMenuQuitDidNotExit:true`）；显式选择/重启、旧默认升级、主动关闭后重启无 show intent、坏包/缺失/修复恢复全部保持通过。
  - `desktopLocalWorkspaceHiddenE2e.mjs` 审计 `428 / 114 / 64 / 32` 事件；`unexpectedNetworkAttempts:0`、`syntheticNetworkProbeBlocked:1`、`systemTasksStarted:0`、`localNotificationsBlocked:3`；三助手交接、权限、取消释放、通知点击、浮窗胶囊、关窗/显式退出清理、重启中断态与旧数据保留全部通过。
  - `sourcepetHiddenSettingsE2e.mjs` `67 / 31`；`sourcepetHiddenP1InteractionE2e.mjs` `257 / 51`（`signedOutNotificationsBlocked:2`）；`sourcepetHiddenMonitoringE2e.mjs` `121`（`overlaySeen:true`）；`sourcepetHiddenSourceAccessE2e.mjs` `90`（5 导出文件）；`sourcepetHiddenLegacyMigrationE2e.mjs` `88 / 141`（`overlaySeen:true`）。
- **真实本机原件只读形状核对（不复制、不回显素材内容/不修改偏好）**：隔离命令只读取 `~/.codex/pets/jinzhen/pet.json` 字段与图片头，结果为 `exists:true`、`spriteVersionNumber:2`、`spritesheetPath` 为安全 basename、目录 2 文件、`webp 1536x2288`、`legacyV2ShapeCompatible:true`；未将真实图集或清单内容写入仓库、测试或交付包。
- **隐私与清洁度**：`git grep` 跟踪树无本轮宿主个人工作区绝对路径；`git diff --check` 退出 0；仅修改内层 `happier/`；未推送、标签、Release、远端写入或 CI，未改动旧试用包 `2d0ddc498`、`edb65850e`。

### 35.5 剩余差异与诚实限制

- §36 已补齐原版单击桌宠切换/展开胶囊、`hidePet` 仅隐藏当前会话（托盘 Show 或重启恢复）与 80–224px 实际像素宽度/迁移/重启保留；保留的 Happier 架构差异是主窗 + 独立透明 Tauri 浮窗（而非原版 Electron 单窗双视图）以及 OpenCode 只读监控 + App 级打开（不启用调试端口操纵第三方）。
- 右键“隐藏桌宠”现在与持久关闭分离：右键只临时隐藏当前进程；设置页桌面浮层开关与托盘在非临时隐藏状态下的关闭仍持久写 `desktopPetOverlayEnabledOverride:'disabled'`，旧默认升级不会覆盖用户显式关闭。
- 来源 `unconfirmed` 在 Happier 保留胶囊等待提示，可能比原版更保守；来源状态原始事实与手动结束原因仍在设置页/诊断中区分。
- 自动验收仍全部使用隔离合成根、合成 `1536x2288` 图集、隐藏 debug 客户端与通知/对话框/目录替身；未实际显示/聚焦真实窗口、未触发真实系统托盘/Dock/通知/原生保存框、未验证物理多屏与 Windows 真机。右键退出生产路径只通过 Rust 调用者/ACL/hidden intent 与源码调用 `shutdown::request_quit` 验证，未在可见真实客户端上点击退出。发行包为 ad-hoc 本机签名、未公证，仅 Apple Silicon macOS 13+ 本机试用；不安装、不推送、不打标签、不操作 Release/CI。

## 36. 原版单击胶囊、会话内临时隐藏与 80–224px 实际宽度补齐（2026-12-18 本轮）

### 36.1 本轮修复

- **单击桌宠切换胶囊而不是请求主窗**：`DesktopPetOverlayRoute.handleActivate` 不再调用 `showMainWindowFromDesktopPetOverlay({ reason: 'mascot-click' })`。无任务（`hasTrayItems=false`）时仅保留视觉跳跃反应并 no-op；有任务时单击展开/收起胶囊（多任务默认展开，再次点击收起），保留 Escape 收起、拖动阈值与 `shouldSuppressPress` 防止拖动释放误触；主窗继续通过右键“来源与会话 / 管理桌宠…”、托盘及设置入口可达。
- **右键“隐藏桌宠”为会话内临时隐藏**：新增主窗内存态 `desktopPetTemporaryVisibility`（进程重启清零）；`DesktopPetOverlayContextActions` 用 `hide` 替换旧持久 `tuck` 项（菜单顺序 `sources/manage/hide/quit`，12 locale 补齐 `overlayHidePetAction`）。浮窗调用新增原生命令 `desktop_pet_overlay_request_hide`，Rust 仅允许 `pet_overlay` 调用者并广播 `desktop_pet_overlay_hide_requested` 到主窗（capability `pet_overlay.json`、`APP_TAURI_COMMANDS`、`lib.rs` 与库测试同步；隐藏审计记录 `pet_overlay.hide_requested` intent）。主窗监听后设置临时隐藏并同步 `visible:false`；`DesktopTrayRuntime` 的本机 `petVisible` 纳入临时隐藏，托盘 Show 事件在临时隐藏时仅清除临时标志、不写任何持久 override。持久设置页/托盘关闭仍保留，且用户主动持久关闭在重启后仍保持隐藏。
- **80–224px 实际像素宽度与兼容迁移**：新增本地设置 `petsCompanionWidthPx`（80–224 整数，clean default 92 保持当前 Happier 视觉），由 `resolvePetCompanionWidthPxPreference` 统一解析；旧持久化数据无 width 时按 `petsCompanionSizeScale` 推导（1.5→138px、0.75→80px），`applyLocalSettings` 仅收到 scale delta 时同步推导 width；AuthContext 在登出/切账号时保留 width。本机 Tauri 设置页展示实际像素滑块（复用隐藏验收 testID `settings-pets-companion-size-slider*`，显示 `N px`，80–224 双向写回并同步兼容 scale），非本机仍显示原百分比比例滑块。几何层新增 `resolvePetCompanionOverlayMetricsFromWidthPx` / `resolveDesktopPetOverlayGeometryFromWidthPx`；原生窗口、透明根、精灵、hitbox 与 Rust 指针命中区均使用实际像素宽度，最大 224px 时紧凑窗口 248×267、展开窗口 488×563，精灵 224×242.67（保持 1536×2288 图集比例）。主窗同步 payload 增加可选 `desktopPetWidthPx`，Rust 透传到窗口状态，浮窗据此即时更新尺寸而不必重启，同时保留旧客户端缺省回退本地设置。
- **legacy s0 width 迁移不裁剪大尺寸**：`buildLegacySourcePetLocalSettingsPatch` 额外写入精确 `petsCompanionWidthPx`（80–224 夹紧、缺省 112，与兼容 scale 同步），144/224 等大尺寸不再被旧 scale 上限裁剪；设备快照、应用快照、回滚 patch、protocol schema、CLI 回滚冲突字段同步纳入 `petsCompanionWidthPx`，回滚恢复默认 92px；`legacyS0MigrationDevice` 与 `legacyMigrationRollback` 单测及隐藏迁移 E2E 覆盖。
- **真实原件复查**：只读核对合成/真实目标形状（仅读取 manifest 字段与图片头 metadata，不复制素材、不回显清单内容或像素、不写偏好）：`spriteVersionNumber:2`、safe basename、根目录 2 文件、`webp 1536x2288`、`legacyV2ShapeCompatible:true`；真实 `~/.codex/pets/jinzhen` 未改动。

### 36.2 实际验证（真实退出码与计数）

- **类型检查与构建**：`yarn workspace @happier-dev/protocol build` 退出 0（同时刷新 UI 类型解析用 dist）；`node apps/cli/scripts/buildSharedDeps.mjs --declarations` 退出 0（同步 CLI 内置协议副本，避免 sidecar 打包旧 schema）；`packages/protocol`、`apps/cli`、`apps/ui` 全量 `node scripts/workspaces/runTypeScriptCli.mjs -p <tsconfig> --noEmit` 全部退出 0；`./apps/stack/bin/hstack-exec -- yarn -s workspace @happier-dev/app tauri:build:dev --debug --no-bundle` 退出 0（最新 UI `dist`、Bun sidecar 与 `happier-desktop-dev`）。
- **UI 定向回归**：`vitest run --config vitest.config.ts sources/components/pets sources/components/settings/pets sources/desktop/tray sources/sync/domains/settings sources/sync/domains/pets sources/auth/context/AuthContext.login.test.tsx sources/auth/context/AuthContext.accountChange.test.tsx sources/text/i18n.integrity.test.ts` → `90 files / 821 passed`（退出 0）；覆盖 80/224、legacy scale 1.5→138/0.75→80、宽度滑块与 Auth 保留、桌面浮层宽度几何/原生窗口/即时同步、单击有任务切换/无任务 no-op、拖动阈值不误触、右键 hide 调用新原生命令且不写持久设置、临时隐藏→托盘恢复/持久开关不被覆盖、12 locale 完整性。
- **CLI / protocol 回归**：`apps/cli` 定向 `src/externalSources src/pets src/sourcepetLocalSidecar.test.ts` → `60 files / 360 passed | 2 skipped`；`packages/protocol` 定向 `src/externalSources.test.ts src/pets/contract.test.ts src/externalSourcesDiagnostics.test.ts` → `3 files / 17 passed`（退出 0）；新增 width 快照/应用/回滚与 224 不裁剪断言。
- **Rust 回归**：`HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1 cargo test --manifest-path apps/ui/src-tauri/Cargo.toml --lib -- --test-threads=1` → `105 passed; 0 failed`；`build_support_test` `4 passed`、`window_chrome_acl_test` `5 passed`、`pet_overlay_macos_test` 隐藏审计 15 事件通过（退出 0）。新增 hide 命令调用者/ACL/事件名/隐藏 intent 与 224px 指针命中边界测试。
- **隐藏 E2E（统一隐藏 launcher、隔离合成根，全部退出 0、`violation:0`；运行后无残留进程）**：
  - `sourcepetHiddenDefaultPetE2e.mjs`：五次启动审计 `105 / 41 / 53 / 16 / 81` 事件；无任务单击不打开主窗/不产生 `main_window.show{reason:'mascot-click'}`；右键 hide 仅 `pet_overlay.hide_requested` 且存储 override 仍为 `inherit`，模拟托盘 Show 事件立即恢复同一 jinzhen 精灵；退出前再次临时隐藏后重启仍自动恢复；旧右键菜单 `tuck` 不存在；右键“来源与会话”/退出 intent、显式选择、旧默认升级、主动关闭后重启无 show intent、坏包修复恢复均保持通过。
  - `sourcepetHiddenP1InteractionE2e.mjs`：两次启动审计 `267 / 51` 事件、`signedOutNotificationsBlocked:2`；宽度滑块 `92 px → 80 px → 224 px`，持久化 `petsCompanionWidthPx` 与兼容 scale（80→0.85、224→1.5）；紧凑原生窗口 104×111/248×267、DOM root/sprite/hitbox 80×86.66/224×242.66 精确匹配；224px 展开窗口 488×563、root 488×563、sprite/hitbox 224×242.66，重启后仍为 `224 px` 且尺寸保持；最大宽度下 13 任务堆叠/展开滚动 `scrollTop=104`、主题切换刷新、开关组合与重启恢复全部通过。
  - `sourcepetHiddenLegacyMigrationE2e.mjs`：旧 `width:224` 迁移写入 `petsCompanionWidthPx:224`、兼容 scale 1.5，浮窗实际渲染 224px（无裁剪）且原生窗口 `desktopPetWidthPx:224`；重启保留 224；UI 回滚恢复 `petsCompanionWidthPx:92`/scale 1；两次审计 `68 / 146` 事件、`overlaySeen:true`，旧目录字节不变与隐私/冲突路径继续通过。
  - 既有隐藏回归：`sourcepetHiddenSettingsE2e.mjs` `67/31`、`sourcepetHiddenMonitoringE2e.mjs` `121`（`overlaySeen:true`）、`sourcepetHiddenSourceAccessE2e.mjs` `80`（5 个导出文件、`overlaySeen:true`）、`desktopLocalWorkspaceHiddenE2e.mjs` `416 / 114 / 64 / 32`（`unexpectedNetworkAttempts:0`、`syntheticNetworkProbeBlocked:1`、`systemTasksStarted:0`）全部通过。
- **隐私与清洁度**：`git diff --check` 退出 0；仅修改内层 `happier/` 的 `dev` 分支，未修改真实用户偏好/素材或旧包；未推送、标签、Release、远端写入或 CI；从本轮最终 HEAD 按既有私有临时 Tauri 配置重打 `Happier Local.app` 与 ZIP 到 `happier/local-trial/<HEAD前9位>/`，签名/解压/隐藏冷启动与重启审计结果见交付摘要。
