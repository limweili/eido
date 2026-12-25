export const FOLLOW_UP_INPUT_LIMITS = {
  maxInputs: 50,
  maxTextLength: 120_000,
  maxTitleLength: 1_000,
  maxIdentityLength: 512,
  maxAssets: 20,
  maxAssetNameLength: 1_000,
  maxMimeTypeLength: 255,
  maxAssetDataUrlLength: 20 * 1024 * 1024,
  maxTotalAssetDataUrlLength: 20 * 1024 * 1024,
} as const
