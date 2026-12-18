# SourcePet 合并 P0：源码基线与许可记录

> **OLD PLAN（历史 P0 记录，非当前计划或运行指南）**：本文件是 2026-12-15 的 P0 核对记录。当前实现在本仓库 `happier/` 内，入口与数据位置见 `docs/cli-architecture.md` 的 SourcePet local desktop companion 章节；本文件不指示从父目录构建、测试或运行，也不把外层 SourcePet 当作目标运行时。

核对日期：2026-12-15。

## 固定的三方源码版本

| 项目 | 工作区 | 固定版本 | 时间 | 说明 |
| --- | --- | --- | --- | --- |
| SourcePet（s0） | 父目录仓库 | `87dafdea2c611fd4f609fea14b05334372db2291` (`87dafde`)，版本 `0.5.7` | 2026-11-25 | 迁移来源与回归基线；保持可运行。 |
| Happier fork | `happier/`，分支 `codex/s0-integration` | `6db54ade4dddae5d064a3239f95e30b75ecc73a7` (`6db54ade4`)，`@happier-dev/app 0.2.28`、`@happier-dev/cli 0.2.27` | 2026-12-15 | 实际整合落点。`origin` 为个人 fork，`upstream` 为 Happier 上游。 |
| Konvoy | 仅作设计参考 | 上游 `main`（`src/core/prelude.ts`、`src/core/facts.ts`，见 `plan.md` 参考链接） | 未在本轮检出 | 当前未复制或引入 Konvoy 代码；若后续引入需固定具体 commit 并复核许可。 |

固定依据：

- 根仓库 `git rev-parse HEAD`、`git show -s --format='%cd'` 与 `package.json`。
- `happier/` 内 `git rev-parse HEAD`、`git status --short --branch`、`apps/ui/package.json`、`apps/cli/package.json`。
- 两个仓库保持独立历史，不直接合并 Git 历史；整合改动只进入 `happier/` 的 `codex/s0-integration` 分支。

## 许可与署名

### Happier

- 仓库根 `LICENCE` 为 MIT License，版权行 `Copyright (c) 2026 Happy Coder Contributors`。
- `apps/cli/package.json` 与 `apps/ui/LICENSE` 声明 MIT；根包未声明其它许可。
- 继续保留 `LICENCE` 与上游版权声明；从 Happier 上游复用的代码和依赖不改写其署名。

### SourcePet（s0）

- 根仓库当前已跟踪文件中没有 `LICENSE`/`LICENCE`，根 `package.json` 为 `"private": true` 且没有 `license` 字段。
- 本轮只移植本仓库内原创的桌宠领域逻辑、桥接适配器、界面与测试；未引入来自其它项目的第三方源码（`adapters/` 下的插件与 Hook 生成器为本项目实现，运行时依赖通过各自依赖包引入）。
- 合入 Happier fork 后，新增/组合代码按 Happier 的 MIT 许可保留 `LICENCE` 原文。SourcePet 父仓库自身是否单独声明许可，需要由仓库所有者决定；本轮不擅自给父仓库新增或变更许可文件。
- 不向仓库提交用户素材、宠物原图、凭据、账号信息或聊天正文。

## 历史父目录参考依赖清单（仅参考，不是目标运行时依赖）

以下仅用于说明历史 SourcePet 基线在父目录中出现过哪些工程内容，全部只是只读参考/回溯材料，不得作为当前仓库的构建、测试、安装或运行依赖，也不得把其中的脚本、配置、日志或发布流程复制为当前指令：

| 历史父目录内容 | 性质 | 当前处理 |
| --- | --- | --- |
| `desktop/`（Electron 主进程、预加载脚本、React 渲染层与旧设置/桌宠窗口） | 旧 Electron 应用实现 | 仅参考行为与交互；不得整体搬运旧 Electron 工程，当前桌面外壳由 `apps/ui` 的 Tauri + 本机 sidecar 承担。 |
| `native/macos/`（旧桌面驻留原生组件） | 旧原生实现 | 仅参考桌面驻留行为；当前原生窗口能力在 `apps/ui/src-tauri/src/` 内实现。 |
| `package.json`、`package-lock.json`、`vite.config.ts`、`tsconfig*.json`、`playwright.config.ts`、`scripts/`、`tests/`、`test-results/`、`build/`、`dist/`、`release/` | 旧 Node/Vite/Playwright 构建、测试、日志与打包流水线 | 旧基线依赖/产物/发布说明；禁止复制旧 Electron 工程、旧 package scripts、旧日志或旧发布流水线为当前操作步骤。 |
| `adapters/`、`packages/core/`、`packages/bridge/` | 旧来源接入、领域逻辑与桥接实现（迁移来源） | 仅按已移植/验收的模块回溯；当前实现与测试落在 `happier/` 内，运行时不读取父目录。 |

## 工作区约束（历史记录）

- 历史父目录 `desktop/`、`native/`、`adapters/`、`packages/`、`tests/` 在当时保留为迁移来源和参考基线；它们不是本仓库的目标运行时或命令入口。
- 本仓库运行时不得依赖父目录源码或构建产物；迁移代码、测试和素材读取逻辑必须落在本仓库包内。
- 遵循本仓库 [`agent.md`](../../agent.md)：不提交凭据/账号资料；未经本次明确授权不推送分支/标签、不创建或发布 Release；自动化测试窗口保持隐藏。
- 当时的本地按模块提交授权未包含 Git push 或 GitHub Release；历史授权不延续到新任务。
