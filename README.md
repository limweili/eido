# Eido

Eido is a local-first visual workspace for thinking with AI. Put notes, images, and questions on a **Board**, draw **Connections** between them to control what the AI reads, and keep answers beside the ideas that shaped them.

Your Boards stay on your computer with no account and no telemetry. Boards, exports, the `eido` CLI, and the MCP server all work offline. Eido is free software under the [GNU General Public License v3.0](LICENSE).

## Download and install

Download the desktop installer from [eido.so](https://eido.so/#download):

- [macOS with Apple silicon (.dmg)](https://updates.eido.so/Eido-latest-arm64.dmg)
- [Windows, 64-bit (.exe)](https://updates.eido.so/Eido-latest-x64.exe)

The Windows installer is not signed with a Windows code-signing certificate yet, so Windows SmartScreen may show a warning. Select **More info**, then **Run anyway**.

## How Eido works

- **Boards and Cards:** A **Board** is a canvas workspace. Each item on a Board is a **Card**, such as a note, image, title, group, Mod, or AI question and answer.
- **Connections control AI context:** When you ask an AI a question, Eido follows Connections back through linked Cards to build context. **Strong** Cards are the main material, **Light** Cards are background, and **Avoid** Cards are directions already ruled out. Follow-up messages in the same thread also send Cards that changed since the previous turn.
- **What the AI can see:** **Avoid** does not keep a Card private: the AI still receives a linked Avoid Card, or the Cards in a linked Avoid Group, marked as ruled out, with the reason you gave. An Avoid Mod is not sent unless you add it to a follow-up. To keep a Card out of the context, do not link it to the AI, directly or through other Cards, and do not put it in a linked Group. Removing a Card later does not remove what was already sent: earlier answers and follow-ups to a result can still contain it. Claude Code, Codex and Antigravity get tools to read and change the Board (Board tools). With them, an AI can read every Card on its Board, also Cards that are not linked to it or that a group chat does not send to it. To keep a Card away from these tools, keep it on another Board. They do not show deleted Cards, earlier Card text, the record of what was sent to an AI, saved Group summaries or your highlights, but earlier answers and chats on the Board can still contain that text. An AI that can run commands may also be able to read other files on your computer without asking you, including the files where Eido saves all your Boards, with deleted Cards and earlier text.
- **Mods shape the answer:** A **Mod** is a Card with controls you set by hand, such as sliders and switches. Its current setting takes priority over everything else you send.
- **Optional AI providers:** AI is optional. Connect Claude Code, Codex, or Antigravity installed on your computer using your own login, or add an OpenRouter API key in **Settings**. Add a Linkup API key for web search. You pay each provider directly.
- **Agents on your Board:** Ask Claude Code, Codex, or Antigravity in a Card to add, edit, move, or connect Cards on that Board. Eido asks you in the Card before one deletes a Card or Connection, or needs access beyond its folders and sandbox. On a Board with a read-only folder, a request for more access is refused without asking, and Antigravity cannot change the Board. Antigravity also cannot change the Board while it runs a skill. Undo also reverses the edits of an agent on the open Board, one at a time, and keeps what you changed afterwards. Codex runs commands inside its own sandbox without asking, and Antigravity can write to the temporary folder of your computer without asking.
- **Working folders:** Attach local folders to a Board so local AI tools can read and edit files inside them, or add them as read-only so the tools can read but not change them. On Windows, a read-only folder cannot be a network folder, and Codex needs version 0.162.0 or later and Windows 11 24H2 or later with the latest updates to use one. All local AI tools on that Board share its attached folders, so attach only folders you trust.

## Privacy and network access

Eido connects to the internet only in the cases below. See [SECURITY.md](SECURITY.md) and the [privacy page](https://eido.so/privacy) for details.

| Service | When Eido connects |
| --- | --- |
| AI providers | When you run an AI question. With an OpenRouter key, Eido also checks model limits. Opening the OpenRouter model picker loads the public model list even without a key. |
| Linkup | When an AI searches or reads web pages using your Linkup key. |
| Websites you link to | When you paste a link into a note, refresh its preview, or reopen a Board with link previews after restarting Eido. Preview images are not saved locally, and the linked site sees your IP address. |
| AI tool installers | When you ask Eido to install or update Claude Code, Codex, or Antigravity. On Windows, Eido installs them through Microsoft WinGet. An update runs the updater of the tool. If WinGet installed Claude Code or Codex, the update can also use WinGet. |
| `updates.eido.so` | Shortly after an installed copy of Eido starts, and every six hours while it stays open. |

Local AI tools communicate directly with their own providers under your account with them.

## Use Eido from other apps

Eido includes a local `eido` CLI and MCP server so external scripts and AI agents can read and update your Boards offline. Open **Settings**, then **Other apps**, to install the `eido` command and connect Claude Code, Codex, or Antigravity, or copy the MCP setup for Cursor and other tools. Run `eido` to see available commands.

## Build from source

Requires Git and Node.js. See [CONTRIBUTING.md](CONTRIBUTING.md#prerequisites) for supported versions.

```sh
git clone https://github.com/limweili/eido.git
cd eido
npm ci
npm start
```

`npm start` builds and opens the desktop app on Windows x64 and macOS with Apple silicon.

> **Note:** `npm start` opens the same real Boards as an installed copy of Eido. Close any installed Eido window first, or [run the desktop app with a test Profile](CONTRIBUTING.md#run-the-desktop-app-with-a-test-profile).

For browser-only development, run `npm run dev`.

## Documentation

- [CONTRIBUTING.md](CONTRIBUTING.md): local setup, testing, installers, and pull requests
- [CONTEXT.md](CONTEXT.md): terminology and performance rules
- [AGENTS.md](AGENTS.md): guide for AI coding agents
- [SECURITY.md](SECURITY.md): vulnerability reporting and security model
- [BRAND.md](BRAND.md): name and logo policy
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): community standards
- [THIRD_PARTY_NOTICES.txt](release/packaged/THIRD_PARTY_NOTICES.txt): third-party licenses
