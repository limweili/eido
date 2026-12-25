// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import '@testing-library/jest-dom/vitest'
import { useEffect, useState, type ReactNode } from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card, ConnectionStrength } from '../graph/types'
import {
  contextGoToCardLabel,
  contextMovedAnnouncement,
  contextStrengthLabel,
  contextStrengthTooltip,
  words,
} from '../shared/words'
import { ModalShell, OverlayProvider } from '../ui/overlays'
import { designTokensForTheme } from '../ui/tokens'
import { MarkdownPreview } from './MarkdownPreview'
import {
  ContextList,
  countContextItems,
  goToContextCard,
  type ContextAvoidItem,
  type ContextChildItem,
  type ContextItem,
  type ContextListProps,
  type ContextMemberItem,
  type ContextModItem,
  type ContextPositiveItem,
  type ContextReorderBand,
  type ContextSpeakerItem,
  type ContextSyntheticItem,
} from './ContextList'

const originalSetActiveTool = useGraph.getState().setActiveTool
const originalRequestCardFocus = useGraph.getState().requestCardFocus

function bodyFor(label: string) {
  return () => <p className="test-body">{label} body</p>
}

function positive(
  id: string,
  strength: ConnectionStrength,
  extra: Partial<ContextPositiveItem> = {},
): ContextPositiveItem {
  return {
    kind: 'positive',
    key: `wire:${id}`,
    cardId: `card-${id}`,
    connectionId: id,
    strength,
    editable: true,
    title: `Note ${id}`,
    renderBody: bodyFor(`Note ${id}`),
    ...extra,
  }
}

function member(id: string, extra: Partial<ContextMemberItem> = {}): ContextMemberItem {
  return {
    kind: 'member',
    key: `member:${id}`,
    cardId: id,
    title: `Member ${id}`,
    renderBody: bodyFor(`Member ${id}`),
    ...extra,
  }
}

function avoid(id: string, extra: Partial<ContextAvoidItem> = {}): ContextAvoidItem {
  return {
    kind: 'avoid',
    key: `avoid:${id}`,
    cardId: `card-${id}`,
    connectionId: id,
    title: `Avoid ${id}`,
    renderBody: bodyFor(`Avoid ${id}`),
    ...extra,
  }
}

function mod(id: string): ContextModItem {
  return {
    kind: 'mod',
    key: `mod:${id}`,
    cardId: `card-${id}`,
    connectionId: id,
    title: `Mod ${id}`,
    kindIcon: <svg className="test-mod-kind-icon" aria-hidden="true" />,
    renderBody: bodyFor(`Mod ${id}`),
  }
}

function speaker(participantId: string, cardId?: string): ContextSpeakerItem {
  return {
    kind: 'speaker',
    key: `speaker:${participantId}`,
    participantId,
    cardId,
    seatColor: 'rgb(51, 102, 153)',
    modelName: 'Test model',
    title: `Speaker ${participantId}`,
    renderBody: bodyFor(`Speaker ${participantId}`),
  }
}

function synthetic(kind: 'history' | 'guidance'): ContextSyntheticItem {
  return {
    kind,
    key: `${kind}:ask`,
    title: kind === 'history' ? 'Chat history' : 'Board guidance',
    renderBody: bodyFor(kind),
  }
}

function child(kind: 'indirect' | 'private-note', id: string, cardId = `card-${id}`): ContextChildItem {
  return {
    kind,
    key: kind === 'indirect' ? `indirect:${id}` : `private:seat:${cardId}`,
    cardId,
    connectionId: kind === 'indirect' ? id : undefined,
    title: `${kind === 'indirect' ? 'Indirect' : 'Private'} ${id}`,
    renderBody: bodyFor(`${kind} ${id}`),
  }
}

function renderInApp(children: ReactNode) {
  const appRoot = document.createElement('div')
  appRoot.id = 'root'
  document.body.append(appRoot)
  return render(<OverlayProvider>{children}</OverlayProvider>, { container: appRoot })
}

type ListSetup = Partial<ContextListProps> & Pick<ContextListProps, 'items'>

function mountList(initial: ListSetup) {
  let current: ContextListProps = {
    ariaLabel: words.peekTitle,
    expandedKeys: new Set<string>(),
    onToggleExpanded: vi.fn(),
    onGoToCard: vi.fn(),
    ...initial,
  }
  const view = renderInApp(<ContextList {...current} />)
  return {
    view,
    props: () => current,
    update(next: Partial<ContextListProps>) {
      current = { ...current, ...next }
      view.rerender(
        <OverlayProvider>
          <ContextList {...current} />
        </OverlayProvider>,
      )
    },
  }
}

function OwningSurface({
  initialItems,
  onReorder,
}: {
  initialItems: readonly ContextItem[]
  onReorder: (band: ContextReorderBand, ids: string[]) => void
}) {
  const [items, setItems] = useState(initialItems)
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
  return (
    <ContextList
      items={items}
      ariaLabel={words.peekTitle}
      expandedKeys={expandedKeys}
      onToggleExpanded={(key) => setExpandedKeys((keys) => {
        const next = new Set(keys)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })}
      onGoToCard={vi.fn()}
      onReorder={(band, ids) => {
        onReorder(band, ids)
        setItems((currentItems) => {
          const queue = ids.map((id) => currentItems.find((item) => (
            (item.kind === 'member' && item.cardId === id)
            || (item.kind === 'positive' && item.connectionId === id)
          ))!)
          return currentItems.map((item) => {
            const inBand = item.kind === 'member'
              ? band === 'members'
              : item.kind === 'positive' && item.editable && item.strength === band
            return inBand ? queue.shift()! : item
          })
        })
      }}
    />
  )
}

function slot(key: string) {
  return document.querySelector<HTMLElement>(`.context-surface__row-slot[data-row-key="${key}"]`)!
}

function row(key: string) {
  return slot(key).querySelector<HTMLElement>(':scope > .context-item')!
}

function head(key: string) {
  return row(key).querySelector<HTMLElement>(':scope > .context-item__head')!
}

function disclosure(key: string) {
  return head(key).querySelector<HTMLButtonElement>(':scope > .context-item__disclosure')!
}

function grip(key: string) {
  return within(head(key)).getByRole('button', { name: words.dragToRearrange })
}

function rootKeys() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('.context-list > .context-surface__row-slot'),
    (element) => element.dataset.rowKey,
  )
}

function stubSlotLayout() {
  const animate = vi.fn((_keyframes: Keyframe[], _options?: KeyframeAnimationOptions) => (
    { cancel: vi.fn(), onfinish: null } as unknown as Animation
  ))
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: animate,
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measure(this: HTMLElement) {
    const rowSlot = this.closest('.context-list > .context-surface__row-slot')
    const index = rowSlot?.parentElement ? Array.from(rowSlot.parentElement.children).indexOf(rowSlot) : 0
    const top = index * 40
    return {
      x: 0, y: top, top, left: 0, right: 320, bottom: top + 40, width: 320, height: 40,
      toJSON: () => ({}),
    } as DOMRect
  })
  return animate
}

const dataTransfer = () => ({ effectAllowed: '', setData: vi.fn() })

function dragOverAt(target: HTMLElement, clientY: number) {
  const event = createEvent.dragOver(target)
  Object.defineProperty(event, 'clientY', { value: clientY })
  fireEvent(target, event)
}

const hadAnimate = Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'animate')

beforeEach(() => {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    selection: null,
    selectedCardIds: [],
    activeTool: 'select',
    cardFocusRequest: null,
    setActiveTool: originalSetActiveTool,
    requestCardFocus: originalRequestCardFocus,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  document.body.replaceChildren()
  delete document.documentElement.dataset.reducedMotion
  if (!hadAnimate) delete (HTMLElement.prototype as { animate?: unknown }).animate
  useGraph.setState({
    setActiveTool: originalSetActiveTool,
    requestCardFocus: originalRequestCardFocus,
  })
})

describe('ContextList anatomy', () => {
  it('gives every root row kind the same five-column head and its own signal', () => {
    const items: ContextItem[] = [
      positive('strong', 'strong'),
      positive('light', 'weak'),
      positive('frozen', 'strong', { editable: false }),
      member('alpha'),
      avoid('risk'),
      mod('tone'),
      speaker('paired', 'card-paired'),
      speaker('standalone'),
      synthetic('history'),
      synthetic('guidance'),
      child('indirect', 'upstream'),
      child('private-note', 'secret'),
    ]
    mountList({ items, onToggleStrength: vi.fn(), onReorder: vi.fn() })

    const expectedSignal: Record<string, string> = {
      'wire:strong': 'button.context-item__strength[data-strength="strong"]',
      'wire:light': 'button.context-item__strength[data-strength="weak"]',
      'wire:frozen': '.context-item__static-strength[data-strength="strong"]',
      'member:alpha': '.context-item__neutral-dot',
      'avoid:risk': '.context-item__avoid-stem',
      'mod:tone': '.context-item__mod-mark .context-item__mod-dot + .test-mod-kind-icon',
      'speaker:paired': '.context-item__seat-dot',
      'speaker:standalone': '.context-item__seat-dot',
      'history:ask': 'svg.context-item__history-glyph',
      'guidance:ask': '.context-item__neutral-dot',
      'indirect:upstream': 'svg.context-item__branch',
      'private:seat:card-secret': 'svg.context-item__branch',
    }

    expect(rootKeys()).toEqual(items.map((item) => item.key))
    for (const item of items) {
      const columns = Array.from(head(item.key).children, (element) => element.classList[0] === 'e-button'
        ? Array.from(element.classList).find((name) => name.startsWith('context-item__'))
        : element.classList[0])
      expect(columns, item.key).toEqual([
        'context-item__grip-slot',
        'context-item__signal',
        'context-item__disclosure',
        'context-item__actions',
      ])

      const signal = head(item.key).querySelector(':scope > .context-item__signal')!
      expect(signal.querySelector(expectedSignal[item.key]!), item.key).not.toBeNull()

      const button = disclosure(item.key)
      expect(button.tagName).toBe('BUTTON')
      expect(button).toHaveAttribute('type', 'button')
      expect(button.querySelector('.context-item__title')).toHaveTextContent(item.title)
      const chevron = head(item.key).querySelector('.context-item__actions .context-item__chevron')
      expect(chevron).toBeInTheDocument()
      expect(chevron).toHaveAttribute('aria-hidden', 'true')
      expect(row(item.key).querySelector('button button')).toBeNull()
      expect(row(item.key)).toHaveAttribute('data-kind', item.kind)
    }
    expect(slot('wire:strong')).toHaveAttribute('data-connection-id', 'strong')
    expect(slot('wire:strong')).toHaveAttribute('data-band', 'strong')
    expect(slot('wire:light')).toHaveAttribute('data-band', 'weak')
    expect(slot('member:alpha')).toHaveAttribute('data-band', 'members')
    expect(slot('avoid:risk')).not.toHaveAttribute('data-band')
    expect(slot('wire:frozen')).not.toHaveAttribute('data-band')
    expect(row('wire:light')).toHaveAttribute('data-strength', 'weak')
    expect(head('speaker:paired').querySelector('.context-item__seat-dot'))
      .toHaveStyle({ background: 'rgb(51, 102, 153)' })

    const css = readFileSync('src/styles/100-overlays.css', 'utf8')
    const headRule = css.match(/\.context-item__head \{([^}]*)\}/)?.[1] ?? ''
    expect(headRule).toContain('display: flex')
    expect(headRule).toContain('min-height: 40px')
    const bodyRule = css.match(/\.context-item__body \{([^}]*)\}/)?.[1] ?? ''
    expect(bodyRule).toContain('border-top: 0')
    expect(bodyRule).toContain('calc(var(--e-sp-7) + var(--e-sp-4) + var(--e-sp-1))')
  })

  it('keeps an empty grip slot for a band with a single eligible row', () => {
    mountList({
      items: [positive('solo', 'strong'), positive('lone', 'weak'), avoid('risk')],
      onReorder: vi.fn(),
    })
    for (const key of ['wire:solo', 'wire:lone', 'avoid:risk']) {
      const gripSlot = head(key).querySelector(':scope > .context-item__grip-slot')
      expect(gripSlot, key).toBeInTheDocument()
      expect(gripSlot, key).toBeEmptyDOMElement()
    }
    expect(screen.queryByRole('button', { name: words.dragToRearrange })).toBeNull()
  })

  it('exposes one draggable grip per row when two members share a band', () => {
    const onReorder = vi.fn()
    const list = mountList({ items: [member('alpha'), member('bravo')], onReorder })
    const grips = screen.getAllByRole('button', { name: words.dragToRearrange })
    expect(grips).toHaveLength(2)
    expect(grips[0]).toBe(grip('member:alpha'))
    expect(grips[1]).toBe(grip('member:bravo'))
    for (const [index, key] of ['member:alpha', 'member:bravo'].entries()) {
      const button = grips[index]!
      expect(button.tagName).toBe('BUTTON')
      expect(button).toHaveAttribute('draggable', 'true')
      const describedBy = button.getAttribute('aria-describedby')!.split(' ')
      const title = head(key).querySelector('.context-item__title')!
      expect(describedBy).toContain(title.id)
    }
    expect(onReorder).not.toHaveBeenCalled()

    list.update({ onReorder: undefined })
    expect(screen.queryAllByRole('button', { name: words.dragToRearrange })).toHaveLength(0)
    expect(head('member:alpha').querySelector('.context-item__grip-slot')).toBeEmptyDOMElement()
  })
})

describe('ContextList navigation', () => {
  it('renders no navigation control on synthetic or standalone rows', () => {
    const onGoToCard = vi.fn()
    mountList({
      items: [synthetic('history'), synthetic('guidance'), speaker('standalone')],
      onGoToCard,
    })
    for (const key of ['history:ask', 'guidance:ask', 'speaker:standalone']) {
      expect(head(key).querySelector('.context-item__go-to'), key).toBeNull()
      expect(within(head(key)).queryByRole('button', { name: /^Go to card/ }), key).toBeNull()
      expect(within(head(key)).getAllByRole('button'), key).toEqual([disclosure(key)])
      expect(row(key)).not.toHaveAttribute('data-card-id')
    }
    expect(screen.queryAllByRole('button', { name: /^Go to card/ })).toHaveLength(0)
    expect(onGoToCard).not.toHaveBeenCalled()
  })

  it('gives every real card row exactly one Crosshair that reports its own card', async () => {
    const user = userEvent.setup()
    const onGoToCard = vi.fn()
    const onToggleExpanded = vi.fn()
    const parent = positive('parent', 'strong', {
      children: [child('indirect', 'upstream'), child('private-note', 'secret')],
    })
    const items: ContextItem[] = [
      parent,
      positive('light', 'weak'),
      member('alpha'),
      avoid('risk'),
      mod('tone'),
      speaker('paired', 'card-paired'),
    ]
    mountList({ items, onGoToCard, onToggleExpanded, onToggleStrength: vi.fn(), onReorder: vi.fn() })

    const targets: Array<[string, string, string]> = [
      ['wire:parent', 'card-parent', 'Note parent'],
      ['wire:light', 'card-light', 'Note light'],
      ['member:alpha', 'alpha', 'Member alpha'],
      ['avoid:risk', 'card-risk', 'Avoid risk'],
      ['mod:tone', 'card-tone', 'Mod tone'],
      ['speaker:paired', 'card-paired', 'Speaker paired'],
      ['indirect:upstream', 'card-upstream', 'Indirect upstream'],
      ['private:seat:card-secret', 'card-secret', 'Private secret'],
    ]
    expect(screen.getAllByRole('button', { name: /^Go to card: / })).toHaveLength(targets.length)
    for (const [key, cardId, title] of targets) {
      const actions = head(key).querySelectorAll('.context-item__go-to')
      expect(actions, key).toHaveLength(1)
      const action = within(head(key)).getByRole('button', { name: contextGoToCardLabel(title) })
      expect(action).toBe(actions[0])
      expect(action.querySelector('.lucide-crosshair')).toBeInTheDocument()
      onGoToCard.mockClear()
      await user.click(action)
      expect(onGoToCard, key).toHaveBeenCalledExactlyOnceWith(cardId)
    }
    expect(onToggleExpanded).not.toHaveBeenCalled()
  })

  it('navigates through Select, then card focus, then closes the owning modal', () => {
    const order: string[] = []
    useGraph.setState({
      cards: [{ id: 'live', kind: 'note', blocks: [{ id: 'live-body', text: 'Live' }], position: { x: 0, y: 0 } } satisfies Card],
      activeTool: 'pan',
      setActiveTool: vi.fn((tool) => {
        order.push(`tool:${tool}`)
        originalSetActiveTool(tool)
      }),
      requestCardFocus: vi.fn((cardId) => {
        order.push(`focus:${cardId}`)
        originalRequestCardFocus(cardId)
      }),
    })
    const closeModal = vi.fn(() => order.push('close'))

    goToContextCard('live', closeModal)
    expect(order).toEqual(['tool:select', 'focus:live', 'close'])
    expect(useGraph.getState().activeTool).toBe('select')
    expect(useGraph.getState().cardFocusRequest?.cardId).toBe('live')

    order.length = 0
    act(() => useGraph.setState({ activeTool: 'pan' }))
    goToContextCard('gone', closeModal)
    expect(order).toEqual([])
    expect(closeModal).toHaveBeenCalledTimes(1)
    expect(useGraph.getState().activeTool).toBe('pan')
  })
})

describe('ContextList strength stem styling', () => {
  const css = readFileSync('src/styles/100-overlays.css', 'utf8')

  function rule(pattern: RegExp): string {
    const body = css.match(pattern)?.[1]
    if (body === undefined) throw new Error(`No CSS rule for ${pattern}`)
    return body
  }

  function luminance(hex: string): number {
    const [red, green, blue] = [1, 3, 5].map((offset) => {
      const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!
  }

  function contrast(first: string, second: string): number {
    const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a)
    return (lighter! + 0.05) / (darker! + 0.05)
  }

  it('draws Strong as 4px solid --e-go and Light as 1.5px solid --e-go', () => {
    expect(rule(/\n\.context-item__stem \{([^}]*)\}/)).toContain('background: var(--e-go)')
    expect(rule(/\[data-strength="strong"\] \.context-item__stem \{([^}]*)\}/)).toContain('width: 4px')
    const light = rule(/\[data-strength="weak"\] \.context-item__stem \{([^}]*)\}/)
    expect(light).toContain('width: 1.5px')
    expect(light).toContain('background: var(--e-go)')
  })

  it('keeps both Strong and Light stems at 3:1 or more against resting, expanded, and hover Context surfaces in both themes', () => {
    const parseHex = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number]
    const mixHex = (fg: string, pct: number, bg: string) => {
      const [r1, g1, b1] = parseHex(fg)
      const [r2, g2, b2] = parseHex(bg)
      const w = pct / 100
      const ch = (a: number, b: number) => Math.round(a * w + b * (1 - w)).toString(16).padStart(2, '0')
      return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`
    }
    const resolveBg = (raw: string, base: string) => {
      const m = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/)
      if (!m) return raw
      const [r, g, b, a] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
      const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
      return mixHex(hex, a * 100, base)
    }
    for (const theme of ['light', 'dark'] as const) {
      const tokens = designTokensForTheme(theme)
      const cardBg = tokens['--e-surface-card']
      const expandedBg = mixHex(tokens['--e-ink'], theme === 'dark' ? 4.2 : 2.6, cardBg)
      const hoverBg = resolveBg(tokens['--e-wash'], cardBg)
      const stemHoverBg = mixHex(tokens['--e-go'], 12, hoverBg)
      for (const [name, surface] of [
        ['card', cardBg],
        ['floating', tokens['--e-surface-floating']],
        ['panel', tokens['--e-surface-panel']],
        ['expanded', expandedBg],
        ['hover', hoverBg],
        ['stem-hover', stemHoverBg],
      ] as const) {
        expect(contrast(tokens['--e-go'], surface), `${theme} ${name}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('offers a 28 by 30 desktop hit area and a 40 by 40 touch hit area with its own column', () => {
    const desktop = rule(/\.context-item__strength,\n\.context-item__static-strength \{([^}]*)\}/)
    for (const declaration of ['width: 28px', 'height: 30px', 'min-width: 28px', 'min-height: 30px']) {
      expect(desktop).toContain(declaration)
    }
    const coarse = Array.from(css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g), (match) => match[1] ?? '')
      .find((block) => block.includes('.context-item__strength')) ?? ''
    expect(coarse).toContain('width: 40px')
    expect(coarse).toContain('padding-left: calc(var(--e-sp-7) + var(--e-sp-6))')
    const touch = coarse.match(/\.context-item__strength \{([^}]*)\}/)?.[1] ?? ''
    for (const declaration of ['width: 40px', 'height: 40px', 'min-width: 40px', 'min-height: 40px']) {
      expect(touch).toContain(declaration)
    }
  })
})

describe('ContextList strength stem', () => {
  it('exposes Strong as pressed and Light as not pressed with a stable name', async () => {
    const user = userEvent.setup()
    const list = mountList({
      items: [positive('strong', 'strong'), positive('light', 'weak'), positive('frozen', 'weak', { editable: false })],
      onToggleStrength: vi.fn(),
    })
    const strong = screen.getByRole('button', { name: contextStrengthLabel('Note strong') })
    const light = screen.getByRole('button', { name: contextStrengthLabel('Note light') })
    expect(strong).toHaveAttribute('aria-pressed', 'true')
    expect(strong).toHaveAttribute('data-strength', 'strong')
    expect(light).toHaveAttribute('aria-pressed', 'false')
    expect(light).toHaveAttribute('data-strength', 'weak')
    expect(strong.querySelector('.context-item__stem')).toHaveAttribute('aria-hidden', 'true')

    expect(screen.queryByRole('button', { name: contextStrengthLabel('Note frozen') })).toBeNull()
    expect(head('wire:frozen').querySelector('.context-item__static-strength')).toHaveAttribute('aria-hidden', 'true')

    await user.hover(strong)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(contextStrengthTooltip('strong'))
    await user.unhover(strong)
    await user.hover(light)
    expect(await screen.findByRole('tooltip', { name: contextStrengthTooltip('weak') })).toBeInTheDocument()

    list.update({ items: [positive('strong', 'weak'), positive('light', 'strong')] })
    expect(screen.getByRole('button', { name: contextStrengthLabel('Note strong') })).toBe(strong)
    expect(strong).toHaveAttribute('aria-pressed', 'false')
    expect(light).toHaveAttribute('aria-pressed', 'true')

    list.update({ onToggleStrength: undefined })
    expect(screen.queryAllByRole('button', { name: /^Strong connection for/ })).toHaveLength(0)
  })

  it('toggles editable Avoid strength between Strong and Light with 1-word tooltips', async () => {
    const user = userEvent.setup()
    const onToggleStrength = vi.fn()
    const list = mountList({
      items: [avoid('risk', { strength: 'strong', editable: true })],
      onToggleStrength,
    })
    const btn = screen.getByRole('button', { name: contextStrengthLabel('Avoid risk') })
    expect(btn).toHaveClass('context-item__strength--avoid')
    expect(btn).toHaveAttribute('aria-pressed', 'true')
    expect(btn).toHaveAttribute('data-strength', 'strong')
    expect(btn.querySelector('.context-item__avoid-stem')).toHaveAttribute('aria-hidden', 'true')

    await user.hover(btn)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/^Strong$/)
    await user.click(btn)
    expect(onToggleStrength).toHaveBeenCalledExactlyOnceWith('risk', 'weak')

    list.update({ items: [avoid('risk', { strength: 'weak', editable: true })] })
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(btn).toHaveAttribute('data-strength', 'weak')
    await user.unhover(btn)
    await user.hover(btn)
    expect(await screen.findByRole('tooltip', { name: 'Light' })).toBeInTheDocument()
    await user.click(btn)
    expect(onToggleStrength).toHaveBeenLastCalledWith('risk', 'strong')
  })

  it('toggles exactly once when Enter activates the stem', async () => {
    const user = userEvent.setup()
    const onToggleStrength = vi.fn()
    const onToggleExpanded = vi.fn()
    mountList({ items: [positive('strong', 'strong'), positive('light', 'weak')], onToggleStrength, onToggleExpanded })

    screen.getByRole('button', { name: contextStrengthLabel('Note strong') }).focus()
    await user.keyboard('{Enter}')
    expect(onToggleStrength).toHaveBeenCalledExactlyOnceWith('strong', 'weak')

    onToggleStrength.mockClear()
    screen.getByRole('button', { name: contextStrengthLabel('Note light') }).focus()
    await user.keyboard('{Enter}')
    expect(onToggleStrength).toHaveBeenCalledExactlyOnceWith('light', 'strong')
    expect(onToggleExpanded).not.toHaveBeenCalled()
  })

  it('toggles exactly once when Space activates the stem', async () => {
    const user = userEvent.setup()
    const onToggleStrength = vi.fn()
    const onToggleExpanded = vi.fn()
    mountList({ items: [positive('strong', 'strong'), positive('light', 'weak')], onToggleStrength, onToggleExpanded })

    screen.getByRole('button', { name: contextStrengthLabel('Note light') }).focus()
    await user.keyboard(' ')
    expect(onToggleStrength).toHaveBeenCalledExactlyOnceWith('light', 'strong')

    onToggleStrength.mockClear()
    screen.getByRole('button', { name: contextStrengthLabel('Note strong') }).focus()
    await user.keyboard(' ')
    expect(onToggleStrength).toHaveBeenCalledExactlyOnceWith('strong', 'weak')
    expect(onToggleExpanded).not.toHaveBeenCalled()
  })
})

describe('ContextList disclosure', () => {
  function sibling(setup: Partial<ContextListProps> = {}) {
    const onToggleExpanded = vi.fn()
    const containerClick = vi.fn()
    const containerPointerDown = vi.fn()
    const items = [positive('alpha', 'strong'), positive('bravo', 'strong')]
    const props: ContextListProps = {
      items,
      ariaLabel: words.peekTitle,
      expandedKeys: new Set(),
      onToggleExpanded,
      onGoToCard: vi.fn(),
      onToggleStrength: vi.fn(),
      onReorder: vi.fn(),
      ...setup,
    }
    renderInApp(
      <div onClick={containerClick} onPointerDown={containerPointerDown}>
        <ContextList {...props} />
      </div>,
    )
    return { onToggleExpanded, containerClick, containerPointerDown, props }
  }

  it('navigates from the Crosshair without toggling the row', async () => {
    const user = userEvent.setup()
    const { onToggleExpanded, containerClick, containerPointerDown, props } = sibling()
    await user.click(screen.getByRole('button', { name: contextGoToCardLabel('Note alpha') }))
    expect(props.onGoToCard).toHaveBeenCalledExactlyOnceWith('card-alpha')
    expect(onToggleExpanded).not.toHaveBeenCalled()
    expect(disclosure('wire:alpha')).toHaveAttribute('aria-expanded', 'false')
    expect(containerClick).not.toHaveBeenCalled()
    expect(containerPointerDown).not.toHaveBeenCalled()
  })

  it('changes strength from the stem without toggling the row', async () => {
    const user = userEvent.setup()
    const { onToggleExpanded, containerClick, containerPointerDown, props } = sibling()
    await user.click(screen.getByRole('button', { name: contextStrengthLabel('Note bravo') }))
    expect(props.onToggleStrength).toHaveBeenCalledExactlyOnceWith('bravo', 'weak')
    expect(onToggleExpanded).not.toHaveBeenCalled()
    expect(disclosure('wire:bravo')).toHaveAttribute('aria-expanded', 'false')
    expect(containerClick).not.toHaveBeenCalled()
    expect(containerPointerDown).not.toHaveBeenCalled()
  })

  it('activates the grip by pointer, Enter and Space without toggling or reordering', async () => {
    const user = userEvent.setup()
    const { onToggleExpanded, containerClick, containerPointerDown, props } = sibling()
    const handle = grip('wire:alpha')
    await user.click(handle)
    handle.focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(onToggleExpanded).not.toHaveBeenCalled()
    expect(props.onReorder).not.toHaveBeenCalled()
    expect(props.onToggleStrength).not.toHaveBeenCalled()
    expect(disclosure('wire:alpha')).toHaveAttribute('aria-expanded', 'false')
    expect(containerClick).not.toHaveBeenCalled()
    expect(containerPointerDown).not.toHaveBeenCalled()
  })

  it('expands only when the owner adds the key to expandedKeys', async () => {
    const user = userEvent.setup()
    const onToggleExpanded = vi.fn()
    const list = mountList({ items: [positive('alpha', 'strong'), member('bravo')], onToggleExpanded })
    const button = disclosure('wire:alpha')
    const body = document.getElementById(button.getAttribute('aria-controls')!)!
    expect(body).toHaveClass('context-item__body')
    expect(row('wire:alpha').contains(body)).toBe(true)

    await user.click(button)
    expect(onToggleExpanded).toHaveBeenCalledExactlyOnceWith('wire:alpha')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(body).not.toBeVisible()
    expect(body).toBeEmptyDOMElement()
    expect(row('wire:alpha')).not.toHaveAttribute('data-expanded')

    list.update({ expandedKeys: new Set(['wire:alpha']) })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toBe(body)
    expect(body).toBeVisible()
    expect(body).toHaveTextContent('Note alpha body')
    expect(row('wire:alpha')).toHaveAttribute('data-expanded', 'true')
    expect(disclosure('member:bravo')).toHaveAttribute('aria-expanded', 'false')

    await user.click(button)
    expect(onToggleExpanded).toHaveBeenLastCalledWith('wire:alpha')
    expect(button).toHaveAttribute('aria-expanded', 'true')

    list.update({ expandedKeys: new Set() })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(body).not.toBeVisible()
  })

  it('never calls renderBody for a collapsed row', async () => {
    const user = userEvent.setup()
    const renderAlpha = vi.fn(() => <p>Alpha body</p>)
    const renderBravo = vi.fn(() => <p>Bravo body</p>)
    const renderChild = vi.fn(() => <p>Child body</p>)
    const items: ContextItem[] = [
      positive('alpha', 'strong', {
        renderBody: renderAlpha,
        children: [{ ...child('indirect', 'upstream'), renderBody: renderChild }],
      }),
      member('bravo', { renderBody: renderBravo }),
    ]
    const list = mountList({ items, onToggleStrength: vi.fn(), onReorder: vi.fn() })
    await user.click(disclosure('wire:alpha'))
    await user.click(screen.getByRole('button', { name: contextStrengthLabel('Note alpha') }))
    list.update({ items: [...items] })
    list.update({ items: [items[1]!, items[0]!] })
    expect(renderAlpha).not.toHaveBeenCalled()
    expect(renderBravo).not.toHaveBeenCalled()
    expect(renderChild).not.toHaveBeenCalled()

    list.update({ expandedKeys: new Set(['member:bravo']) })
    expect(renderBravo).toHaveBeenCalled()
    expect(renderAlpha).not.toHaveBeenCalled()
    expect(renderChild).not.toHaveBeenCalled()
  })

  it('mounts expanded Markdown once while its semantic projection is unchanged', () => {
    const mounts = vi.fn()
    const markdown = '## Launch facts\n\n- Ship on **Friday**\n- Keep scope'
    function MarkdownBody({ text }: { text: string }) {
      useEffect(() => {
        mounts(text)
      }, [])
      return (
        <MarkdownPreview className="context-surface__card-markdown" text={text} emptyText={words.peekNoText} />
      )
    }
    const make = (strength: ConnectionStrength, title = 'Note alpha') => [
      positive('alpha', strength, { title, renderBody: () => <MarkdownBody text={markdown} /> }),
      positive('bravo', 'strong'),
      positive('charlie', 'weak'),
    ]
    const list = mountList({
      items: make('strong'),
      expandedKeys: new Set(['wire:alpha']),
      onToggleStrength: vi.fn(),
      onReorder: vi.fn(),
    })
    const rendered = row('wire:alpha').querySelector<HTMLElement>('.context-surface__card-markdown')!
    expect(rendered).toHaveClass('markdown', 'e-prose', 't-prose-s')
    expect(within(rendered).getByRole('heading', { level: 2, name: 'Launch facts' })).toBeInTheDocument()
    expect(within(rendered).getAllByRole('listitem')).toHaveLength(2)
    expect(rendered.querySelector('strong')).toHaveTextContent('Friday')
    expect(rendered).not.toHaveTextContent('##')
    expect(mounts).toHaveBeenCalledTimes(1)

    list.update({ items: make('strong') })
    list.update({ items: make('weak') })
    list.update({ items: [...make('weak')].reverse() })
    list.update({ items: make('weak').map((item) => item.key === 'wire:alpha' ? { ...item, budgetStatus: 'compacted' } : item) })
    list.update({ items: make('weak', 'Renamed alpha') })
    expect(row('wire:alpha').querySelector('.context-surface__card-markdown')).toBe(rendered)
    expect(mounts).toHaveBeenCalledTimes(1)

    list.update({ expandedKeys: new Set() })
    expect(row('wire:alpha').querySelector('.context-surface__card-markdown')).toBeNull()
    list.update({ expandedKeys: new Set(['wire:alpha']) })
    expect(mounts).toHaveBeenCalledTimes(2)
  })

  it('keeps child rows visible and outside the body while the parent is collapsed', () => {
    const items: ContextItem[] = [
      positive('parent', 'strong', {
        children: [child('indirect', 'upstream'), child('private-note', 'secret')],
      }),
    ]
    const list = mountList({ items })
    const children = slot('wire:parent').querySelector<HTMLElement>(':scope > ul.context-list__children')!
    expect(children).toBeVisible()
    expect(disclosure('wire:parent')).toHaveAttribute('aria-expanded', 'false')
    const body = row('wire:parent').querySelector<HTMLElement>(':scope > .context-item__body')!
    expect(body).not.toBeVisible()
    for (const key of ['indirect:upstream', 'private:seat:card-secret']) {
      expect(children.contains(slot(key))).toBe(true)
      expect(body.contains(slot(key))).toBe(false)
      expect(disclosure(key)).toBeVisible()
      expect(row(key)).toHaveAttribute('data-nested', 'true')
    }
    expect(screen.getByText('Indirect upstream')).toBeVisible()
    expect(screen.getByText('Private secret')).toBeVisible()

    list.update({ expandedKeys: new Set(['wire:parent']) })
    expect(body).toBeVisible()
    expect(children).toBeVisible()
    expect(body.contains(children)).toBe(false)

    list.update({ expandedKeys: new Set(['indirect:upstream']) })
    expect(body).not.toBeVisible()
    expect(disclosure('indirect:upstream')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('indirect upstream body')).toBeVisible()
  })
})

describe('ContextList reordering', () => {
  const bandItems = (): ContextItem[] => [
    positive('a', 'strong'),
    positive('b', 'strong'),
    avoid('x'),
    positive('c', 'strong'),
    positive('d', 'weak'),
    positive('e', 'weak'),
  ]

  it('moves with the arrow keys only inside the current band', () => {
    const onReorder = vi.fn()
    const outerKeyDown = vi.fn()
    const items: ContextItem[] = [positive('s1', 'strong'), positive('s2', 'strong'), positive('w1', 'weak'), positive('w2', 'weak')]
    renderInApp(
      <div onKeyDown={outerKeyDown}>
        <ContextList
          items={items}
          ariaLabel={words.peekTitle}
          expandedKeys={new Set()}
          onToggleExpanded={vi.fn()}
          onGoToCard={vi.fn()}
          onReorder={onReorder}
        />
      </div>,
    )

    for (const [key, arrow] of [
      ['wire:s1', 'ArrowUp'],
      ['wire:s2', 'ArrowDown'],
      ['wire:w1', 'ArrowUp'],
      ['wire:w2', 'ArrowDown'],
    ] as const) {
      fireEvent.keyDown(grip(key), { key: arrow })
      expect(onReorder, `${key} ${arrow}`).not.toHaveBeenCalled()
    }
    expect(document.querySelector('.context-list__announcer')).toBeEmptyDOMElement()

    expect(fireEvent.keyDown(grip('wire:s1'), { key: 'ArrowDown' })).toBe(false)
    expect(onReorder).toHaveBeenLastCalledWith('strong', ['s2', 's1'])
    expect(document.querySelector('.context-list__announcer'))
      .toHaveTextContent(contextMovedAnnouncement('Note s1', 2, 2))

    expect(fireEvent.keyDown(grip('wire:w2'), { key: 'ArrowUp' })).toBe(false)
    expect(onReorder).toHaveBeenLastCalledWith('weak', ['w2', 'w1'])
    expect(onReorder).toHaveBeenCalledTimes(2)
    expect(outerKeyDown).not.toHaveBeenCalled()

    const announcer = document.querySelector('.context-list__announcer')!
    expect(announcer).toHaveAttribute('aria-live', 'polite')
    expect(document.querySelectorAll('[aria-live="polite"]')).toHaveLength(1)
    expect(fireEvent.keyDown(grip('wire:s1'), { key: 'ArrowLeft' })).toBe(true)
    expect(outerKeyDown).toHaveBeenCalledTimes(1)
    expect(onReorder).toHaveBeenCalledTimes(2)
  })

  it('commits a valid drag once with the complete ordered IDs of that band', () => {
    const onReorder = vi.fn()
    mountList({ items: bandItems(), onReorder })

    fireEvent.dragStart(grip('wire:a'), { dataTransfer: dataTransfer() })
    dragOverAt(row('wire:c'), 1)
    expect(rootKeys()).toEqual(['wire:b', 'wire:c', 'avoid:x', 'wire:a', 'wire:d', 'wire:e'])
    expect(onReorder).not.toHaveBeenCalled()
    expect(row('wire:a')).toHaveAttribute('data-dragging', 'true')

    fireEvent.drop(row('wire:c'))
    fireEvent.dragEnd(grip('wire:a'))
    expect(onReorder).toHaveBeenCalledExactlyOnceWith('strong', ['b', 'c', 'a'])
    expect(row('wire:a')).not.toHaveAttribute('data-dragging')

    fireEvent.dragStart(grip('wire:e'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:d'))
    fireEvent.drop(row('wire:d'))
    fireEvent.dragEnd(grip('wire:e'))
    expect(onReorder).toHaveBeenCalledTimes(2)
    expect(onReorder).toHaveBeenLastCalledWith('weak', ['e', 'd'])
  })

  it('makes no call for cross-band, unrelated, unmoved, cancelled or abandoned drags', () => {
    const onReorder = vi.fn()
    mountList({ items: bandItems(), onReorder })
    const initial = ['wire:a', 'wire:b', 'avoid:x', 'wire:c', 'wire:d', 'wire:e']

    fireEvent.dragStart(grip('wire:a'), { dataTransfer: dataTransfer() })
    fireEvent.dragEnter(row('wire:d'))
    fireEvent.dragOver(row('wire:d'))
    expect(rootKeys()).toEqual(initial)
    fireEvent.drop(row('wire:d'))
    fireEvent.dragEnd(grip('wire:a'))

    fireEvent.dragStart(grip('wire:d'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:b'))
    fireEvent.drop(row('wire:b'))
    fireEvent.dragEnd(grip('wire:d'))

    fireEvent.dragStart(grip('wire:b'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('avoid:x'))
    fireEvent.drop(row('avoid:x'))
    fireEvent.dragEnd(grip('wire:b'))

    fireEvent.dragStart(grip('wire:c'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:c'))
    fireEvent.drop(row('wire:c'))
    fireEvent.dragEnd(grip('wire:c'))

    fireEvent.dragStart(grip('wire:c'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:a'))
    expect(rootKeys()).toEqual(['wire:c', 'wire:a', 'avoid:x', 'wire:b', 'wire:d', 'wire:e'])
    fireEvent.dragEnd(grip('wire:c'))
    expect(rootKeys()).toEqual(initial)

    fireEvent.dragStart(grip('wire:c'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:a'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(rootKeys()).toEqual(initial)
    expect(document.querySelector('.context-drag-overlay')).toBeNull()
    fireEvent.drop(row('wire:a'))
    fireEvent.dragEnd(grip('wire:c'))

    expect(onReorder).not.toHaveBeenCalled()
    expect(rootKeys()).toEqual(initial)
  })

  it('cancels the preview when the dragged source disappears', () => {
    const onReorder = vi.fn()
    const items: ContextItem[] = [positive('a', 'strong'), positive('b', 'strong'), positive('c', 'strong')]
    const list = mountList({ items, onReorder })

    fireEvent.dragStart(grip('wire:b'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:a'))
    expect(rootKeys()).toEqual(['wire:b', 'wire:a', 'wire:c'])
    expect(document.querySelector('.context-drag-overlay')).not.toBeNull()

    list.update({ items: [items[0]!, items[2]!] })
    expect(rootKeys()).toEqual(['wire:a', 'wire:c'])
    expect(document.querySelector('.context-drag-overlay')).toBeNull()
    expect(document.querySelector('[data-dragging]')).toBeNull()

    fireEvent.dragOver(row('wire:c'))
    fireEvent.drop(row('wire:c'))
    expect(onReorder).not.toHaveBeenCalled()

    list.update({ items })
    expect(rootKeys()).toEqual(['wire:a', 'wire:b', 'wire:c'])
    fireEvent.drop(row('wire:a'))
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('keeps focus on the same grip node when its row moves', () => {
    const onReorder = vi.fn()
    renderInApp(
      <OwningSurface
        initialItems={[member('alpha'), member('bravo'), member('charlie')]}
        onReorder={onReorder}
      />,
    )
    const alphaGrip = grip('member:alpha')
    alphaGrip.focus()

    fireEvent.keyDown(alphaGrip, { key: 'ArrowDown' })
    expect(onReorder).toHaveBeenLastCalledWith('members', ['bravo', 'alpha', 'charlie'])
    expect(rootKeys()).toEqual(['member:bravo', 'member:alpha', 'member:charlie'])
    expect(grip('member:alpha')).toBe(alphaGrip)
    expect(document.activeElement).toBe(alphaGrip)

    fireEvent.keyDown(alphaGrip, { key: 'ArrowDown' })
    expect(rootKeys()).toEqual(['member:bravo', 'member:charlie', 'member:alpha'])
    expect(document.activeElement).toBe(alphaGrip)

    fireEvent.keyDown(alphaGrip, { key: 'ArrowUp' })
    fireEvent.keyDown(alphaGrip, { key: 'ArrowUp' })
    expect(rootKeys()).toEqual(['member:alpha', 'member:bravo', 'member:charlie'])
    expect(document.activeElement).toBe(alphaGrip)
    expect(onReorder).toHaveBeenCalledTimes(4)
    expect(document.querySelector('.context-list__announcer'))
      .toHaveTextContent(contextMovedAnnouncement('Member alpha', 1, 3))
  })

  it('shows the prospective order immediately and skips the reflow animation under reduced motion', () => {
    const animate = stubSlotLayout()
    const items: ContextItem[] = [positive('a', 'strong'), positive('b', 'strong'), positive('c', 'strong')]
    const list = mountList({ items, onReorder: vi.fn() })

    fireEvent.dragStart(grip('wire:c'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:a'))
    expect(rootKeys()).toEqual(['wire:c', 'wire:a', 'wire:b'])
    expect(animate).toHaveBeenCalled()
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: expect.stringMatching(/^translateY\(-?\d+(\.\d+)?px\)$/) },
      { transform: 'translateY(0)' },
    ])
    fireEvent.dragEnd(grip('wire:c'))
    expect(rootKeys()).toEqual(['wire:a', 'wire:b', 'wire:c'])

    animate.mockClear()
    document.documentElement.dataset.reducedMotion = 'true'
    list.update({ items: [...items] })
    fireEvent.dragStart(grip('wire:c'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:a'))
    expect(rootKeys()).toEqual(['wire:c', 'wire:a', 'wire:b'])
    dragOverAt(row('wire:b'), 200)
    expect(rootKeys()).toEqual(['wire:a', 'wire:b', 'wire:c'])
    fireEvent.dragOver(row('wire:a'))
    expect(rootKeys()).toEqual(['wire:c', 'wire:a', 'wire:b'])
    expect(animate).not.toHaveBeenCalled()
  })

  it('keeps the floating drag overlay out of the accessibility tree and out of every count', () => {
    const items: ContextItem[] = [
      positive('a', 'strong', { children: [child('indirect', 'upstream')] }),
      positive('b', 'strong'),
      avoid('x'),
    ]
    mountList({ items, onReorder: vi.fn(), onToggleStrength: vi.fn() })
    const buttonsBefore = screen.getAllByRole('button').length
    const listItemsBefore = screen.getAllByRole('listitem').length
    expect(listItemsBefore).toBe(countContextItems(items))

    fireEvent.dragStart(grip('wire:b'), { dataTransfer: dataTransfer() })
    fireEvent.dragOver(row('wire:a'))
    const overlay = document.querySelector<HTMLElement>('.context-drag-overlay')!
    expect(overlay).toHaveAttribute('aria-hidden', 'true')
    expect(overlay).toHaveTextContent('Note b')
    expect(overlay.querySelector('button, a, input, textarea, select, [tabindex]')).toBeNull()
    expect(overlay.querySelector('.context-surface__row-slot')).toBeNull()
    expect(screen.getByRole('list', { name: words.peekTitle }).contains(overlay)).toBe(false)

    expect(screen.getAllByRole('button')).toHaveLength(buttonsBefore)
    expect(screen.getAllByRole('listitem')).toHaveLength(listItemsBefore)
    expect(screen.getAllByRole('button', { name: contextGoToCardLabel('Note b') })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: contextStrengthLabel('Note b') })).toHaveLength(1)
    expect(document.querySelectorAll('.context-surface__row-slot')).toHaveLength(countContextItems(items))
    expect(countContextItems(items)).toBe(4)
  })

  it('renders duplicate card IDs on different wires as independent rows', async () => {
    const user = userEvent.setup()
    const consoleError = vi.spyOn(console, 'error')
    const onToggleStrength = vi.fn()
    const onGoToCard = vi.fn()
    const renderFirst = vi.fn(() => <p>First wire body</p>)
    const renderSecond = vi.fn(() => <p>Second wire body</p>)
    const items: ContextItem[] = [
      positive('w1', 'strong', { cardId: 'shared', title: 'Shared note', renderBody: renderFirst }),
      positive('w2', 'weak', { cardId: 'shared', title: 'Shared note', renderBody: renderSecond }),
    ]
    mountList({ items, onToggleStrength, onGoToCard, expandedKeys: new Set(['wire:w1']) })

    const rows = document.querySelectorAll<HTMLElement>('.context-item[data-card-id="shared"]')
    expect(rows).toHaveLength(2)
    expect(slot('wire:w1')).toHaveAttribute('data-connection-id', 'w1')
    expect(slot('wire:w2')).toHaveAttribute('data-connection-id', 'w2')
    expect(disclosure('wire:w1').getAttribute('aria-controls'))
      .not.toBe(disclosure('wire:w2').getAttribute('aria-controls'))
    expect(disclosure('wire:w1')).toHaveAttribute('aria-expanded', 'true')
    expect(disclosure('wire:w2')).toHaveAttribute('aria-expanded', 'false')
    expect(renderFirst).toHaveBeenCalled()
    expect(renderSecond).not.toHaveBeenCalled()

    const stems = screen.getAllByRole('button', { name: contextStrengthLabel('Shared note') })
    expect(stems).toHaveLength(2)
    await user.click(stems[1]!)
    expect(onToggleStrength).toHaveBeenLastCalledWith('w2', 'strong')
    await user.click(stems[0]!)
    expect(onToggleStrength).toHaveBeenLastCalledWith('w1', 'weak')
    expect(onToggleStrength).toHaveBeenCalledTimes(2)

    for (const action of screen.getAllByRole('button', { name: contextGoToCardLabel('Shared note') })) {
      await user.click(action)
    }
    expect(onGoToCard.mock.calls).toEqual([['shared'], ['shared']])
    expect(consoleError.mock.calls.flat().join(' ')).not.toMatch(/same key/i)
  })

  it('keeps focus inside the modal when the focused row is removed by the owner', () => {
    const items: ContextItem[] = [member('alpha'), member('bravo'), member('charlie')]
    function Surface({ rows }: { rows: readonly ContextItem[] }) {
      return (
        <ModalShell open title={words.groupDetailsTitle} dismissOnBackdrop onDismiss={vi.fn()}>
          <ContextList
            items={rows}
            ariaLabel={words.peekTitle}
            expandedKeys={new Set()}
            onToggleExpanded={vi.fn()}
            onGoToCard={vi.fn()}
            onReorder={vi.fn()}
          />
        </ModalShell>
      )
    }
    const view = renderInApp(<Surface rows={items} />)
    const dialog = screen.getByRole('dialog', { name: words.groupDetailsTitle })
    const target = within(dialog).getByRole('button', { name: contextGoToCardLabel('Member bravo') })
    target.focus()
    expect(document.activeElement).toBe(target)

    view.rerender(
      <OverlayProvider>
        <Surface rows={[items[0]!, items[2]!]} />
      </OverlayProvider>,
    )
    expect(target.isConnected).toBe(false)
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle })).toBe(dialog)
    expect(document.activeElement).not.toBe(document.body)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('keeps focus inside the modal when a focused nested row is deleted via Trash', () => {
    const childRow: ContextChildItem = { ...child('indirect', 'nested-up'), connectionId: 'w-nested' }
    const parentRow = positive('alpha', 'strong', { children: [childRow] })
    function Surface({ rows }: { rows: readonly ContextItem[] }) {
      return (
        <ModalShell open title={words.peekTitle} dismissOnBackdrop onDismiss={vi.fn()}>
          <ContextList
            items={rows}
            ariaLabel={words.peekTitle}
            expandedKeys={new Set()}
            onToggleExpanded={vi.fn()}
            onGoToCard={vi.fn()}
            onDeleteConnection={vi.fn()}
            onReorder={vi.fn()}
          />
        </ModalShell>
      )
    }
    const view = renderInApp(<Surface rows={[parentRow]} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    const trashBtn = within(dialog).getByRole('button', { name: 'Remove connection: Indirect nested-up' })
    trashBtn.focus()
    expect(document.activeElement).toBe(trashBtn)

    view.rerender(
      <OverlayProvider>
        <Surface rows={[positive('alpha', 'strong')]} />
      </OverlayProvider>,
    )
    expect(trashBtn.isConnected).toBe(false)
    expect(document.activeElement).not.toBe(document.body)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('flattens deep nested chains at depth 5 iteratively without overflowing the call stack', () => {
    let deepest: ContextChildItem = child('indirect', 'n-120')
    for (let i = 119; i >= 1; i -= 1) {
      deepest = { ...child('indirect', `n-${i}`), children: [deepest] }
    }
    const root = positive('root', 'strong', { children: [deepest] })
    mountList({ items: [root] })
    expect(document.querySelectorAll('.context-item')).toHaveLength(121)
    expect(row('indirect:n-5').dataset.depth).toBe('5')
    expect(row('indirect:n-6').dataset.depth).toBe('5')
    expect(row('indirect:n-120').dataset.depth).toBe('5')
  })
})
