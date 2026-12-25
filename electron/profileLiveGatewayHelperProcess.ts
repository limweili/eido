import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { Deferred, Effect } from 'effect'
import type { ProfileLiveGatewayHelperTermination } from './profileLiveGatewayNativeHelper'

export type ProfileLiveGatewayHelperProcess = Pick<
  ChildProcessWithoutNullStreams,
  'stdin' | 'stdout' | 'stderr' | 'once' | 'off' | 'kill' | 'exitCode' | 'signalCode'
>

export type SpawnProfileLiveGatewayHelper = (
  helperPath: string,
  args: readonly string[],
) => ProfileLiveGatewayHelperProcess

export const spawnProfileLiveGatewayHelper: SpawnProfileLiveGatewayHelper = (
  helperPath,
  args,
) => spawn(helperPath, [...args], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
})

export function watchProfileLiveGatewayHelper(
  child: ProfileLiveGatewayHelperProcess,
): Deferred.Deferred<ProfileLiveGatewayHelperTermination> {
  const ended = Deferred.makeUnsafe<ProfileLiveGatewayHelperTermination>()
  const finish = (termination: ProfileLiveGatewayHelperTermination): void => {
    child.off('error', onError)
    child.off('exit', onExit)
    Deferred.doneUnsafe(ended, Effect.succeed(termination))
  }
  const onError = (error: Error & { code?: string }): void => finish({
    kind: 'spawn-error',
    ...(error.code === undefined ? {} : { code: error.code }),
  })
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => finish(
    code === null
      ? { kind: 'signal', signal: signal ?? 'unknown' }
      : { kind: 'exit', code },
  )
  if (child.exitCode !== null || child.signalCode !== null) {
    onExit(child.exitCode, child.signalCode)
  } else {
    child.once('error', onError)
    child.once('exit', onExit)
  }
  return ended
}
