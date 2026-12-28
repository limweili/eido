import { ProfileLogicalProjectionError } from '../src/persistence/profileLogicalProjection'
import { ProfileRevisionCorruptionError } from '../src/persistence/profileRevisionKernel'
import {
  profileServiceFailure,
  ProfileUnsupportedFutureVersionError,
  type ProfileServiceErrorCode,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import { SqliteProfileBlobCorruptionError } from './sqliteProfileBlobStore'
import { SqliteProfileOwnershipCapabilityError } from './sqliteProfileOwnerCapability'
import { ProfileTooLarge } from './sqliteProfileRoom'

export function profileStoreReadFailure(error: unknown): ProfileServiceResult<never> {
  if (error instanceof ProfileUnsupportedFutureVersionError) {
    return profileServiceFailure('unsupported-future-version', {
      supportedVersions: error.supportedVersions,
    })
  }
  return profileServiceFailure(
    error instanceof SqliteProfileOwnershipCapabilityError
      || error instanceof ProfileRevisionCorruptionError
      || error instanceof SqliteProfileBlobCorruptionError
      ? 'corrupt-or-recovery-required'
      : 'internal',
  )
}

export function commitFailure(
  error: unknown,
  currentRevision: number | undefined,
  code = commitFailureCode(error),
): ProfileServiceResult<never> {
  return profileServiceFailure(code, {
    ...(currentRevision === undefined ? {} : { currentRevision }),
    ...(error instanceof ProfileUnsupportedFutureVersionError
      ? { supportedVersions: error.supportedVersions }
      : {}),
  })
}

function commitFailureCode(error: unknown): ProfileServiceErrorCode {
  if (error instanceof ProfileUnsupportedFutureVersionError) return 'unsupported-future-version'
  if (error instanceof ProfileTooLarge) return 'idea-remap-too-large'
  if (error instanceof SqliteProfileBlobCorruptionError
    || error instanceof ProfileRevisionCorruptionError
    || error instanceof ProfileLogicalProjectionError) return 'corrupt-or-recovery-required'
  return isBusyError(error) || error instanceof SqliteProfileOwnershipCapabilityError
    ? 'busy'
    : 'internal'
}

function isBusyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const sqliteError = error as Error & { code?: unknown; errcode?: unknown }
  if (sqliteError.code === 'ERR_SQLITE_BUSY') return true
  return sqliteError.code === 'ERR_SQLITE_ERROR'
    && typeof sqliteError.errcode === 'number'
    && (sqliteError.errcode & 0xff) === 5
}
