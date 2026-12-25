import { forwardRef, useRef, useState, type ComponentPropsWithoutRef } from 'react'
import { Plus } from 'lucide-react'
import { useGraph } from '../../graph/store'
import { words } from '../../shared/words'
import { Popover, Tooltip } from '../../ui/primitives'
import { ModLibraryPicker } from '../ModLibraryPicker'

const Trigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<'button'>>(function Trigger(props, ref) {
  return <Tooltip content={words.addMod}>
    <button ref={ref} type="button" aria-label={words.addMod} {...props}><Plus size={14} aria-hidden="true" /></button>
  </Tooltip>
})

export function AddModButton({ cardId, className }: { cardId: string; className: string }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return <Popover open={open} onOpenChange={setOpen} side="bottom" preferredWidth={556} minPreferredWidth={280}
    returnFocusRef={button}
    trigger={<Trigger ref={button} className={'add-mod-btn ' + className}
      onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} />}>
    <ModLibraryPicker autoFocusFirst onSelect={templateId => {
      setOpen(false)
      const store = useGraph.getState()
      const modId = store.addMod(cardId, templateId)
      if (modId) store.requestCardFocus(modId)
    }} />
  </Popover>
}
