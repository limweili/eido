import { Effect } from 'effect'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pipeline } from 'node:stream'
import { UpdateInstallRefused } from './updateInstall'

export type SquirrelUpdateFeed = Readonly<{ url: string; headers: Record<string, string> }>

export const serveUpdateToSquirrel = (file: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => openFeed(file),
      catch: (cause) => new UpdateInstallRefused({ cause }),
    }),
    ({ server }) => Effect.sync(() => {
      server.close()
      server.closeAllConnections()
    }),
  ).pipe(Effect.map(({ feed }) => feed))

async function openFeed(file: string): Promise<Readonly<{ server: Server; feed: SquirrelUpdateFeed }>> {
  const { size } = await stat(file)
  const authorization = `Basic ${Buffer.from(`eido:${randomBytes(48).toString('hex')}`).toString('base64')}`
  const filePath = `/${randomBytes(48).toString('hex')}.zip`
  let origin = ''
  const server = createServer((request, response) => {
    if (request.url === '/' && request.headers.authorization === authorization) {
      const body = JSON.stringify({ url: `${origin}${filePath}` })
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      }).end(body)
    } else if (request.url === filePath) {
      response.writeHead(200, { 'content-type': 'application/zip', 'content-length': size })
      pipeline(createReadStream(file), response, closeUnfinishedReply)
    } else {
      response.writeHead(request.url === '/' ? 401 : 404).end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { server, feed: { url: origin, headers: { 'Cache-Control': 'no-cache', Authorization: authorization } } }
}

function closeUnfinishedReply(): void {}
