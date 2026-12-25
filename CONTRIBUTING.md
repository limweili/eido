# Contribute to Eido

Bug reports, ideas and code are welcome. For a large change, open an issue first
so that we can agree on it before you spend time.

## Set up

1. Install Git and Node.js 26.15.1. Node.js 24.7 or later in the 24 line also works.
2. Sign in to GitHub, open [the repository](https://github.com/limweili/eido) and
   select **Fork**. The fork is your own copy, where you can push.
3. Run this on Windows, macOS or Linux, with your GitHub name in the address:

```sh
git clone https://github.com/<your GitHub name>/eido.git
cd eido
git remote add upstream https://github.com/limweili/eido.git
npm ci
```

## Run

| Command | Result |
| --- | --- |
| `npm run dev` | Starts the canvas for your browser at the address it prints. Its Boards are in one file in your temporary folder. |
| `npm start` | Builds and opens the desktop app, with the Boards of your installed Eido. Close the installed Eido first. |

To keep browser Boards elsewhere, set `EIDO_DATA_FILE` to a file path first. In
PowerShell: `$env:EIDO_DATA_FILE = '.local/test-board.json'`. In a Mac or Linux
shell: `export EIDO_DATA_FILE=.local/test-board.json`.

The desktop app runs on Windows x64 and Macs with Apple silicon. A C compiler is
optional: without one, `npm start` skips a small helper that connects the `eido`
command to the open app. The helper needs Visual Studio Build Tools with
**Desktop development with C++** on Windows, or `xcode-select --install` on a Mac.

### Open the app without your own Boards

Build the app, then start it with an empty test Profile in the temporary folder:

```sh
npm run build -- --mode desktop-proof
npm run build:electron
```

In PowerShell:

```powershell
mkdir -Force "$env:TEMP\eido-profile-proof-dev"
npx electron . --eido-profile-synthetic-proof "--eido-profile-proof-root=$env:TEMP\eido-profile-proof-dev"
```

On a Mac:

```sh
mkdir -p "${TMPDIR}eido-profile-proof-dev"
npx electron . --eido-profile-synthetic-proof "--eido-profile-proof-root=${TMPDIR}eido-profile-proof-dev"
```

### Build an installer

```sh
npm run installer -- 1.0.0
```

This makes the `.exe` on Windows x64 and the `.dmg` on a Mac with Apple silicon,
in `.local/installer/output`, with the same settings as the installers on eido.so.
It needs the C compiler, and the first run downloads Electron and the packaging
tools. The app is named **Eido Unofficial** and says that it is unsigned, so
Windows and macOS warn about it. It installs beside the official Eido and opens
the same Boards. Close one before you open the other.

The scripts and keys that sign and publish the official Eido are not in this
repository.

## Test

| Command | Checks |
| --- | --- |
| `npm run typecheck` | Types |
| `npm test` | App tests |
| `npm run test:ci-tools` | Tests of the build scripts |
| `npm run build` | Production build |
| `npm run build:electron:strict` | The desktop build that GitHub also runs on Windows and macOS. It needs the C compiler. |
| `npm run ci:required` | The main checks of a pull request, about 5 to 10 minutes. It reinstalls the packages first. |

To run one test file: `npx vitest run src/graph/store.test.ts`.

Browser tests run on macOS and Linux. Install the browser once, then run them:

```sh
npx playwright install chromium --only-shell
npm run test:browser:smoke
```

`npm run desktop:smoke` packages the app and tests the package with a temporary
Profile. It needs the C compiler.

### Compare with the released app

The judge in `judge/` runs the same steps in released Eido 0.3.0 and in your
build, then compares what each one saved and showed. It runs on Windows and is
optional. Use it for a change that must not alter behaviour. If you change behaviour
on purpose, name the differences that you expect in the pull request.

Get the released app once. You need [7-Zip](https://www.7-zip.org/) with `7z` on
your `PATH`. In PowerShell, from the repository folder:

```powershell
mkdir .local/released
curl.exe -o .local/Eido-0.3.0-x64.exe https://updates.eido.so/Eido-0.3.0-x64.exe
Get-FileHash .local/Eido-0.3.0-x64.exe
```

Go on only if the hash is
`E757C95535D5A125D4528C03AE582375BE17CF739DDC250A43127692BB8F2110`:

```powershell
7z x .local/Eido-0.3.0-x64.exe -o".local/installer"
7z x '.local/installer/$PLUGINSDIR/app-64.7z' -o".local/unpacked"
npx asar extract .local/unpacked/resources/app.asar .local/released
```

These steps unpack the installer and do not install it. The judge also takes a small
helper program from `.local/released` when you have no C compiler.

Build your version and compare it:

```powershell
npm run build -- --mode desktop-proof
npm run build:electron
node judge/run.mjs --old .local/released --new . --case smoke-first-note
```

Use `--core` in place of `--case` for the main cases, or leave both out to run all
cases. `--jobs 5` runs five at a time. A full run with five takes about an hour.

## Send a change

1. Start a branch from the newest code:

   ```sh
   git fetch upstream
   git switch -c my-change upstream/main
   ```

2. Make the change. Add or change a test when behaviour changes.
3. Run `npm run ci:required`.
4. Commit with a sign-off, then push the branch to your fork:

   ```sh
   git add -A
   git commit -s -m "Fix a crash when a Board is empty"
   git push -u origin my-change
   ```

   To check the sign-off before you push:
   `node scripts/ci/sign-off.mjs $(git rev-parse upstream/main) $(git rev-parse HEAD)`

5. Open the address that `git push` prints and select **Create pull request**. Fill
   in the form: what changes for a person who uses Eido, and how you tested it.

If this is your first contribution, the tests on GitHub wait until a maintainer
approves them. After that they start at each push. When a test fails, commit the
fix with a sign-off and push again to the same branch.

A maintainer reads the change, may ask for something, and merges it when the
tests pass.

### Rules for a change

- Test with made-up Boards. Keep real Boards, Profiles and keys out of commits,
  issues and pull requests.
- Write code that needs no comments. Comments that a tool reads are fine.
- Boards, exports, the `eido` command and MCP must keep working offline.

### Your sign-off

Eido uses the [Developer Certificate of Origin](https://developercertificate.org/).
With your sign-off you state that you wrote the change or may submit it under the
project licence. `git commit -s` adds it with the name and email address in your
Git settings. Both become public with the commit. GitHub can give you a
[private address](https://github.com/settings/emails) to use instead of your own.

If you forgot it, run this and push again:

```sh
git rebase --signoff upstream/main
git push --force-with-lease
```

Your change is licensed under the [GNU General Public License v3.0](LICENSE).
