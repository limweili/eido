import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AGENT } from './cli-mcp.mjs'
import { run } from './world.mjs'

export function startSession(world, args = AGENT) {
  const child = spawn(process.execPath, [world.at('host', 'resources', 'app', 'dist-electron', 'eido-cli-sea.cjs'), 'mcp', `--eido-profile-proof-root=${world.root}`, ...args], {
    env: { ...world.environment, EIDO_JUDGE_ROLE: 'cli', EIDO_JUDGE_EXEC_PATH: world.at('host', 'resources', 'bin', 'eido.exe') }, cwd: world.home, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const replies = []
  const waiting = []
  let text = ''
  let errors = ''
  child.stdin.on('error', () => undefined)
  child.stderr.on('data', (chunk) => { errors += chunk })
  child.stdout.on('data', (chunk) => {
    text += chunk
    const lines = text.split('\n')
    text = lines.pop()
    for (const line of lines.filter(Boolean)) replies.push(JSON.parse(line))
    for (const { ready, done } of [...waiting]) if (ready()) done()
  })
  const ended = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal, stderr: errors, rest: text })))
  const session = {
    replies, ended, child,
    send(...messages) { for (const message of messages) child.stdin.write(typeof message === 'string' || Buffer.isBuffer(message) ? message : `${JSON.stringify(message)}\n`) },
    async when(ready, what) {
      if (!ready()) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`No MCP reply: ${what}\n${errors}`)), 180_000)
          const entry = { ready, done() { clearTimeout(timer); waiting.splice(waiting.indexOf(entry), 1); resolve() } }
          waiting.push(entry)
        })
      }
    },
    async ask(message) {
      session.send(message)
      await session.when(() => replies.some(({ id }) => id === message.id), JSON.stringify(message).slice(0, 200))
      return replies.find(({ id }) => id === message.id)
    },
    async end() { child.stdin.end(); return ended },
  }
  return session
}

export const said = (reply) => reply.result?.structuredContent ? { ...reply, result: { isError: reply.result.isError, sameText: JSON.stringify(JSON.parse(reply.result.content[0].text)) === JSON.stringify(reply.result.structuredContent), answer: reply.result.structuredContent } } : reply

const FAKE = `const fs = require('node:fs'), path = require('node:path')
const name = path.basename(process.execPath, '.exe'), args = process.argv.slice(2)
const read = (file, other) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return other } }
const state = path.join(__dirname, '..', 'files', 'client-' + name + '.json')
const plan = read(state, {})
fs.appendFileSync(path.join(__dirname, '..', 'files', 'client-calls.jsonl'), JSON.stringify({ name, args, cwd: process.cwd() }) + '\\n')
const say = (text, code = 0) => { (code ? process.stderr : process.stdout).write(text + '\\n'); process.exitCode = code }
const save = () => fs.writeFileSync(state, JSON.stringify(plan))
if (args[0] === 'get') {
  if (plan.getFails) say('The settings file is locked', 1)
  else if (plan.slow) setTimeout(() => undefined, 30000)
  else if (!plan.entry) say('No MCP server found with name: eido', 1)
  else say(plan.entry)
} else if (args[0] === 'remove') {
  if (plan.removeFails) say('Could not remove', 1)
  else { plan.entry = undefined; save(); say('Removed') }
} else if (args[0] === 'add') {
  plan.adds = (plan.adds || 0) + 1
  if (plan.addFails && plan.adds <= plan.addFails) { save(); say('Could not add', 1) }
  else { const at = args.indexOf('--'); plan.entry = plan.afterAdd || ['eido:', '  Scope: User config', '  Status: Connected', '  Type: stdio', '  Command: ' + args[at + 1], '  Args: ' + args.slice(at + 2).join(' ')].join('\\n'); save(); say('Added') }
} else say('What?', 1)
`

const RELAY = `const { spawn } = require('node:child_process'), path = require('node:path')
const root = path.join(__dirname, 'host', 'resources')
process.env.EIDO_JUDGE_ROLE = 'cli'
process.env.EIDO_JUDGE_EXEC_PATH = path.join(root, 'bin', 'eido.exe')
const child = spawn(process.env.JUDGE_NODE || process.execPath, [path.join(root, 'app', 'dist-electron', 'eido-cli-sea.cjs'), 'mcp', ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
child.on('exit', (code) => process.exit(code ?? 1))
`

export function installClient(world, name) {
  const file = world.at('bin', `${name}.exe`)
  try { linkSync(process.execPath, file) } catch { copyFileSync(process.execPath, file) }
}
export function installFakes(world) {
  writeFileSync(world.at('user', 'mcp.js'), FAKE)
  writeFileSync(world.at('mcp.js'), RELAY)
}
export const plan = (world, name, value) => writeFileSync(world.at('files', `client-${name}.json`), JSON.stringify(value))

const LOSSY = `using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
static class LossyHelper {
  static volatile bool greeted;
  static volatile bool asked;
  static int Main(string[] args) {
    string here = AppDomain.CurrentDomain.BaseDirectory;
    string planFile = Path.Combine(here, "helper-plan.txt");
    string[] plan = File.Exists(planFile) ? File.ReadAllLines(planFile) : new string[0];
    string mode = plan.Length > 0 ? plan[0] : "pass";
    File.WriteAllLines(planFile, plan.Skip(1).ToArray());
    File.AppendAllText(Path.Combine(here, "helper-calls.txt"), mode + "\\n");
    Stream input = Console.OpenStandardInput(), output = Console.OpenStandardOutput();
    byte[] block = new byte[65536];
    if (mode.StartsWith("exit ")) return int.Parse(mode.Substring(5));
    if (mode == "silent") { while (input.Read(block, 0, block.Length) > 0) { } return 0; }
    ProcessStartInfo start = new ProcessStartInfo(Path.Combine(here, "real-helper.exe"), string.Join(" ", args.Select(item => "\\"" + item + "\\"").ToArray()));
    start.UseShellExecute = false; start.CreateNoWindow = true; start.RedirectStandardInput = true; start.RedirectStandardOutput = true;
    Process real = Process.Start(start);
    Stream toReal = real.StandardInput.BaseStream, fromReal = real.StandardOutput.BaseStream;
    Thread sending = new Thread(() => {
      byte[] piece = new byte[65536];
      try {
        for (int size; (size = input.Read(piece, 0, piece.Length)) > 0;) {
          if (greeted) { asked = true; if (mode == "tell") File.WriteAllText(Path.Combine(here, "helper-sent.txt"), ""); if (mode == "cut") { real.Kill(); Environment.Exit(1); } }
          toReal.Write(piece, 0, size); toReal.Flush();
        }
        if (mode == "hold") { try { real.Kill(); } catch { } Environment.Exit(0); }
        toReal.Close();
      } catch { }
    });
    sending.IsBackground = true;
    sending.Start();
    for (int size; (size = fromReal.Read(block, 0, block.Length)) > 0;) {
      if (asked && mode == "drop") { try { real.Kill(); } catch { } return 1; }
      if (asked && mode == "hold") continue;
      output.Write(block, 0, size); output.Flush();
      greeted = true;
    }
    if (mode == "hold") Thread.Sleep(Timeout.Infinite);
    real.WaitForExit();
    return real.ExitCode;
  }
}`

export async function installLossyHelper(world) {
  await world.cli(['--version'])
  const bin = world.at('host', 'resources', 'bin')
  const helper = path.join(bin, 'eido-profile-live-gateway-helper.exe')
  const at = (name) => path.join(bin, name)
  const source = world.at('files', 'lossy-helper.cs')
  writeFileSync(source, LOSSY)
  renameSync(helper, at('real-helper.exe'))
  const compiler = path.join(world.environment.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const built = await run(compiler, ['/nologo', `/out:${helper}`, source], { env: world.environment, cwd: world.home })
  if (built.code) throw new Error(`The test helper did not build: ${built.stdout}`)
  let seen = 0
  return {
    plan(modes) { writeFileSync(at('helper-plan.txt'), modes.join('\n')) },
    calls() { const list = readFileSync(at('helper-calls.txt'), 'utf8').split('\n').filter(Boolean); const fresh = list.slice(seen); seen = list.length; return fresh },
    hurry(on) { writeFileSync(world.at('state', 'timers.json'), JSON.stringify(on ? { 5000: 1500, 30_000: 6000 } : { 5000: 60_000, 30_000: 170_000 })) },
    async sent() {
      const end = performance.now() + 45_000
      while (!existsSync(at('helper-sent.txt'))) { if (performance.now() > end) throw new Error('The CLI never sent its request'); await delay(2) }
      rmSync(at('helper-sent.txt'))
    },
    remove() { rmSync(helper); renameSync(at('real-helper.exe'), helper) },
  }
}
