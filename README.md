# Drift

One desktop app for all your AI coding plans. Claude Code, Codex, Gemini CLI and Antigravity run side by side, each with its own sign-in, sharing one brain of notes. Ask one account, or hand a job to a team of them.

Drift is a Rust app (Tauri 2). The window is a small web UI; everything else (running the CLIs, chats, the relay, git) is Rust.

![Home](docs/home.png)

## What it does

- **Model picker.** The model sits at the top left, like ChatGPT: switch account and model in one list, older models fold under *More models*. *Thinking effort* is a chip in the composer that opens a slider (Low, Medium, High, Extra high, Max…), one stop per level the chosen model takes; drag it, tap it, or use the arrow keys. Tap the level name for the full list with Auto. Higher levels heat up: violet glow at Extra high, and at the top level (Max, Ultra, Persistent) a moving rainbow, a turning border, rippling letters and a burst of sparks. Picks stick per account. `Ctrl Shift M` opens it. Every reply has *Try again*, with another model or more thinking. The phone has the same picks.
- **Many plans, one chat.** Add as many accounts as you have. Each keeps its own login folder, so two Claude plans never mix. Live 5-hour and weekly limits sit under the composer and in Settings → Accounts.
- **Team mode.** Pick several accounts. The lead plans, splits the work by strengths and remaining quota, members build in parallel, and the lead checks the result. The chat shows one plain task list; tap a task to see that member's reply.
- **Phone viewer.** When a dev server starts in a chat (`npx expo start --web`, `npm run dev`, …), its page opens beside the chat inside a real-size phone: iPhone 17 Pro, 17 Pro Max, Air, 17, 16e, SE, Pixel 9, Galaxy S24, iPad mini or desktop. The status bar and home indicator take the same space they do on the real phone. Rotate, reload, resize the panel. The camera button puts a screenshot of the screen into your next message. No Expo Go needed for the web build; Expo links still get a QR code.
- **Live changes.** Each chat's side panel shows every file the AI changed, as a diff that updates while it works. Undo one file, ask for a review, commit and push from there.
- **Skills.** One click installs the free skill library from [everything-claude-code](https://github.com/affaan-m/everything-claude-code) (300+ skills, sorted into categories). For every prompt Drift picks the best-fitting skill and hands it to the AI. You can override or turn it off per message.
- **Token saver.** Smart mode skips what a resumed CLI session already has, including the brain and project memory when they have not changed since that account's last turn. Team members resuming their session get the short brain. Older turns of a long chat drop their code blocks (the code is in the files) and get a shorter cap; Max keeps every prompt lean. Short reply styles cut output tokens too.
- **Native-strength answers.** Claude gets Drift's rules in its system prompt (cached, every turn) instead of mixed into your message, so your turn is just your request. In *Edits* mode it may run the usual build, test, package and git tools and search the web on its own, like the Claude Code app after you approve them; before, print mode refused every command outside git. The shared notes skip empty sections, questions keep the model's own thinking level, and a library skill is only offered when it clearly fits. Work rules: read before editing, keep changes small, run the build or tests after a change, and never claim something works without checking. Codex gets the same rules as developer instructions and now resumes its own session each turn (`codex exec resume`), so it remembers the chat the way the Codex app does; Edits mode uses the workspace-write sandbox (newer Codex dropped `--full-auto`). Gemini gets a policy file that lets it run the same dev commands and web tools headless, and trusts the chosen folder.
- **Auto thinking.** On Auto, easy asks ("what is…", "fix typo") run on low effort and hard ones (debugging, refactors, crashes) on high, within what the model takes. The reply shows *(auto)* next to the level. Turn it off in Settings → Usage and saver.
- **Project map.** A fresh session gets the top two levels of the folder, so the AI does not spend turns listing files to find its way.
- **Brain.** Plain Markdown notes every account reads before it answers and writes back to. A graph view, a note editor and a task list. The folder works as an Obsidian vault.
- **GitHub per project.** The panel of every chat has its folder's pull requests, issues, Actions and releases. A failed run's log goes into the chat in one click. Chats can be grouped by project in the sidebar.
- **Project memory.** Short notes per folder ("use pnpm", "API lives in /server") that every account reads first. Add one with `/remember …` or the bookmark on any reply.
- **Command palette.** `Ctrl K` finds chats and runs actions: panels, accounts, themes, settings. Start with `>` to run a terminal command in the chat's folder.
- **Voice.** The mic in the composer (`Ctrl M`) types what you say. Windows uses its own speech engine.
- **Usage forecast.** Bars show where the 5-hour and weekly windows will be at your current pace, and warn before you hit a limit.
- **Live typing.** Claude replies type out word by word as they are written (the full block replaces the streamed text when it lands).
- **Team map.** A team run shows a small live graph: the plan, each task in the column its dependencies put it in, and the final check. Lines flow while work moves along them and turn green when done; tap a node to see that task.
- **Motion.** "Thinking" shimmers with a live timer, a ring turns around the account's logo while it works, a soft caret follows incoming text, and a finished reply pops its logo, lifts its footer in and counts its tokens up. The greeting rises in word by word, and pages glide when you switch between home, chats and settings. Settings → Appearance → Motion turns it down or off.
- **Themes.** Presets and a colour editor in Settings → Appearance. Save, copy and paste themes.
- **Phone.** Scan a QR code and use Drift from your phone: on the same Wi-Fi, or from anywhere through an end-to-end encrypted relay. It looks native: Liquid Glass on iPhone, Material on Android. Turn on alerts and the phone gets a notification when a chat finishes, even with the page closed (iPhone: add it to the Home Screen first).
- **Colab.** Run your accounts on a free Google Colab machine while your computer is off. Settings → Phone and Colab walks you through it in four steps.

| Team run | iPhone viewer |
|---|---|
| ![Team](docs/team.png) | ![Preview](docs/preview.png) |

| Skill library | Phone |
|---|---|
| ![Skills](docs/skills.png) | <img src="docs/phone.png" width="300"> |

## Install

Download `Drift_x.y.z_x64-setup.exe` from [Releases](https://github.com/amirsbck2027-ai/antigrav/releases) and run it. Drift checks for new releases on start and every half hour, shows the release notes, downloads in the background (or when you say so), and restarts into the new version when you click *Restart*. You can skip a version. After an update, a *What's new* note shows once.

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

## Next up

Ideas for the next releases, roughly in order:

- **Native phone apps.** A SwiftUI app for iPhone and a Jetpack Compose app for Android, using the same relay. Needs a Mac with Xcode for the iPhone build.
- **Hot reload in the viewer.** Watch the dev server and reload the phone frame on save, with a console and network panel under it.
- **Agent checkpoints.** A snapshot before every AI turn, so one click rolls the folder back to any point in a chat.
- **Side-by-side answers.** Send one prompt to two accounts and keep the better reply.
- **Scheduled jobs.** "Every morning, update dependencies and open a PR" run by whichever account has quota left.
- **Cost view.** Tokens per project and per account, with a monthly chart.
- **Light theme** and a high-contrast theme.
- **MCP manager.** Add, test and share MCP servers across accounts from Settings.

## Privacy

Drift runs the official CLIs that come with your plans and reads their output; it uses no private APIs. Your sign-ins stay on your computer. Colab sign-ins are sealed for your Colab key only, and the relay sees only encrypted bytes.
