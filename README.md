<h1 align="center"><img src="app/src/main/assets/herdr-pocket.svg" width="42" height="42" align="top" alt=""> Herdr Pocket</h1>

<p align="center">Take your AI coding sessions with you.</p>

<p align="center">
  <a href="https://github.com/xx025/herdr-pocket/releases/download/v0.1.2/herdr-pocket-0.1.2.apk"><strong>Download APK</strong></a> ·
  <a href="#connect-to-a-host">Connect</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="docs/images/demo-en.png">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/images/session-en.png">
      <img src="docs/images/demo-en.png" width="840" alt="An AI coding session in Herdr Pocket. Codex writes a Python greeting for Pip the lamb. Open the image to see the home screen and three session tabs.">
    </picture>
  </a>
</p>

<p align="center"><sub>Pocket Lab is a demo in the remote terminal. It shows a sample reply that Codex CLI generated on the host.</sub></p>

Herdr Pocket is an independent Android client for Herdr Core. Connect over SSH to check on your agents, send a follow-up, or switch between sessions.

## Install and verify

Herdr Pocket requires Android 9 or later and a recent Android System WebView. If prompted, update WebView and reopen the app. Some Android 9 devices use Chrome as the WebView provider and require a Chrome update.

Download the [v0.1.2 APK](https://github.com/xx025/herdr-pocket/releases/download/v0.1.2/herdr-pocket-0.1.2.apk) and its [SHA-256 checksum](https://github.com/xx025/herdr-pocket/releases/download/v0.1.2/herdr-pocket-0.1.2.apk.sha256) to the same directory. Run these commands there. The second command uses Android SDK Build Tools.

```sh
sha256sum -c herdr-pocket-0.1.2.apk.sha256
apksigner verify --print-certs herdr-pocket-0.1.2.apk
```

Check that the checksum passes and the signing certificate’s SHA-256 matches the fingerprint in the [release notes](https://github.com/xx025/herdr-pocket/releases/tag/v0.1.2). Open the APK on your phone to install it. If you have v0.1.1, install the update over it to keep your saved hosts and keys.

## Choose a language

In **Settings → Language**, select **English**, **简体中文**, or **System**. The default, **System**, uses Simplified Chinese when your preferred language is Chinese and English otherwise. SSH prompts and terminal output appear as the host sends them.

## Connect to a host

1. Make sure your phone can reach the SSH server and your account can run `herdr-core connect` or `hc connect`. If SSH can’t find the executable, enter its absolute path under **Advanced → Herdr Core path**.
2. Tap **Add host** and enter the hostname or IP address, port, and username. Choose **Password**, **Key**, or **Interactive** for SSH keyboard-interactive authentication. You can import a private key or generate an Ed25519 key on the device.
3. Tap **Save and connect**. On first connection, check the host key fingerprint with the server administrator before accepting it. Herdr Pocket saves the fingerprint and blocks connections if it changes.
4. If the server requires a second factor, follow its prompts to enter a one-time code or approve a push request. Select an existing session or tap **New terminal**.

## Find a session and pin an agent

Open a connected host to browse its Herdr workspaces. Each workspace groups related tabs, so you can switch from an agent writing code to a shell running tests in the same project.

Use **All workspaces** to find a project. To start a new one, choose **New workspace**, give it a name, and tap **Create** to open its first shell.

Tap a tab at the top of the terminal to switch within the workspace. Tap the active tab again to choose a pane.

Tap the pin next to an agent to keep it in **Pinned**. Other clients connected to the same Herdr Core instance can see the pin. Tap the pin again to unpin the agent.

## Read and copy terminal output

| Task | Gesture or key |
| --- | --- |
| Review earlier output | Swipe down with one finger in a regular shell. Swipe up toward newer output or tap **Jump to latest**. |
| Scroll inside a full-screen program | If the program tracks the mouse, swipes send wheel events. On an alternate screen without mouse tracking, tap **PgUp** or **PgDn**, or turn on **Swipe to page**. Swipe down for the previous page and up for the next. |
| Copy a few lines | Long-press the first character, drag across the text, then tap **Copy**. Tap **Cancel** to clear the selection. |
| Send a keyboard shortcut | Use **Esc**, **Tab**, or the arrow keys on the terminal toolbar. Open **More shortcuts** (•••) for **Shift+Tab**, **Ctrl+C**, **Ctrl+D**, and paging keys. |

## Keep SSH connected while switching apps

On your first connection, allow notifications if Android asks. **Background SSH** is on by default once notifications are allowed. It helps keep sign-in active when you switch to an authenticator to get a one-time code. Return before the server’s sign-in request expires. When prompted for a numeric one-time code, you can paste six to eight digits with spaces between groups.

One notification shows the SSH connection count. Tap **Return** to reopen Herdr Pocket or **Disconnect all** to close all SSH connections.

If you turn off **Background SSH** or deny notifications, the app remembers your choice. You can still use SSH with the app open. To enable it later, go to **Settings → Background SSH**. If prompted, open **Notification settings**, allow notifications for Herdr Pocket and its **SSH connections** channel, then return and turn on **Background SSH**.

If sign-in times out, start it again. If a network interruption disconnects a session, wait for the network to recover, tap **Reconnect**, and sign in if prompted. You can resume the terminal if it’s still running on the host.

## If saved data won’t load

If Herdr Pocket can’t read your encrypted data at startup, the message stays on screen so you can unlock the device and tap **Try again**. Retrying preserves your saved hosts and SSH keys.

Android Keystore protects these records with a key tied to this device. Copying the encrypted files to another phone won’t restore them. On a new device, add your hosts again and import a separately saved private key or generate a new key and authorize its public key on the server.

## Build from source

Install JDK 17, Android SDK Platform 35, and Build Tools 35.0.0. Set `JAVA_HOME` and `ANDROID_HOME`, then run the Gradle 8.11.1 wrapper from the repository root.

```sh
./gradlew clean :app:testDebugUnitTest :app:testReleaseUnitTest :app:assembleDebug :app:assembleRelease
```

- **Debug** — Install `app/build/outputs/apk/debug/app-debug.apk` directly.
- **Release** — Sign `app/build/outputs/apk/release/app-release-unsigned.apk` with your own key using `apksigner` before installation.

## Third-party software

The APK includes [license files](app/src/main/assets/vendor/) for JSch, Bouncy Castle, xterm.js, FitAddon, DM Sans, and Material Symbols. The Kotlin standard library, JetBrains Annotations, and Gradle Wrapper use the [Apache License 2.0](gradle/wrapper/LICENSE). See also the [Gradle notice](gradle/wrapper/NOTICE).
