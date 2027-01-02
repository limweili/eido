import { app, BrowserWindow, protocol, session, type WebContents } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { createLivePages, LIVE_PAGE_PARTITION } from '../livePages'
import { createSecureWebPreferences, forbidPageNameLookups, registerEidoSchemes } from '../shellPolicy'

const folder = process.env.EIDO_PROOF_FOLDER!
const ROW = 40
const LOOK_UP = '<meta http-equiv=x-dns-prefetch-control content=on>'
const FRAMES = ['top', 'srcdoc', 'scripted', 'sealed', 'filled', 'written', 'sealedblank', 'nested']

app.setPath('userData', path.join(folder, 'user-data'))
app.dock?.hide()
app.commandLine.appendSwitch('log-net-log', path.join(folder, 'network.json'))
registerEidoSchemes(schemes => protocol.registerSchemesAsPrivileged(schemes))
forbidPageNameLookups((name, value) => app.commandLine.appendSwitch(name, value))

const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds))

function linksInEveryFrame(group: string) {
  const link = (name: string) => `<a href=https://${group}-${name}.localhost/ style=display:block;height:${ROW}px>${name}</a>`
  const inside = (name: string) => `${LOOK_UP}<body style=margin:0>${link(name)}`
  const frame = (attributes: string) => `<iframe ${attributes} style=display:block;border:0;height:${ROW}px></iframe>`
  return `<!doctype html>${inside('top')}
    ${frame(`srcdoc="${inside('srcdoc')}"`)}${frame(`sandbox=allow-scripts srcdoc="${inside('scripted')}"`)}${frame(`sandbox srcdoc="${inside('sealed')}"`)}
    ${frame('id=filled')}${frame('id=written')}${frame('id=sealedblank sandbox=allow-same-origin')}${frame('id=nested sandbox')}
    <script>
      for (const id of ['filled', 'sealedblank']) {
        const page = document.getElementById(id).contentDocument
        page.head.innerHTML = '${LOOK_UP}'
        page.body.style.margin = 0
        page.body.innerHTML = '${link('NAME')}'.replaceAll('NAME', id)
      }
      written.contentDocument.write('${inside('written')}')
      written.contentDocument.close()
      nested.srcdoc = '<body style=margin:0>${frame(`sandbox srcdoc="${inside('nested')}"`)}'
    </script>`
}

async function prove() {
  const sealed = session.fromPartition(LIVE_PAGE_PARTITION)
  const handle = sealed.protocol.handle.bind(sealed.protocol)
  let limited = true
  sealed.protocol.handle = (scheme, respond) => handle(scheme, async request => {
    const answer = await respond(request)
    if (!limited) answer.headers.delete('connection-allowlist')
    return answer
  })
  const asked: string[] = []
  let later = 0
  const pages = createLivePages({
    session: sealed, confirmOpenLink: async url => { asked.push(url); return false }, openExternal: async () => undefined, processes: () => app.getAppMetrics(),
    now: () => Date.now() + later,
  })
  protocol.handle('eido', () => new Response('<!doctype html><body style="margin:0">', { headers: { 'content-type': 'text/html' } }))
  const window = new BrowserWindow({
    width: 800, height: 600, show: false, webPreferences: { ...createSecureWebPreferences(''), preload: undefined, backgroundThrottling: false },
  })
  const host = window.webContents
  pages.guard(host)
  await window.loadURL('eido://app/')

  const open = async (address: string) => {
    const attached = new Promise<WebContents>(resolve => host.once('did-attach-webview', (_event, guest) => resolve(guest)))
    await host.executeJavaScript(`{
      document.querySelector('webview')?.remove()
      const view = document.createElement('webview')
      view.partition = '${LIVE_PAGE_PARTITION}'
      view.src = '${address}'
      view.style.cssText = 'display:flex;width:700px;height:500px'
      document.body.append(view)
    }`)
    const guest = await attached
    while (guest.getURL() !== address || guest.isLoading()) await pause(20)
    return guest
  }

  const hover = async (group: string) => {
    const guest = await open(await pages.show(linksInEveryFrame(group)))
    const seen = new Set<string>()
    guest.on('update-target-url', (_event, url) => { if (url) seen.add(new URL(url).hostname) })
    for (let round = 0; round < 40 && seen.size < FRAMES.length; round += 1) {
      for (let row = 0; row < FRAMES.length; row += 1) {
        const at = { x: 15 + round % 20, y: row * ROW + 15 }
        guest.sendInputEvent({ type: 'mouseMove', ...at })
        guest.sendInputEvent({ type: 'mouseUp', button: 'middle', ...at })
        await pause(60)
      }
    }
    await pause(300)
    return [...seen]
  }

  const hovered = { guarded: await hover('guarded'), open: [] as string[] }
  limited = false
  hovered.open = await hover('open')
  limited = true

  const click = (guest: WebContents, row: number) => {
    for (const type of ['mouseDown', 'mouseUp'] as const) guest.sendInputEvent({ type, button: 'left', clickCount: 1, x: 15, y: row * ROW + 15 })
  }

  const linked = await open(await pages.show(`<!doctype html><body style=margin:0>
    <a href=https://link.localhost/ style=display:block;height:${ROW}px>Link</a>
    <button onclick="location.href = 'https://button.localhost/'" style=display:block;height:${ROW}px>Button</button>
    <form action=https://form.localhost/><button style=display:block;height:${ROW}px>Form</button></form>
    <script>window.kept = 'yes'</script>`))
  const kept: unknown[] = []
  for (let row = 0; row < 3; row += 1) {
    click(linked, row)
    for (let wait = 0; wait < 50 && asked.length <= row; wait += 1) await pause(50)
    kept.push(await linked.executeJavaScript('window.kept'))
  }

  const site: Record<string, string> = {
    'one.html': '<input id=typed><a id=link href=two.html#part>Two</a><a id=odd href=//odd.localhost/x>Odd</a>', 'two.html': '<link rel=stylesheet href=look.css><script src=look.js></script><a id=link href=gone.html>Gone</a>',
    'look.css': 'body { color: rgb(1, 1, 1) }', 'look.js': "window.look = 'old'", 'gone.html': '<a id=link href=one.html>One</a>',
    'video.html': 'Video',
  }
  const from = (file: string) => ({
    path: path.join(folder, file),
    read: async (wanted: string) => {
      const text = site[path.basename(wanted)]
      return text === undefined ? null : { mime: { '.css': 'text/css', '.js': 'text/javascript' }[path.extname(wanted)] ?? 'text/html', bytes: Buffer.from(text) }
    },
  })

  const framed = await open(await pages.show(`<!doctype html><body style=margin:0>
    <iframe srcdoc="<body style=margin:0><button onclick=&quot;location.href = 'https://inside.localhost/'&quot; style=display:block;height:${ROW}px>Go</button>" style=display:block;border:0;height:${ROW}px></iframe>
    <button onclick="document.title = 'Swapped'; embed.src = 'https://embed.localhost/'" style=display:block;height:${ROW}px>Video</button>
    <iframe id=embed src=video.html style=display:block;border:0;height:${ROW}px></iframe>`, from('page.html')))
  const before = asked.length
  await pause(300)
  click(framed, 0)
  for (let wait = 0; wait < 50 && asked.length === before; wait += 1) await pause(50)
  await pause(1_200)
  click(framed, 1)
  for (let wait = 0; wait < 50 && framed.getTitle() !== 'Swapped'; wait += 1) await pause(50)
  await pause(500)
  const frames = { asked: asked.splice(before), swapped: framed.getTitle() }

  const visited: string[] = []
  const walker = await open(await pages.show(site['one.html'], from('one.html')))
  const walk = async (step: string, file: string) => {
    await walker.executeJavaScript(`setTimeout(() => { ${step} }); 0`)
    for (let wait = 0; wait < 60 && !walker.getURL().includes(file); wait += 1) await pause(50)
    await pause(200)
    visited.push(walker.getURL().split('/').pop() + ' ' + await walker.executeJavaScript(`document.getElementById('typed')?.value ?? ''`))
  }
  await walk(`typed.value = 'kept'; odd.click()`, 'one.html')
  await walk('link.click()', 'two.html')
  await walk('history.back()', 'one.html')
  await walk('history.forward()', 'two.html')
  await walk('link.click()', 'gone.html')
  await walk('history.back()', 'two.html')
  later = 10_000
  await pause(2_500)
  Object.assign(site, { 'two.html': 'Two again' + site['two.html'], 'look.css': 'body { color: rgb(2, 2, 2) }', 'look.js': "window.look = 'new'" })
  await walk('location.reload()', 'two.html')
  const reread = await walker.executeJavaScript('[document.body.innerText.slice(0, 9), getComputedStyle(document.body).color, window.look]')
  later = 20_000
  await pause(2_500)
  await walk('history.back()', 'one.html')
  delete site['two.html']
  const gone = new Promise<string>(resolve => {
    walker.once('render-process-gone', () => resolve('stopped'))
    setTimeout(() => resolve('blank'), 5_000)
  })
  await walker.executeJavaScript('setTimeout(() => link.click()); 0')
  const missing = await gone

  const address = await pages.show('<!doctype html><p>Made-up page</p>')
  const keep = await open(address)
  const pickers = await keep.executeJavaScript('[typeof showOpenFilePicker, typeof showSaveFilePicker, typeof showDirectoryPicker]')
  await keep.executeJavaScript(`localStorage.setItem('a', 'kept'); new Promise(resolve => { const opening = indexedDB.open('a'); opening.onsuccess = () => resolve() })`)
  const again = await open(address)
  const stored = await again.executeJavaScript('indexedDB.databases().then(found => [localStorage.length, found.length])')
  return { frames: FRAMES, hovered, asked, kept, framed: frames, visited, reread, missing, pickers, stored }
}

void app.whenReady().then(prove).then(
  found => writeFileSync(path.join(folder, 'result.json'), JSON.stringify(found)),
  error => writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ error: String(error?.stack ?? error) })),
).finally(() => app.quit())
