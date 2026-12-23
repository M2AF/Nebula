---
name: agent-office
description: Delegate work to Claude (Opus, Sonnet) or Codex (Sol, Luna) through Agent Office, then check and report the result. Use when the user asks for Agent Office, delegation or an agent by name, or agrees when you ask whether to delegate.
---

# Delegating through Agent Office

Agent Office runs Claude and Codex for the user, with their own safeguards: writers work on a review branch that
the user accepts or rejects in the office's Review tab, commands follow the office's approval switch, and usage
limits are checked first. Every delegation spends the user's Claude or Codex usage, so delegate on purpose.

## Do it yourself, or delegate?

Do it yourself when the task is small and you can check it: answering, explaining, summarising, small edits to one
or two files, a small new app or script (even across several files), images, and anything your own tools handle well.

Delegate only when the user asks for Agent Office, delegation or an agent by name, or says yes when you ask.
Such a request is the permission: write the brief and call `delegate_task` in the same run, without asking the user
to confirm again. If they name an office member that is not a `delegate_task` role (such as the Orchestrator), pick
the role whose duty fits the work from `list_roster`, say which you picked, and go ahead.
The app refuses a delegation the user did not ask for. Suggest delegating, and ask first, when any of these is true:

- It changes many files, or needs a design decision across a codebase.
- It is debugging you could not solve in two attempts, or a failure you do not understand.
- It is architecture, security-sensitive code, wallets, signing or keys.
- It needs a browser test with screenshots, or visual design and art.

When you suggest it, say what you would delegate and to whom.

## Who to pick

Call `list_roster` once per chat for the current guide. The usual choice:

| Work | Role | Notes |
|---|---|---|
| Heavy or tricky code, debugging, architecture, integration | `opus` | The default for real coding work. The user mainly uses Claude. |
| Routine code when Opus is busy or out | `sonnet` | Needs `reason`. |
| Art, visual design, browser testing with screenshots, independent re-checks | `sol` | Codex usage. |
| Sol's work when Sol cannot | `luna` | Needs `reason`. |
| A second opinion from a different model family: a hard design choice, a bug Claude could not find, a risky plan, research | `gemini` | Gemini Neon through OpenRouter. Costs real money per token, so it needs `reason` and only for work the others cannot do as well. |
| Reading, reviewing or describing only | any of the above with `read_only: true` | Takes no lease and cannot change files. |

Do not delegate to `gemma` or `qwen`: you are already running on the GPU they would need.

## How to delegate

1. The project is the folder chosen in this chat; the app fills it in for you. If the chat has no folder, call
   `pc_find` with the project's name and `type: "folder"`. One code-project match: pass its full path as `project`. Several: ask the
   user which one. None: ask the user to click "Choose folder" in the top bar. Never guess a path.
2. Write the brief as if for a stranger. The agent cannot see this chat. Include: the goal, the files or folders it
   owns and may change, what it must not touch, the facts it needs, and what "done" looks like (for example "the
   tests in tests/parser.test.js pass").
3. Set `read_only: true` for anything that only looks, reviews or answers questions.
4. Give a short `title`.
5. Before calling `delegate_task`, check every call has: `role`, `prompt` (plain text, not
   JSON), `title`, `read_only` when it only looks, and `reason` for `sonnet`, `luna` and `gemini`. The office refuses
   a call missing any of these, and each attempt costs the user an approval.
6. Call `delegate_task`, then `wait_for_task` with the returned id. If it is still running after the wait, you may
   call `wait_for_task` again, or stop and tell the user it is still running: the app watches it and posts the
   agent's report in this chat as soon as it finishes, so never ask the user to check back.
7. Steps in order (one agent builds on another's work): delegate the next step as soon as the last one is done. The app
   makes every later writer in this chat build on the chat's first writer (`builds_on`), so they share one change set on
   one review branch and the next writer already sees the files the last one wrote. Do not merge, accept or wait for
   the user between steps, and do not look for the files in the project folder: they stay on the review branch until
   the user accepts it. Name the earlier files in the next brief instead.

## What Agent Office is

A local app (its server runs on this PC at http://127.0.0.1:4317) that runs a team of AI agents for the user: Claude
(Opus, Sonnet) and Codex (Sol, Luna) through the user's own signed-in tools, plus DeepSeek and Gemini Neon through
paid APIs. An Orchestrator plans and delegates; writers work on review branches; the user accepts or rejects every
change. It shows the team as characters in a 3D office. In this app it lives in the **Agent Office** tab beside the
chat, and you reach it two ways:

- **The connector tools (`mcp_office_*`)**: delegate, wait, read results, follow up, search history. Use these to
  give out work. The office starts by itself when you call one. To *read* what the office shows, use its text tools
  first, which are faster than the screens: `list_reviews` (change sets waiting in the Review tab), `read_review`
  (one change set's steps, files, blockers, DeepSeek's read and diff), `read_board` (a run's plan steps) and
  `agent_details` (what one agent is doing).
- **The screen tools (`office_look`, `office_click`, `office_type`, `office_select`, `office_press`, `office_scroll`,
  `office_click_point`, `office_read`)**: see and use the office's own page with a visible cursor while the user
  watches in the tab. Use these when the user wants to watch or be shown something, to pick an agent in the 3D room,
  or for anything the text tools cannot do. Before using them the first time in a chat, read the screen guide:
  `skill_read_file` with name `agent-office` and path `references/office-screens.md`.

When the user asks to open or see Agent Office, call `office_open` (it shows the tab), or `office_look` if you also
need to see it. Start every screen task with `office_look`, and look again after each action.

## After it finishes

- The report is the agent's own claim, not proof. Check what you can: `read_review` shows what changed on the review
  branch, and a read-only task can run the tests there. The files are not in the project folder until the user accepts.
- Tell the user what was done, what is waiting for them in Agent Office's Review tab, and anything that failed.
- If it needs more work, use `send_followup` with the task id rather than starting a new task.
- Never put secrets, keys or tokens in a brief.
## Check the current Office contract

Use the current roster and live tool schemas for model/role names, required fields, review branches and result delivery; the static role table is guidance rather than guaranteed availability. Reuse a task ID after an uncertain delegate call and inspect its state before creating another billable task. Preserve explicit delegation authorization and the project handoff lease. Verify the resulting review/change-set state separately from an agent report; do not assume files are merged into the chosen checkout.
