# Eido

Eido is a whiteboard for thinking. You put notes, images and questions on a
Board and connect them. The connections decide what an AI reads when you ask it
something. Answers stay on the Board beside the Cards that shaped them.

Eido is free software under the [GNU General Public License v3.0](LICENSE).
Your Boards stay on your computer. You need no account, and Eido collects no
usage data. Boards, exports, the `eido` command and the MCP server work offline.
[What goes online](#what-goes-online) lists every reason to use the network.

## Download

Get the installer from [eido.so](https://eido.so/#download):

- [Mac with Apple silicon](https://updates.eido.so/Eido-latest-arm64.dmg)
- [Windows, 64-bit](https://updates.eido.so/Eido-latest-x64.exe). The installer
  is not signed, so Windows may show a warning. Select **More info**, then
  **Run anyway**.

From version 1.0, an installed Eido looks for a new version by itself and asks
before it installs one. To update an older version, install the newest one over it.

## Use AI

AI is optional. Eido can use Claude Code, Codex or Antigravity on your computer
with your own login, or an OpenRouter key that you add in **Settings**. A Linkup
key adds web search. You pay the provider directly.

When you ask, the AI gets your question and the Cards that lead to it. Eido
follows **Strong** Connections back as far as they go, so a long chain sends more
text. A later message in the same conversation also sends the Cards that changed.

The AI tools on your computer can read and change files in the folders that you
add to a Board. All such tools on that Board share its folders. Add only folders
that you trust.

## What goes online

| What | When |
| --- | --- |
| AI providers | When you ask an AI. An OpenRouter key is also used to read the limits of its models. The public OpenRouter model list loads when you open that list, also without a key. |
| Linkup | When an AI searches or reads the web with your Linkup key. |
| Websites that you link to | When a note gets a link, when you refresh its preview, and again when you open a Board with previews after a restart, because the pictures are not saved. The website sees your network address. |
| Makers of AI tools | When you ask Eido to install Claude Code, Codex or Antigravity. On Windows, the install uses Microsoft's WinGet. |
| `updates.eido.so` | From version 1.0: soon after an installed Eido starts, and every six hours while it runs. |

Your AI tools contact their own provider under your account with it.

## Use Eido from other apps

Open **Settings**, then **Other apps**, to connect a tool that speaks MCP or to
install the `eido` command. Run `eido` to see what it can do.

## Build from source

You need Git and Node.js 26.15.1, the version that builds each release. Node.js
24.7 or later in the 24 line also works.

```sh
git clone https://github.com/limweili/eido.git
cd eido
npm ci
npm start
```

`npm start` builds and opens the desktop app on Windows x64 and on Macs with
Apple silicon. It opens the same Boards as an installed Eido. To work without
touching them, use a [test Profile](CONTRIBUTING.md#open-the-app-without-your-own-boards).

See [CONTRIBUTING.md](CONTRIBUTING.md) to build an installer, run the tests and send
a change.

## More

- [Words used in Eido](CONTEXT.md)
- [Report a security problem](SECURITY.md)
- [Use of the Eido name and logo](BRAND.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Licences of the packages in Eido](release/packaged/THIRD_PARTY_NOTICES.txt)
