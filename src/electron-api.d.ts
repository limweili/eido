import type { InstalledProfileBridge } from '../electron/profileBridgeContract'
import type { InstalledKeychainBridge } from '../electron/keychainBridgeContract'
import type { InstalledLinkPreviewBridge } from '../electron/linkPreviewContract'
import type { InstalledAiHarnessBridge } from '../electron/aiHarnessBridgeContract'
import type { InstalledWorkspacesBridge } from '../electron/workspaceBridgeContract'
import type { InstalledCliSetupBridge } from '../electron/cliSetupBridgeContract'
import type { ConversationStopBridge } from '../electron/conversationStopBridgeContract'
import type { InstalledUpdateBridge } from '../electron/updateBridgeContract'

declare global {
  interface Window {
    readonly eidoDesktop?: true
    readonly eidoProfileReview?: true
    readonly eidoProfile?: InstalledProfileBridge
    readonly eidoKeychain?: InstalledKeychainBridge
    readonly eidoAiHarness?: InstalledAiHarnessBridge
    readonly eidoLinkPreviews?: InstalledLinkPreviewBridge
    readonly eidoWorkspaces?: InstalledWorkspacesBridge
    readonly eidoCliSetup?: InstalledCliSetupBridge
    readonly eidoUpdates?: InstalledUpdateBridge
    readonly eidoClosing?: ConversationStopBridge
  }
}

export {}
