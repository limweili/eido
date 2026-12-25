import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useGraph } from '../graph/store'
import { ModKindIcon } from '../mods/ModKindIcon'
import { mountModFaceHost } from '../mods/faces/host'
import { modFaceDefinitionFor } from '../mods/faces/registry'
import type { ModFaceDefinition } from '../mods/faces/types'
import type { Mod, ModKind } from '../mods/model'
import { readModContext } from '../mods/prompt'
import { availableProfileModTemplates } from '../persistence/profileBuiltInMods'
import { words } from '../shared/words'

function navigateModLibrary(event: ReactKeyboardEvent<HTMLElement>) {
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.mod-library-row'))
  const index = rows.findIndex((row) => row === event.target)
  if (index < 0) return

  const last = rows.length - 1
  let next = index
  switch (event.key) {
    case 'Home': next = 0; break
    case 'End': next = last; break
    case 'ArrowRight': next++; break
    case 'ArrowLeft': next--; break
    case 'ArrowDown':
      next += rows[index + 1]?.classList.contains('saved') ? 1 : 2
      break
    case 'ArrowUp':
      next -= rows[index].classList.contains('saved') ? 1 : 2
      break
    default: return
  }
  event.preventDefault()
  event.stopPropagation()
  rows[Math.max(0, Math.min(next, last))]?.focus()
}

function modPromptPreview(mod: Mod): string {
  const context = readModContext(mod)
  const active = context.sentences.find((sentence) => !sentence.mute && sentence.text.trim())?.text.trim()
  return active || context.sentences.find((sentence) => sentence.text.trim())?.text.trim() || context.treatment
}

function ModFacePreview({ mod }: { mod: Mod }) {
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const definition = modFaceDefinitionFor(mod.kind) as ModFaceDefinition<ModKind> | undefined
    if (!definition) return
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: false,
      canEdit: false,
      commit: () => false,
    })
    return () => {
      host.dispose()
      root.replaceChildren()
    }
  }, [mod])

  return (
    <div className="mod-library-preview__stage" data-kind={mod.kind}>
      <div className="mod-library-preview__face" ref={rootRef} />
    </div>
  )
}

export type ModLibraryPickerProps = Readonly<{
  onSelect: (templateId: string) => void
  autoFocusFirst?: boolean
  className?: string
}>

export function ModLibraryPicker({
  onSelect,
  autoFocusFirst = false,
  className,
}: ModLibraryPickerProps) {
  const savedModTemplates = useGraph((s) => s.settings.profileModLibrary)
  const templates = useMemo(
    () => availableProfileModTemplates(savedModTemplates),
    [savedModTemplates],
  )
  const [previewId, setPreviewId] = useState<string>(() => templates[0]?.templateId ?? '')
  const activeTemplate = templates.find((item) => item.templateId === previewId) ?? templates[0]
  const previewLine = useMemo(
    () => (activeTemplate ? modPromptPreview(activeTemplate.mod) : ''),
    [activeTemplate],
  )

  return (
    <section
      className={['mod-library-menu', className].filter(Boolean).join(' ')}
      role="menu"
      aria-label={words.modLibrary}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={navigateModLibrary}
    >
      <div className="mod-library-list">
        {templates.map(({ templateId, mod, builtIn }, index, all) => {
          const label = builtIn ? mod.kind.toUpperCase() : mod.title
          const firstSaved = !builtIn && (index === 0 || all[index - 1]!.builtIn)
          const active = activeTemplate?.templateId === templateId
          return (
            <button
              key={templateId}
              className={`mod-library-row t-label${!builtIn ? ' saved' : ''}${firstSaved ? ' first-saved' : ''}`}
              data-active={active || undefined}
              type="button"
              role="menuitem"
              autoFocus={autoFocusFirst && index === 0}
              onPointerEnter={() => setPreviewId(templateId)}
              onFocus={() => setPreviewId(templateId)}
              onClick={() => onSelect(templateId)}
            >
              <ModKindIcon kind={mod.kind} />
              <span className="mod-library-label">{label}</span>
            </button>
          )
        })}
      </div>

      {activeTemplate && (
        <div className="mod-library-preview" aria-hidden="true">
          <div className="mod-library-preview__card">
            <div className="mod-library-preview__head">
              <span
                className="mod-library-preview__dot"
                style={{ background: activeTemplate.mod.accent }}
              />
              <span className="mod-library-preview__title t-label">
                {activeTemplate.mod.title}
              </span>
              {!activeTemplate.builtIn && (
                <span className="mod-library-preview__kind t-micro">
                  {activeTemplate.mod.kind.toUpperCase()}
                </span>
              )}
            </div>
            <ModFacePreview key={activeTemplate.templateId} mod={activeTemplate.mod} />
          </div>
          {previewLine && (
            <p className="mod-library-preview__prompt t-hint">{previewLine}</p>
          )}
        </div>
      )}
    </section>
  )
}
