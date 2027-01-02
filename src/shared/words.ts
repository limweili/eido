import type { WebToolErrorCode } from '../brain/linkup'
import type { EidoCliMcpTestResult } from './eidoCliMcpContract'
export const words = {
  none: 'None',
  choice: 'Choice',

  cliModelsLoading: 'Getting the latest models…',
  cliSkillSolo: 'Choose a skill from the / list for one agent.',
  cliFolderUnavailable: 'Check the folders at the top of this Board.',
  cliSkillsLabel: 'Installed skills',
  cliSkillsDesktop: 'Installed skills are available in the desktop app.',
  cliSkillsFailed: 'Could not read installed skills. Reopen this picker to try again.',
  cliSkillsReading: 'Reading installed skills',
  cliSkillsNoMatch: 'No matching installed skills.',
  cliSkillsEmpty: 'No installed skills were found for this CLI and folder.',

  addNote: 'Add note',
  addTitle: 'Title',
  askAi: 'Ask AI',
  addMod: 'Add Mod',
  groupSelection: 'Group',
  toolbox: 'Canvas tools',
  selectedCardActions: 'Selected card actions',
  toolSelect: 'Select',
  toolPan: 'Move',
  spacebar: 'Spacebar',
  toolHighlighter: 'Highlighter',
  ideas: 'Boards',
  topbarActions: 'Top bar actions',
  topbarMoreActions: 'More actions',
  ideaName: 'Board name',
  createIdea: 'Create',
  creatingIdea: 'Creating',
  renameIdea: 'Rename',
  duplicateIdea: 'Duplicate',
  loadIdea: 'Open',
  deleteIdea: 'Delete',
  today: 'today',
  yesterday: 'yesterday',
  ideaDeleteConsequence:
    "This deletes its cards, its history and the files AI saved for it. You can't get those files back. Folders you added are not affected.",
  exportIdea: 'Export',
  importIdea: 'Import',
  profileExportDialogTitle: 'Export Eido Profile',
  profileArchiveFileType: 'Eido Profile archive',
  profileImportDialogTitle: 'Import Eido Idea',
  profilePortableDataFileType: 'Eido portable data',
  otherActionRuns: 'Eido was busy with another action. Try again.',
  ideaImportFailed: "Couldn't import that Board. Try another file.",
  board: 'Board',
  boardCanvas: 'Board canvas',
  boardFindPlaceholder: 'Find a board…',
  boardFindLabel: 'Find a board',
  boardFindClear: 'Clear search',
  boardFindEmpty: 'No boards found.',
  newBoard: 'New',
  boardCollectionActions: 'More board actions',
  boardRowActions: 'Board actions',
  boardSortRecent: 'Sort by recent',
  boardSortName: 'Sort by name',
  exportBoard: 'Export board',
  importBoard: 'Import board',
  backupAllBoards: 'Back up all boards',
  backupAllShort: 'Back up all',
  restoreFromBackup: 'Restore from backup',
  restoreBackupTitle: 'Restore from a backup?',
  restoreBackupConsequence:
    'This replaces every board in Eido with the backup you choose. To keep the boards you have now, back up all boards first.',
  restoreBackupConfirm: 'Choose backup',
  restoreBackupFailed: "Couldn't restore that backup. Try another file.",
  restoreEarlierCopy: 'Restore an earlier copy',
  earlierCopiesTitle: 'Restore an earlier copy',
  earlierCopiesHint:
    'Eido makes these copies as you work. Restoring one replaces every board. Your boards as they are now are saved as a copy first.',
  earlierCopiesLoading: 'Checking copies',
  earlierCopiesEmpty: 'No copies to restore yet. Eido makes one when you pause or close the app.',
  earlierCopiesUnavailable: "Couldn't check your copies. Close this and try again.",
  earlierCopyRestoreFailed: "Couldn't restore that copy. Try another one, or close and reopen Eido.",

  save: 'Save',
  saved: 'Saved',
  savedBrowser: 'Saved in browser',
  saving: 'Saving',
  saveFailed: "Couldn't save",
  retrySave: 'Retry',
  retrySaveAction: 'Retry save',
  saveStatusLabel: 'Save status',
  saveStatusHealthyComputer: 'Changes save automatically to this computer.',
  saveStatusHealthyMac: 'Changes save automatically to this Mac.',
  saveStatusHealthyPc: 'Changes save automatically to this PC.',
  saveStatusSaving: 'Writing recent changes. You can keep working.',
  saveStatusFailedTitle: "Couldn't save changes",
  saveStatusFailedHint:
    'Your latest edits are still in this window. Keep it open and try saving again.',
  saveStatusLocationLabel: 'Location',
  saveStatusLastSavedLabel: 'Last saved',
  saveStatusBoardsLabel: 'Boards',
  saveStatusInWindowLabel: 'In this window',
  saveStatusLocationMac: 'This Mac',
  saveStatusLocationPc: 'This PC',
  saveStatusLocationComputer: 'This computer',
  saveStatusLocationBrowser: 'This browser',
  saveStatusJustOpened: 'Just opened',
  browserStorageWarning: 'Saved in this browser for this address only.',

  profileLoadingTitle: 'Opening your Ideas.',
  profileLoadingHint: 'Eido is checking everything before the canvas opens.',
  profileUnavailableTitle: "Eido couldn't open your Ideas.",
  profileUnavailableHint: 'Close Eido and try again.',
  profileNearlyFull: 'Eido is almost full. To make room, delete a Board, or remove pictures and files from Cards. Deleting a Card makes no room.',
  profileFull:
    'Eido has no room for that, so nothing was added. To make room, delete a Board, or remove pictures and files from Cards. Deleting a Card makes no room.',
  profileChangeTooLargeTitle: "Eido couldn't save your last change.",
  profileChangeTooLargeHint:
    'Eido has no room for it. Delete a Board here. Or close Eido, open it again, and remove pictures and files from Cards. Deleting a Card makes no room.',
  boardDeleteForRoomConsequence:
    "This deletes its Cards, its history and the files AI saved for it. You can't undo this. To keep a copy of its Cards and history, back up all Boards first. The files AI saved for it are not in a backup, and you can't get those files back. Folders you added are not affected.",
  backupForRoomRunning: 'Backing up',
  backupForRoomSaved: 'The backup is saved.',
  backupForRoomFailed: "Eido couldn't save a backup. Your Boards are still here.",
  boardDeletedForRoomTitle: 'The Board is deleted.',
  boardDeletedForRoomHint: 'Your last change was not saved. Close Eido and open it again. If there is still no room, Eido stops here again, and you can delete another Board.',
  boardNotDeletedForRoomTitle: "Eido couldn't delete that Board.",
  boardNotDeletedForRoomHint: 'Your last change was not saved. Close Eido, open it again and try again.',
  deletingBoardForRoom: 'Deleting',
  profileRecoveryTitle: 'Your Ideas need repair.',
  profileRecoveryHint: 'Choose an earlier copy, or a backup file you saved, to reopen them.',
  profileRecoveryEmpty: 'No earlier copy is available on this computer.',
  restoreProfile: 'Restore',
  restoringProfile: 'Restoring',
  profileRecoveryFailed: "Couldn't restore that copy. Try another one.",
  startFreshProfileHint: 'You can also begin again. Your current files stay on this computer.',
  startFreshProfile: 'Start fresh with new Ideas',
  startingFreshProfile: 'Starting fresh',
  profileStartFreshFailed: "Couldn't start fresh. Close Eido and try again.",

  emptyTitle: 'Start with a note.',
  emptyHint: 'Write a thought, connect a few, then ask AI to do something with them.',

  notePlaceholder: 'Write a thought…',
  titlePlaceholder: 'Label this area',
  noteSize: 'Text',
  noteSizeSmaller: 'Smaller text',
  noteSizeBigger: 'Bigger text',
  linkDialog: 'Link',
  linkUrl: 'URL',
  linkTitle: 'Title',
  editLink: 'Edit link',
  removeLink: 'Remove link',
  unsupportedLink: "That link type isn't supported.",
  linkPreviewLoading: 'Loading preview',
  openLinkPreview: 'Open',
  retryLinkPreview: 'Retry preview',
  refreshLinkPreview: 'Refresh preview',
  refreshingLinkPreview: 'Refreshing preview',
  removeLinkPreview: 'Remove preview',
  linkPreviewReady: 'Preview ready:',
  linkPreviewUnavailable: 'No preview found. Link address shown instead.',
  openLocalHtmlPreview: 'Open local HTML file',
  renderingLocalHtmlPreview: 'Rendering static preview',
  localHtmlPreviewUnavailable: 'File unavailable',

  cardColour: 'Card colour',
  cardColourFillStyle: 'Fill style',
  cardColourTooltip: 'CARD COLOUR',
  cardColourNoFill: 'No fill',
  cardColourNoFillTooltip: 'NO FILL',
  cardColourSoftFill: 'Soft fill',
  cardColourSoftFillTooltip: 'SOFT FILL',
  cardColourBodyFill: 'Body fill',
  cardColourBodyFillTooltip: 'BODY FILL',
  cardColourPatternFill: 'Pattern fill',
  cardColourPatternFillTooltip: 'PATTERN FILL',
  cardIdentityCharcoal: 'Charcoal',
  cardIdentitySlate: 'Slate',
  cardIdentityOrchid: 'Orchid',
  cardIdentityPurple: 'Purple',
  cardIdentityBlue: 'Blue',
  cardIdentitySky: 'Sky',
  cardIdentityAmber: 'Amber',
  cardIdentityOrange: 'Orange',
  cardIdentityGreen: 'Green',
  cardIdentityMint: 'Mint',
  cardIdentityCoral: 'Coral',
  cardIdentityRed: 'Red',

  boardSearch: 'Search',
  boardSearchLabel: 'Search this Board',
  boardSearchPlaceholder: 'Find words anywhere on this Board…',
  boardSearchCreator: 'Created by',
  boardSearchCreatorAll: 'All',
  boardSearchCreatorAi: 'AI-created',
  boardSearchCreatorUser: 'User-created',
  boardSearchResults: 'Board search results',
  boardSearchPages: 'Board search pages',
  boardSearchResize: 'Resize Search panel',
  sidePreviewResize: 'Resize side panel',
  sidePreviewKeep: 'Keep open',
  sidePreviewKept: 'Kept open. Select to let it close when you click outside',
  boardSearchEmptyTitle: 'Nothing found.',
  boardSearchEmptyHint: 'Try fewer words or a different phrase.',
  previousResults: 'Previous',
  nextResults: 'Next',

  webErrorRateLimited: 'Too many requests just now. Wait a moment and try again.',
  webErrorUnreachable: 'Could not reach the web. Check your connection.',
  webErrorFailed: 'That did not work. Try again.',
  webSource: 'Source',
  webSearchErrorNoKey: 'Web search needs its key. Paste one in Settings.',
  webSearchErrorBadKey: 'That web search key does not work. Check it in Settings.',
  webSearchErrorOutOfCredit: 'The web search key is out of credit. Top up to keep searching.',
  webSearchErrorNoResults: 'The web had nothing for that search.',
  webSearchErrorPageTooLarge: 'That page is too big to read.',
  webSearchErrorPageUnreadable: 'That page could not be read. Try opening it yourself.',
  webSearchErrorUnsupportedContent: 'That address is not a readable page.',

  openRouterWebSearchTitle: 'OpenRouter web search costs extra',
  openRouterWebSearchBody:
    'Without a Linkup key, Web mode uses OpenRouter web search, which adds extra charges on top of model tokens.',
  openRouterWebSearchAdvice:
    'For regular web search, use a coding CLI or add a Linkup key in Settings instead.',
  openRouterWebSearchNeverRemind: 'Never remind me again',
  openRouterWebSearchOpenSettings: 'Open Settings',
  openRouterWebSearchContinue: 'Turn on Web mode',
  openRouterWebSearchRunContinue: 'Continue',
  reachResearchNote:
    'Starts one paid research job that keeps working for minutes once it starts. Choose how deep you want research, and press Run again to confirm.',
  variationResearchNote: 'Starts one paid research job',
  variationResearchConfirm: 'Run variation',
  researchDepthChoiceLabel: 'How deep to look',
  researchDepthS: 'S',
  researchDepthM: 'M',
  researchDepthL: 'L',
  researchDepthXL: 'XL',
  researchDepthSHint: '2-5 min · $0.25',
  researchDepthMHint: '3-5 min · $0.50',
  researchDepthLHint: '5-10 min · $1.50',
  researchDepthXLHint: '10-20 min · $2.50',
  researchResume: 'Resume',
  toolTrailSearched: 'Searched the web',
  toolTrailRead: 'Read a page',
  toolTrailResearched: 'Investigated the web',
  toolTrailUsedTool: 'Used a tool',
  toolTrailTrouble: "A lookup didn't work",
  toolTrailThought: 'Thought it through',
  toolTrailCompacted: 'Conversation recapped',

  wholeBoardSelected: 'Whole Board selected. Copy includes every Card.',
  highlights: 'Highlights',
  highlightsTitle: 'Everything you highlighted, grouped by tag',
  highlightTags: 'Highlight tags',
  highlightTagPlaceholder: 'Search or create tags…',
  highlightPickTag: 'Pick a tag',
  highlightTagCreate: 'Create',
  highlightTagOptions: 'Tag options',
  highlightTagName: 'Tag name',
  highlightTagColor: 'Color',
  highlightColorYellow: 'Yellow',
  highlightColorGreen: 'Green',
  highlightColorBlue: 'Blue',
  highlightColorPink: 'Pink',
  highlightColorOrange: 'Orange',
  highlightColorPurple: 'Purple',
  highlightColorTeal: 'Teal',
  highlightColorRed: 'Red',
  highlightColorBrown: 'Brown',
  highlightColorGray: 'Gray',
  highlightTagBack: 'Back',
  highlightNoTagsHint: 'Drag over any text to highlight it, and your first tag is made for you.',
  highlightHowTo: 'Drag across text to highlight · hover one and tap its × to erase · Esc to finish',
  highlightsEmptyTitle: 'Nothing highlighted yet.',
  highlightsEmptyHint:
    'Pick the highlighter, then drag over any text on a note or result. Everything you mark collects here, grouped by tag.',
  highlightGoToCard: 'Go to card',
  highlightMakeNote: 'Turn into a note',
  highlightRemove: 'Remove highlight',
  highlightSourceGone: 'Card no longer on this board',
  deleteHighlightTag: 'Delete tag',
  deleteHighlightTagTitle: 'Delete this tag?',
  deleteHighlightTagMessage: 'Its highlights will be removed too. The text on your cards stays.',

  askAiHeading: 'Prompt',
  askPromptExpand: 'Expand prompt',
  askPromptCollapse: 'Collapse prompt',
  run: 'Run',
  cancel: 'Cancel',
  runningState: 'Running',
  ready: 'Ready',
  done: 'Done',
  couldntRun: "Couldn't run",
  showWhatAiUsed: 'Context',

  modelLabel: 'Model',

  resultEmpty: 'Run the connected Ask AI card to see a result here.',
  resultFailureNextStep: 'Try again.',
  copy: 'Copy',
  copied: 'Copied',
  turnIntoNote: 'Create note',
  makeVariations: 'Make variations',
  keepThis: 'Keep this',
  kept: 'Kept',
  unkeep: 'Unkeep',
  moreActions: 'More actions',
  resultActions: 'Result actions',
  followUp: 'Follow up',
  followUpAssistant: 'AI',
  followUpPlaceholder: 'Ask a follow-up…',
  followUpStopped: 'Stopped early.',
  followUpFailed: "Couldn't finish.",
  stop: 'Stop',
  sourceChanged: 'Source changed',
  sourceChangedDetail: 'This version may need review.',
  sourceChangedSources: 'Changed sources',
  sourceChangedDeleted: 'Deleted',
  sourceChangedDismiss: 'Dismiss',

  versionContextTitle: 'What AI used',
  versionMadeAt: 'Made',
  versionContextSent: 'Context sent to AI',
  versionContextMissing: "This version's details weren't recorded.",

  conversationHeading: 'What should they talk about?',
  conversationTopicPlaceholder: 'Should we ship on Friday?',
  conversationStyle: 'Style',
  conversationTurns: 'Turns each',
  decreaseConversationTurns: 'Decrease turns',
  increaseConversationTurns: 'Increase turns',
  conversationStyleDebate: 'Debate',
  conversationStyleCritique: 'Critique',
  conversationStyleInterview: 'Interview',
  conversationStyleCollaborate: 'Explore together',
  conversationRun: 'Start',
  conversationCancel: 'Cancel',

  transcriptEmpty: 'Start the connected Conversation to see the exchange here.',
  transcriptStreaming: 'Writing',
  interjectionPlaceholder: 'Add to the conversation…',
  interjectionSend: 'Send',
  continueRun: 'Continue',
  provisionalCanceled: 'Stopped early, kept as a draft.',
  provisionalFailed: 'AI run failed, kept what was written.',
  incompleteText: 'This text is incomplete.',
  newestRunFailedToo: 'The newest run failed too.',
  earlierVersionShown: 'The new version failed, so you see an earlier one.',
  you: 'You',

  ctxConversationTitle: 'Context',
  ctxSettings: 'Conversation settings',
  ctxTopic: 'Topic',
  ctxStyle: 'Style',
  ctxTurns: 'Turns each',
  ctxParticipants: 'Participants',
  ctxParticipantMods: 'Guidance for this participant',
  ctxSharedContext: 'Shared context',
  ctxTopLevelMods: 'Guidance for everyone',
  ctxPerTurn: 'See each turn',
  ctxNoSharedContext: 'No shared context connected.',
  ctxNoMods: 'No top-level guidance.',

  modLibrary: 'Mod library',
  builtIn: 'Built-in',

  groupNamePlaceholder: 'Name this group',
  groupName: 'Name',
  groupDetails: 'Details',
  groupDetailsTitle: 'Group details',
  groupPrompt: 'Compaction prompt',
  groupPromptPlaceholder: 'How should AI compact this group?',
  groupNoMembers: 'No cards in this group.',
  groupKeepsSummary: 'This summary stays in use. The model for compaction can’t read pictures, so it can’t make a new one.',
  groupOnlyImages: 'Not compacted, because the model for compaction can’t read pictures and these Cards hold nothing else.',
  groupAutoCue: 'Compacts automatically when used. Run now to preview.',
  groupReset: 'Reset',
  groupRawPrompt: 'View compaction prompt',
  groupHideRawPrompt: 'Hide compaction prompt',
  groupChosenVersion: 'Chosen',
  groupIncompleteVersion: 'Incomplete',
  groupItemSingular: 'card',
  groupItemPlural: 'cards',
  deleteGroup: 'Delete group',
  deleteGroupConfirm: 'Delete this group? Cards inside will remain on the canvas but lose their grouping.',
  notInGroup: 'No group',
  dragToRearrange: 'Drag to rearrange',
  cardKindNote: 'Note',
  cardKindAskAi: 'Ask AI',
  cardKindResult: 'Result',
  cardKindMod: 'Mod',
  cardKindGroup: 'Group',
  cardKindConversation: 'Conversation',
  cardKindTitle: 'Title',

  connectionTitle: 'Connection',
  strength: 'Strength',
  strong: 'Strong',
  weak: 'Light',
  groupMode: 'Group',
  groupFull: 'Full',
  groupCompress: 'Compact',
  groupShares: 'Compaction',
  groupCompactionAuto: 'Auto',
  groupCompactionAlways: 'Always',
  useAs: 'Connection',
  helps: 'Helps',
  pushesAgainst: 'Avoid',
  connectionReason: 'Reason',
  connectionReasonPlaceholder: 'Why avoid this?',
  askRoomFull: 'Up to 8 AIs per room',
  askRunBusy: 'This card is still running. Try again when it stops.',
  cliInputLater: 'Message not sent. Send it when the AI finishes.',
  cliInputUnconfirmed: 'Couldn’t confirm delivery. Check the reply before sending again.',
  askStopping: 'Stopping',
  deleteConnection: 'Remove connection',

  cardTitle: 'Card',
  selected: 'Selected',
  copyCardLink: 'Copy card link',
  cardLinkCopied: 'Card link copied',
  deleteCard: 'Delete',
  duplicateCard: 'Duplicate',
  undo: 'Undo',
  redo: 'Redo',
  undoKeptLaterEdit: 'Nothing changed. What this step changed was edited or deleted later.',
  undoKeptAnswer: 'The answer stays. It also answers an earlier question.',
  redoDidNotAsk: 'The question is back, but the AI was not asked again. Send it again to get an answer.',
  duplicateWithConnections: 'Duplicate + connections',
  bringForward: 'Bring forward',
  sendBackward: 'Send back',
  backToPreviousView: 'Back',
  cardLinkMissingCard: "That card isn't in this Idea anymore.",
  cardLinkMissingIdea: "Couldn't find that Idea.",

  attachedImages: 'Attached images',
  attachedPreviews: 'Attached previews',
  removeAsset: 'Remove asset',
  assetUnavailable: 'No longer available',

  unreadableCard: 'Unreadable card',
  cardUnsupported: 'This card is no longer supported.',
  cardDamaged: "This card's data is no longer available.",
  convertToNote: 'Convert to note',
  removeCard: 'Remove card',
  unreadableOnBoard: "Some of this Board can't be shown",
  unreadableOnBoardHint: "Eido couldn't read this. It stays with the Board and comes back if a later version can read it.",
  removeUnreadable: 'Remove from Board',
  removeUnreadableTitle: 'Remove what Eido couldn\'t read?',
  removeUnreadableConfirm: "It leaves this Board for good, even if a later version could read it. Nothing else changes.",
  nothingRecovered: "Eido couldn't read any text or files from the original card.",
  leftOutOfContext: 'Left out',
  partlyLeftOutOfContext: 'Partly left out',
  imageGallery: 'Images',
  previousImage: 'Previous',
  nextImage: 'Next',
  removeImage: 'Remove',
  close: 'Close',

  peekTitle: 'Context',
  peekBoardGuidance: 'Board guidance',
  peekEmptyChip: 'Empty',
  peekShowMore: 'Show more',
  peekShowLess: 'Show less',
  peekRawLabel: 'Instruction text',
  versionSnapshotChip: 'Snapshot',
  versionAgentChip: 'Agent',
  versionChangedSince: 'Changed since',
  peekAvoid: 'Avoid',
  peekModifiers: 'Mods',
  peekOverview: 'Overview',
  peekView: 'Context view',
  peekSpeakers: 'AI',
  peekSpeakerPrompt: 'Speaker prompt',
  peekCurrentHistory: 'Current history',
  contextCopyFailed: 'Couldn’t copy',
  peekTask: 'Task',
  peekNothing: 'No context connected.',
  peekGroupFallback: 'group',
  peekUntitledContext: 'Untitled context',
  peekNoText: 'No text',
  peekNoSummaryYet: 'No summary yet',
  peekEmptyValue: '–',
  peekStatusCompacted: 'Compacted',
  peekStatusPending: 'Pending',
  peekStatusOmitted: 'Omitted',
  peekStatusPartial: 'Partial',

  whatWillRun: 'What will run',
  chainReasonNeverRan: 'No answer yet',
  chainReasonModelChanged: 'Model changed',
  chainReasonInputChanged: 'Input changed',
  chainWebResearchTitle: 'Web research',
  chainWebResearchStepsLabel: 'Web research steps',
  chainWebResearchNote: "Can't be cancelled once started.",
  chainResearchLabel: 'Research',
  chainResearchReused: 'reusing last result',
  chainStepKeptStatus: 'Already up to date, kept',
  chainStepReusedStatus: 'Kept, will not run',

  compactionCompactedMarker: 'Some context was compacted to fit.',
  compactionDroppedMarker: 'Some context was omitted to fit.',
  compactionMarkerBoth: 'Some context was compacted or omitted to fit.',
  compactionPendingMarker: 'Some context will be compacted when this runs.',

  settings: 'Settings',
  settingsClose: 'Save and close settings',
  settingsCategoriesLabel: 'Settings categories',
  settingsGeneralNav: 'General',
  settingsGeneralTitle: 'General',
  settingsGeneralSubtitle: 'Appearance and storage on this device.',
  settingsAiNav: 'Ask AI',
  settingsAiSubtitle: 'Provider, keys, and default models.',
  settingsConnectNav: 'Other apps',
  settingsConnectSubtitle: 'Let an AI tool outside Eido read and edit your Boards through MCP.',
  settingsBoardNav: 'Board',
  settingsBoardTitle: 'Board',
  settingsBoardSubtitle: 'Saved with this Board.',
  settingsDiagnosticsNav: 'Diagnostics',
  settingsDiagnosticsTitle: 'Diagnostics',
  settingsDiagnosticsSubtitle: 'Local inspection tools for this device.',
  settingsAppearanceTitle: 'Appearance',
  themeHint: 'Applies across Eido on this device.',
  settingsStorageTitle: 'Storage',
  settingsStorageLabel: 'Local data',
  settingsStorageDiskHint: 'Boards stay on this computer.',
  settingsStorageBrowserHint: 'Saved in this browser for this address only.',
  settingsStorageLocalValue: 'On this device',
  settingsStorageBrowserValue: 'Browser only',
  systemPromptLabel: 'Guidance for AI',
  systemPromptPlaceholder: "This is about my dog spa idea, please speak to me like an excited puppy…",
  systemPromptHint: 'This guidance is added every time you run something.',
  settingsModelAccessTitle: 'Access',
  settingsHarnessAccessTitle: 'Local CLI',
  settingsWebSearchReminderLabel: 'OpenRouter web search reminder',
  settingsWebSearchReminderHint: 'Ask before turning on Web mode without a Linkup key.',
  reasoningEffortHint: 'Default thinking depth for new runs.',
  settingsWebSearchTitle: 'Web Search',
  settingsWebSearchHint:
    'Without a Linkup key, Web mode uses OpenRouter web search, which adds extra charges on top of model tokens. Use a coding CLI or add a Linkup key instead.',
  themeLabel: 'Theme',
  themeLight: 'Light',
  themeDark: 'Dark',
  themeMatchSystem: 'System',
  settingsBoardInfoTitle: 'Board Info',
  settingsRendererCountersLabel: 'Show counters',
  settingsRendererCountersHint: 'Shows live Board rendering counts. Eido only reads them while this is on.',
  settingsWireRecordLabel: 'Record run requests',
  settingsWireRecordHint:
    'Keeps a short record of every request a run makes: what was declared, called, and answered. It stays in memory on this device, is never saved with the Board, and is gone when Eido closes.',
  wireRecordEmptyHint: 'Nothing recorded yet. Run a card and every request it makes lands here.',
  wireRecordClear: 'Clear',
  wireRecordKindRequest: 'sent',
  wireRecordKindCall: 'call',
  wireRecordKindResult: 'result',
  wireRecordKindFailure: 'failed',
  wireRecordNoTools: 'no tools declared',
  wireRecordToolsLead: 'tools:',
  wireRecordBriefSent: 'brief sent',
  cliMcpRefresh: 'Refresh',
  cliMcpChecking: 'Checking setup',
  cliMcpInspectFailed: 'Eido could not check your setup. Click Refresh to try again.',
  cliMcpPreview: 'Browser preview · Copy the setup details below',
  cliMcpReview: 'Profile review is read-only. You can still copy text and refresh the status.',
  cliMcpTwoSteps: '2 quick steps to connect your AI tool',
  cliMcpOneStep: '1 quick step left to connect your AI tool',
  cliMcpInstallTitle: 'Install the eido command',
  cliMcpInstallHint: 'Lets Claude Code and other terminal tools find Eido on your computer.',
  cliMcpBundledTitle: 'Use the built-in eido command',
  cliMcpBundled: 'Included',
  cliMcpBundledHint: 'Your AI tool can use the command included with the desktop app.',
  cliMcpInstalled: 'Installed',
  cliMcpUpdateAvailable: 'Update available',
  cliMcpNotInstalled: 'Not installed',
  cliMcpConflict: 'Needs attention',
  cliMcpConflictHint: 'Another program uses /usr/local/bin/eido. Check which program owns the file before you rename it.',
  cliMcpDesktopRequired: 'Desktop app required',
  cliMcpBrowserHint: 'Open the Eido desktop app to install the command. You can still copy the commands below.',
  cliMcpDevBuild: 'Dev build',
  cliMcpDevHint: 'This development build cannot install the command. Use the released Eido desktop app.',
  cliMcpInstall: 'Install eido',
  cliMcpUpdate: 'Update eido',
  cliMcpInstalling: 'Installing',
  cliMcpUpdating: 'Updating',
  cliMcpInstallFailed: 'Eido could not install the command. Click Refresh and try again.',
  cliMcpConnectTitle: 'Connect your AI tool',
  cliMcpCodex: 'Codex',
  cliMcpAntigravity: 'Antigravity',
  cliMcpAntigravityCli: 'the Antigravity CLI',
  cliMcpAntigravityReplaces: 'The command below replaces the Eido entry in Antigravity. Custom settings of that entry and comments in the file are lost.',
  cliMcpCursor: 'Cursor',
  cliMcpOther: 'Other MCP',
  cliMcpCursorHint: 'Paste this into Cursor’s MCP settings (~/.cursor/mcp.json).',
  cliMcpOtherHint: 'Add this server to your MCP client.',
  cliMcpReconnect: 'Reconnect',
  cliMcpConnecting: 'Connecting',
  cliMcpConnected: 'Connected',
  cliMcpConnectFailed: 'Eido could not connect. Try the command below in Terminal.',
  cliMcpPowerShell: 'Use PowerShell for this command, not Command Prompt.',
  cliMcpCopyCommand: 'Copy command',
  cliMcpCopyJson: 'Copy JSON',
  cliMcpCopyFailed: 'Select the text and copy it by hand.',
  cliMcpTestTitle: 'Check connection & try it',
  cliMcpCheckSetup: 'Connection failed · Check the steps below',
  cliMcpServerReady: 'Eido is ready · Try the prompt in your AI tool',
  cliMcpTest: 'Test connection',
  cliMcpTesting: 'Testing',
  cliMcpTestFailed: 'Eido could not connect. Check the steps above and try again.',
  cliMcpTryPrompt: 'Try your first prompt',
  cliMcpPrompt: 'Look at my open Eido board and map the main ideas left to right.',
  cliMcpCopyPrompt: 'Copy prompt',
  apiKeyVendor: 'OpenRouter',
  apiKeyLabel: 'OpenRouter key',
  apiKeyHint: 'Lets you use any AI model.',
  apiKeyGet: 'Get an OpenRouter key',
  apiKeyStorageHint: 'Kept on this computer, protected by your operating system. Clear the field to remove it.',
  apiKeyLockedNotice: 'Your saved key is still on this computer, but your operating system would not unlock it this time. AI stays off until it does. Nothing has been lost.',
  linkupKeyVendor: 'Linkup',
  linkupKeyLabel: 'Linkup key',
  linkupKeyHint: 'Optional. Adds direct web search, page reading, and Research mode.',
  linkupKeyGet: 'Get a Linkup key',
  linkupKeyPlaceholder: 'Paste your Linkup key',
  linkupKeyLockedNotice: 'Your saved key is still on this computer, but your operating system would not unlock it this time. Research stays off until it does. Nothing has been lost.',
  aiProviderOpenRouter: 'OpenRouter',
  aiProviderClaudeCode: 'Claude Code',
  aiProviderCodex: 'OpenAI Codex',
  aiProviderAntigravity: 'Google Antigravity',
  reasoningModelOwnedAntigravity: 'Reasoning follows the model you choose in Antigravity.',
  aiProviderLabel: 'Provider',
  localHarnessLoginHint: 'Uses your installed agent harness and your existing login.',
  localHarnessHistoryHint:
    'The CLI can save prompts and tool activity in its own history. Eido keeps a thread reference and attachment copies on this device for follow-ups. References expire after 30 days of inactivity.',
  localHarnessCommandLabel: 'Command',
  localHarnessCommandHint: 'The command name used to start the harness.',
  localHarnessAccessClaudeCode:
    'Claude Code can search the web, change the Board its Card is on and save new files for that Board. Undo reverses its Board changes while the Board is open. Add a folder to let it edit your own files. It asks in the Card before it deletes a Card or Connection, or goes further. On a Board with a read-only folder, it still asks before a delete, and Eido refuses to let it go further.',
  localHarnessAccessCodex:
    'Codex can search the web, change the Board its Card is on and save new files for that Board. Undo reverses its Board changes while the Board is open. Add a folder to let it edit your own files. It runs commands in its own sandbox, without network access, and does not ask first. It asks in the Card before it deletes a Card or Connection, or goes further. On a Board with a read-only folder, it still asks before a delete, and Eido refuses to let it go further.',
  localHarnessAccessAntigravity:
    'Antigravity can search the web, change the Board its Card is on and save new files for that Board. Undo reverses its Board changes while the Board is open. Add a folder to let it edit your own files. It can also write to the temporary folder of your computer without asking. It asks in the Card before it deletes a Card or Connection, or goes further. On a Board with a read-only folder, it cannot change the Board, and Eido refuses to let it go further.',
  settingsSaveAndClose: 'Done',
  settingsSaveFailed: 'Eido could not save your key on this computer. Press Done to try again, or close Settings to leave it unsaved.',
  settingsChainTitle: 'Running cards',
  chainConfirmLabel: 'Confirm before running',
  chainConfirmDecrease: 'Fewer cards before confirming',
  chainConfirmIncrease: 'More cards before confirming',
  settingsCompactionTitle: 'Compaction',
  compactionNever: 'Off',
  compactionNeverHint: 'Keep full text; omit overflow if needed',
  compactionWhenNeeded: 'Auto',
  compactionWhenNeededHint: 'Compact lighter context when needed',
  compactionEager: 'Early',
  compactionEagerHint: 'Compact lighter context to keep more room',

  keyPlaceholder: 'sk-or-…',
  models: 'Models',
  modelsHint: 'Choose the default for new cards.',
  modelDefault: 'Default',
  modelRemove: 'Remove',
  modelRemoveLast: 'Keep at least one model',
  modelAdd: 'Add',
  modelAddHarnessPlaceholder: 'Add model name or alias',
  modelLibrarySearchPlaceholder: 'Search models…',
  modelLibrarySearchLabel: 'Search OpenRouter models',
  modelLibraryClearSearch: 'Clear search',
  modelLibraryRefresh: 'Refresh library',
  modelLibraryLoad: 'Load library',
  modelLibraryRefreshFailed: 'Refresh failed',
  modelLibraryRetry: 'Retry',
  modelLibraryLoading: 'Loading',
  modelLibraryOffline: 'Offline · showing saved models',
  modelLibrarySettingsOffline: 'Offline. Paste any vendor/model slug above to add it, or retry when online.',
  modelLibraryEmpty: 'No matching models. Paste a vendor/model slug to use it directly.',
  modelLibraryCustomSlugHint: 'Custom OpenRouter slug',
  modelLibraryUseSlug: 'Use',
  modelLibraryFilterAll: 'All',
  modelLibraryFilterRecommended: 'Recommended',
  modelLibraryFilterNew: 'New',
  modelLibraryFilterFree: 'Free',
  modelLibrarySectionPinned: 'Starred',
  modelLibrarySectionInUse: 'In use',
  modelLibrarySectionRecommended: 'Recommended',
  modelLibrarySectionAll: 'All models',
  modelLibrarySectionResults: 'Matches',
  modelLibraryPin: 'Star',
  modelLibraryUnpin: 'Remove star',
  modelLibraryBrowse: 'Model library',
  modelLibraryShowMore: 'Show more',
  modelLibraryShowAll: 'Show all',
  modelAddInvalid: 'OpenRouter models look like vendor/model, e.g. openai/gpt-5.6-luna',
  reasoningEffort: 'Reasoning',
  reasoningXHigh: 'Max',
  reasoningVeryHigh: 'XHigh',
  reasoningDeep: 'Deep',
  reasoningHigh: 'High',
  reasoningMedium: 'Medium',
  reasoningLow: 'Low',
  reasoningMinimal: 'Min',
  reasoningNone: 'Off',

  errNoParticipants: 'Connect at least one Ask AI card as a participant.',
  errGroupNotCompacted: 'Could not compact a linked Group, so nothing was sent. Compact the Group, then try again.',
  groupChangedMeanwhile: 'It changed while Eido prepared the request. Try again.',
  groupCompactionStopped: 'It was canceled.',
  groupNeedsCompacting: 'Compact the Group, then try again.',
  chainPlanChanged: 'The Board or its settings changed before this could run. Try again.',
  conversationBoardLeft: 'This stopped because another Board was opened. Run it again.',
  conversationVersionsKept: 'This stopped because another Board was opened. The versions made so far are kept.',
  conversationNotSaved: 'This stopped because Eido could not save the Board. The last words may be missing.',
  conversationProviderChanged: 'The participants, their order, or their AI settings changed. Start a new version to continue.',
  errCouldNotReach: "Couldn't reach AI. Check your key or connection.",
  errNoConnection: "Couldn't reach AI. Check your internet connection.",
  errNoKey: 'Add your OpenRouter key in Settings.',
  errKeyRefused: 'OpenRouter refused your key. Check it in Settings.',
  errRequestBlocked: "OpenRouter blocked this request. Check your key's limits, or try another model.",
  errOutOfCredit: 'Your OpenRouter account or key does not have enough credit for this request. Add credit, then try again.',
  errRateLimited: 'Too many requests. Wait and try again later, or choose another model.',
  errProviderTrouble: 'The AI service had a problem. Try again later, or choose another model.',
  errAnswerCutOff: 'The AI service stopped before it finished. Try again.',
  errConnectionLost: 'The connection was lost before the AI finished. Try again.',
  errEidoClosed: 'Eido closed before the AI finished. Try again.',
  errAnswerSilent: 'Nothing arrived from the AI for 10 minutes, so Eido stopped waiting. Try again.',
  errHarnessBusy: 'This conversation is already running. Wait for it to finish, or stop it and try again.',
  errHarnessAttachments: 'The CLI accepts up to 32 files, 12 MiB each and 24 MiB total after encoding. Try fewer or smaller files.',
  errUnknownSkill: 'This command is unavailable. Choose an installed skill from the slash menu.',
  errWorkspaceUnavailable: 'Check the folders at the top of this Board.',
  errReplayDeclined: 'No new session started. Your draft is still here.',
  errHarnessUnavailable: "Eido couldn't find this AI on your computer. Connect it in Settings.",
  errHarnessPaused: 'This AI is disconnected. Reconnect it in Settings → Ask AI.',
  errHarnessFailed: "This AI couldn't finish. Check your sign-in and the model you chose.",
  errHarnessReadOnly: "Codex couldn't finish. Check your sign-in and the model you chose. For read-only folders, also update Codex, and use Windows 11 24H2 or later with the latest updates.",
  errHarnessRepeating: 'This AI got stuck repeating itself, so Eido stopped it. Try asking again.',
  errHarnessStillRunning: "Eido couldn't stop this AI. It may still be changing files. Restart your computer to stop it.",
  errHarnessIncompatible: "This AI tool's output isn't compatible. Update Eido or use a supported CLI version.",
  errTooLong: 'Too long, reduce and try again.',
  errResearchNotStarted: 'This model did not start a Research run. Try another model or use Web mode.',
  errResearchInterrupted: 'Research started, but Eido lost track of the report. Press Resume to pick it back up without starting a new job.',
  errResearchUncertain: 'Eido could not confirm whether Research started. Check Linkup before trying again.',
  errResearchFailed: 'Research finished without a usable report. Try again or adjust your question.',
  errResearchNoLinkupKey: 'Research mode needs a Linkup key in Settings. Add a key or switch to Web mode.',
  errGeneric: "AI couldn't run. Try again, or choose another model.",

  playback: 'Playback',
  playbackPlay: 'Play',
  playbackPause: 'Pause',
  playbackPlayHint: 'Play · Space',
  playbackPauseHint: 'Pause · Space',
  playbackSpeed: 'Playback speed',
  playbackSpeedDouble: '2×',
  playbackSpeedFive: '5×',
  playbackSpeedTen: '10×',
  playbackScrubHint: 'Drag to scrub. Step through events with ← and →',
  playbackEmptyTitle: 'No timeline yet.',
  playbackEmptyHint: 'Make a few changes, then open Playback to scrub through them.',

  rendererCountersTitle: 'Board performance',
  rendererCountersSamplingHint: 'Updates once a second while this panel is shown.',
  rendererCountersCards: 'Cards',
  rendererCountersResidentRichCards: 'Total Rich Cards',
  rendererCountersLiveCards: 'Live Cards (limit-exempt)',
  rendererCountersPassiveCards: 'Passive Cards',
  rendererCountersOversizePassiveCards: 'Oversized visible',
  rendererCountersTextWeight: 'Text weight',
  rendererCountersBoardTextWeight: 'Board total',
  rendererCountersPassiveTextWeight: 'Passive text weight',
  rendererCountersOversizePassiveTextWeight: 'Oversized weight',
  rendererCountersWeightDemotedCards: 'Demoted Cards',
  rendererCountersWeightBudgetState: 'Budget state',
  rendererCountersWeightWithinLimit: 'Within limit',
  rendererCountersWeightAtLimit: 'At limit',
  rendererCountersWeightOverBudget: 'Over budget',
  rendererCountersScene: 'Scene',
  rendererCountersSceneDerivations: 'Scene derivations',
  rendererCountersMetrics: 'Metrics',
  rendererCountersMetricDerivations: 'Metric derivations',
  rendererCountersMetricVisits: 'Cards visited',
  rendererCountersMetricFullRebuilds: 'Full rebuilds',
  rendererCountersRenditions: 'Renditions',
  rendererCountersRenditionEntries: 'Entries',
  rendererCountersRenditionDecodedBytes: 'Decoded bytes',
  rendererCountersRenditionBytes: 'Derived bytes',
  rendererCountersOf: 'of',
} as const

const webToolFailureKeys: Record<Exclude<WebToolErrorCode, 'canceled'>, keyof typeof words> = {
  'no-key': 'webSearchErrorNoKey',
  'bad-key': 'webSearchErrorBadKey',
  'out-of-credit': 'webSearchErrorOutOfCredit',
  'rate-limited': 'webErrorRateLimited',
  'no-results': 'webSearchErrorNoResults',
  'page-too-large': 'webSearchErrorPageTooLarge',
  'page-unreadable': 'webSearchErrorPageUnreadable',
  'unsupported-content': 'webSearchErrorUnsupportedContent',
  unreachable: 'webErrorUnreachable',
  failed: 'webErrorFailed',
}

export function webToolFailureWordKey(code: string): keyof typeof words {
  const known = Object.prototype.hasOwnProperty.call(webToolFailureKeys, code)
  return known ? webToolFailureKeys[code as Exclude<WebToolErrorCode, 'canceled'>] : 'webErrorFailed'
}

export function webToolFailureLabel(code: string): string {
  const value = words[webToolFailureWordKey(code)]
  return typeof value === 'string' ? value : words.webErrorFailed
}

export function chainConfirmHint(threshold: number): string {
  return threshold === 1
    ? 'Ask before running more than 1 extra card.'
    : `Ask before running more than ${threshold} extra cards.`
}

export function toolTrailSummaryLabel(count: number, running = false, lookups = count): string {
  if (lookups === 0) return running ? 'Working it out' : 'Worked it out'
  const thing = count === 1 ? 'thing' : 'things'
  return running ? `Looking up ${count} ${thing}` : `Looked up ${count} ${thing}`
}

export function toolTrailMoreLabel(remainder: number): string {
  return remainder === 1 ? 'and 1 more' : `and ${remainder} more`
}

export function rendererCounterNumberLabel(value: number) {
  const finite = Number.isFinite(value) ? value : 0
  return Math.max(0, Math.round(finite)).toLocaleString()
}

export function rendererCounterByteLabel(bytes: number) {
  const finite = Number.isFinite(bytes) ? Math.max(0, bytes) : 0
  if (finite < 1024) return `${Math.round(finite)} B`
  if (finite < 1024 * 1024) return `${Math.round(finite / 1024)} KiB`
  return `${(finite / (1024 * 1024)).toFixed(1)} MiB`
}

export const modChromeWords = {
  title: 'Mod title',
  settings: 'Mod settings',
  context: 'Mod context',
  colour: 'Mod colour',
  prompt: 'Prompt',
  stops: 'Stops',
  steps: 'Steps',
  off: 'Off',
  mode: 'Mode',
  name: 'Name',
  options: 'Options',
} as const

export const modGrowWords: Partial<Record<string, string>> = {
  slider: 'Add a slider',
  dial: 'Add a dial',
  count: 'Add a counter',
  switch: 'Add a switch',
  select: 'Add an option',
  order: 'Add an item',
  filter: 'Add a limit',
  mixer: 'Add a channel',
  radar: 'Add an axis',
} as const

export const cardKindLabels = {
  note: words.cardKindNote,
  askAi: words.cardKindAskAi,
  result: words.cardKindResult,
  mod: words.cardKindMod,
  group: words.cardKindGroup,
  conversation: words.cardKindConversation,
  title: words.cardKindTitle,
} as const

export function ideaDeletedLabel(name: string) {
  return `Deleted "${name}".`
}

export function cliMcpReadyLabel(client: string, live: boolean) {
  return `Ready for ${client}${live ? ' · Live board sync active' : ''}`
}

export function cliMcpConnectLabel(client: string) {
  return `Connect ${client}`
}

export function cliMcpMissingClientHint(client: string) {
  return `Install ${client} first, then run this command in Terminal or click Refresh.`
}

export function cliMcpTestLabel({ toolCount, route, latencyMs }: EidoCliMcpTestResult) {
  const tools = `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'} ready`
  const source = route === 'active-owner' ? 'Live sync' : route === 'exclusive-headless-owner' ? 'Local profile' : ''
  return [words.cliMcpConnected, tools, source, `${latencyMs}ms`].filter(Boolean).join(' · ')
}

export function ideaCardCountLabel(count: number) {
  return `${count} ${count === 1 ? words.groupItemSingular : words.groupItemPlural}`
}

export function boardCreateFromSearchLabel(name: string) {
  return `Create "${name}"`
}

export function boardForRoomDetails(when: string, cardCount: number, bytes: number, lastOpen: boolean) {
  const megabytes = Math.round(bytes / (1024 * 1024))
  return [
    when,
    ideaCardCountLabel(cardCount),
    megabytes < 1 ? 'less than 1 MB' : `about ${megabytes} MB`,
    lastOpen && 'last open',
  ].filter(Boolean).join(' · ')
}

export function boardWindowCountLabel(boardCount: number, cardCount: number) {
  const boardWord = boardCount === 1 ? 'board' : 'boards'
  const cardWord = cardCount === 1 ? words.groupItemSingular : words.groupItemPlural
  return `${boardCount} ${boardWord} · ${cardCount} ${cardWord}`
}

export function playbackEventCountLabel(eventIndex: number, eventCount: number) {
  return `Event ${eventIndex} of ${eventCount}`
}

export function resizeCardFrom(corner: string) {
  return `Resize card from ${corner}`
}

export function resizeCardCurrentSize(width: number, height: number) {
  return `Current size ${width} by ${height} pixels. Use arrow keys to resize.`
}

export function setCardColourLabel(name: string) {
  return `Set card colour ${name}`
}

export function setModColourLabel(name: string) {
  return `Set Mod colour ${name}`
}

function shortName(name: string): string {
  const letters: string[] = []
  for (const { segment } of new Intl.Segmenter().segment(name)) {
    letters.push(segment)
    if (letters.length > 60) return `${letters.slice(0, 59).join('').trimEnd()}…`
  }
  return name
}

export function cardChangedMeanwhile(label: string): string {
  return `"${shortName(label)}" changed before this could run. Try again.`
}

export function groupStillNotCompacted(label: string): string {
  return `The Group "${shortName(label)}" has no current compacted version, so nothing was sent.`
}

export function groupNotCompacted(label: string, cause = ''): string {
  return `Could not compact the Group "${shortName(label)}", so nothing was sent.${cause ? ` ${cause}` : ''}`
}

export function contextFit(compacted: number, omitted: number, pending = 0): string {
  const counts = [
    compacted > 0 && `${compacted} compacted`,
    pending > 0 && `${pending} to compact`,
    omitted > 0 && `${omitted} omitted`,
  ].filter(Boolean)
  return counts.length ? `${counts.join(', ')} to fit` : ''
}

export function chatHistoryLabel(name: string, count: number): string {
  return `${name} (${count} ${count === 1 ? 'message' : 'messages'})`
}

export function contextStrengthTooltip(strength: 'strong' | 'weak'): string {
  return strength === 'strong' ? words.strong : words.weak
}

export function contextStrengthLabel(title: string): string {
  return `Strong connection for ${title}`
}

export function contextGoToCardLabel(title: string): string {
  return `Go to card: ${title}`
}

export function contextHeldBackLine(titles: readonly string[]): string {
  return `Held back because another AI has ${titles.length === 1 ? 'it' : 'them'}: ${titles.join(', ')}`
}

export function contextImagesNotSentLine(modelName: string, names: readonly string[]): string {
  return `Not sent, because ${modelName} can’t read pictures: ${names.join(', ')}`
}

export function contextRemoveConnectionLabel(title: string): string {
  return `Remove connection: ${title}`
}

export function contextGroupModeTooltip(mode: 'full' | 'compress'): string {
  return mode === 'compress' ? 'Compacted · Switch to Full' : 'Full · Switch to Compacted'
}

export function contextGroupModeLabel(title: string): string {
  return `Compacted group for ${title}`
}

export function contextMovedAnnouncement(title: string, position: number, total: number): string {
  return `${title}, position ${position} of ${total}`
}

export function partialVersionKept(number: number): string {
  return `Version ${number} has the text that arrived.`
}

export function versionSourceChanges(changed: number, deleted: number): string {
  const count = (n: number) => `${n} ${n === 1 ? 'source' : 'sources'}`
  return [
    changed && `${count(changed)} changed on the board`,
    deleted && `${count(deleted)} deleted`,
  ].filter(Boolean).join(' · ')
}

export function chainSourceChangedLabel(label: string): string {
  return `${label} changed`
}

export function chainRunAllLabel(total: number): string {
  return `Run all ${total}`
}

export function chainConfirmAllLabel(total: number): string {
  return `Confirm all ${total}`
}

export function chainRunPrimaryLabel(runCount: number, reusedCount: number): string {
  if (runCount > 1) return `${words.run} ${runCount}`
  if (reusedCount > 0) return `${words.run} 1`
  return words.run
}

export function chainConfirmRunLabel(runCount: number, reusedCount: number): string {
  if (runCount > 1) return `Confirm ${runCount}`
  if (reusedCount > 0) return 'Confirm 1'
  return 'Confirm'
}

export function chainStepWillRunStatus(stepNumber: number, totalRunning: number): string {
  return `Step ${stepNumber} of ${totalRunning}, will run`
}

export function chainResearchSummaryLabel(paidCount: number, totalUsd: string): string {
  return `${paidCount} paid · ${totalUsd}`
}

export function filesMissingFromExportMessage(count: number): string {
  return count === 1
    ? '1 picture or file is no longer available, so it was left out. Keep any older backup that has it.'
    : `${count} pictures or files are no longer available, so they were left out. Keep any older backup that has them.`
}
