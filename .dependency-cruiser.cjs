const testCode = [
  '\\.(test|bench|perf|test-helper)\\.[cm]?[jt]sx?$',
  '/fixtures/',
  '[fF]ixtures?\\.[jt]sx?$',
]
const measurementCode = ['^src/performance/', '^src/maintenance/']
const outsideApp = ['^test/', '^scripts/']

const bridgeContracts = '^electron/([A-Za-z]+BridgeContract|linkPreviewContract|runtimeProbeContract|updateVersion)\\.ts$'
const electronPackage = '(^|/)node_modules/electron/|^electron$'
const effectPackage = '(^|/)node_modules/effect/|^effect(/|$)'
const effectEntry = '(^|/)node_modules/effect/dist/index\\.(js|d\\.ts)$'
const screens = '^src/(canvas/|App\\.tsx$|main\\.tsx$)'

const electronMayUse = {
  brain: [
    'agentRunContract',
    'aiProviderTypes',
  ],
  graph: [
    'cardAuthorship',
    'cardIdentityPresets',
    'types',
    'unreadable',
  ],
  mods: [
    'ergonomic',
    'index',
  ],
  persistence: [
    'profileAgentChangeTrail',
    'profileAgentCommandInstallation',
    'profileAgentCommandManifest',
    'profileAgentCommandPlan',
    'profileAgentEvent',
    'profileAgentGateway',
    'profileAgentRunGateway',
    'profileAgentSpatialQuery',
    'profileAssetKernel',
    'profileBuiltInMods',
    'profileGuiProjection',
    'profileGuiSaveScheduler',
    'profileIdeaClosure',
    'profileIdeaIdentityRemap',
    'profileIntentActor',
    'profileLogicalProjection',
    'profileLogicalQuery',
    'profileModRecords',
    'profilePortableArchive',
    'profileProgress',
    'profileResultInspection',
    'profileRevisionKernel',
    'profileRoom',
    'profileServiceContract',
    'profileTransportContract',
    'profileUnreadableRecords',
    'settingsEnvelope',
  ],
  shared: [
    'deepLinks',
    'eidoCliMcpContract',
    'linkPreview',
    'localHtmlPreview',
    'profileReviewPolicy',
    'promiseBoundary',
    'updateWords',
    'words',
  ],
}
const electronMayUsePaths = Object.entries(electronMayUse).map(
  ([folder, files]) => `^src/${folder}/(${files.join('|')})\\.ts$`,
)

module.exports = {
  forbidden: [
    {
      name: 'window-never-imports-node',
      severity: 'error',
      from: { path: '^src/', pathNot: [...testCode, '^src/performance/imageRenditionCandidate\\.ts$'] },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'window-never-imports-electron',
      severity: 'error',
      from: { path: '^src/', pathNot: testCode },
      to: { path: electronPackage },
    },
    {
      name: 'window-reaches-electron-code-only-through-bridge-contracts',
      severity: 'error',
      from: { path: '^src/', pathNot: testCode },
      to: { path: '^electron/', pathNot: bridgeContracts },
    },
    {
      name: 'bridge-contracts-never-import-node',
      severity: 'error',
      from: { path: bridgeContracts },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'bridge-contracts-stay-plain',
      severity: 'error',
      from: { path: bridgeContracts },
      to: { path: ['^electron/', electronPackage, effectPackage], pathNot: bridgeContracts },
    },
    {
      name: 'preload-imports-only-bridge-contracts-and-plain-files',
      severity: 'error',
      from: { path: '^electron/preload\\.ts$' },
      to: { pathNot: [bridgeContracts, electronPackage, '^src/shared/profileReviewPolicy\\.ts$'] },
    },
    {
      name: 'persistence-never-imports-screens-store-or-electron',
      severity: 'error',
      from: { path: '^src/persistence/', pathNot: testCode },
      to: { path: [screens, '^src/ui/', '^src/graph/store(\\.ts$|/)', '^electron/', electronPackage] },
    },
    {
      name: 'graph-and-brain-never-import-screens',
      severity: 'error',
      from: { path: '^src/(graph|brain)/', pathNot: testCode },
      to: { path: screens },
    },
    {
      name: 'electron-uses-only-listed-src-files',
      severity: 'error',
      from: { path: '^electron/', pathNot: testCode },
      to: { path: '^src/', pathNot: electronMayUsePaths },
    },
    {
      name: 'no-effect-subpaths',
      severity: 'error',
      from: {},
      to: { path: effectPackage, pathNot: effectEntry },
    },
    {
      name: 'app-never-imports-tests-fixtures-or-scripts',
      severity: 'error',
      from: { path: '^(src|electron)/', pathNot: [...testCode, ...measurementCode] },
      to: { path: [...testCode, ...outsideApp] },
    },
    {
      name: 'no-runtime-cycles',
      severity: 'error',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only', 'type-import'] } },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.electron.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types'],
    },
  },
}
