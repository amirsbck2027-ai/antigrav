# Hivemind

One desktop chat app for all your AI coding plans — Claude Code, Codex, Antigravity, GitHub Copilot — with a **shared brain** so they work together instead of against each other, and GitHub linked for all of them.

![welcome](docs/welcome.png)

![model picker](docs/models.png)

![chat](docs/chat.png)

![overview](docs/dashboard.png)

![github](docs/github.png)

![team run](docs/team.png)

![phone remote](docs/remote.png)

![phone](docs/phone.png)

## What it does

- **Prism look.** Deep black, a field of drifting code glyphs, an aurora horizon, and a glass text box with a glowing edge. Two pixel mascots (Ember and Iris) sit on the box, bounce while agents work and send a heart when a reply lands. Settings → Appearance tunes accent tone, corner radius, glow, horizon, glyphs, mascots, motion level, contrast and font.
- **Provider marks.** Every account shows its provider's mark (Claude, Codex, Antigravity, Gemini, Copilot, ChatGPT) in the chat, the model picker, the side bar, the overview, the terminal and the add-account dialog.
- **Livelier chat.** Messages slide in, the answering agent's mark spins a ring while it works, a colored rail runs down its reply, steps show what kind of work they are with a live sweep, the caret glows while text streams, and replies and code blocks have copy buttons.
- **Welcome card.** "What's up next?" with Overview (sessions, messages, tokens, active days, cache hit rate, favorite model, activity heatmap), Models (tokens per day per model, in/out and cache per model) and Quotas (plan left for every linked account). Filter by project and by all / 30 days / 7 days.
- **Solo or Team, always in view.** A switch on the text box says who answers: one account (Solo) or several (Team). The model pill opens the same switch at the top. In Team it lists every account with a check box, a crown for the lead and a dot scale for that member's reasoning effort.
- **Real reasoning levels per model.** The effort slider shows the levels the CLI really accepts for the chosen model: Claude Code `--effort` low, medium, high, xhigh, max (Haiku sets its own); Codex `model_reasoning_effort` per model from Codex's own model catalog (for example GPT-6.3-Astra goes up to Ultra and Persistent, GPT-5.5 stops at Extra high); Copilot `--reasoning-effort`. *Auto* leaves it to the CLI. The last level you picked is kept per account.
- **Caveman replies.** One setting (Normal, Brief, Caveman, Ultra) tells every account and team member to answer in short caveman text. Facts, code, commands and paths stay exact; the filler goes, so replies use fewer tokens. Change it from the chip on the text box or in Settings → General.
- **Hide the side bar.** The button next to the logo, or `Ctrl B`, folds the side bar away for a focused chat. A small button in the corner brings it back.
- **Context chips.** The working folder (recent folders, choose, clone from GitHub) and the git branch (switch, new branch, open on GitHub, open a pull request). The permission chip switches the chat between Plan, Edit and Turbo.
- **GitHub page.** Write straight to GitHub for any working folder: see changed files, commit and push in one click, pull, publish a folder as a new repository, open and merge pull requests, create issues (or hand one to an agent to fix), publish releases (next patch/minor/major tag, notes written from the commits, build files attached), and run Actions: start workflows, watch runs live, read failed logs, re-run, cancel, or ask an agent to fix a red run or set up CI and release workflows.
- **GitHub, linked for all agents.** Connect once through the official GitHub CLI. Clone your repositories from the app, and every coding account gets your GitHub sign-in for `git push` and `gh` (pull requests, issues, Actions). Claude Code gets permission for `git` and `gh` commands, and Codex's sandbox gets network access for them. Agents push straight to the folder's branch by default (or to a new branch with a pull request, in Settings → GitHub), publish releases and drive Actions with `gh`. They never force-push. Turn GitHub off for agents in Settings → GitHub.
- **GitHub Copilot accounts.** Add your Copilot plan as an account (Copilot CLI). It chats, joins team mode and uses your GitHub sign-in.
- **Many accounts, any mix.** Add 3 Claude accounts, 2 Codex, 4 Antigravity — each gets its own private login folder.
- **One chat, many agents.** Pick who answers each message. Switch mid-chat: the next agent gets the conversation and the brain (handover).
- **Shared brain.** A folder of markdown files (`project.md`, `decisions.md`, `tasks.md`, `notes.md`, `activity/`). Every agent reads it before each turn and writes back after. Point it at an Obsidian vault if you like.
- **Live view.** Agents see what the others are doing right now and which files they touch, so they don't clash.
- **Mission Control.** Status of every agent (working / idle / error / limited), current task, last action, usage bars.
- **Shared terminal.** Every command any agent runs, in one feed.
- **Team mode.** Pick several accounts for one request. The lead (orchestrator) plans and splits the work by strengths and remaining quota, members work in parallel on their own tasks (waiting for the tasks they depend on), then the lead checks it all fits. Every member that is not at its plan limit gets work: if the lead keeps tasks for itself, Hivemind moves some to idle members, and anyone still idle checks the others' work. If the lead writes no task list, Hivemind asks once more, then splits the work itself. The review can hand fixes back to members (up to two fix rounds) before the final summary. A task whose account fails or hits its limit moves to another member. The team card shows the lead handing work to each member live.
- **Phone remote.** Settings → Phone remote turns on a small web app on your network. Scan the QR code with your phone to see chats and agents live, send messages (Solo or Team), pick members and the lead, and stop runs. The phone pairs once with a secret key (kept in a cookie); a new key unpairs every phone, and wrong keys are locked out. Works on the same Wi-Fi or over Tailscale, and from anywhere through a Cloudflare quick tunnel if `cloudflared` is installed. Add it to the home screen for an app icon. With the **Hivemind relay** (see [relay/README.md](relay/README.md)) the phone reaches the computer from any network at a fixed address, encrypted end to end so the relay cannot read anything.
- **Real plan limits.** The same 5-hour and weekly numbers the official apps show: Claude's `/usage`, Codex's `/status` (or the last numbers in Codex's own session logs), and `agy usage --json` for Antigravity. They refresh every 5 minutes and after each run; local token counts are the fallback.
- **Brain graph.** An Obsidian-style graph of the brain: notes, `[[links]]`, missing notes, and agents glowing next to the notes they wrote. Click for a preview with backlinks, double-click to open. A notes view with read/edit, backlinks and clickable links.
- **Skills, commands, MCP.** Extra accounts get your skills, slash commands, subagents, plugins, MCP servers and memory files (CLAUDE.md, AGENTS.md, GEMINI.md) linked from your main install, so they behave like the real app. Type `/` in a chat to pick one. Sign-ins are never shared.
- **Gemini app and ChatGPT app.** Add the normal web chats (gemini.google.com, chatgpt.com) as accounts and talk to them in Hivemind's own chat box, like any other account. The site is never shown in the app: Hivemind types into a hidden page and streams the answer back. Signing in opens a small window once, which closes by itself when you are in; each account keeps its own cookies. They join team mode too (writing, research, review; no file access). Prompts are counted per day against a daily limit you set, and limit messages from the site mark the account as limited.
- **Usage under the text box.** Like the Claude Code status line: plan use and reset time for the account you are talking to, or for every team member. Click it for details.
- **Antigravity's two pools.** Antigravity shares one quota between Gemini models and another between Claude and GPT models. Both are shown, the model picker lists `agy models` grouped by pool, and only the pool of the chosen model decides if the account is at its limit.
- **Chats.** Pin, rename, duplicate and delete chats (right-click or the ⋯ button). Pinned chats stay on top; the rest are grouped by day.
- **Settings.** Send key, notifications, theme, density, text size, motion, how often limits are read, warning level, team limit, defaults for new accounts, brain folder, updates and data.
- **Files, models, effort.** Attach files or paste images, pick the model per chat and its reasoning effort.

## How it works

Hivemind does not use any private API. It runs the official command-line tools that come with your plans, in headless mode, and reads their JSON output:

| Type | CLI | Install | Separate logins via |
|---|---|---|---|
| Claude Code | `claude -p --output-format stream-json` | `npm i -g @anthropic-ai/claude-code` | `CLAUDE_CONFIG_DIR` |
| Codex | `codex exec --json` | `npm i -g @openai/codex` | `CODEX_HOME` |
| Antigravity | `agy --input-format stream-json --output-format stream-json` | PowerShell: `irm https://antigravity.google/cli/install.ps1 \| iex` | own home folder (best effort) |
| Gemini | `gemini --output-format stream-json` | `npm i -g @google/gemini-cli` | own home folder |
| GitHub Copilot | `copilot -p` (prompt in a file) | `npm i -g @github/copilot` | own home folder, or your GitHub CLI sign-in |
| Custom | any CLI reading stdin | — | — |

Your Google AI Pro/Ultra plan connects through **Antigravity CLI** (`agy`). Google switched off Gemini CLI for personal plans in June 2026; Gemini CLI still works with a paid Gemini API key or a Code Assist Standard/Enterprise license.

Antigravity may keep sign-ins in the OS keyring (Windows Credential Manager), so separate logins for several Google accounts are not guaranteed. Use "Use the sign-in already on this PC" for the first one.

## GitHub

1. Install the GitHub CLI: `winget install --id GitHub.cli` (or from cli.github.com).
2. **Accounts → Connect GitHub**. A console opens `gh auth login --web`; finish in the browser.
3. Optional: **Settings → GitHub → Use GitHub sign-in for git** runs `gh auth setup-git`, so plain `git push` works too.

Hivemind asks `gh auth token` for the token when an agent starts, keeps it in memory, and passes it as `GH_TOKEN` to that run. It is never written to disk.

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
