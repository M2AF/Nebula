# Resizable panels and terminals

## Advanced customization

Settings > Appearance starts with **Advanced customization**, off by default. Enable it to open several apps together in tabbed panels. Drop a tab directly onto another panel's tab or tab bar to merge them; the insertion marker shows the order, and tabs can be reordered in place. Existing panels keep their size and position throughout the drag. Small edge targets create a new panel in an unused top, bottom, left, right or center region. The panel-position icon opens the same destinations without dragging. Apps keep their own document/browser tabs and live content when moved.

Each region displays its selected tab. Select other tabs with the mouse or focus a tab and use Left/Right, Home or End. A single divider owns each shared boundary, including portrait arrangements with no center region. Drag either side of that divider to resize the adjacent panes; a focused divider supports arrow keys (one percentage point) and Home (default size). Two-pane splits support 15–85%; layouts with more panes reserve space for their neighbors. Empty regions release their space. A short chat panel scrolls to keep the composer reachable; the composer and status strip remain centered together.

Advanced tab bars place controls in **panel position, minimize, close** order; reload/stop controls, when present, precede them. The original editor controls are hidden in advanced mode, so there is one visible set. Tab-bar actions invoke the original editor buttons through a desktop-only, validated builtin-frame control bridge, preserving their save/confirmation behavior and targeting the correct editor. PDF uses its existing DOM controls. Expand stays hidden and disabled in advanced mode. Standard mode restores the original app controls. Existing signed editor add-ons receive display changes through the host theme without replacement add-ons.

The app profile's local storage remembers the toggle, panel positions and region sizes. Apps open on demand; the saved layout does not launch apps automatically. **Reset panel layout** returns chat to the center, terminals to the bottom and apps to the right. Turning the setting off restores the standard interface while retaining live app content and saved advanced positions for later. Desktop layout preferences do not change the phone layout.

`node advanced-layout-check.mjs` exercises source Electron with an isolated profile, including a real Margin draft, browser native bounds, drag/drop, tabs, reset and restart. Set `NEBULA_PC_EXECUTABLE` to exercise the packaged build. Evidence uses the OS temp folder through `check-output.mjs`.

## Standard layout

Drag the left edge of a right-side panel to change its width. Context, Output, Activity, Commands, Git and Skills share one Details panel width. Memory, Browser, Agent Office, Wallet, Margin and PDF each remember their own width. Expanded Office and Margin use the available space; returning to split view restores the saved width. Existing profiles use the old Context width for Details (or the first saved Details tab width when Context has none).

Drag the top edge of the terminal to change its height. PowerShell and CMD remember separate heights.

Sizes are saved automatically in the app profile (workspace-v2.json, panelPreferences), including across app restarts. Smaller windows temporarily clamp panels to leave room for chat; enlarging the window restores the preferred size. Toolbar controls wrap and long content scrolls within its panel.

Double-click a divider to restore its default size. A focused divider also supports arrow keys (16 pixels), Shift + arrow keys (64 pixels), Home/End for the available limits, and Delete to restore the default.

Native Browser, Office and Wallet surfaces are temporarily hidden while dragging so embedded content cannot capture the resize gesture. They return at their new bounds on release.

PowerShell and CMD are shown as keyboard-accessible tabs. Each keeps its command output independently. The chat header displays the full workspace path, wrapping as needed; token categories in Details > Context are always expanded. Clock and timer tools are available in Settings > Desktop tools.

## Additional terminal tabs

Use **+** beside the terminal tabs, then choose **PowerShell**, **CMD** or **WSL (Linux)**. Multiple tabs of the same shell are supported (up to 16 per chat). Each tab keeps its own output, unsent command, and working folder. Commands can run in separate tabs concurrently; Stop affects only the selected tab. Tabs remain attached to their chat when switching chats.

Use the x beside a tab to close it; closing a running tab asks whether to stop its command. Closing the terminal panel only hides it. Changing the workspace folder resets that chat’s commands and working folders; exiting Nebula stops all terminal commands. Tabs and command output are kept for the current app session; saved terminal heights still persist across restarts. Shell processes run per command, as before; environment variables and shell functions are not a persistent interactive session.

## WSL (Linux) tabs

**WSL (Linux)** tabs run each command in the default WSL distribution as `bash -lc` under its default Linux user, on desktop and on the paired phone. The prompt shows `$`. A new WSL tab starts in the chat's workspace folder through its `/mnt/<drive>/…` path; `cd` (or `pushd`) on its own moves that tab, and the tab then shows and keeps the Linux path (for example `~/projects` → `/home/<user>/projects`). Stop and closing the tab end the Linux command too. Output is UTF-8.

The command reaches Linux through the `NEBULA_WSL_COMMAND` environment variable (shared with `WSLENV`), so Windows argument quoting cannot change it. Like PowerShell and CMD tabs, WSL tabs are not interactive: input prompts, `sudo` password prompts and full-screen programs (`nano`, `top`) cannot be used; run `sudo` setup in a normal WSL window. If WSL is not installed the tab says so; WSL startup errors (for example a distribution without a default user) are shown as printed by `wsl.exe`. WSL heights are remembered separately from PowerShell and CMD.

## Agent Linux (WSL) access

Settings > Permissions > **Linux (WSL) for the agent** controls whether Gemma and Qwen can use WSL. It is **Off** by default.

- **Off**: the agent only has PowerShell (`shell_run`, `shell_start`).
- **Ask before each Linux command**: adds `wsl_run` (one bash command, same 120 s default / 600 s maximum timeout and output limit as `shell_run`) and `wsl_start` (background process; read and stop it with `shell_logs` / `shell_stop`). Every Linux command shows an approval card titled **Run Linux (WSL) command**, except single read-only checks such as `git status`, `ls` or `pytest`. *Always allow this command here* remembers one exact command in one folder. Commands naming paths outside the workspace (`/`, `/etc/...`, other `/mnt/...` folders, `~`, `$HOME`, `..` that leaves it) always ask and cannot be always-allowed.
- **Full access**: `wsl_run` and `wsl_start` run immediately with no approval card and no workspace-folder check. Linux can reach your whole Windows drive under `/mnt`, so a model mistake, or instructions hidden in a web page or file the agent reads, could change or delete files. Choosing it asks for confirmation first.

In every mode Plan only stays read-only, PowerShell keeps its approvals, and commands run as your default Linux user without a terminal, so `sudo` password prompts cannot be answered (install system packages yourself in an Ubuntu window). The agent's Linux commands and their output also appear in the chat's **WSL** terminal tab and in Details > Commands. Requests that mention Linux, WSL, bash or Ubuntu ("run make in Linux") go to the agent instead of the quick app launcher.
