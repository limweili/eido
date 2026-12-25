export const MAC_EIDO_COMMAND = '/usr/local/bin/eido'

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function renderMacEidoCommandLauncher(executable: string): string {
  return `#!/bin/sh\nexec ${shellQuote(executable)} "$@"\n`
}

function bundlePattern(character: string): string {
  return `/(${character}+/)*${character}+[.]app/Contents/Resources/bin/eido`
}

const bundlePath = bundlePattern('[^/]')
const execLine = `exec '${bundlePattern(String.raw`([^/']|'\\'')`)}' "[$]@"`
const bundleExpression = new RegExp(`^${bundlePath}$`)

export function isMacEidoBundleCommand(source: string): boolean {
  return !/[\0\r\n]|\/\.{1,2}\//.test(source) && bundleExpression.test(source)
}

export function parseMacEidoCommandLauncher(script: string): string | null {
  const match = /^#!\/bin\/sh\nexec '(.*)' "\$@"\n$/.exec(script)
  if (!match) return null
  const source = match[1].replaceAll("'\\''", "'")
  return isMacEidoBundleCommand(source) && renderMacEidoCommandLauncher(source) === script ? source : null
}

export const MAC_EIDO_COMMAND_INSTALL_SCRIPT = String.raw`
set -eu
export LC_ALL=C
target=$1
source=$2
launcher=$3
directory=$(/usr/bin/dirname "$target")
matches_launcher() {
  [ ! -L "$target" ] && [ -f "$target" ] && [ -x "$target" ] &&
    printf '%s' "$launcher" | /usr/bin/cmp -s - "$target"
}
matches_bundle() {
  case "$1" in
    */./*|*/../*|*[[:cntrl:]]*) return 1 ;;
  esac
  printf '%s\n' "$1" | /usr/bin/grep -Eqx "$2"
}
matches_previous() {
  if [ "$kind" = link ]; then
    [ -L "$target" ] && [ "$(/usr/bin/readlink -n "$target" && printf .)" = "$previous." ]
  else
    [ ! -L "$target" ] && [ -f "$target" ] &&
      printf '#!/bin/sh\n%s\n' "$previous" | /usr/bin/cmp -s - "$target"
  fi
}

kind=absent
if [ -L "$target" ]; then
  kind=link
  previous=$(/usr/bin/readlink "$target") || exit 73
  [ "$previous" = "$source" ] || matches_bundle "$previous" ${shellQuote(bundlePath)} || exit 73
elif [ -e "$target" ]; then
  if matches_launcher; then exit 0; fi
  [ -f "$target" ] || exit 73
  kind=file
  previous=$(/usr/bin/head -c 8192 "$target" | /usr/bin/sed -n '2p')
  matches_bundle "$previous" ${shellQuote(execLine)} || exit 73
fi
/bin/mkdir -p "$directory"
temporary=$(/usr/bin/mktemp "$directory/.eido-launcher.XXXXXX")
trap '/bin/rm -f "$temporary"' EXIT
printf '%s' "$launcher" > "$temporary"
/bin/chmod 755 "$temporary"
if [ "$kind" = absent ]; then
  /bin/mv -n "$temporary" "$target"
else
  matches_previous && [ ! -d "$target" ] || exit 73
  /bin/mv -f "$temporary" "$target"
fi
matches_launcher || exit 73
`

export const REMOVE_MAC_EIDO_COMMAND_CANARY = String.raw`
set -eu
target=$1
[ ! -L "$target" ] && [ -f "$target" ] && printf '%s' "$2" | /usr/bin/cmp -s - "$target" || exit 73
/bin/rm -f "$target"
`
