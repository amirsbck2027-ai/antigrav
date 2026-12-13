# Drift

One desktop app for all your AI coding plans. Claude Code, Codex, Gemini CLI and Antigravity run side by side, each with its own sign-in, sharing one brain of notes. Ask one account, or hand a job to a team of them.

Drift is a Rust app (Tauri 2). The window is a small web UI; everything else (running the CLIs, chats, the relay, git) is Rust.

![Home](docs/home.png)

## What it does

- **Many plans, one chat.** Add as many accounts as you have. Each keeps its own login folder, so two Claude plans never mix. Live 5-hour and weekly limits sit under the composer and in Settings → Accounts.
- **Team mode.** Pick several accounts. The lead plans, splits the work by strengths and remaining quota, members build in parallel, and the lead checks the result. The chat shows one plain task list; tap a task to see that member's reply.
- **iPhone viewer.** When a dev server starts in a chat (`npx expo start --web`, `npm run dev`, …), its page opens beside the chat inside a real-size iPhone 16 Pro frame (or 16 Pro Max, 16, SE, Pixel 9, Galaxy S24, iPad mini, desktop). Rotate, reload, resize the panel. No Expo Go needed for the web build; Expo links still get a QR code.
- **Skills.** One click installs the free skill library from [everything-claude-code](https://github.com/affaan-m/everything-claude-code) (300+ skills, sorted into categories). For every prompt Drift picks the best-fitting skill and hands it to the AI. You can override or turn it off per message.
- **Token saver.** Smart mode skips what a resumed CLI session already has; Max keeps every prompt lean. Short reply styles cut output tokens too.
- **Brain.** Plain Markdown notes every account reads before it answers and writes back to. A graph view, a note editor and a task list. The folder works as an Obsidian vault.
- **GitHub.** Changes, commit and push, pull requests, issues (with "Fix with AI"), Actions and releases for any project folder.
- **Phone.** Scan a QR code and use Drift from your phone: on the same Wi-Fi, or from anywhere through an end-to-end encrypted relay.
- **Colab.** Run your accounts on a free Google Colab machine while your computer is off. Settings → Phone and Colab walks you through it in four steps.

| Team run | iPhone viewer |
|---|---|
| ![Team](docs/team.png) | ![Preview](docs/preview.png) |

| Skill library | Phone |
|---|---|
| ![Skills](docs/skills.png) | <img src="docs/phone.png" width="300"> |

## Install

Download `Drift_x.y.z_x64-setup.exe` from [Releases](https://github.com/amirsbck2027-ai/antigrav/releases) and run it. Drift updates itself from new releases.

You need the command-line tools of the plans you use, for example:

```bash
npm i -g @anthropic-ai/claude-code
```

```bash
npm i -g @openai/codex
```

```bash
npm i -g @google/gemini-cli
```

Then **Settings → Accounts → Add account** and sign in.

## Build from source

Needs Rust (stable) and Node 20+.

```bash
npm install
```

```bash
npm run dev
```

`npm run build` makes the Windows installer. `npm run web` runs the same app in a browser at http://127.0.0.1:5577 without Tauri, which is handy for UI work. `npm test` runs the Rust tests and the relay test.

## Layout

| Folder | What is in it |
|---|---|
| `core/` | The Rust core: accounts, chats, team runs, brain, skills, usage, GitHub, phone server, relay crypto, updater. Also `drift-cloud`, the Colab program. |
| `src-tauri/` | The Tauri shell: window, dialogs, notifications, and one `call` command into the core. |
| `app/` | The window UI (plain HTML, CSS and JS) and `app/phone/`, the phone web app. |
| `relay/` | The Cloudflare Worker that passes encrypted messages between computer, phone and Colab. See [relay/README.md](relay/README.md). |
| `colab/` | The Colab notebook. |

## Privacy

Drift runs the official CLIs that come with your plans and reads their output; it uses no private APIs. Your sign-ins stay on your computer. Colab sign-ins are sealed for your Colab key only, and the relay sees only encrypted bytes.
