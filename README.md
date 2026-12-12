# Hivemind

One desktop chat app for all your AI coding plans — Claude Code, Codex, Antigravity — with a **shared brain** so they work together instead of against each other.

![chat](docs/chat.png)

![overview](docs/dashboard.png)

## What it does

- **Many accounts, any mix.** Add 3 Claude accounts, 2 Codex, 4 Antigravity — each gets its own private login folder.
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
| Antigravity | `agy --input-format stream-json --output-format stream-json` | PowerShell: `irm https://antigravity.google/cli/install.ps1 \| iex` | own home folder (best effort) |
| Gemini | `gemini --output-format stream-json` | `npm i -g @google/gemini-cli` | own home folder |
| Custom | any CLI reading stdin | — | — |

Your Google AI Pro/Ultra plan connects through **Antigravity CLI** (`agy`). Google switched off Gemini CLI for personal plans in June 2026; Gemini CLI still works with a paid Gemini API key or a Code Assist Standard/Enterprise license.

Antigravity may keep sign-ins in the OS keyring (Windows Credential Manager), so separate logins for several Google accounts are not guaranteed. Use "Use the sign-in already on this PC" for the first one.

## Install

1. Download `Hivemind-Setup-x.y.z.exe` from the latest GitHub Release (or from a workflow run's artifacts) and run it. It installs per user, no admin needed.
2. Install the CLIs you need (table above). Node.js 20+ required for them.
3. **Accounts → Add account** for each login, then **Sign in**. A console opens with that account's private folder; finish login there.
4. **Brain → Files → project.md**: describe the project, the stack and your rules.
5. **New chat**, pick an account, go.

Permissions per account: *Read only*, *Edit files* (default, inside the chat's working folder), or *Full access* (no sandbox).

## Updates

The installed app checks GitHub Releases on start and every 30 minutes. A new version downloads in the background; the sidebar shows **Restart to update**, or it installs the next time you quit.

To ship a version, push a tag:

```bash
git tag v0.2.0
```
```bash
git push origin v0.2.0
```

The workflow sets the app version from the tag, builds the installer, and publishes the release with `latest.yml`, which is what installed apps read.

The app downloads updates without a token, so **releases must be publicly readable**: either make this repository public, or publish releases to a separate public repository (change `build.publish` in `package.json` and give the workflow a token with access to it).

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
npm run dist:win       # dist/Hivemind-Setup-<version>.exe
```

Data lives in `%APPDATA%\Hivemind` (config, chats, usage, per-account login folders, default brain).

## Notes

- Usage bars count tokens the CLIs report. Plans don't publish exact token caps, so set your own budget per account for a % bar; the *Official usage* button shows the real numbers.
- Check each provider's terms for multiple accounts. Hivemind lets you pick which account answers; it does not rotate accounts automatically to dodge limits.
