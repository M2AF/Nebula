# Nebula desktop tools

Gemma and Qwen share the same tools. The model discovers desktop capabilities through `tool_search`; only the relevant schemas are loaded. The calculator remains an always-available, read-only tool, including standalone arithmetic and Plan mode.

| Capability | Tools | Runtime |
| --- | --- | --- |
| Calculator | `calculate` | In-process decimal arithmetic; no shell or helper |
| Clock | `clock_now` | Current UTC/local date, time and IANA zone |
| Timers | `timer_start`, `timer_list`, `timer_cancel` | Persistent local timers; no model required to keep time |
| Personal calendar | `calendar_list`, `calendar_upsert`, `calendar_delete` | Local events, time zones, notes and reminders |
| Applications | `app_search`, `app_open` | Start-menu and registered Store-app discovery; user-chosen portable executables/shortcuts |
| Windows audio | `audio_get`, `audio_set` | Default output volume and mute through native Core Audio |
| The Nexus | `nexus_status`, `nexus_search_library`, `nexus_launch_game`, `nexus_set_favorite`, `nexus_rescan` | Authenticated loopback MCP connector in Nexus |

Natural-language PC controls now route automatically to a resident CPU assistant before GPU model preparation. See [PC-ASSISTANT.md](PC-ASSISTANT.md) for lifecycle, settings and validation.

## Using the controls

Click the clock icon in the top toolbar, or open **Settings > Desktop tools**. Calendar, timers, app search/launch and audio controls also work directly from this pane without a model response. Use **Choose an app** for a portable application that is missing from the Start menu.

Example chat requests:

- What time is it in Halifax?
- Start a ten-minute tea timer.
- Add a calendar event called Dentist for January 5, 2027 at 3 pm in America/Halifax, with a 30-minute reminder.
- Set output volume to 25 percent.
- Open Firefox.
- Find Desktop Probe in The Nexus and launch it.

Model-initiated changes use Nebula's existing permission cards. App approvals identify the specific shortcut target and arguments; remembering one app never grants all app launches. Applications are opened by catalog ID. Tools cannot supply arbitrary executable paths or command-line arguments. Shortcuts directly targeting script files are excluded. A shortcut changed during approval must be approved again.

## Persistence and reminders

Events and timers live in `%APPDATA%/Gemma Harness/calendar.json`. Chosen app locations live in `desktop-apps.json` beside it. Changes are serialized and saved atomically. Corrupt calendar data is preserved and reported instead of overwritten.

Reminders work while Nebula is running, including minimized. They do **not** run after Nebula quits. On restart, stored due reminders are reported once as missed reminders. No background Windows service or scheduled task is installed. Calendar events retain an IANA time zone and their UTC instants; ambiguous or nonexistent daylight-saving times require an explicit UTC offset.

The Windows native helper starts lazily, handles audio, registered-app discovery and packaged-app activation over one persistent JSON pipe, and exits with Nebula. There is no PowerShell launch for each volume action. Its source is `native/desktop-audio/Audio.cs`; the standard Windows packaging command compiles it with the Windows .NET Framework compiler and copies it outside the ASAR.

## Connecting The Nexus

1. Open the updated Nexus build from its source checkout (`dist/win-unpacked/The Nexus.exe`), or install its new Windows installer.
2. In Nexus Settings, enable **Local assistant controls** under **Nebula assistant**. It is off by default.
3. In Nebula's Desktop tools pane, click **Connect Nexus**. For a custom Nexus profile, use **Choose connector file** and select that profile's `assistant-connector.json`.

The descriptor normally lives at `%APPDATA%/The Nexus/assistant-connector.json`. It contains a private bearer token: do not share it. The token stays in the main process and is never returned to the model. The server binds only to `127.0.0.1`, requires authentication, rejects browser origins, bounds request sizes and exposes only the five listed Nexus operations. Account credentials, chat messages, executable paths and private launch targets are excluded from responses. Disabling the connector closes it and removes its descriptor.

Game launching reuses Nexus's existing validated launch service. Nebula completes planning and asks permission first, releases its owned quality/CPU runtimes and its configured models on the local main Ollama service, then launches the requested game. Other model names on the shared main service are preserved. A successful launch ends the reply with a direct receipt; the model does not reload just to paraphrase it. If launching fails, Nebula attempts to restore the primary runtime so the agent can recover. Stop requests prevent a subsequent launch when observed before dispatch. A game already started cannot be undone by Stop.

The GPU handoff does not use SAM or change game overlay/injection behavior. UI clock/calendar/audio controls remain available while the game uses the GPU; sending another natural-language chat request can load a model again.

## Calculator details

`calculate({expression})` supports arithmetic, powers, parentheses, common scientific functions and constants, factorial, rounding and min/max. It uses 60-digit internal decimal precision and returns up to 40 significant result digits. Transcendental functions and non-terminating decimals are approximate. It rejects code, assignments, property access, unknown functions, oversized expressions and unbounded work; it does not use `eval` or `Function`.

Unit conversion, structured-data helpers and per-application audio routing remain possible later additions; they are not part of this implementation.
