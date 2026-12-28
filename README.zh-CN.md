<h1 align="center"><img src="app/src/main/assets/herdr-pocket.svg" width="42" height="42" align="top" alt=""> Herdr Pocket</h1>

<p align="center">在手机上接着和 AI 写代码。</p>

<p align="center">
  <a href="https://github.com/xx025/herdr-pocket/releases/download/v0.1.5/herdr-pocket-0.1.5.apk"><strong>下载 APK</strong></a> ·
  <a href="#连接主机">连接主机</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="docs/images/demo-zh-CN.png">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/images/session-zh-CN.png">
      <img src="docs/images/demo-zh-CN.png" width="840" alt="Herdr Pocket 终端里给小羊 Pip 写的 Python 欢迎语。全图还展示了一个待处理任务、两个已完成任务，以及远程工作区里的三个标签和置顶会话。">
    </picture>
  </a>
</p>

<p align="center"><sub>远程终端里的演示程序 Pocket Lab 会上报自身状态，并展示主机上的 Codex CLI 此前生成的示例回答。</sub></p>

Herdr Pocket 是独立开发的 Herdr Core Android 客户端。通过 SSH 连上主机，查看 AI 的工作进度、置顶常用会话，在远程工作区内切换标签。

## 安装与校验

Herdr Pocket 需要 Android 9 或更高版本及较新的 Android System WebView。若启动时提示版本过旧，请更新 WebView 后重新打开应用。部分 Android 9 设备使用 Chrome 提供 WebView，需要更新 Chrome。

将 [v0.1.5 安装包](https://github.com/xx025/herdr-pocket/releases/download/v0.1.5/herdr-pocket-0.1.5.apk)和 [SHA-256 校验文件](https://github.com/xx025/herdr-pocket/releases/download/v0.1.5/herdr-pocket-0.1.5.apk.sha256)下载到同一目录，在该目录执行以下命令。第二条命令需要 Android SDK Build Tools。

```sh
sha256sum -c herdr-pocket-0.1.5.apk.sha256
apksigner verify --print-certs herdr-pocket-0.1.5.apk
```

确认文件校验通过，并核对签名证书的 SHA-256 与[发布说明](https://github.com/xx025/herdr-pocket/releases/tag/v0.1.5)中的证书指纹一致。在手机上打开 APK 安装。已安装 v0.1.4 的用户可直接覆盖升级，保留已保存的主机和密钥。

## 选择语言

在「设置 → 语言」中选择「English」「简体中文」或「跟随系统」。默认跟随系统，首选语言为中文时显示简体中文，其他语言显示英文。SSH 验证提示和终端输出保留主机发送的原文。

## 连接主机

1. 确认手机能访问 SSH 服务，远程账号能运行 `herdr-core connect` 或 `hc connect`。若 SSH 会话找不到命令，请在「高级设置 → Herdr Core 路径」中填写可执行文件的绝对路径。
2. 点「添加主机」，填写域名或 IP 地址、端口和用户名。选择「密码」「私钥」或「交互验证」。你可以导入私钥，也可以在设备上生成 Ed25519 密钥。
3. 点「保存并连接」。首次连接时，先向服务器管理员核对主机密钥指纹，确认一致后再信任。应用会保存指纹，若指纹发生变化则阻止连接。
4. 若服务器要求两步验证，请按提示输入一次性验证码或批准推送请求。登录后，选择已有会话或点「新建终端」。

## 查看通知

首页依次为「通知」「工作区」「我的主机」。若你还没选择页面，首次连接时有提醒会直接打开「通知」，否则打开「工作区」。

铃铛角标按有通知的标签页计数，同一标签页的两个分屏只计一次。「需要关注」优先列出输入请求和错误，「已完成」显示新完成的任务。主机同名时，可根据通知中的 SSH 账号和地址区分。

点一条通知即可进入对应分屏。已完成任务的终端显示后，对应通知会在本机标为已读。

## 浏览工作区和置顶智能体

点首页的「工作区」，查看已连接主机上的项目。每个工作区将相关标签页放在一起。例如，在同一个项目里，你可以从智能体写代码的会话切换到运行测试的终端。

在「所有工作区」中查找项目。要新建工作区，点「新建工作区」，输入名称并点「创建」，即可打开第一个终端。

在终端顶栏左右滑动，浏览当前工作区的标签页。点按标签页即可切换，再点当前标签页可选择分屏。顶栏数字只统计当前工作区的标签页，多个分屏算一个标签页。点数字可查看列表。要查看全部已打开的标签页，点首页的标签页计数。

长按工作区标签页，或在当前终端点「⋮ → 重命名标签页」。使用实体键盘时，可将焦点移到标签页上，再按 F2。输入名称后点「保存」，连接到同一 Herdr Core 实例的其他客户端也能看到新名称。清空名称后再点「保存」，即可恢复自动命名。

点智能体旁的图钉，即可在「已置顶」中找到它。连接到同一 Herdr Core 实例的其他客户端也能看到置顶状态。再点一次图钉即可取消置顶。

## 查找已保存的主机

在首页打开「我的主机」，可切换主机或管理已保存的 SSH 连接。

## 离开终端或结束远端任务

要让任务继续运行，直接从终端返回。若还想清理手机上的列表，点首页的标签页计数，再点对应终端旁的「移出」。之后可从「工作区」重新打开。

**结束远端终端会为所有设备停止列表中的任务。** 请先保存工作。

1. 点当前标签页旁的「×」，或点「⋮ → 结束远端终端…」。
2. 有多个分屏时，默认选中「仅此分屏」。要一起结束标签页里的所有终端，选择「整个标签页」。
3. 核对 SSH 账号、终端地址和列表中的关联子任务，再点「结束终端」或显示终端数量的确认按钮。点「取消」可让任务继续运行。

若任务列表发生变化，请重新核对。若主机未确认结果，请先检查还有哪些会话在运行，再决定是否重试。标签页中若还有其他类型的窗格，请在 Herdr 桌面端关闭整个标签页。结束最后一个标签页时，桌面端也可能关闭对应工作区。

要正常退出 Shell，在提示符下输入 `exit` 并按回车。远端确认会话结束后，应用会移除对应页面。

## 调整字号和外观

在终端内双指捏合可缩小文字，双指张开可放大文字。也可以点「⋮」，在「字号」一栏点「−」「+」或「还原」。调整结果会同步保存到「设置 → 终端字号」。

在「设置 → 外观」中选择「跟随系统」，应用和已打开的终端会随 Android 系统实时切换主题。也可以选「浅色」或「深色」来固定外观。

## 浏览和复制终端输出

| 操作 | 手势或按键 |
| --- | --- |
| 查看历史输出 | 在普通终端里单指下滑查看较早的输出，上滑查看较新的内容，或点「回到最新」。 |
| 在全屏程序中翻页 | 若程序开启了鼠标跟踪，滑动会发送滚轮事件。在未开启鼠标跟踪的备用屏幕上，可点 PgUp、PgDn，或开启「滑动翻页」，下滑翻到上一页，上滑翻到下一页。 |
| 复制几行文字 | 长按起始字符，拖动选中文字，再点「复制」。点「取消」可清除选区。 |
| 发送快捷键 | 在终端工具栏点 Esc、Tab 或方向键。点「更多快捷键」（•••）可使用 Shift+Tab、Ctrl+C、Ctrl+D 和翻页键。 |

## 切换应用时保持 SSH 连接

首次连接时，如果 Android 请求通知权限，请点「允许」。允许通知后，「后台 SSH 连接」默认开启。等待输入验证码时，每 20 秒发送一次 SSH 保活消息。服务器的认证时限仍然生效。在数字验证码输入框里，可直接粘贴带分组空格的 6 至 8 位验证码。

所有 SSH 连接共用一条通知，显示连接数量。点「返回应用」回到 Herdr Pocket，或点「全部断开」关闭所有 SSH 连接。

如果你手动关闭「后台 SSH 连接」或拒绝通知，应用会记住你的选择。你仍可以在应用内使用 SSH。之后如需开启，请前往「设置 → 后台 SSH 连接」。若提示通知受限，点「通知设置」，允许 Herdr Pocket 和「SSH 连接」通知渠道显示通知，再返回应用开启「后台 SSH 连接」。

登录后若网络短暂波动，应用会留出恢复时间。若 SSH 已断开，请等网络恢复后点「重新连接」，按提示输入新的验证码。只要远端终端仍在运行，就能继续原来的会话。

## 无法读取本机数据时

若启动时无法读取加密数据，应用会持续显示提示。请先解锁设备，再点「重试」。重试会保留已保存的主机和 SSH 密钥。

这些记录由 Android 密钥库中的本机密钥保护，复制加密文件到另一台设备无法还原数据。换机后，请重新添加主机，并导入另行保存的私钥，或生成新密钥并在服务器上授权新公钥。

## 从源码构建

安装 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0，设置 `JAVA_HOME` 和 `ANDROID_HOME`。在仓库根目录运行 Gradle 8.11.1 Wrapper。

```sh
./gradlew clean :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug :app:assembleRelease
```

- **调试版**可直接安装 `app/build/outputs/apk/debug/app-debug.apk`。
- **发布版**位于 `app/build/outputs/apk/release/app-release-unsigned.apk`，安装前需使用 `apksigner` 和自己的密钥签名。

## 第三方组件

[随 APK 分发的许可](app/src/main/assets/vendor/) 涵盖 JSch、Bouncy Castle、xterm.js、FitAddon、DM Sans 和 Material Symbols。Kotlin 标准库、JetBrains Annotations 和 Gradle Wrapper 使用 [Apache 2.0](gradle/wrapper/LICENSE)，另见 [Gradle 声明](gradle/wrapper/NOTICE)。
