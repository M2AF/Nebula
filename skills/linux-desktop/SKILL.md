---
name: linux-desktop
description: Use the mouse and keyboard on Nebula's Ubuntu VM desktop - open apps from the menu, work with windows, menus and dialogs, type and edit text, save, find and open files, use the file manager and terminal, and browse the web.
---

# Linux desktop

You work the Ubuntu VM (XFCE desktop, user `nebula`, home folder `/home/nebula`) with the `mcp_noca_lite_*` tools. The owner can watch the same screen.

## The loop

1. Call `observe` once at the start.
2. Do **one** action. It returns the new screen, so do not call `observe` after it.
3. With every action, write in `remaining` what the task still needs after it, for example `open the saved file, check both lines, report`. The next screen shows this note and the steps already done. Trust them: a new, empty window does not mean the task starts again.
4. Check that the screen changed the way you wanted before the next action. If it did not, try another way; never repeat the same action more than twice.

- **Click by number.** The screen lists its controls, for example `[14] menu item "Mousepad"`. Call `click` with `element: 14`. Numbers change with every screen, so use the newest list.
- Use `x` and `y` only for something you can see but that is not in the list, such as the inside of the Pluto browser. They run from 0 to 999 across the screen; they are not pixels.
- `type` goes to whatever has the focus. Click the field or document first if it is not marked `focused`.
- A window that just opened may need a moment. If it is missing, call `observe` once more.
- Deal with a dialog before anything else; it blocks the window behind it. Read it, then click the button that fits.

## Opening apps

- Click **Applications** at the top left **once**. **Terminal Emulator**, **File Manager** and **Web Browser** (Pluto) are right there; other apps are inside a category such as **Accessories**. Clicking the menu button again closes the menu.
- **Mousepad** (text editor) is under Accessories. The dock at the bottom hides behind a full-screen window, so use the menu.

## Files

- Open **File Manager** (Thunar) from the Applications menu. It opens the home folder and lists its files and folders as table cells.
- One click selects a file or folder. To open it, call `click` on it with `count: 2`. Everything else, such as buttons and menus, needs one click. A text file opens in Mousepad.
- To go to a folder directly, press `ctrl l`, type its full path and press `enter`.
- `ctrl shift n` makes a folder, `f2` renames the selected item. `delete` asks, then removes it for good: there is no trash. Delete only what the task names.

## Terminal

- `type` the command, press `enter`, then read the output under **Text in the terminal window** and copy names from there exactly. For a long list or many files this is quicker than the file manager. A terminal that just opened already has the focus. Typing in the terminal window is using the desktop, so it is fine when the task says to use the GUI.
- `ls ~` lists the home folder, `mkdir ~/name` makes a folder, `cat ~/notes.txt` shows a file. `mkdir` prints nothing when it works.

## Keyboard

| To | Press |
|---|---|
| Save / save as | `ctrl s` / `ctrl shift s` |
| Open a file / new document | `ctrl o` / `ctrl n` |
| Select all, copy, cut, paste | `ctrl a`, `ctrl c`, `ctrl x`, `ctrl v` |
| Undo | `ctrl z` |
| New line in a document | `enter` |
| Next field / close a menu or dialog | `tab` / `escape` |
| Close the window / switch window | `alt f4` / `alt tab` |
| Copy or paste in the terminal | `ctrl shift c` / `ctrl shift v` |

Send a shortcut as one `key` call: `keys: ["ctrl", "s"]`.

## Saving and opening files

- In a Save dialog the Name field already has the focus. Press `ctrl a`, type the **full path** (`/home/nebula/notes.txt`, not `~/notes.txt`), then press `enter` or click **Save**.
- To open a saved file, start the app from the menu if it is closed. In its new, empty window type nothing: press `ctrl o`, type the full path, then press `enter`.
- After saving, the window title shows the file name without a `*`. If the app asks to replace a file, choose Replace only when the task means that file.
- To check a saved file, close it, open it again and read what the document shows.

## Finishing

Stop when the screen shows the result. Report what you saw, with exact paths and text. If something is blocked, say what the screen shows instead of guessing. Never type a password; ask the owner to take control.
