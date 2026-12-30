# Herdr Pocket for Android

Scan a code in Herdr TUI to open the latest stable Android release or a connection guide on your phone. The overlay uses Bash and `stty` on Linux or macOS with Herdr TUI 0.9.5 or later. Use a UTF-8 terminal with true color and block characters.

## Install and open

Run these commands in a Herdr workspace.

```sh
herdr plugin install xx025/herdr-pocket/plugins/pocket
herdr plugin action invoke herdr-pocket.open
```

Find the action with `herdr plugin action list --plugin herdr-pocket`. To open the overlay directly, run `herdr plugin pane open --plugin herdr-pocket --entrypoint guide`.

| Key | Phone destination | Minimum pane size |
| --- | --- | --- |
| `1` | Latest stable release on GitHub (default) | 37 × 20 |
| `2` | Connect to a host · English | 45 × 24 |
| `3` | 连接主机 · 简体中文 | 49 × 26 |

Press `u` to toggle the full URL. Small panes show the URL automatically. Enlarge the pane to restore the code. Press `q` or Enter to return to your workspace.

The overlay reads three bundled QR files offline. Each contains a public GitHub URL followed by its precomputed code. Only your phone needs network access to open the link. The plugin uses no host details, SSH files, credentials, startup hooks or global shortcuts.

## 中文

在 Herdr TUI 工作区运行上面的安装和打开命令。按 `1` 扫码获取 Android 稳定版，按 `2` 或 `3` 查看英文或中文连接指南。按 `u` 切换完整网址，按 `q` 或回车返回。小窗自动显示网址，放大后恢复二维码。所有二维码都在本地显示，仅包含公开的 GitHub 链接。
