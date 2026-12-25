import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isTrustedDownloadPageUrl } from './updateFeed'
import type { UpdateLog } from './updateLog'
import { isValidUpdateVersion } from './updateVersion'

export const UPDATE_CONSENT_FILE_NAME = 'eido-update-consent.json'
export const UPDATE_FRESHNESS_FILE_NAME = 'eido-update-freshness.json'
export const UPDATE_RECALL_FILE_NAME = 'eido-update-recall.json'
export const UPDATE_ATTEMPT_FILE_NAME = 'eido-update-attempt.json'
export const UPDATE_REMIND_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000
export const UPDATE_FRESHNESS_MAX_FUTURE_SKEW_MS = 7 * 24 * 60 * 60 * 1000

const SCHEMA_VERSION = 1
const ATTEMPT_STAGES = [
  'accepted', 'downloaded', 'verified', 'staged', 'drained', 'handoff_started',
] as const

export type UpdateAttemptStage = (typeof ATTEMPT_STAGES)[number]
export type UpdateAttempt = Readonly<{
  version: string
  stage: UpdateAttemptStage
  downloadPageUrl: string
}>
export type UpdateRecall = Readonly<{
  kind: 'recalled' | 'unsupported-floor'
  runningVersion: string
  latestVersion?: string
  downloadPageUrl: string
}>

export type UpdateDeviceState = Readonly<{
  mayOffer(version: string): boolean
  deferOffer(version: string): void
  acceptPublishedAt(publishedAt: string): boolean
  readRecall(runningVersion: string): UpdateRecall | undefined
  recordRecall(recall: UpdateRecall): void
  clearRecall(): void
  readAttempt(): UpdateAttempt | undefined
  recordAttempt(attempt: UpdateAttempt): void
  clearAttempt(): void
}>

export function createUpdateDeviceState(options: Readonly<{
  userDataRoot: string
  log: UpdateLog
  now?: () => number
}>): UpdateDeviceState {
  const now = options.now ?? Date.now
  const at = (name: string) => path.join(options.userDataRoot, name)

  const read = (name: string): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(readFileSync(at(name), 'utf8')) as unknown
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  const write = (name: string, value: object): void => {
    try {
      writeFileSync(at(name), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    } catch {
      options.log(`EIDO_UPDATE_STATE_NOT_SAVED: ${name}`)
    }
  }
  const remove = (name: string): void => {
    try {
      rmSync(at(name), { force: true })
    } catch {
      options.log(`EIDO_UPDATE_STATE_NOT_CLEARED: ${name}`)
    }
  }
  const isPlausible = (publishedAt: unknown): publishedAt is string =>
    typeof publishedAt === 'string'
    && Date.parse(publishedAt) <= now() + UPDATE_FRESHNESS_MAX_FUTURE_SKEW_MS

  return Object.freeze({
    mayOffer(version) {
      const { schemaVersion, deferredVersion, deferredAtMs } = read(UPDATE_CONSENT_FILE_NAME)
      if (schemaVersion !== SCHEMA_VERSION
        || deferredVersion !== version
        || typeof deferredAtMs !== 'number') return true
      const elapsed = now() - deferredAtMs
      return elapsed < 0 || elapsed >= UPDATE_REMIND_INTERVAL_MS
    },
    deferOffer(version) {
      write(UPDATE_CONSENT_FILE_NAME, {
        schemaVersion: SCHEMA_VERSION,
        deferredVersion: version,
        deferredAtMs: now(),
      })
    },
    acceptPublishedAt(publishedAt) {
      if (!isPlausible(publishedAt)) return false
      const { schemaVersion, lastAcceptedPublishedAt: last } = read(UPDATE_FRESHNESS_FILE_NAME)
      if (schemaVersion === SCHEMA_VERSION
        && isPlausible(last)
        && Date.parse(publishedAt) < Date.parse(last)) return false
      write(UPDATE_FRESHNESS_FILE_NAME, {
        schemaVersion: SCHEMA_VERSION,
        lastAcceptedPublishedAt: publishedAt,
      })
      return true
    },
    readRecall(runningVersion) {
      const { schemaVersion, recall } = read(UPDATE_RECALL_FILE_NAME)
      if (schemaVersion !== SCHEMA_VERSION
        || !isRecord(recall)
        || (recall.kind !== 'recalled' && recall.kind !== 'unsupported-floor')
        || recall.runningVersion !== runningVersion
        || !isTrustedDownloadPageUrl(recall.downloadPageUrl)) return undefined
      return {
        kind: recall.kind,
        runningVersion,
        downloadPageUrl: recall.downloadPageUrl as string,
        ...(isValidUpdateVersion(recall.latestVersion) ? { latestVersion: recall.latestVersion } : {}),
      }
    },
    recordRecall(recall) {
      write(UPDATE_RECALL_FILE_NAME, {
        schemaVersion: SCHEMA_VERSION,
        recall: { ...recall, recordedAt: new Date(now()).toISOString() },
      })
    },
    clearRecall: () => remove(UPDATE_RECALL_FILE_NAME),
    readAttempt() {
      const { version, stage, downloadPageUrl } = read(UPDATE_ATTEMPT_FILE_NAME)
      if (!isValidUpdateVersion(version)
        || !ATTEMPT_STAGES.includes(stage as UpdateAttemptStage)
        || !isTrustedDownloadPageUrl(downloadPageUrl)) return undefined
      return {
        version,
        stage: stage as UpdateAttemptStage,
        downloadPageUrl: downloadPageUrl as string,
      }
    },
    recordAttempt: (attempt) => write(UPDATE_ATTEMPT_FILE_NAME, attempt),
    clearAttempt: () => remove(UPDATE_ATTEMPT_FILE_NAME),
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
