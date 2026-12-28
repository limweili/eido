import { ignoreUnclosedQuotes, roomMentions } from '../../brain/roomMentions'

const MENTION = /`[^`]*`|“[^”]*”|(?:"|&quot;).*?(?:"|&quot;)|‘[^’]*’|(?<![^\s([,;:!?*])@([\p{L}\p{N}_-]+)(?=$|[\s)\]},:;!?*…]|\.(?![\p{L}\p{N}_-]))/gu

export function mentionTags(
  text: string, from: readonly string[], to: readonly string[], here: readonly string[], sender?: string,
): string {
  if (!from.length || !text.includes('@')) return ''
  const { targets, all } = roomMentions(text, from.map((name, i) => ({ id: to[i], name })), sender)
  return [...(all ? ['all'] : []), ...targets].map(name => name + '=' + here.indexOf(name)).join(' ')
}

export function splitMentions(text: string, tags: string) {
  const seats = new Map(tags.split(' ').filter(Boolean).map(tag => {
    const at = tag.lastIndexOf('=')
    return [tag.slice(0, at).toLowerCase(), Number(tag.slice(at + 1))] as const
  }))
  const parts: string[] = []
  const colors: (string | undefined)[] = []
  let end = 0
  for (const match of seats.size ? ignoreUnclosedQuotes(text).matchAll(MENTION) : []) {
    const seat = seats.get(match[1]?.toLowerCase())
    if (seat === undefined) continue
    parts.push(text.slice(end, match.index), match[0])
    colors.push(seat < 0 ? undefined : 'var(--e-ai-' + seat + ')')
    end = match.index! + match[0].length
  }
  return { parts: [...parts, text.slice(end)], colors }
}

export function markMentions(html: string, tags: string) {
  if (!tags) return html
  let inside = 0
  return html.split(/(<[^>]+>)/).map((part, i) => {
    if (i % 2) {
      const tag = /^<(\/?)(?:a|code|pre|blockquote)\b/i.exec(part)
      if (tag) inside += tag[1] ? -1 : 1
      return part
    }
    if (inside) return part
    const { parts, colors } = splitMentions(part, tags)
    return parts.map((text, at) => at % 2
      ? '<span class="ask-mention"' + (colors[(at - 1) / 2] ? ' style="--e-ai:' + colors[(at - 1) / 2] + '"' : '') + '>' + text + '</span>'
      : text).join('')
  }).join('')
}
