import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { locatorFile } from './cli-mcp.mjs'
import { run } from './world.mjs'

const SOURCE = `using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
static class ScriptedHelper {
  static byte[] Frame(byte[] body) {
    int size = body.Length;
    return new byte[] { (byte)(size >> 24), (byte)(size >> 16), (byte)(size >> 8), (byte)size }.Concat(body).ToArray();
  }
  static string Read(Stream input) {
    byte[] head = new byte[4];
    for (int at = 0; at < 4;) { int got = input.Read(head, at, 4 - at); if (got == 0) return ""; at += got; }
    byte[] body = new byte[(head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]];
    for (int at = 0; at < body.Length;) { int got = input.Read(body, at, body.Length - at); if (got == 0) return ""; at += got; }
    return Encoding.UTF8.GetString(body);
  }
  static int Main() {
    string here = AppDomain.CurrentDomain.BaseDirectory;
    string planFile = Path.Combine(here, "script-plan.txt");
    string[] plan = File.ReadAllLines(planFile);
    if (plan.Length == 0) return 9;
    File.WriteAllLines(planFile, plan.Skip(1).ToArray());
    File.AppendAllText(Path.Combine(here, "script-calls.txt"), plan[0].Split('|')[0] + "\\n");
    string[] step = plan[0].Split('|');
    Stream input = Console.OpenStandardInput(), output = Console.OpenStandardOutput();
    string generation = Regex.Match(Read(input), "\\"generation\\":\\"([^\\"]+)\\"").Groups[1].Value;
    string request = "";
    if (step[1] == "late") {
      byte[] ready = Frame(Encoding.UTF8.GetBytes("{\\"version\\":1,\\"kind\\":\\"ready\\",\\"generation\\":\\"" + generation + "\\"}"));
      output.Write(ready, 0, ready.Length); output.Flush();
      request = Regex.Match(Read(input), "\\"requestId\\":\\"([^\\"]+)\\"").Groups[1].Value;
    }
    byte[] body = Convert.FromBase64String(step[3]);
    if (step[2] == "lose") File.Delete(Encoding.UTF8.GetString(body));
    else if (step[2] == "spoil") File.WriteAllText(Encoding.UTF8.GetString(body), "{");
    else {
      if (step[2] == "frame") body = Frame(Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(body).Replace("%G", generation).Replace("%R", request)));
      if (step[2] == "bytes") body = Frame(body);
      output.Write(body, 0, body.Length); output.Flush();
    }
    if (step[4] == "stay") { while (input.ReadByte() >= 0) { } return 0; }
    return int.Parse(step[4]);
  }
}`

export async function installScriptedHelper(world) {
  await world.cli(['--version'])
  const bin = world.at('host', 'resources', 'bin')
  const helper = path.join(bin, 'eido-profile-live-gateway-helper.exe')
  const at = (name) => path.join(bin, name)
  const source = world.at('files', 'scripted-helper.cs')
  writeFileSync(source, SOURCE)
  renameSync(helper, at('kept-helper.exe'))
  const built = await run(path.join(world.environment.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', `/out:${helper}`, source], { env: world.environment, cwd: world.home })
  if (built.code) throw new Error(`The scripted helper did not build: ${built.stdout}`)
  renameSync(helper, at('scripted-helper.exe'))
  renameSync(at('kept-helper.exe'), helper)
  return {
    use(on) {
      if (on && !existsSync(at('kept-helper.exe'))) { renameSync(helper, at('kept-helper.exe')); renameSync(at('scripted-helper.exe'), helper) }
      if (!on && existsSync(at('kept-helper.exe'))) { renameSync(helper, at('scripted-helper.exe')); renameSync(at('kept-helper.exe'), helper) }
    },
    plan(...steps) {
      rmSync(at('script-calls.txt'), { force: true })
      writeFileSync(at('script-plan.txt'), steps.map(([name, when, kind, body, end]) => [name, when, kind, Buffer.from(body).toString('base64'), end].join('|')).join('\n'))
    },
    calls: () => (existsSync(at('script-calls.txt')) ? readFileSync(at('script-calls.txt'), 'utf8').split('\n').filter(Boolean) : []),
  }
}

export function frame(body) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  const head = Buffer.alloc(4)
  head.writeUInt32BE(bytes.length)
  return Buffer.concat([head, bytes])
}

export function readLocator(world) { return JSON.parse(readFileSync(locatorFile(world), 'utf8')) }

export async function talkToApp(world, pieces, patience = 30_000) {
  const { endpoint, generation } = readLocator(world)
  const child = spawn(world.at('host', 'resources', 'bin', 'eido-profile-live-gateway-helper.exe'), ['--client', endpoint], { env: world.environment, cwd: world.home, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let bytes = Buffer.alloc(0)
  const waiting = []
  const frames = () => {
    const list = []
    for (let at = 0; at + 4 <= bytes.length;) {
      const size = bytes.readUInt32BE(at)
      if (at + 4 + size > bytes.length) break
      list.push(JSON.parse(bytes.subarray(at + 4, at + 4 + size).toString().replaceAll(generation, '<generation>')))
      at += 4 + size
    }
    return list
  }
  let over = false
  const wake = () => { for (const done of waiting.splice(0)) done() }
  child.stdout.on('data', (chunk) => { bytes = Buffer.concat([bytes, chunk]); wake() })
  child.stdin.on('error', () => undefined)
  const ended = new Promise((resolve) => child.once('close', (code) => { over = true; wake(); resolve(code) }))
  const limit = setTimeout(() => child.kill(), patience)
  for (const [index, piece] of pieces.entries()) {
    child.stdin.write(piece)
    while (!over && index < pieces.length - 1 && frames().length <= index) await new Promise((resolve) => waiting.push(resolve))
  }
  const answered = () => frames().length >= pieces.length
  while (!over && !answered()) await new Promise((resolve) => waiting.push(resolve))
  child.stdin.end()
  const code = await ended
  clearTimeout(limit)
  return { code, frames: frames() }
}

export async function liveHelpers(world) {
  const { pid } = world.electron.process()
  const query = `Get-CimInstance Win32_Process -Filter "Name='eido-profile-live-gateway-helper.exe'" | ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }`
  const { stdout } = await run(path.join(world.environment.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', query], { env: process.env })
  const own = stdout.split(/\r?\n/).filter((line) => line.includes(path.basename(world.home))).map((line) => Number(line.split('|')[0]))
  if (!own.length) throw new Error(`The app ${pid} has no gateway helper of its own`)
  return own
}
