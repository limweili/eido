export type CliSkillCommand = Readonly<{ name: string; args: string }>

export function cliSkillQuery(text: string, caret = text.length): string | undefined {
  const token = /^(\s*)\/([A-Za-z0-9_.:-]*)(?=\s|$)/.exec(text)
  if (!token || caret < token[1].length || caret > token[0].length) return undefined
  return token[2]
}

type SearchableSkill = Readonly<{ name: string; description: string; agentLabel?: string }>

export function searchCliSkills<T extends SearchableSkill>(skills: readonly T[], query: string): T[] {
  const normal = (value: string) => value.normalize('NFC').toLocaleLowerCase()
  const wanted = normal(query.trim().replace(/^\/+/, ''))
  if (!wanted || wanted === 'skills') return [...skills]
  const score = (value: string, fuzzy: boolean): number | undefined => {
    const source = normal(value)
    if (source === wanted) return 0
    if (source.startsWith(wanted)) return 2
    const index = source.indexOf(wanted)
    if (index >= 0) return /[\s_.:/-]/.test(source[index - 1]) ? 4 : 6
    if (!fuzzy) return undefined
    let cursor = 0
    for (const char of wanted) {
      cursor = source.indexOf(char, cursor)
      if (cursor < 0) return undefined
      cursor++
    }
    return 100 + cursor - wanted.length
  }
  return skills.map((skill, index) => {
    const name = score(skill.name, true)
    const detail = score(`${skill.description} ${skill.agentLabel ?? ''}`, false)
    return { skill, index, rank: Math.min(name ?? Infinity, detail === undefined ? Infinity : 20 + detail) }
  }).filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ skill }) => skill)
}

export function parseCliSkill(text: string): CliSkillCommand | undefined {
  const match = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { name: match[1], args: (match[2] ?? '').trim() } : undefined
}

export function completeCliSkill(text: string, name: string): string {
  if (!parseCliSkill(`/${name}`)) return text
  const token = /^(\s*)\/[A-Za-z0-9_.:-]*(?=\s|$)([\s\S]*)$/.exec(text)
  if (token) return `${token[1]}/${name}${token[2] || ' '}`
  return `/${name} ${text}`
}
