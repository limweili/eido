import { $isLinkNode } from '@lexical/link'
import {
  activeEditor$,
  addComposerChild$,
  createActiveEditorSubscription$,
  realmPlugin,
} from '@mdxeditor/editor'
import {
  Cell,
  Signal,
  useCellValue,
  usePublisher,
  withLatestFrom,
} from '@mdxeditor/gurx'
import { Pencil, Unlink } from 'lucide-react'
import {
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $isTextNode,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_HIGH,
} from 'lexical'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useGraph } from '../../graph/store'
import { isSafeMarkdownHref } from '../../shared/markdown'
import { noteLinkPreviews } from '../../shared/linkPreview'
import { words } from '../../shared/words'
import { Button, Field, FieldLabel, IconButton, Popover } from '../../ui/primitives'

type LinkDialogState =
  | { type: 'inactive' }
  | {
      type: 'preview' | 'edit'
      nodeKey: string
      url: string
      title: string
      origin: HTMLAnchorElement
    }

const linkDialogState$ = Cell<LinkDialogState>({ type: 'inactive' })
const editLink$ = Signal()
const closeLinkDialog$ = Signal()
const applyLink$ = Signal<{
  nodeKey: string
  url?: string
  title?: string
  continues: boolean
}>()
const removeLink$ = Signal<{ nodeKey: string; url: string; cardId: string | null }>()

function noteCardIdFor(anchor: HTMLElement): string | null {
  return anchor.closest<HTMLElement>('.react-flow__node')?.dataset.id ?? null
}

export const markdownLinkDialogPlugin = realmPlugin({
  init(realm) {
    realm.pub(addComposerChild$, MarkdownLinkDialog)
    realm.pub(createActiveEditorSubscription$, (editor) => editor.registerCommand(
      CLICK_COMMAND,
      (event) => {
        const target = event.target
        if (!(target instanceof Element)) return false
        const anchor = target.closest<HTMLAnchorElement>('a')
        if (!anchor) return false
        const nearestNode = $getNearestNodeFromDOMNode(anchor)
        const linkNode = $isLinkNode(nearestNode)
          ? nearestNode
          : nearestNode && $isLinkNode(nearestNode.getParent())
            ? nearestNode.getParent()
            : null
        if (!linkNode || !$isLinkNode(linkNode)) return false
        event.preventDefault()
        event.stopPropagation()
        anchor.tabIndex = -1
        realm.pub(linkDialogState$, {
          type: 'preview',
          nodeKey: linkNode.getKey(),
          url: linkNode.getURL(),
          title: linkNode.getTextContent(),
          origin: anchor,
        })
        return true
      },
      COMMAND_PRIORITY_HIGH,
    ))

    realm.sub(editLink$, () => {
      const state = realm.getValue(linkDialogState$)
      if (state.type === 'preview') realm.pub(linkDialogState$, { ...state, type: 'edit' })
    })
    realm.sub(
      realm.pipe(closeLinkDialog$, withLatestFrom(activeEditor$)),
      ([, editor]) => {
        realm.pub(linkDialogState$, { type: 'inactive' })
        const root = editor?.getRootElement()
        if (root && !root.contains(document.activeElement)) editor?.focus()
      },
    )
    realm.sub(
      realm.pipe(applyLink$, withLatestFrom(activeEditor$)),
      ([change, editor]) => {
        const typingIn = document.activeElement
        editor?.update(
          () => {
            const node = $getNodeByKey(change.nodeKey)
            if (!$isLinkNode(node)) return
            if (change.url !== undefined) node.setURL(change.url.trim())
            if (change.title !== undefined) {
              const [first, ...rest] = node.getChildren()
              if ($isTextNode(first)) {
                first.setTextContent(change.title)
                for (const extra of rest) extra.remove()
              } else {
                for (const child of node.getChildren()) child.remove()
                node.append($createTextNode(change.title))
              }
            }
            $setSelection(null)
          },
          {
            discrete: true,
            tag: change.continues ? 'history-merge' : 'history-push',
          },
        )
        if (typingIn instanceof HTMLElement
          && typingIn.isConnected
          && document.activeElement !== typingIn) {
          typingIn.focus({ preventScroll: true })
        }
        const state = realm.getValue(linkDialogState$)
        if (state.type !== 'inactive' && state.nodeKey === change.nodeKey) {
          realm.pub(linkDialogState$, {
            ...state,
            url: change.url ?? state.url,
            title: change.title ?? state.title,
          })
        }
      },
    )
    realm.sub(
      realm.pipe(removeLink$, withLatestFrom(activeEditor$)),
      ([request, editor]) => {
        editor?.update(() => {
          const node = $getNodeByKey(request.nodeKey)
          if (!$isLinkNode(node)) return
          const keepsWords = node.getTextContent().trim() !== node.getURL().trim()
          if (keepsWords) for (const child of node.getChildren()) node.insertBefore(child)
          node.remove()
        }, { discrete: true })
        const cardId = request.cardId
        if (cardId) {
          const graph = useGraph.getState()
          const card = graph.cards.find((candidate) => candidate.id === cardId)
          if (noteLinkPreviews(card).some((preview) => preview.url === request.url)) {
            graph.removeNotePreview(cardId, request.url)
          }
        }
        realm.pub(linkDialogState$, { type: 'inactive' })
        editor?.focus()
      },
    )
  },
})

type AnchorRectangle = { top: number; left: number; width: number; height: number }

function sameRectangle(a: AnchorRectangle, b: AnchorRectangle): boolean {
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height
}

function useAnchorRectangle(anchor: HTMLAnchorElement | null): AnchorRectangle | null {
  const [rectangle, setRectangle] = useState<AnchorRectangle | null>(null)

  useEffect(() => {
    if (!anchor) {
      setRectangle(null)
      return
    }
    let frame = 0
    const follow = () => {
      const bounds = anchor.getBoundingClientRect()
      const next = {
        top: bounds.top,
        left: bounds.left,
        width: bounds.width,
        height: bounds.height,
      }
      setRectangle((current) => (current && sameRectangle(current, next) ? current : next))
      frame = window.requestAnimationFrame(follow)
    }
    follow()
    return () => window.cancelAnimationFrame(frame)
  }, [anchor])

  return rectangle
}

function MarkdownLinkDialog() {
  const state = useCellValue(linkDialogState$)
  const close = usePublisher(closeLinkDialog$)
  const anchor = state.type === 'inactive' ? null : state.origin
  const rectangle = useAnchorRectangle(anchor)
  const returnFocusRef = useMemo(() => ({
    get current(): HTMLElement | null {
      if (!anchor) return null
      if (anchor.isConnected) return anchor
      return anchor.closest<HTMLElement>('.react-flow__node')
        ?.querySelector<HTMLElement>('[contenteditable="true"]') ?? null
    },
  }), [anchor])

  if (state.type === 'inactive' || !rectangle || typeof document === 'undefined') return <></>

  return createPortal(
    <Popover
      open
      dismissOnTab={false}
      ariaHasPopup="dialog"
      returnFocusRef={returnFocusRef}
      onOpenChange={(open) => {
        if (!open) close(undefined)
      }}
      trigger={(
        <span
          className="e-markdown-link-dialog__anchor"
          style={{
            top: rectangle.top,
            left: rectangle.left,
            width: rectangle.width,
            height: rectangle.height,
          }}
        />
      )}
    >
      <div
        className="e-markdown-link-dialog"
        data-markdown-link-dialog=""
        role="dialog"
        aria-label={words.linkDialog}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {state.type === 'preview'
          ? <MarkdownLinkPreview state={state} />
          : <MarkdownLinkEditForm state={state} />}
      </div>
    </Popover>,
    document.body,
  )
}

function MarkdownLinkPreview({ state }: {
  state: Exclude<LinkDialogState, { type: 'inactive' }>
}) {
  const edit = usePublisher(editLink$)
  const remove = usePublisher(removeLink$)

  return (
    <>
      <a
        className="e-markdown-link-dialog__destination t-ui"
        href={state.url}
        target="_blank"
      >
        {state.url}
      </a>
      <div className="e-markdown-link-dialog__actions-inline">
        <IconButton
          label={words.editLink}
          icon={<Pencil />}
          onClick={() => edit(undefined)}
        />
        <IconButton
          label={words.removeLink}
          icon={<Unlink />}
          onClick={() => remove({
            nodeKey: state.nodeKey,
            url: state.url,
            cardId: noteCardIdFor(state.origin),
          })}
        />
      </div>
    </>
  )
}

function MarkdownLinkEditForm({ state }: {
  state: Exclude<LinkDialogState, { type: 'inactive' }>
}) {
  const apply = usePublisher(applyLink$)
  const close = usePublisher(closeLinkDialog$)
  const remove = usePublisher(removeLink$)
  const titleRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState(state.title)
  const [url, setUrl] = useState(state.url)
  const [urlRefused, setUrlRefused] = useState(false)
  const editUnderWay = useRef(false)
  const applyChange = (change: { url?: string; title?: string }) => {
    apply({ nodeKey: state.nodeKey, ...change, continues: editUnderWay.current })
    editUnderWay.current = true
  }

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
    titleRef.current?.select()
  }, [])

  return (
    <form
      className="e-markdown-link-dialog__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        close(undefined)
      }}
    >
      <div className="e-markdown-link-dialog__field">
        <FieldLabel htmlFor="markdown-link-title">
          {words.linkTitle}
        </FieldLabel>
        <Field
          ref={titleRef}
          id="markdown-link-title"
          value={title}
          onChange={(event) => {
            const next = event.currentTarget.value
            setTitle(next)
            if (next.trim()) applyChange({ title: next })
          }}
        />
      </div>
      <div className="e-markdown-link-dialog__field">
        <FieldLabel htmlFor="markdown-link-url">
          {words.linkUrl}
        </FieldLabel>
        <Field
          id="markdown-link-url"
          value={url}
          aria-invalid={urlRefused || undefined}
          aria-describedby={urlRefused ? 'markdown-link-url-message' : undefined}
          onChange={(event) => {
            const input = event.currentTarget
            const next = input.value
            setUrl(next)
            const safe = isSafeMarkdownHref(next)
            input.setCustomValidity(safe ? '' : words.unsupportedLink)
            setUrlRefused(!safe)
            if (safe) applyChange({ url: next })
          }}
        />
      </div>
      {urlRefused ? (
        <p
          className="e-markdown-link-dialog__message t-micro"
          id="markdown-link-url-message"
          role="alert"
        >
          {words.unsupportedLink}
        </p>
      ) : null}
      <div className="e-markdown-link-dialog__footer">
        <IconButton
          label={words.removeLink}
          icon={<Unlink aria-hidden="true" />}
          variant="ghost"
          size="compact"
          onClick={() => remove({
            nodeKey: state.nodeKey,
            url: state.url,
            cardId: noteCardIdFor(state.origin),
          })}
        />
        <Button type="submit" size="compact">{words.done}</Button>
      </div>
    </form>
  )
}
