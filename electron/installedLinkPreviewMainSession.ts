import { Data, Effect } from 'effect'
import type { LinkPreviewResponse } from './linkPreviewContract'
import type { LinkPreviewService } from './linkPreviewService'
import type { LocalHtmlPreviewService } from './localHtmlPreviewService'
import { webUrlFromClipboardText } from './linkPreviewUrlClassifier'
import {
  assertTrustedLinkPreviewBridgeRequest,
  type RendererBridgeEvent,
  type RendererBridgeWebContents,
} from './security'

export type InstalledLinkPreviewMainSession = Readonly<{
  route(event: RendererBridgeEvent, args: readonly unknown[]): Promise<LinkPreviewResponse>
  close(): void
}>

class PreviewServiceFailed extends Data.TaggedError('PreviewServiceFailed')<{
  cause: unknown
}> {}

export function createInstalledLinkPreviewMainSession({
  service,
  localService,
  target,
}: Readonly<{
  service: LinkPreviewService
  localService: LocalHtmlPreviewService
  target: RendererBridgeWebContents
}>): InstalledLinkPreviewMainSession {
  const route = (
    event: RendererBridgeEvent,
    args: readonly unknown[],
  ): Effect.Effect<LinkPreviewResponse> => Effect.suspend(() => {
    const request = assertTrustedLinkPreviewBridgeRequest(event, target, args)
    switch (request.operation) {
      case 'recognize':
        return Effect.sync(() => (
          Object.freeze({ ok: true, url: webUrlFromClipboardText(request.payload.text) })
        ))
      case 'recognize-local':
        return answerWith(
          () => localService.recognize(request.payload.text),
          (source) => ({ ok: true, source }),
        )
      case 'load-local':
        return answerWith(
          () => localService.load(request.payload.sourceId, request.payload.refresh),
          (capture) => ({ ok: true, capture }),
        )
      case 'open-local':
        return answerWith(
          () => localService.open(request.payload.sourceId),
          (opened) => ({ ok: true, opened }),
        )
      case 'load':
        return answerWith(
          () => service.load(request.payload.url),
          (preview) => (preview ? { ok: true, preview } : { ok: false, code: 'busy' }),
        )
    }
  })
  return Object.freeze({
    route: (event, args) => Effect.runPromise(route(event, args)),
    close() {
      localService.close()
    },
  })
}

const answerWith = <A>(
  ask: () => Promise<A>,
  answer: (value: A) => LinkPreviewResponse,
): Effect.Effect<LinkPreviewResponse> => Effect.tryPromise({
  try: ask,
  catch: (cause) => new PreviewServiceFailed({ cause }),
}).pipe(
  Effect.map((value) => Object.freeze(answer(value))),
  Effect.orElseSucceed(() => Object.freeze({ ok: false, code: 'unavailable' })),
)
