import * as disk from 'node:fs/promises'

const ANSWER_MS = 3_000
const COMPUTERS_AT_ONCE = 3

type Question = Readonly<{ ask(): Promise<boolean>; giveUp(): void }>
type Computer = {
  questions: Question[]
  asking: boolean
  silent: boolean
  record: 'unknown' | 'works' | 'silent'
  deadline?: ReturnType<typeof setTimeout>
}

export class NetworkSilent extends Error {
  override readonly message = 'The network folder did not answer in time'
}

export function createNetworkQueue(answerMs = ANSWER_MS, computersAtOnce = COMPUTERS_AT_ONCE) {
  const computers = new Map<string, Computer>()
  let line: Computer[] = []

  function expectAnswer(computer: Computer) {
    clearTimeout(computer.deadline)
    computer.deadline = setTimeout(() => {
      computer.silent = true
      if (computer.asking) computer.record = 'silent'
      for (const question of computer.questions) question.giveUp()
      computer.questions.length = 1
    }, answerMs)
  }

  async function ask(computer: Computer) {
    computer.asking = true
    if (computer.silent) expectAnswer(computer)
    const answered = await computer.questions[0]!.ask()
    clearTimeout(computer.deadline)
    if (answered) computer.record = 'works'
    computer.asking = computer.silent = false
    computer.questions.shift()
    if (computer.questions.length) joinLine(computer)
    askNext()
  }

  function joinLine(computer: Computer) {
    expectAnswer(computer)
    line.push(computer)
  }

  function mayAsk({ record }: Computer) {
    const busy = [...computers.values()].filter(computer => computer.asking)
    if (record === 'silent' && busy.some(other => other.record === 'silent')) return false
    const unproven = busy.filter(other => other.record !== 'works').length
    return busy.length < computersAtOnce && (record === 'works' || unproven < computersAtOnce - 1)
  }

  function askNext() {
    const next = line.find(mayAsk)
    if (!next) return
    line = line.filter(computer => computer !== next)
    void ask(next)
    askNext()
  }

  return <A>(name: string, call: () => Promise<A>) => new Promise<A>((resolve, reject) => {
    const computer: Computer = computers.get(name) ?? { questions: [], asking: false, silent: false, record: 'unknown' }
    computers.set(name, computer)
    if (computer.silent) return reject(new NetworkSilent())
    computer.questions.push({
      ask: () => call().then(answer => { resolve(answer); return true }, failure => { reject(failure); return false }),
      giveUp: () => reject(new NetworkSilent()),
    })
    if (computer.questions.length === 1) joinLine(computer)
    askNext()
  })
}

export function networkComputer(target: string, platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === 'win32' ? /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?([^\\/]+)/i.exec(target)?.[1]?.toLowerCase() : undefined
}

const queue = createNetworkQueue()

function limited<A>(target: string, call: () => Promise<A>): Promise<A> {
  const computer = networkComputer(target)
  return computer ? queue(computer, call) : call()
}

export const lstat = (target: string) => limited(target, () => disk.lstat(target))
export const realpath = (target: string) => limited(target, () => disk.realpath(target))
export const stat = (target: string, options: { bigint: true }) => limited(target, () => disk.stat(target, options))
