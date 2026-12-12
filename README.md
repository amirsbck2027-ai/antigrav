# Hivemind

One desktop chat app for all your AI coding plans — Claude Code, Codex, Gemini — with a **shared brain** so they work together instead of against each other.

![dashboard](docs/dashboard.png)

## What it does

- **Many accounts, any mix.** Add 3 Claude accounts, 2 Codex, 4 Gemini — each gets its own private login folder.
- **One chat, many agents.** Pick who answers each message. Switch mid-chat: the next agent gets the conversation and the brain (handover).
- **Shared brain.** A folder of markdown files (`project.md`, `decisions.md`, `tasks.md`, `notes.md`, `activity/`). Every agent reads it before each turn and writes back after. Point it at an Obsidian vault if you like.
- **Live view.** Agents see what the others are doing right now and which files they touch, so they don't clash.
- **Mission Control.** Status of every agent (working / idle / error / limited), current task, last action, usage bars.
- **Shared terminal.** Every command any agent runs, in one feed.
- **Usage.** Tokens per agent for the last 5 hours and 7 days, plan-limit warnings when the CLI reports them, and an *Official usage* button that opens the real CLI (`/usage`, `/status`, `/stats`).

## How it works

Hivemind does not use any private API. It runs the official command-line tools that come with your plans, in headless mode, and reads their JSON output:

| Type | CLI | Install | Separate logins via |
|---|---|---|---|
| Claude Code | `claude -p --output-format stream-json` | `npm i -g @anthropic-ai/claude-code` | `CLAUDE_CONFIG_DIR` |
| Codex | `codex exec --json` | `npm i -g @openai/codex` | `CODEX_HOME` |
| Gemini | `gemini --output-format stream-json` | `npm i -g @google/gemini-cli` | own home folder |
| Custom | any CLI reading stdin | — | — |

Google Antigravity has no command-line tool, so your Google AI Pro/Ultra plan is used through **Gemini CLI** with the same Google account.

## Use it

1. Download `Hivemind-x.y.z-portable.exe` (from the GitHub Actions run, or build it yourself) and run it.
2. Install the CLIs you need (table above). Node.js 20+ required for them.
3. **Accounts → Add account** for each login. Then click **Sign in** — a console opens with that account's private folder; finish login there.
4. **Brain → Edit files → project.md**: write what the project is, the stack, rules.
5. **New chat**, pick an agent, go.

Permissions per account: *Read only*, *Auto edit* (default — edits files in the chat's working folder), or *Full auto* (no sandbox; careful).

## Brain protocol

Agents end replies with lines like these; Hivemind saves them and strips them from the chat:

```
BRAIN:DECISION Use SQLite for storage
BRAIN:TASK Write tests for the API
BRAIN:DONE T4
BRAIN:NOTE The dev server runs on port 5173
BRAIN:FACT Target is Windows 11
```

## Build

```bash
npm install
npm start              # run in dev
npm run check          # syntax check + hub tests with fake CLIs
npm run dist:win       # dist/Hivemind-<version>-portable.exe
```

Data lives in `%APPDATA%\Hivemind` (config, chats, usage, per-account login folders, default brain).

## Notes

- Usage bars count tokens the CLIs report. Plans don't publish exact token caps, so set your own budget per account for a % bar; the *Official usage* button shows the real numbers.
- Check each provider's terms for multiple accounts. Hivemind lets you pick which account answers; it does not rotate accounts automatically to dodge limits.
