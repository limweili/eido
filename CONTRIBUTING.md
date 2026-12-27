# Contributing to Eido

Bug reports, feature ideas, and pull requests are welcome. For a large change, open an issue first so we can agree on the approach before you start coding.

## Prerequisites

- **Git**
- **Node.js:** Use the exact version pinned in [.github/node-version](.github/node-version) for CI and releases. Node.js `24.7+` below 25 and `26.9+` work for every task, including packaging and SQLite backup tests. Avoid Node.js `26.0` through `26.8` because of an upstream `node:sqlite` `backup()` hang. Node.js `22.18.0+` with npm `10+` works for browser dev and unit tests.
- **C compiler (optional for dev, required for strict desktop builds and installers):** Builds the native helper in `native/profile-live-gateway` that links the `eido` CLI to a running desktop app.
  - Windows x64: Visual Studio Build Tools with **Desktop development with C++**
  - macOS Apple silicon: `xcode-select --install`

## Set up locally

Fork [limweili/eido](https://github.com/limweili/eido), clone your fork, and install dependencies:

```sh
git clone https://github.com/<your-github-username>/eido.git
cd eido
git remote add upstream https://github.com/limweili/eido.git
npm ci
```

## Run Eido locally

| Command | Mode | Where Boards are stored |
| --- | --- | --- |
| `npm run dev` | Browser canvas | One file in your system temp folder. Best for fast UI work. |
| `npm start` | Desktop app (Windows x64, macOS Apple silicon) | Your real installed Eido Profile. Close the installed app first. |

To store browser dev Boards at a specific path, set `EIDO_DATA_FILE` before running `npm run dev`:

- PowerShell: `$env:EIDO_DATA_FILE = '.local/test-board.json'`
- macOS / Linux: `export EIDO_DATA_FILE=.local/test-board.json`

Without a C compiler, `npm start` skips the optional native CLI helper.

### Run the desktop app with a test Profile

Build and launch Eido against an empty temporary Profile so your real Boards stay untouched:

```sh
npm run build -- --mode desktop-proof
npm run build:electron
```

In PowerShell:

```powershell
mkdir -Force "$env:TEMP\eido-profile-proof-dev"
npx electron . --eido-profile-synthetic-proof "--eido-profile-proof-root=$env:TEMP\eido-profile-proof-dev"
```

On macOS:

```sh
mkdir -p "${TMPDIR}eido-profile-proof-dev"
npx electron . --eido-profile-synthetic-proof "--eido-profile-proof-root=${TMPDIR}eido-profile-proof-dev"
```

## Test and verify

| Command | What it checks |
| --- | --- |
| `npm run check` | Fast local loop: toolchain policy, typecheck, import boundaries, and unit tests. |
| `npx vitest run <path>` | Runs one test file, such as `npx vitest run src/graph/store.test.ts`. |
| `npm run ci:required` | Full PR gate: runs `npm ci`, production audit, CI tool tests, design-system check, typecheck, import rules, build, bundle budget, and unit tests. Takes 5 to 10 minutes. |
| `npm run build:electron:strict` | Desktop build with the required native C helper. Runs in CI on Windows and macOS; needs a C compiler. |
| `npm run desktop:smoke` | Packages the desktop app and runs smoke tests against a temporary Profile. Needs a C compiler. |

For browser smoke tests on macOS and Linux:

```sh
npx playwright install chromium --only-shell
npm run test:browser:smoke
```

## Build an unofficial installer

```sh
npm run installer -- 1.0.0
```

Creates a `.exe` on Windows x64 or a `.dmg` on macOS Apple silicon in `.local/installer/output`. Requires a C compiler; the first run downloads Electron and packaging tools.

- Packaged as **Eido Unofficial** and unsigned, so Windows and macOS show security warnings.
- Installs beside official Eido and shares the same Boards folder. Close one before opening the other.
- Official signing scripts and keys are not in this repository.

## Submit a pull request

1. Start a branch from `upstream/main`:

   ```sh
   git fetch upstream
   git switch -c my-change upstream/main
   ```

2. Make your change and add or update tests for behavior changes.
3. Run `npm run ci:required`.
4. Commit with a DCO sign-off and push:

   ```sh
   git add -A
   git commit -s -m "Fix a crash when a Board is empty"
   git push -u origin my-change
   ```

   Check commit sign-offs locally before pushing:

   ```sh
   node scripts/ci/sign-off.mjs $(git rev-parse upstream/main) $(git rev-parse HEAD)
   ```

5. Open the pull request URL printed by `git push` and fill out the template.

For first-time contributors, GitHub Actions waits for a maintainer to approve the workflow run. After approval, checks run on every push.

## Contribution rules

- **Protect private data:** Test only with made-up Boards and temporary Profiles. Never include real Boards, Profiles, or keys in commits, issues, or PRs.
- **Keep Eido offline-capable:** Boards, exports, the `eido` CLI, and MCP must keep working offline.
- **Use Eido terminology:** Follow [CONTEXT.md](CONTEXT.md).
- **Avoid prose comments:** Write self-explanatory code. Tool directives like `// @vitest-environment jsdom` are allowed.

## Commit sign-off (DCO)

Eido uses the [Developer Certificate of Origin](https://developercertificate.org/). `git commit -s` adds a `Signed-off-by:` line from your Git name and email, confirming you have the right to submit the change under the project license. Both become public in Git history; configure a [GitHub noreply email](https://github.com/settings/emails) if you prefer privacy.

To add sign-offs retroactively:

```sh
git rebase --signoff upstream/main
git push --force-with-lease
```

All contributions are licensed under the [GNU General Public License v3.0](LICENSE).
