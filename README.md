<h1 align="center"><img src="app/src/main/assets/herdr-pocket.svg" width="42" height="42" align="top" alt=""> Herdr Pocket</h1>

<p align="center">Keep coding with AI on the go.</p>

<p align="center">
  <a href="https://github.com/xx025/herdr-pocket/releases/download/v0.2.4/herdr-pocket-0.2.4.apk"><strong>Get APK</strong></a> ·
  <a href="#connect-to-a-host">Connect</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="docs/images/showcase/en/01-workspace.png"><img src="docs/images/showcase/en/01-workspace.png" width="35%" alt="Workspaces"></a>
  <a href="docs/images/showcase/en/03-terminal.png"><img src="docs/images/showcase/en/03-terminal.png" width="35%" alt="A build-duration chart below the centered Build tab"></a>
</p>

<p align="center">
  <a href="docs/images/showcase/en/02-alerts.png">Alerts</a> · <a href="docs/images/showcase/en/04-panes.png">Pane picker</a><br>
  <sub>An inline build-duration chart with the selected terminal tab centered. Chromium screenshots use synthetic data.</sub>
</p>

Herdr Pocket is an independent Android client for Herdr Core. Connect over SSH to check on your AI agents, pin a session, and switch between tabs in a remote workspace.

## Install and verify

**Already using Preview 11?** You have the exact same APK as the stable 0.2.4 release (build 36). You can keep using it without reinstalling.

Herdr Pocket requires Android 9 or later and a recent Android System WebView. If prompted, update WebView and reopen the app. Some Android 9 devices use Chrome as the WebView provider and require a Chrome update.

Download the [v0.2.4 APK](https://github.com/xx025/herdr-pocket/releases/download/v0.2.4/herdr-pocket-0.2.4.apk) and its [SHA-256 checksum](https://github.com/xx025/herdr-pocket/releases/download/v0.2.4/herdr-pocket-0.2.4.apk.sha256) to the same directory. Run these commands there. The second command uses Android SDK Build Tools.

```sh
sha256sum -c herdr-pocket-0.2.4.apk.sha256
apksigner verify --print-certs herdr-pocket-0.2.4.apk
```

Check that the checksum passes and the signing certificate’s SHA-256 matches the fingerprint in the [release notes](https://github.com/xx025/herdr-pocket/releases/tag/v0.2.4). Open the APK on your phone to install it. Install over v0.2.3 or earlier 0.2.4 previews to keep your saved hosts and keys.

## Choose a language

In **Settings → Language**, select **English**, **简体中文**, or **System**. The default, **System**, uses Simplified Chinese when your preferred language is Chinese and English otherwise. SSH prompts and terminal output appear as the host sends them.

## Connect to a host

1. Make sure your phone can reach the SSH server and your account can run `herdr-core connect` or `hc connect`. If SSH can’t find the executable, enter its absolute path under **Advanced → Herdr Core path**.
2. Open **My hosts → Add host** and enter the hostname or IP address, port and username. You can also tap the search icon on the home screen and enter `user@host:22` to find a saved connection or add a new one. Choose **Password**, **Key**, or **Interactive** for SSH keyboard-interactive authentication. You can import a private key or generate an Ed25519 key on the device.
3. Tap **Save and connect**. On first connection, check the host key fingerprint with the server administrator before accepting it. Herdr Pocket saves the fingerprint and blocks connections if it changes.
4. If the server requires a second factor, follow its prompts to enter a one-time code or approve a push request. Select an existing session or tap **New terminal**.

Add or manage hosts in **My hosts**. Open **⋮** at the top right of the home screen for **SSH keys** or **Connection help**.

## Check alerts

Swipe left or right on a list row or an empty area of the home screen to move between **Alerts**, **Workspaces** and **My hosts**. Before you choose a section, the first connection opens **Alerts** if there are updates, or **Workspaces** otherwise.

The bell counts tabs with updates. Two panes in the same tab count once. **Needs you** lists input requests and errors before new completions under **Done**. If saved hosts share a name, check the SSH account and address shown on the alert.

**Alerts** has two views, **Unread** and **Later**. Each compact row shows the task name above its status and message preview, if available. Multiple alerts from the same tab share a heading. Tap the name or preview to open that pane. TalkBack reads the full host and terminal details.

In **Unread**, the left of the two row actions is a bookmark. Tap it to save the alert for **Later**. In **Later**, the left action is a return arrow that moves the alert back to **Unread**. The ✓ on the far right marks the alert as read in both lists.

When you tap the bookmark to save an alert for **Later**, the list starts moving sooner. The list closes the gap immediately so you can process several alerts in a row. Once the next alert moves under your finger, tapping again acts on that alert.

**Undo** normally appears for six seconds and reverses only the most recent action. If you’ve scrolled to another part of a long list, tapping **Undo** restores the alert and keeps your current reading position.

- Tap the bookmark beside the first group heading to see **Later**. Its count shows how many alerts you saved. Tap **Unread** beside the heading or press Back to return to the unread list.
- **Mark all read** applies to the **Unread** list. Saved alerts stay in **Later**.

A new status or message brings the alert back to **Unread**. Switching lists dismisses the undo bar. Focusing the bar pauses the timer. Leaving Alerts, opening a menu, losing the connection or receiving an update to an affected alert can dismiss it sooner.

## Browse workspaces and pin an agent

On the home screen, tap **Workspaces** to browse projects grouped by host. Each workspace groups related tabs. For example, you can switch between an agent writing code and a shell running tests in the same project.

Use **All workspaces** to find a project. After you select a workspace, the picker reads **Switch workspace** and the project heading shows the workspace name.

- To start a shell, open a connected host and tap **New terminal**.
- To create a workspace, choose **⋮ → New workspace** on the connected host’s page. Enter a name and tap **Create** to open the first shell.
- To start another terminal in an existing workspace, tap **+** beside the workspace name.
- To rename an editable workspace, tap the pencil beside the workspace name.

Expand a workspace to see its terminals. A single-pane tab shares one row with its terminal. Split tabs have a heading and one row per session. The terminal ID, such as `t3`, comes before long paths so it stays visible on narrow screens. Tap the count at the right of the terminal’s top bar to see each tab’s title and agent status side by side, including tabs you haven’t opened. Tabs with multiple agents show counts by status.

**Swipe across the terminal** with one finger. Swipe left to go forward or right to go back, even in full-screen programs. A swipe moves one pane at a time in desktop order. After the last pane it opens the next tab, including tabs you haven’t opened on your phone. Swiping stops at either end of the workspace. Start near the middle of the screen to avoid Android’s Back gesture.

On the home screen and in the terminal, drag sideways to bring the next view into sight. Lift your finger to switch. A short drag or a swipe past either end springs back. If the next pane hasn’t loaded yet, you may see its name at the edge as you drag.

Tapping a home section or another terminal tab also slides the view sideways. Tap an alert to open its pane from the right. Use **Back** to bring the previous screen back into view. Menus expand in place and bottom sheets slide up.

When Android requests reduced motion, the view stays still while you drag. A successful swipe switches views immediately on release. Taps, alert updates and menus also skip their transitions.

**Swipe along the top bar** to browse tab titles. Tap a tab at the top of the terminal to center it in the scrollable part of the tab bar. This works for the first and last tabs too. Swipe left or right to see neighboring tabs. The tabs keep their original order. When Android requests reduced motion, the selected tab centers immediately.

The active tab uses a compact single line. Split tabs show the current pane ID beside the title. The bar follows the host’s order and includes running tabs removed from this device. Faded edges indicate more tabs. Tap the active split tab to open the pane list under its name. Herdr Pocket shows one pane at a time, preserves the desktop layout and independent output streams, and pauses rendering for hidden panes. If you end the active pane, another available pane in the same tab takes its place.

| Where to look | What the number counts |
| --- | --- |
| Beside a workspace name | Live terminal sessions, including child terminals. Pinning a session doesn’t count it twice. |
| At the far right of the terminal’s top bar | Tabs in the list that opens when you tap the number (or the icon when only one tab is running). Each tab with live sessions counts once, even with several panes. |
| On the home screen | Home plus the terminals open on this device. |

For example, two tabs can hold five live sessions. Both tabs stay visible in the top bar in the host’s order—even after removing one from this device—and the number reads **2**. Tap the number to open the list to switch, reorder, or reopen a tab.

If a desktop edit replaces a row while you’re pressing it, lifting your finger won’t open, rename or pin the row that took its place. Tap the intended control again.

Tap the number at the far right of the terminal’s top bar. A list of tabs in the current workspace opens at the bottom of the screen. Drag the handle beside a tab to reorder it. Tap a row to switch tabs or the pencil beside an editable tab to rename it. You can also long-press a tab in the top bar. With a physical keyboard, focus the tab and press **F2**. Enter a name and tap **Save**. Other clients connected to the same Herdr Core instance can see the new name. Clear the name and tap **Save** to restore the automatic title.

Tap the pin next to an agent to keep it in **Pinned**. Other clients connected to the same Herdr Core instance can see the pin. Tap the pin again to unpin the agent.

## Find a saved host

Open **My hosts** to choose a saved connection. To search from the list of open tabs, tap the tab count on the home screen, then **Open tab**. Search for a host or session, or enter an SSH address.

When you enter a full address such as `dev@host:22` and press **Enter**, the username, host and port must match a saved connection exactly. One match opens that host. If several match, choose one from the list. If none match, you get a prefilled form. For example, entering `:22` won’t connect you to `:2222`.

On the host details page, the host name appears as a regular heading with the SSH account and address shown once. Tap the separate search icon to search for hosts and sessions. To check a saved fingerprint, choose **⋮ → Host key fingerprint**.

When a terminal is open on this device, **Tabs on this device** appears first in **⋮**. Use it to switch tabs. Removing the last terminal from the list hides this option.

On a connected host, tap the refresh icon to update the session list. Before confirming **Delete host**, check the username, address and port, including the default port 22. Deleting a saved host closes its tabs on this device.

If two connections have the same name, username and host address, tap the tab count on the home screen. The list shows the port before the SSH account, even for port 22. On a small screen, look for `t3 · :22` or `t3 · :2222` before switching or removing a terminal.

## Leave a terminal or end a remote task

To keep a task running, go back from the terminal. To clear it from your phone’s list, tap the tab count on the home screen and choose **Remove** beside the terminal. You can reopen it from **Workspaces**.

**Ending a remote terminal stops the listed tasks for everyone.** Save your work first.

In landscape, dismiss the keyboard to see the top bar. Tap the number at the far right to open the workspace’s tab list. **×** opens a confirmation before ending remote tasks.

- **One pane** — Tap **×** on the tab’s row.
- **Multiple panes** — Tap the down arrow at the end of the tab’s row to see its panes without switching tabs. For the active tab, you can also tap its title in the top bar. Tap **×** beside an open pane. **This pane** is selected by default. Choose **Entire tab** to end all its terminals together.
- **No workspace** — Tap the terminal title to open **Manage terminal**, then tap **×** beside the session.

Check the SSH account, terminal addresses and any child tasks in the list. Confirm with **End terminal** or the button showing the number of terminals. Tap **Cancel** to keep them running.

If the task list changes, review it again. If the host can’t confirm the result, check which sessions are still running before trying again. For tabs with a mix of terminal and other panes, use Herdr Desktop to close the entire tab. Ending the last tab may also close its workspace on the desktop.

To finish a shell normally, type `exit` at its prompt and press **Enter**. Herdr Pocket removes the session once the host confirms it has ended.

## Adjust text size and appearance

Android’s font size controls the app’s menus and labels. If you change it while Herdr Pocket is open, the interface updates automatically. Terminal text has its own size, from 9 to 22 px.

Pinch two fingers together in the terminal to shrink the text or spread them apart to enlarge it. For precise adjustments, go to the home screen and open **Settings → Terminal font size** and tap **−**, **+**, or **Reset**.

In **Settings → Appearance**, choose **System** to follow Android’s theme as it changes, including in open terminals. Choose **Light** or **Dark** to keep that theme all day.

## Read and copy terminal output

| Task | Gesture or key |
| --- | --- |
| Review earlier output | Swipe down with one finger in a regular shell. Swipe up for newer output. Flick to scroll farther, then touch the screen to stop. Tap the underlined down arrow on the shortcut bar to jump to the latest output. On Android, output forwarding uses raw bytes with bounded batching. Colored-cell strokes at both left and right edges render completely without reducing the column count. |
| Scroll inside a full-screen program | If the program tracks the mouse, vertical swipes send wheel events. On an alternate screen without mouse tracking, tap **PgUp** or **PgDn**, or turn on **Swipe to page**. Swipe down for the previous page and up for the next. |
| See images inline | When a terminal program sends a Kitty direct PNG, an OSC 1337 inline image or SIXEL graphics, the image appears with the terminal output. Tap it to enlarge it locally. |
| View a remote image | Long-press a plain-text absolute path such as `/tmp/pocket-demo/preview.png` and tap **View image**. Check the SSH host and path, then tap **Insert image**. Each time you confirm, the app reads the file over SFTP on the current SSH connection and shows a thumbnail beside the path. Tap the thumbnail, then **Open** to confirm and view the original. |
| Open an HTTPS link | Long-press the full HTTPS URL and tap **Open link**. Check the SSH host and URL, then tap **Open** to view it in your browser. |
| Copy a few lines | Long-press the first character and drag to select text. Tap **Copy** to copy the selection or **Cancel** to clear it. |
| Send a keyboard shortcut | Use **Esc**, **Tab**, or the arrow keys on the terminal toolbar. Open **More shortcuts** (…) for **Shift+Tab**, **Ctrl+C**, **Ctrl+D**, and paging keys. |
| Compose or paste text | Tap **More shortcuts** (…) at the bottom of the terminal, then tap the pencil. Enter your text, then choose **Paste** or **Paste and press Enter**. |

Long-press recognition handles more paths that wrap on narrow screens. Enclose a path containing spaces in matching straight single or double quotes. If an earlier message shows only a caption or link title, ask for the full path or URL again in plain text. Image previews support PNG, JPEG, WebP and GIF files up to 8 MiB. Width and height must each be at most 4,096 pixels, with at most 3,145,728 pixels in total. Pinch or double-tap the full-screen preview to zoom, then drag to pan. You can also tap **Zoom in** or **Fit**. GIFs animate for up to 30 seconds. GIFs over 180 frames or 1,048,576 canvas pixels display as stills.

## Keep SSH connected while switching apps

On your first connection, allow notifications if Android asks. **Background SSH** is on by default once notifications are allowed. While waiting for you to enter a one-time code, Herdr Pocket sends an SSH keepalive every 20 seconds. The server’s authentication timeout still applies. When prompted for a numeric one-time code, you can paste six to eight digits with spaces between groups.

One notification shows the SSH connection count. Tap **Return** to reopen Herdr Pocket or **Disconnect all** to close all SSH connections.

If you turn off **Background SSH** or deny notifications, the app remembers your choice. You can still use SSH with the app open. To enable it later, go to **Settings → Background SSH**. If prompted, open **Notification settings**, allow notifications for Herdr Pocket and its **SSH connections** channel, then return and turn on **Background SSH**.

After sign-in, Herdr Pocket allows time for brief network interruptions to clear. A previously successful non-interactive key login waits with **Waiting for network…** when offline and retries a limited number of times once the network changes or returns, provided the same host is reachable on the new network. You can cancel during retry, and disconnecting manually keeps the host offline. If a verification code is required, authentication fails, or SSH disconnects manually, use **Reconnect** on the disconnection prompt and enter a fresh code if prompted. You can resume a terminal that’s still running on the host.

On Android 13 (API 33) and later, after pressing Home and opening Recents, Herdr Pocket shows a neutral static privacy card with the app icon (the dark-mode card is now lightened to `#343A43`) and screenshot protection; tap it to resume. Entering Overview directly from inside the app may briefly show the system’s live transition, which is not hidden by this card.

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

The APK includes [license files](app/src/main/assets/vendor/) for JSch, Bouncy Castle, xterm.js, FitAddon, the xterm.js image addon, DM Sans, and Material Symbols. The Kotlin standard library, JetBrains Annotations, and Gradle Wrapper use the [Apache License 2.0](gradle/wrapper/LICENSE). See also the [Gradle notice](gradle/wrapper/NOTICE).
