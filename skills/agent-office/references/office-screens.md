# Agent Office's screens

What you see with `office_look`, and what each part is for. The office is a web page in the app's Agent Office
tab. The workspace has Chat + room, Chat focus, and Room focus layouts. Office opens by default; the room and tabbed side panel each take half the Office area. Labels below are the
exact words on screen, so you can find them in the numbered controls.

## Top bar

- **Project**: a box holding the project folder the office is working in. **Close project** leaves the open
  chat so another folder can be picked.
- Counts of agents by status (on wide screens) and a bell for desktop alerts. Connections and usage are in Settings.
- An **Auto-accept on** chip shows when Claude commands in office tasks run without asking.

## Workspace controls

- **Chat + room** shares the workspace between the conversation and 3D room. In a narrow panel the room sits above the chat.
- **Chat focus** hides the room and gives the conversation the space. **Room focus** enlarges the room.
- **Settings > Workspace > Compact mode** reduces spacing while keeping controls available in their usual tabs.
- The harness frame has **Expand Office / Show Gemma chat** and **Saved chats** to recover its other panels.

## The room

- Each agent is a character at a desk. Its look says who it is: an orange shirt is Claude, a black suit is
  Codex, a white shirt with blue hair and a halo is a local model. The seal at the big desk in the corner is
  the user, not an agent.
- A character's hands and pose show what it is doing: typing is working, a hand on the chin is thinking,
  waving means it needs the user, both hands up means done.
- Clicking a character or its desk selects it and shows its details in the side panel. Use
  `office_click_point` for this, since the room has no numbered controls. Clicking empty floor or pressing
  Escape goes back to the master log.
- The buttons under the room rotate, zoom and reset the view. **Settings > Room lighting > Now / Day / Evening / Night** changes the lighting only.

## Side panel tabs

### Office

- **Team**: every agent, with its status (Working, Waiting, Done, Failed, needs you). Click one for its details:
  what it is doing, its context use, and its recent activity.
- With nobody selected, the panel shows the **master log**: what every agent is doing, newest first.
- A notice here offers **Resume run** when the office stopped in the middle of an approved plan.

### Chat

- **Threads** opens or closes the chat list. With no project picked it lists projects; inside a project it lists parent chats. Expand a parent's **Subchats of …** arrow to see delegated tasks. **New chat** starts one.
- **Approve & run** releases an agreed plan. Only the user approves a plan.
- The message box and **Send** talk to whoever is picked under **Talk to** beside the composer (the Orchestrator
  by default), at the **Effort** picked beside it. **Stop** stops the running task.
- **Chat options** opens Settings for permissions, planning and project controls.
- Approval cards and multiple-choice questions from agents appear in the chat log.

### Review

- Change sets waiting for the user: each agent's work on its review branch, with the diff, each step's checks
  and report, and DeepSeek's read at the top.
- **Before you accept** lists what blocks accepting or deserves a second look.
- **Accept and merge into …** (or **Accept, merge and ship**), **Send back** (needs a comment), **Reject**,
  **Open pull request**, **Make preview**.
- **Memory to approve**: facts agents suggested for the project's shared memory, each with **Approve** and
  **Reject**.
- **Cleanup** at the bottom: old office checkouts, branches and leases to remove.

### Board

- A run's plan steps: who has each one, status, timing, check results and screenshots. Each step can be
  retried, skipped, re-briefed or reassigned, then **Continue run**.
- The run timeline, the **scorecard** (how each agent did by kind of task over 90 days), and **search** over the
  project's past tasks, reviews, memory and handoff log.

### Settings

- **Workspace**: layout selection and **Compact mode**. Choices persist between visits.
- **Chat permissions & project**: **Access for a new chat** (Edit the project, Read only, Full), **Plan first**, **Whole thread**, **Project bank**, and **Releases**. Some controls appear only for the relevant agent or project. Only the user grants Full or approves plans.
- **Claude commands: Ask me / Auto-accept** stays in the bottom bar. The existing approval scope is preserved.
- **Connections & usage**: provider connection state, usage meters (Claude, Codex, DeepSeek, OpenRouter) and the status key.
- **Room lighting**: **Now / Day / Evening / Night**.
- The bottom bar holds **Ask me / Auto-accept**. **Talk to** and **Effort** stay beside the composer. The status legend stays in the lower-left corner of the room.

## Doing things well

- Look first, act, then look again: the screen changes after every click.
- To read a long report, diff or log on screen, use `office_read` rather than many screenshots.
- To read the Review tab, the Board or an agent's details, the text tools `list_reviews`, `read_review`,
  `read_board` and `agent_details` are faster than the screens. Use the screens to show the user, or for the room.
- In the room, each agent's name tag is a numbered button in `office_look`, so `office_click` it rather than
  clicking a spot in the 3D scene.
- To hand out work, prefer the `mcp_office_delegate_task` tool over typing into the office's chat: it fills the
  project, waits for the result and posts the report back here. Use the screens to show the user, to check
  progress, or for things only the screens do (the Board, Review details, the room).
- Decisions are the user's: Accept, Reject, Send back, Approve & run, approving memory, Auto-accept, Full access,
  turning releases on, and Stop. Do them only when the user asked for that exact action in this chat. The app
  asks the user before most of these clicks anyway; if they decline, do not try again.
