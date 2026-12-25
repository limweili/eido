let keyboard = false
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', event => {
    if (/^(?:Tab|Arrow|Home|End|Enter|Escape| $)/.test(event.key)) keyboard = true
  }, true)
  document.addEventListener('pointerdown', () => { keyboard = false }, true)
}

export function focusQuietly(target: HTMLElement, preventScroll = false) {
  const options: FocusOptions & { focusVisible?: boolean } = { preventScroll, focusVisible: keyboard }
  target.focus(options)
}
