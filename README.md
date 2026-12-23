# NerdLine

[![npm version](https://img.shields.io/npm/v/@hariketsu/nerdline?style=flat-square&color=458588)](https://www.npmjs.com/package/@hariketsu/nerdline)
[![harnesses](https://img.shields.io/badge/harnesses-Antigravity_%7C_Claude_Code_%7C_Pi-D79921?style=flat-square)](#install)
[![OS](https://img.shields.io/badge/OS-macOS_%7C_Linux_%7C_Windows-689D6A?style=flat-square)](#install)
[![node](https://img.shields.io/badge/node-%E2%89%A520.12-689D6A?style=flat-square)](https://nodejs.org)
[![CI](https://github.com/Hariketsu/NerdLine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hariketsu/NerdLine/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MITNC--1.0-B16286?style=flat-square)](./LICENSE)

English | [简体中文](./README.zh-CN.md)

A status line built as a tribute to [Nerd Font](https://www.nerdfonts.com/) icons.

Built on Node.js with no third-party dependencies.

![NerdLine on light and dark terminals](assets/preview.png)

## Install

Requires Node.js `>=20.12` (`>=22.19` for `pi`) and a Nerd Font. `git` is optional.

```sh
npm install -g @hariketsu/nerdline
```

- **Antigravity CLI (`agy`)**: run `/statusline nerdline` inside `agy`.
- **Claude Code**: run `nerdline setup claude-code --apply` (writes `~/.claude/settings.json` and keeps a `.nerdline-bak` backup), or `nerdline setup claude-code` to print the snippet first.
- **pi**: run `pi install npm:@hariketsu/nerdline`, then start a new session or run `/reload`.

Run `nerdline preview` to check Dark, Light, Narrow, and Chips layouts with your own font, or `nerdline doctor` to inspect your environment.

## Glyphs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/glyphs-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/glyphs-light.png">
  <img alt="NerdLine glyphs and examples" src="assets/glyphs-light.png">
</picture>

Without a Nerd Font, pass `--icons emoji` or `--icons none`.

## Configuration

No config file is required. To customize CLI defaults, create `~/.config/nerdline/config.json` (on Windows, `%APPDATA%\nerdline\config.json`):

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

In `pi`, settings live under `"statusline"` in `~/.pi/agent/settings.json`.

<details>
<summary>Environment variables and Windows standalone setup</summary>

- `NO_COLOR`, `NERDLINE_APPEARANCE` (`dark` or `light`), `NERDLINE_WIDTH`, `NERDLINE_CONFIG`
- Harness environment overrides: `AGY_CLI_AUTO_COMPACT_OVERRIDE`, `CLAUDE_CODE_MAX_CONTEXT_TOKENS`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL_NAME`, `USE_EMOJI_MODEL=1`
- Windows without global npm: place `dist/cli.mjs` (renamed to `nerdline.mjs`) next to `shims/nerdline.cmd` in a space-free folder (for example, `C:\nerdline`), then run `/statusline C:\nerdline\nerdline.cmd`.

</details>

## Privacy

NerdLine runs locally. It reads only harness input, local `git` state, and optional local config, with no network requests and no telemetry.

## License

[MITNC-1.0](./LICENSE) © 2026 Hariketsu
