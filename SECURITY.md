# Security policy

## Report a vulnerability

Report security issues privately through the [GitHub security advisory form](https://github.com/limweili/eido/security/advisories/new). If the form is unavailable, open a public issue asking for a private contact without posting technical details.

Include your Eido version, operating system, and steps to reproduce using made-up data. Never send real Boards, Profiles, or API keys.

## Supported versions

Security fixes ship in the latest release. Older releases do not receive separate patches.

## Security model

- **Boards:** Saved in local files on your computer without app-level encryption. Anyone with access to your OS user files can read them.
- **Agents on a Board:** While a local AI tool answers in a Card, Eido opens a port that only your computer can reach and gives that tool a key for that Board alone. The key stops working when the answer ends or you stop it. The tool can add, edit, move, and connect Cards without asking, and Undo does not reverse those changes. It can also read every Card, answer and chat on that Board. It does not get deleted Cards, earlier Card text, the record of what was sent to an AI, saved Group summaries or highlights, but earlier answers and chats can still contain that text. Codex runs commands inside its own sandbox without asking, and Antigravity can write to the temporary folder of your computer without asking. On a Board with a read-only folder, a request to change files or run commands beyond the limits is refused without asking.
- **API keys:** OpenRouter and Linkup keys are stored separately from Board files, encrypted by your operating system, and never included in exports. If a key is exposed, revoke it at the provider.
- **Working folders:** Local AI tools can read and modify files inside folders you attach to a Board and send them to their own providers. A tool that can run commands may also be able to read files outside these folders without asking you, including the files where Eido saves all your Boards. A folder attached as read-only is still sent to those providers, but Eido tells each tool to block changes to it. Hooks, plugins, and MCP servers that you set up in a tool can run outside that block. On macOS, Eido does not notice an overlap between a read-only and an editable folder if you add one of them through a network share of the same computer, and agents can then change the shared files, so do not add the same files both ways. On Windows, Eido refuses such a network share, but not a WSL path, or a network path to a drive that is mounted inside the other folder. Links inside an editable folder can lead into a read-only one: each tool refused to write through them in tests on Windows, but this is not tested on macOS. Eido refuses your whole home folder and its own data folders. On Windows, it also refuses them through a network share of the same computer, but not through a WSL path, or a share that starts inside Eido's data folders. If these folders are themselves on a network computer, Eido recognizes them only under the server and share name that it knows them by, not under another name of that server, another share on it, or their local path on it. On Windows, agents cannot use a network folder that does not answer. If your home folder or Eido's data has a `\\server` path and does not answer, agents cannot use any network folder. On macOS, Eido does not notice its own data folders or your home folder through a share. Attach only folders you trust.
- **Network connections:** Limited to the cases in [Privacy and network access](README.md#privacy-and-network-access) and the [privacy page](https://eido.so/privacy).
- **Installers and updates:** In-app updates install only after you confirm and after Eido verifies the update manifest signature and download hash. The Windows installer does not yet have a Windows Authenticode signature, so download it only from [eido.so](https://eido.so/#download).
