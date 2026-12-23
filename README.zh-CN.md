# NerdLine

[![npm 版本](https://img.shields.io/npm/v/@hariketsu/nerdline?style=flat-square&color=458588)](https://www.npmjs.com/package/@hariketsu/nerdline)
[![支持工具](https://img.shields.io/badge/harnesses-Antigravity_%7C_Claude_Code_%7C_Pi-D79921?style=flat-square)](#安装)
[![系统](https://img.shields.io/badge/OS-macOS_%7C_Linux_%7C_Windows-689D6A?style=flat-square)](#安装)
[![node](https://img.shields.io/badge/node-%E2%89%A520.12-689D6A?style=flat-square)](https://nodejs.org)
[![CI](https://github.com/Hariketsu/NerdLine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hariketsu/NerdLine/actions/workflows/ci.yml)
[![许可证](https://img.shields.io/badge/license-MITNC--1.0-B16286?style=flat-square)](./LICENSE)

[English](./README.md) | 简体中文

致敬 [Nerd Font](https://www.nerdfonts.com/) Icon 的终端状态栏。

基于 Node.js 实现，无第三方依赖。

![浅色与深色终端下的 NerdLine](assets/preview.png)

## 安装

需要 Node.js `>=20.12`（`pi` 需要 `>=22.19`）与 Nerd Font。`git` 为可选依赖。

```sh
npm install -g @hariketsu/nerdline
```

- **Antigravity CLI（`agy`）**：在 `agy` 中运行 `/statusline nerdline`。
- **Claude Code**：运行 `nerdline setup claude-code --apply`（写入 `~/.claude/settings.json` 并保留 `.nerdline-bak` 备份），或先运行 `nerdline setup claude-code` 查看配置片段。
- **pi**：运行 `pi install npm:@hariketsu/nerdline`，新开会话或执行 `/reload` 生效。

运行 `nerdline preview` 可以在当前字体下预览深色、浅色、窄屏与 Chips 效果。运行 `nerdline doctor` 可以检查运行环境。

## 字形与状态

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/glyphs-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/glyphs-light.png">
  <img alt="NerdLine 字形与示例" src="assets/glyphs-light.png">
</picture>

未安装 Nerd Font 时，可以通过 `--icons emoji` 或 `--icons none` 切换。

## 配置

无需配置文件即可使用。如需自定义 CLI 默认项，创建 `~/.config/nerdline/config.json`（Windows 为 `%APPDATA%\nerdline\config.json`）：

```json
{
  "style": "text",
  "appearance": "auto",
  "icons": "nerd",
  "contextBar": false,
  "segments": ["model", "effort", "mode", "dir", "git", "diff", "context", "quota"],
  "harnesses": {
    "agy": { "style": "chips" }
  }
}
```

在 `pi` 中直接沿用 `~/.pi/agent/settings.json` 下的 `statusline` 配置项。

<details>
<summary>环境变量与 Windows 独立用法</summary>

- `NO_COLOR`、`NERDLINE_APPEARANCE`（`dark` 或 `light`）、`NERDLINE_WIDTH`、`NERDLINE_CONFIG`
- 兼容宿主原有环境变量：`AGY_CLI_AUTO_COMPACT_OVERRIDE`、`CLAUDE_CODE_MAX_CONTEXT_TOKENS`、`ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL_NAME`、`USE_EMOJI_MODEL=1`
- 不使用全局 npm 时，可将 `dist/cli.mjs`（重命名为 `nerdline.mjs`）与 `shims/nerdline.cmd` 放入无空格目录（例如 `C:\nerdline`），再执行 `/statusline C:\nerdline\nerdline.cmd`。

</details>

## 隐私

NerdLine 仅在本地运行，只读取宿主传入数据、本地 `git` 状态与可选本地配置，不发起网络请求，不收集遥测数据。

## 许可证

[MITNC-1.0](./LICENSE) © 2026 Hariketsu
