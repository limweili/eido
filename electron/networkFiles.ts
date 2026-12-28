import * as disk from 'node:fs/promises'

const ANSWER_MS = 3_000
const CALLS_AT_ONCE = 3
const CALLS_TO_A_WORKING_COMPUTER = 2
const ANSWERS = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']

type Computer = {
  asking: Set<Question>
  silent: boolean
  record: 'unknown' | 'works' | 'silent'
  deadline?: ReturnType<typeof setTimeout>
}
type Question = Readonly<{ computer: Computer; ask(): Promise<boolean>; giveUp(): void }>

export class NetworkSilent extends Error {
  override readonly message = 'The network folder did not answer'
}

export function createNetworkQueue(answerMs = ANSWER_MS, callsAtOnce = CALLS_AT_ONCE) {
  const computers = new Map<string, Computer>()
  let line: Question[] = []

  function expectAnswer(computer: Computer) {
    computer.deadline = setTimeout(() => {
      computer.silent = true
      if (computer.asking.size) computer.record = 'silent'
      const waiting = line.filter(question => question.computer === computer)
      for (const question of [...computer.asking, ...waiting]) question.giveUp()
      const kept = computer.asking.size ? undefined : waiting[0]
      line = line.filter(question => question.computer !== computer || question === kept)
    }, answerMs)
  }

  async function ask(question: Question) {
    const { computer } = question
    computer.asking.add(question)
    if (computer.silent) expectAnswer(computer)
    const answered = await question.ask()
    computer.asking.delete(question)
    clearTimeout(computer.deadline)
    if (answered) computer.record = 'works'
    if (!computer.asking.size) computer.silent = false
    if (!computer.silent && (computer.asking.size || line.some(other => other.computer === computer))) expectAnswer(computer)
    askNext()
  }

  function mayAsk({ computer }: Question) {
    const others = [...computers.values()]
    const calls = (from: readonly Computer[]) => from.reduce((total, { asking }) => total + asking.size, 0)
    if (calls(others) >= callsAtOnce) return false
    if (computer.record === 'works') return computer.asking.size < CALLS_TO_A_WORKING_COMPUTER
    if (computer.asking.size || calls(others.filter(other => other.record !== 'works')) >= callsAtOnce - 1) return false
    return computer.record !== 'silent' || !calls(others.filter(other => other.record === 'silent'))
  }

  function askNext() {
    const next = line.find(mayAsk)
    if (!next) return
    line = line.filter(question => question !== next)
    void ask(next)
    askNext()
  }

  return <A>(name: string, call: () => Promise<A>) => new Promise<A>((resolve, reject) => {
    const computer: Computer = computers.get(name) ?? { asking: new Set(), silent: false, record: 'unknown' }
    computers.set(name, computer)
    if (computer.silent) return reject(new NetworkSilent())
    if (!computer.asking.size && !line.some(question => question.computer === computer)) expectAnswer(computer)
    line.push({
      computer,
      ask: () => call().then(answer => { resolve(answer); return true }, failure => { reject(failure); return false }),
      giveUp: () => reject(new NetworkSilent()),
    })
    askNext()
  })
}

export function networkComputer(target: string, platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === 'win32' ? /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?(?![?.][\\/])([^\\/]+)/i.exec(target)?.[1]?.toLowerCase() : undefined
}

const queue = createNetworkQueue()

function limited<A>(target: string, call: () => Promise<A>): Promise<A> {
  const computer = networkComputer(target)
  return computer ? queue(computer, call).catch((failure: NodeJS.ErrnoException) => {
    throw ANSWERS.includes(failure.code ?? '') ? failure : new NetworkSilent()
  }) : call()
}

export const lstat = (target: string) => limited(target, () => disk.lstat(target))
export const realpath = (target: string) => limited(target, () => disk.realpath(target))
export const stat = (target: string, options: { bigint: true }) => limited(target, () => disk.stat(target, options))
