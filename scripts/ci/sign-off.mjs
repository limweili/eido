import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEPENDABOT = { login: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com' }

export function missingSignOff(commits, pullRequestAuthor) {
  return commits.filter(({ email, message }) => {
    if (pullRequestAuthor === DEPENDABOT.login && email === DEPENDABOT.email) return false
    const signed = [...message.matchAll(/^Signed-off-by: .+ <([^<>\s]+)>\s*$/gim)].map((match) => match[1].toLowerCase())
    return !signed.includes(email.toLowerCase())
  })
}

export function readCommits(base, head, cwd = process.cwd()) {
  const result = spawnSync('git', ['log', '--no-merges', '-z', '--format=%H%n%ae%n%B', `${base}..${head}`], { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git log failed: ${result.stderr}`)
  return result.stdout.split('\0').filter(Boolean).map((entry) => {
    const [id, email, ...message] = entry.split('\n')
    return { id, email, message: message.join('\n') }
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [base, head] = process.argv.slice(2)
  if (![base, head].every((id) => /^[0-9a-f]{40}$/.test(id ?? ''))) throw new Error('Usage: node scripts/ci/sign-off.mjs <base commit> <head commit>')
  const commits = readCommits(base, head)
  const missing = missingSignOff(commits, process.env.PULL_REQUEST_AUTHOR)
  for (const { id, message } of missing) console.error(`No sign-off from its author: ${id.slice(0, 10)} ${message.split('\n')[0]}`)
  if (missing.length) console.error('CONTRIBUTING.md says what the sign-off means and how to add it.')
  else console.log('Each commit has a sign-off.')
  process.exitCode = missing.length ? 1 : 0
}
