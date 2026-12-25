import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { RefreshCw, Search, Star, X } from 'lucide-react'
import { cleanModelSlug, isOpenRouterSlug, modelLabel } from '../brain/models'
import {
  catalogDisplayName,
  ensureOpenRouterCatalogFresh,
  formatModelPricing,
  searchOpenRouterModels,
  useOpenRouterCatalog,
  type OpenRouterCatalogModel,
} from '../brain/openRouterCatalog'
import { words } from '../shared/words'
import { StateWord, Tooltip } from './primitives'

export type ModelFilterTab = 'recommended' | 'new' | 'free' | 'all'

type DisplayRow = Readonly<{
  slug: string
  name: string
  price: string
  isCustomAction?: boolean
}>

type DisplaySection = Readonly<{
  id: string
  label: string
  count?: number
  hideHeader?: boolean
  rows: readonly DisplayRow[]
}>

const POPOVER_ALL_LIMIT = 50
const INLINE_ALL_LIMIT = 15

function rowFromSlug(slug: string, byId: ReadonlyMap<string, OpenRouterCatalogModel>): DisplayRow {
  const entry = byId.get(slug)
  return {
    slug,
    name: entry?.name ?? modelLabel(slug),
    price: entry ? formatModelPricing(entry.promptPerMillion, entry.completionPerMillion, entry.isFree) ?? '' : '',
  }
}

export type OpenRouterModelListProps = Readonly<{
  mode: 'popover' | 'settings'
  value: string
  savedModels: readonly string[]
  pinnedModels: readonly string[]
  onSelect: (slug: string) => void
  onTogglePin?: (slug: string) => void
  onDismissEscape?: () => void
  ariaLabel: string
  listboxId?: string
  optionIdPrefix?: string
  searchInputRef?: RefObject<HTMLInputElement | null>
  disabled?: boolean
  resetKey?: number
  beforeFooter?: ReactNode
}>

export function OpenRouterModelList({
  mode,
  value,
  savedModels,
  pinnedModels,
  onSelect,
  onTogglePin,
  onDismissEscape,
  ariaLabel,
  listboxId,
  optionIdPrefix = 'e-model-opt',
  searchInputRef,
  disabled = false,
  resetKey = 0,
  beforeFooter,
}: OpenRouterModelListProps) {
  const catalog = useOpenRouterCatalog()
  const internalSearchRef = useRef<HTMLInputElement>(null)
  const searchRef = searchInputRef ?? internalSearchRef
  const listRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Array<HTMLDivElement | null>>([])
  const rowElMapRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const radioRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const pendingRadioFocusSlugRef = useRef<string | null>(null)
  const scrollAnchorRef = useRef<{ rowKey: string; top: number; container: HTMLElement } | null>(null)
  const shouldScrollActiveRef = useRef(false)

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ModelFilterTab>('recommended')
  const [showAllLibrary, setShowAllLibrary] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [activeScrollRequest, setActiveScrollRequest] = useState(0)
  const [retainedSelectedSlug, setRetainedSelectedSlug] = useState<string | null>(null)
  const [starredAtOpen, setStarredAtOpen] = useState(pinnedModels)

  const requestActiveScroll = () => {
    shouldScrollActiveRef.current = true
    setActiveScrollRequest((count) => count + 1)
  }

  const pinnedSet = useMemo(() => new Set(pinnedModels), [pinnedModels])
  const isPopover = mode === 'popover'
  const optionId = (index: number) => `${optionIdPrefix}-${index}`

  const activeBrowseIds = useMemo(() => {
    if (isPopover) return null
    const browseModels = filter === 'recommended'
      ? catalog.recommended
      : filter === 'new'
        ? catalog.newest
        : filter === 'free'
          ? catalog.free
          : (showAllLibrary ? catalog.models : catalog.models.slice(0, INLINE_ALL_LIMIT))
    return new Set(browseModels.map((model) => model.id))
  }, [catalog.free, catalog.models, catalog.newest, catalog.recommended, filter, isPopover, showAllLibrary])

  useEffect(() => {
    setQuery('')
    setFilter('recommended')
    setShowAllLibrary(false)
    setRetainedSelectedSlug(null)
    setStarredAtOpen(pinnedModels)
    if (isPopover) {
      const topSlugs = value && !pinnedSet.has(value)
        ? [value, ...pinnedModels]
        : [...pinnedModels]
      const idx = topSlugs.indexOf(value)
      requestActiveScroll()
      setActiveIndex(idx >= 0 ? idx : 0)
    } else {
      setActiveIndex(-1)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey])

  useEffect(() => {
    if (isPopover) return
    if (retainedSelectedSlug && (pinnedSet.has(retainedSelectedSlug) || activeBrowseIds?.has(retainedSelectedSlug))) {
      setRetainedSelectedSlug(null)
      return
    }
    if (!retainedSelectedSlug && value && !pinnedSet.has(value) && (!activeBrowseIds || !activeBrowseIds.has(value))) {
      setRetainedSelectedSlug(value)
    }
  }, [activeBrowseIds, isPopover, pinnedSet, retainedSelectedSlug, value])

  const { sections, flatRows, hiddenLibraryCount } = useMemo(() => {
    const trimmed = query.trim()
    const cleanSlug = cleanModelSlug(trimmed)
    const builtSections: DisplaySection[] = []
    let remainingLibraryCount = 0

    const actualPinnedSlugs = Array.from(new Set(pinnedModels)).filter(Boolean)
    const retainedSlug = !isPopover
      && retainedSelectedSlug
      && !pinnedSet.has(retainedSelectedSlug)
      && (!activeBrowseIds || !activeBrowseIds.has(retainedSelectedSlug))
      ? retainedSelectedSlug
      : null
    const searchablePersonalSlugs = Array.from(
      new Set([
        ...actualPinnedSlugs,
        ...savedModels,
        ...(value ? [value] : []),
        ...(retainedSlug ? [retainedSlug] : []),
      ]),
    ).filter(Boolean)

    if (trimmed) {
      const pool = filter === 'new'
        ? catalog.newest
        : filter === 'free'
          ? catalog.free
          : catalog.models
      const matchedCatalog = searchOpenRouterModels(pool, trimmed, catalog.newestIds)
      const matchedIds = new Set(matchedCatalog.map((m) => m.id))
      const rows: DisplayRow[] = []

      if (filter === 'recommended' || filter === 'all') {
        const needle = trimmed.toLowerCase()
        for (const slug of searchablePersonalSlugs) {
          if (matchedIds.has(slug)) continue
          const label = catalogDisplayName(slug, catalog.byId)
          if (slug.toLowerCase().includes(needle) || label.toLowerCase().includes(needle)) {
            rows.push(rowFromSlug(slug, catalog.byId))
            matchedIds.add(slug)
          }
        }
      }

      for (const model of matchedCatalog) {
        rows.push(rowFromSlug(model.id, catalog.byId))
      }

      if (isOpenRouterSlug(cleanSlug)) {
        const literalIndex = rows.findIndex((row) => row.slug === cleanSlug)
        if (literalIndex > 0) {
          const [literalRow] = rows.splice(literalIndex, 1)
          if (literalRow) rows.unshift(literalRow)
        } else if (literalIndex === -1) {
          const lowerClean = cleanSlug.toLowerCase()
          const ciIndex = rows.findIndex((row) => row.slug.toLowerCase() === lowerClean)
          if (ciIndex > 0) {
            const [ciRow] = rows.splice(ciIndex, 1)
            if (ciRow) rows.unshift(ciRow)
          } else if (ciIndex === -1) {
            rows.unshift({
              slug: cleanSlug,
              name: isPopover ? `${words.modelLibraryUseSlug} ${cleanSlug}` : cleanSlug,
              price: isPopover ? '' : words.modelLibraryCustomSlugHint,
              isCustomAction: true,
            })
          }
        }
      }

      if (rows.length > 0) {
        const limit = isPopover ? POPOVER_ALL_LIMIT : INLINE_ALL_LIMIT
        const capped = showAllLibrary ? rows : rows.slice(0, limit)
        remainingLibraryCount = Math.max(0, rows.length - capped.length)
        builtSections.push({
          id: 'matches',
          label: words.modelLibrarySectionResults,
          hideHeader: true,
          rows: capped,
        })
      }
    } else {
      const mine = !isPopover || filter === 'recommended'
      const selectedSlug = value && !pinnedSet.has(value) && (!activeBrowseIds || !activeBrowseIds.has(value))
        ? value
        : retainedSlug
      if (mine && selectedSlug) {
        builtSections.push({
          id: 'selected',
          label: isPopover ? words.modelLibrarySectionInUse : words.selected,
          rows: [rowFromSlug(selectedSlug, catalog.byId)],
        })
      }

      if (mine && actualPinnedSlugs.length > 0) {
        builtSections.push({
          id: 'pinned',
          label: words.modelLibrarySectionPinned,
          count: isPopover ? undefined : actualPinnedSlugs.length,
          rows: actualPinnedSlugs.map((slug) => rowFromSlug(slug, catalog.byId)),
        })
      }

      if (filter === 'recommended') {
        const above = (slug: string) => isPopover
          && (slug === selectedSlug || (starredAtOpen.includes(slug) && pinnedSet.has(slug)))
        const recommendedRows = catalog.recommended.filter(rec => !above(rec.id))
          .map((rec) => rowFromSlug(rec.id, catalog.byId))
        if (recommendedRows.length > 0) {
          builtSections.push({
            id: 'recommended',
            label: words.modelLibrarySectionRecommended,
            count: isPopover ? undefined : recommendedRows.length,
            rows: recommendedRows,
          })
        }
      } else if (filter === 'new') {
        const newRows = catalog.newest
          .map((model) => rowFromSlug(model.id, catalog.byId))
        if (newRows.length > 0) {
          builtSections.push({
            id: 'new',
            label: words.modelLibraryFilterNew,
            count: newRows.length,
            hideHeader: isPopover,
            rows: newRows,
          })
        }
      } else if (filter === 'free') {
        const freeRows = catalog.free
          .map((model) => rowFromSlug(model.id, catalog.byId))
        if (freeRows.length > 0) {
          builtSections.push({
            id: 'free',
            label: words.modelLibraryFilterFree,
            count: freeRows.length,
            hideHeader: isPopover,
            rows: freeRows,
          })
        }
      } else {
        const allModels = catalog.models
        if (allModels.length > 0) {
          const visibleModels = showAllLibrary ? allModels : allModels.slice(0, INLINE_ALL_LIMIT)
          remainingLibraryCount = Math.max(0, allModels.length - visibleModels.length)
          builtSections.push({
            id: 'all',
            label: words.modelLibrarySectionAll,
            count: allModels.length,
            rows: visibleModels.map((m) => rowFromSlug(m.id, catalog.byId)),
          })
        }
      }
    }

    const flat: DisplayRow[] = []
    for (const section of builtSections) {
      for (const row of section.rows) flat.push(row)
    }

    return {
      sections: builtSections,
      flatRows: flat,
      hiddenLibraryCount: remainingLibraryCount,
    }
  }, [activeBrowseIds, catalog.byId, catalog.free, catalog.models, catalog.newest, catalog.newestIds, catalog.recommended, filter, isPopover, pinnedModels, pinnedSet, query, retainedSelectedSlug, savedModels, showAllLibrary, starredAtOpen, value])

  useEffect(() => {
    if (!isPopover) return
    if (flatRows.length === 0) {
      setActiveIndex(-1)
      return
    }
    setActiveIndex((current) => (current >= 0 && current < flatRows.length ? current : 0))
  }, [flatRows.length, isPopover])

  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current
    if (!anchor) return
    scrollAnchorRef.current = null
    if (!anchor.container.isConnected) return
    const target = rowElMapRef.current.get(anchor.rowKey)
    if (!target) return
    const delta = target.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) > 0.5) {
      anchor.container.scrollTop += delta
    }
  }, [pinnedModels, sections, value])

  useEffect(() => {
    if (!isPopover || activeIndex < 0) return
    if (!shouldScrollActiveRef.current) return
    shouldScrollActiveRef.current = false
    rowRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, activeScrollRequest, isPopover])

  useEffect(() => {
    if (isPopover) return
    const targetSlug = pendingRadioFocusSlugRef.current
    if (!targetSlug) return
    pendingRadioFocusSlugRef.current = null
    radioRefs.current.get(targetSlug)?.focus()
  }, [isPopover, value])

  const commitRow = (row: DisplayRow | undefined) => {
    if (!row || disabled) return
    pendingRadioFocusSlugRef.current = null
    onSelect(row.slug)
    if (!isPopover && query.trim()) {
      setQuery('')
      setRetainedSelectedSlug(null)
    }
  }

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation()
      return
    }
    if (isPopover) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        if (flatRows.length > 0) {
          requestActiveScroll()
          setActiveIndex((current) => (current + 1 + flatRows.length) % flatRows.length)
        }
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        if (flatRows.length > 0) {
          requestActiveScroll()
          setActiveIndex((current) => (current - 1 + flatRows.length) % flatRows.length)
        }
        return
      }
      if (event.key === 'Home') {
        event.preventDefault()
        if (flatRows.length > 0) {
          requestActiveScroll()
          setActiveIndex(0)
        }
        return
      }
      if (event.key === 'End') {
        event.preventDefault()
        if (flatRows.length > 0) {
          requestActiveScroll()
          setActiveIndex(flatRows.length - 1)
        }
        return
      }
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      if (isPopover && activeIndex >= 0 && flatRows[activeIndex]) {
        commitRow(flatRows[activeIndex])
      } else {
        const cleanSlug = cleanModelSlug(query)
        if (isOpenRouterSlug(cleanSlug)) {
          if (!isPopover && onTogglePin && !pinnedSet.has(cleanSlug)) {
            onTogglePin(cleanSlug)
            setQuery('')
            setRetainedSelectedSlug(null)
          } else {
            onSelect(cleanSlug)
            if (!isPopover) {
              setQuery('')
              setRetainedSelectedSlug(null)
            }
          }
        }
      }
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (query) {
        scrollAnchorRef.current = null
        setQuery('')
        if (isPopover) {
          if (listRef.current) listRef.current.scrollTop = 0
          requestActiveScroll()
          setActiveIndex(0)
        } else setRetainedSelectedSlug(null)
      } else {
        onDismissEscape?.()
      }
    }
  }

  const filterTabs: ReadonlyArray<{ id: ModelFilterTab; label: string }> = [
    { id: 'recommended', label: words.modelLibraryFilterRecommended },
    { id: 'new', label: words.modelLibraryFilterNew },
    { id: 'free', label: words.modelLibraryFilterFree },
    ...(isPopover ? [] : [{ id: 'all', label: words.modelLibraryFilterAll } as const]),
  ]

  let runningRowIndex = 0
  const renderedRadioSlugs = new Set<string>()
  const primaryRadioRows: DisplayRow[] = []
  if (!isPopover) {
    const seenPrimary = new Set<string>()
    for (const row of flatRows) {
      if (row.isCustomAction || seenPrimary.has(row.slug)) continue
      seenPrimary.add(row.slug)
      primaryRadioRows.push(row)
    }
  }
  const hasSelectedRadio = primaryRadioRows.some((row) => row.slug === value && !row.isCustomAction)
  let runningRadioIndex = 0
  const requestSettingsCatalog = () => {
    if (isPopover || disabled) return
    void ensureOpenRouterCatalogFresh()
  }

  const moveRadioFocus = (targetIndex: number) => {
    const targetRow = primaryRadioRows[targetIndex]
    if (!targetRow || disabled) return
    if (targetRow.slug === value) {
      radioRefs.current.get(targetRow.slug)?.focus()
      return
    }
    pendingRadioFocusSlugRef.current = targetRow.slug
    onSelect(targetRow.slug)
    radioRefs.current.get(targetRow.slug)?.focus()
  }

  const findScrollContainer = (): HTMLElement | null => {
    const list = listRef.current
    if (!list) return null
    if (isPopover) return list
    let parent = list.parentElement
    while (parent) {
      const overflowY = window.getComputedStyle(parent).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') return parent
      parent = parent.parentElement
    }
    return null
  }

  const captureScrollAnchor = (
    section: DisplaySection,
    rowIndexInSection: number,
    removingFromPinned: boolean,
  ) => {
    const container = findScrollContainer()
    if (!container) return
    let anchorRow = section.rows[rowIndexInSection]
    if (removingFromPinned) {
      anchorRow = section.rows[rowIndexInSection + 1] ?? section.rows[rowIndexInSection - 1]
    }
    if (!anchorRow) return
    const rowKey = `${section.id}:${anchorRow.slug}`
    const el = rowElMapRef.current.get(rowKey)
    if (!el) return
    scrollAnchorRef.current = {
      rowKey,
      top: el.getBoundingClientRect().top,
      container,
    }
  }

  const refresh = () => { void ensureOpenRouterCatalogFresh({ force: true }) }
  const empty = !catalog.models.length
  const retry = catalog.status === 'offline' && empty
    ? (isPopover ? words.modelLibraryOffline : words.modelLibrarySettingsOffline)
    : catalog.lastRefreshFailed && !empty ? `OpenRouter · ${words.modelLibraryRefreshFailed}`
      : !isPopover && catalog.status === 'idle' && empty ? 'OpenRouter' : ''

  return (
    <div className={isPopover ? 'e-model-browser e-model-browser--popover' : 'e-model-browser e-model-browser--settings'}>
      <div className={isPopover ? 'e-model-picker__head' : 'e-model-browser__toolbar'}>
        <div className={isPopover ? 'e-model-picker__search-wrap' : 'model-library__search-wrap'}>
          <Search className="e-model-picker__search-icon" aria-hidden="true" />
          <input
            ref={searchRef}
            type="text"
            className="e-model-picker__search"
            aria-label={words.modelLibrarySearchLabel}
            aria-controls={listboxId}
            aria-activedescendant={isPopover && activeIndex >= 0 ? optionId(activeIndex) : undefined}
            placeholder={words.modelLibrarySearchPlaceholder}
            value={query}
            onFocus={requestSettingsCatalog}
            onChange={(event) => {
              const nextQuery = event.target.value
              scrollAnchorRef.current = null
              setQuery(nextQuery)
              setShowAllLibrary(false)
              if (isPopover) {
                if (listRef.current) listRef.current.scrollTop = 0
                requestActiveScroll()
                setActiveIndex(0)
              } else {
                if (!nextQuery.trim()) setRetainedSelectedSlug(null)
                requestSettingsCatalog()
              }
            }}
            onKeyDown={onSearchKeyDown}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
          />
          {query && (
            <button
              type="button"
              className="e-model-picker__icon-btn"
              aria-label={words.modelLibraryClearSearch}
              onClick={() => {
                scrollAnchorRef.current = null
                setQuery('')
                if (isPopover) {
                  if (listRef.current) listRef.current.scrollTop = 0
                  requestActiveScroll()
                  setActiveIndex(0)
                } else setRetainedSelectedSlug(null)
                searchRef.current?.focus()
              }}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="e-model-picker__tabs" role="tablist" aria-label={words.modelLibraryBrowse}>
          {filterTabs.map((tab) => {
            const selectedTab = filter === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selectedTab}
                className={`e-model-picker__tab${selectedTab ? ' is-active' : ''}`}
                onPointerDown={isPopover ? (event) => event.preventDefault() : undefined}
                onClick={() => {
                  scrollAnchorRef.current = null
                  setFilter(tab.id)
                  setShowAllLibrary(false)
                  setRetainedSelectedSlug(null)
                  setActiveIndex(isPopover ? 0 : -1)
                  if (isPopover && listRef.current) listRef.current.scrollTop = 0
                  if (isPopover) searchRef.current?.focus()
                  requestSettingsCatalog()
                }}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>

      <div
        ref={listRef}
        id={listboxId}
        className={isPopover ? 'e-model-picker__list' : 'e-model-browser__list'}
        role={isPopover ? 'listbox' : 'radiogroup'}
        aria-label={ariaLabel}
      >
        {sections.length === 0 ? (
          <div className="e-model-picker__empty t-hint">
            {catalog.status === 'loading' ? words.modelLibraryLoading : words.modelLibraryEmpty}
          </div>
        ) : (
          sections.map((section) => (
            <div key={section.id} className="e-model-picker__section" role="group" aria-label={section.label}>
              {!section.hideHeader && (
                <div className="e-model-picker__section-head">
                  <span className="e-model-picker__section-label">{section.label}</span>
                  {section.count !== undefined && (
                    <span className="e-model-picker__section-count">{section.count}</span>
                  )}
                </div>
              )}
              <div className="e-model-picker__rows">
                {section.rows.map((row, rowIndexInSection) => {
                  const rowIndex = runningRowIndex
                  runningRowIndex += 1
                  const rowKey = `${section.id}:${row.slug}`
                  const isSelected = row.slug === value && !row.isCustomAction
                  const isActive = isPopover && activeIndex === rowIndex
                  const isPinned = pinnedSet.has(row.slug)
                  const canUnpin = !isPinned || pinnedModels.length > 1
                  const pinLabel = !isPinned ? words.modelLibraryPin : canUnpin ? words.modelLibraryUnpin : words.modelRemoveLast
                  const isPrimaryRadio = !isPopover && !row.isCustomAction && !renderedRadioSlugs.has(row.slug)
                  const radioIndex = isPrimaryRadio ? runningRadioIndex : -1
                  if (isPrimaryRadio) {
                    renderedRadioSlugs.add(row.slug)
                    runningRadioIndex += 1
                  }
                  const radioTabIndex = !isPrimaryRadio
                    ? undefined
                    : (isSelected || (!hasSelectedRadio && radioIndex === 0)) ? 0 : -1

                  const title = row.isCustomAction ? row.slug : [row.slug, row.price].filter(Boolean).join(' · ')
                  const content = <>
                    <span className="e-model-row__name">{row.name}</span>
                    {!isPopover && isSelected && <span className="model-default-badge">{words.modelDefault}</span>}
                    <span className="e-model-row__price">{row.price.replace(/ per 1M$/, '')}</span>
                  </>

                  return (
                    <div
                      key={rowKey}
                      ref={(node) => {
                        rowRefs.current[rowIndex] = node
                        if (node) rowElMapRef.current.set(rowKey, node)
                        else rowElMapRef.current.delete(rowKey)
                      }}
                      className="e-model-row"
                      data-active={isActive || undefined}
                      data-selected={isSelected || undefined}
                    >
                      {isPopover ? (
                        <div
                          id={optionId(rowIndex)}
                          className="e-model-row__option"
                          role="option"
                          aria-label={row.name}
                          aria-selected={isSelected}
                          aria-disabled={disabled || undefined}
                          title={title}
                          onPointerDown={(event) => {
                            event.preventDefault()
                            setActiveIndex(rowIndex)
                          }}
                          onClick={() => commitRow(row)}
                        >
                          {content}
                        </div>
                      ) : (
                        <button
                          ref={isPrimaryRadio ? (node) => {
                            if (node) radioRefs.current.set(row.slug, node)
                            else radioRefs.current.delete(row.slug)
                          } : undefined}
                          type="button"
                          id={optionId(rowIndex)}
                          className="e-model-row__option"
                          role={isPrimaryRadio ? 'radio' : undefined}
                          aria-label={row.name}
                          aria-checked={isPrimaryRadio ? isSelected : undefined}
                          aria-pressed={isPrimaryRadio || row.isCustomAction ? undefined : isSelected}
                          tabIndex={radioTabIndex}
                          disabled={disabled}
                          title={title}
                          onClick={() => commitRow(row)}
                          onKeyDown={isPrimaryRadio ? (event) => {
                            if (primaryRadioRows.length === 0) return
                            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
                              event.preventDefault()
                              moveRadioFocus((radioIndex + 1) % primaryRadioRows.length)
                            } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                              event.preventDefault()
                              moveRadioFocus((radioIndex - 1 + primaryRadioRows.length) % primaryRadioRows.length)
                            } else if (event.key === 'Home') {
                              event.preventDefault()
                              moveRadioFocus(0)
                            } else if (event.key === 'End') {
                              event.preventDefault()
                              moveRadioFocus(primaryRadioRows.length - 1)
                            }
                          } : undefined}
                        >
                          {content}
                        </button>
                      )}

                      {onTogglePin && <div className="e-model-row__aside">
                          <Tooltip content={pinLabel}>
                            <button
                              type="button"
                              className={`e-model-row__pin${isPinned ? ' is-pinned' : ''}`}
                              tabIndex={isPopover && !isActive ? -1 : undefined}
                              aria-label={`${pinLabel} ${row.isCustomAction ? row.slug : row.name}`}
                              aria-pressed={isPinned}
                              disabled={disabled || (isPinned && !canUnpin)}
                              onPointerDown={(event) => event.preventDefault()}
                              onClick={(event) => {
                                event.stopPropagation()
                                captureScrollAnchor(section, rowIndexInSection, section.id === 'pinned' && isPinned)
                                onTogglePin(row.slug)
                                if (!isPopover && row.isCustomAction) {
                                  setQuery('')
                                  setRetainedSelectedSlug(null)
                                }
                              }}
                            >
                              <Star aria-hidden="true" />
                            </button>
                          </Tooltip>
                      </div>}
                    </div>
                  )
                })}
              </div>
            </div>
          ))
        )}

        {hiddenLibraryCount > 0 && (
          <button
            type="button"
            className="e-model-picker__more"
            onClick={() => {
              setShowAllLibrary(true)
              if (isPopover) searchRef.current?.focus()
            }}
          >
            {`${isPopover ? words.modelLibraryShowAll : words.modelLibraryShowMore} (${hiddenLibraryCount} ${isPopover ? 'more' : 'remaining'})`}
          </button>
        )}
      </div>

      {beforeFooter}

      {(!isPopover || catalog.status === 'loading' || (catalog.status === 'offline' && !catalog.models.length) || catalog.lastRefreshFailed) &&
      <div className={isPopover ? 'e-model-picker__foot' : 'e-model-browser__foot'}>
        {catalog.status === 'loading' ? (
          <StateWord tone="running">{words.modelLibraryLoading}</StateWord>
        ) : retry ? (
          <>
            <span className="e-model-picker__foot-text">{retry}</span>
            <button
              type="button"
              className="e-model-picker__foot-action"
              disabled={disabled}
              onClick={refresh}
            >
              {catalog.status === 'idle' ? words.modelLibraryLoad : words.modelLibraryRetry}
            </button>
          </>
        ) : (
          <>
            <span className="e-model-picker__foot-text">
              {catalog.models.length > 0
                ? `OpenRouter · ${catalog.models.length} text models`
                : 'OpenRouter'}
            </span>
            <Tooltip content={words.modelLibraryRefresh}>
              <button
                type="button"
                className="e-model-picker__icon-btn"
                aria-label={words.modelLibraryRefresh}
                disabled={disabled}
                onClick={refresh}
              >
                <RefreshCw aria-hidden="true" />
              </button>
            </Tooltip>
          </>
        )}
      </div>}
    </div>
  )
}
