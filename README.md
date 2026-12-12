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
- **Team mode.** Pick several accounts for one request. The lead plans and splits the work by strengths and remaining quota, members work in parallel on their own tasks (waiting for the tasks they depend on), then the lead checks it all fits and reports. A task whose account hits its limit moves to another member.
- **Real plan limits.** The same 5-hour and weekly numbers the official apps show: Claude's `/usage`, Codex's `/status` (or the last numbers in Codex's own session logs), and `agy usage --json` for Antigravity. They refresh every 5 minutes and after each run; local token counts are the fallback.
- **Brain graph.** An Obsidian-style graph of the brain: notes, `[[links]]`, missing notes, and agents glowing next to the notes they wrote. Click for a preview with backlinks, double-click to open. A notes view with read/edit, backlinks and clickable links.
- **Skills, commands, MCP.** Extra accounts get your skills, slash commands, subagents, plugins, MCP servers and memory files (CLAUDE.md, AGENTS.md, GEMINI.md) linked from your main install, so they behave like the real app. Type `/` in a chat to pick one. Sign-ins are never shared.
- **Gemini app and ChatGPT app.** Add the normal web chats (gemini.google.com, chatgpt.com) as accounts and talk to them in Hivemind's own chat box, like any other account. The site is never shown in the app: Hivemind types into a hidden page and streams the answer back. Signing in opens a small window once, which closes by itself when you are in; each account keeps its own cookies. They join team mode too (writing, research, review; no file access). Prompts are counted per day against a daily limit you set, and limit messages from the site mark the account as limited.
- **Usage under the text box.** Like the Claude Code status line: plan use and reset time for the account you are talking to, or for every team member. Click it for details.
- **Antigravity's two pools.** Antigravity shares one quota between Gemini models and another between Claude and GPT models. Both are shown, the model picker lists `agy models` grouped by pool, and only the pool of the chosen model decides if the account is at its limit.
- **Chats.** Pin, rename, duplicate and delete chats (right-click or the ⋯ button). Pinned chats stay on top; the rest are grouped by day.
- **Settings.** Send key, notifications, theme, density, text size, motion, how often limits are read, warning level, team limit, defaults for new accounts, brain folder, updates and data.
- **Files, models, effort.** Attach files or paste images, pick the model per chat, and the reasoning effort (Codex) or *think hard* (Claude).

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
BRAIN:PAGE Auth flow | JWT with refresh tokens, see [[API design]]
```

`BRAIN:PAGE` creates or extends `pages/<title>.md`. `[[links]]` connect notes in the graph.

## Build

```bash
npm install
npm start              # run in dev
npm run check          # syntax check + hub tests with fake CLIs
npm run dist:win       # dist/Hivemind-Setup-<version>.exe
```

Data lives in `%APPDATA%\Hivemind` (config, chats, usage, per-account login folders, default brain).

## Notes

- Plan limits come from the same endpoints the official CLIs use (Anthropic's OAuth usage endpoint, ChatGPT's usage endpoint, `agy usage`). They are not public APIs and can change. Tokens are read from each account's own sign-in folder and sent only to that provider. On macOS Claude keeps its token in the keychain, so its limit is not read there.
- Shared skills use directory junctions on Windows (no admin rights needed). Turn sharing off per account in *Edit account*.
- Web chats are driven through the page itself, so a redesign of the Gemini or ChatGPT site can break sending or reading replies until the selectors in `src/webapps.js` are updated. Google does not allow signing in to Google accounts inside other apps ("This browser or app may not be secure"). When that page shows, Hivemind explains it and offers a Gemini CLI account instead, which signs in through your normal browser. For ChatGPT, sign in with email and password rather than Continue with Google.
- Check each provider's terms for multiple accounts. Hivemind lets you pick which account answers; it does not rotate accounts automatically to dodge limits.
