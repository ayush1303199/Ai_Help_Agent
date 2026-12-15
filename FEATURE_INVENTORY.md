# Feature & Interactive Element Inventory (UI Redesign Baseline)

**Branch:** `ui-redesign`<br>
**Baseline Tag:** `ui-redesign-baseline`<br>
**Rule:** Zero functionality change — every interactive control below must remain present, wired to its exact handler/prop/state, and preserve its disabled/loading/error behavior after any UI redesign.

---

## 1. Global Header & Mode Controls (`src/ui/header/`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| `AI Assistant` mode button | `ModeControls.tsx:21` | `onAppModeChange('assistant')`, `appMode === 'assistant'`, `disabled` | Switches active workspace to AI Assistant mode |
| `Meeting` mode button | `ModeControls.tsx:22` | `onAppModeChange('meeting')`, `appMode === 'meeting'`, `disabled` | Switches active workspace to Meeting Assistant mode |
| `Developer` mode button | `ModeControls.tsx:23` | `onAppModeChange('developer')`, `appMode === 'developer'`, `disabled` | Switches active workspace to Developer (Coding Agent) mode |
| `General` mode button | `ModeControls.tsx:24` | `onAppModeChange('general')`, `appMode === 'general'`, `disabled` | Switches active workspace to General Agent mode |
| `Direct` assistant toggle | `ModeControls.tsx:27` | `onAssistantModeChange('direct')`, `assistantMode === 'direct'` | Uses Direct LLM mode |
| `LangChain` assistant toggle | `ModeControls.tsx:28` | `onAssistantModeChange('langchain')`, `assistantMode === 'langchain'` | Uses LangChain orchestration mode |
| `A-` font scale button | `HeaderActions.tsx:28` | `onChange(Math.max(0.9, value - 0.1))` | Decreases app font scale down to 90% |
| `100%` font reset button | `HeaderActions.tsx:38` | `onChange(1)` | Resets app font scale to 100% |
| `A+` font scale button | `HeaderActions.tsx:47` | `onChange(Math.min(1.2, value + 0.1))` | Increases app font scale up to 120% |
| Transparent overlay button | `HeaderActions.tsx:60` | `onClick`, `visible` | Opens transparent answer overlay window |
| Screen reading toggle | `HeaderActions.tsx:68` | `onClick`, `aria-pressed={enabled}` | Enables/disables screen reading (`Ctrl+Shift+R`) |
| Session context toggle | `HeaderActions.tsx:81` | `onClick`, `aria-expanded={open}` | Opens/closes session context popover/dialog |
| `Configuration` icon button | `HeaderActions.tsx:10` | `onClick` | Opens provider/settings configuration |
| `History` icon button | `HeaderActions.tsx:14` | `onClick` | Opens `ChatHistoryModal` |
| Close session context (`X`) | `HeaderActions.tsx:96` | `onClose` | Closes session context dialog |

---

## 2. AI Assistant Mode (`src/features/assistant/`, `src/features/provider-selection/`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| Provider selector (`assistant`) | `AssistantAgentPage.tsx:157`, `AgentProviderSelect.tsx:24` | `value={providerId}`, `onChange(event.target.value \|\| null)` | Selects active LLM provider or Auto fallback |
| Suggestion chip 1 & 2 | `AssistantAgentWorkspace.tsx:62,65` | `onSuggestion(...)` | Populates/submits starter prompt |
| Copy message button | `AssistantAgentWorkspace.tsx:84` | `onCopyMessage(message.content, ...)` | Copies message markdown/text; disabled if empty |
| Clear chat button | `AssistantAgentWorkspace.tsx:103` | `onClearChat` | Clears current assistant conversation |
| Chat input | `AssistantAgentWorkspace.tsx:109` | `onInputChange(event.target.value)` | Updates draft prompt state |
| Improve draft button | `AssistantAgentWorkspace.tsx:121` | `onImproveDraft`, `disabled={!input.trim() \|\| draftImproving \|\| chatStreaming}` | Enhances prompt draft via AI |
| Send button | `AssistantAgentWorkspace.tsx:124` | `onSend`, `disabled={!input.trim() \|\| chatStreaming \|\| draftImproving}` | Sends prompt and starts streaming answer |
| Read screen button | `ScreenReadingButton.tsx:17` | `onReadScreen` | Captures screen context for analysis |

---

## 3. Meeting Assistant Mode (`src/features/meeting/MeetingAssistantWorkspace.tsx`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| Search saved transcripts input | `MeetingAssistantWorkspace.tsx:124` | `transcriptSearch`, `onTranscriptSearchChange` | Filters saved meeting transcripts |
| Use transcript item | `MeetingAssistantWorkspace.tsx:128` | `onUseTranscript(transcript)` | Loads saved transcript into context |
| Copy transcript button | `MeetingAssistantWorkspace.tsx:131` | `copyTranscript(transcript)` | Copies transcript text |
| Delete transcript button | `MeetingAssistantWorkspace.tsx:134` | `onDeleteTranscript(transcript.id)` | Deletes individual transcript |
| Clear history / confirm / cancel | `MeetingAssistantWorkspace.tsx:147,148,152` | `setConfirmClearHistory`, `onClearHistory` | Clears meeting transcript history with confirmation |
| Meeting prompt input | `MeetingAssistantWorkspace.tsx:241` | `onInputChange` | Updates meeting question input |
| Send meeting message | `MeetingAssistantWorkspace.tsx:253` | `onSendMessage` | Sends question with meeting transcript context |
| Transcription language select | `MeetingAssistantWorkspace.tsx:268` | `onTranscriptionLanguageChange` | Switches meeting transcription language |
| Audio capture controls (Test / Start / Stop / Auto-send) | `MeetingAssistantWorkspace.tsx` | Audio/STT handlers | Starts/stops microphone/system capture & auto-send |

---

## 4. Developer / Coding Agent Mode (`src/features/coding/`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| Chat input (`Ask anything...`) | `CodingAgentWorkspace.tsx:2115` | `onInputChange`, `onSendMessage` | Updates prompt, handles `@` mentions & `Enter` send |
| `Stop` button | `CodingAgentWorkspace.tsx:2120` | `onCancelRequest` (when `streaming`) | Cancels active coding request |
| `Continue investigation` button | `CodingAgentWorkspace.tsx:2125` | `onContinueWorkflow` | Resumes bounded investigation |
| `Copy conversation` button | `CodingAgentWorkspace.tsx:1804` | `copyMessages(messages, 'coding-all')` | Copies full conversation as Markdown |
| `Delete conversation` button | `CodingAgentWorkspace.tsx:1811` | `onRequestDeleteConversation(activeConversationId)` | Deletes active coding conversation |
| `Save checkpoint` button | `CodingAgentWorkspace.tsx:1788` | `handleSaveCheckpoint()` | Saves workspace & conversation checkpoint |
| `Show older messages` button | `CodingAgentWorkspace.tsx:1826` | `setShowAllMessages(true)` | Expands truncated message history |
| Proposal `Accept & Verify` / `Reject` | `InlineProposalActionCard.tsx` | Approval & reject handlers | Approves/applies validated diff or rejects proposal |
| `Advanced` panel (Project tools, Attach path, List/Read/Search, Execution settings, Preferences, Scratchpad) | Removed | Removed | **Removed on user request (Step 5F)** |
| `Diagnostics` / `Live acceptance readiness` UI block | Removed | Removed | **Removed on user request (Step 5G)** |
| Project `"⋮"` menu (`Copy Project Name`, `Show in File Explorer`, `Remove from workspace`) | `CodingAgentWorkspace.tsx` | Clipboard, `showDeveloperProjectInFolder`, `onClearProject` | Copies project name, opens attached folder in Explorer (Electron-only), or detaches workspace after inline confirm |
| Clarification actions | `ClarificationActionCard.tsx` | Clarification option handlers | Submits clarification response |
| Dock collapse / expand | `WorkspaceDock.tsx:90,275,284` | `onToggleCollapse`, `onToggleExpand` | Collapses/expands right workspace dock |
| Dock tab buttons (`home`, `review`, `explorer`, `terminal`, `problems`, `browser`, `preview`, `history`) | `WorkspaceDock.tsx:103-489` | `onSelectTab(...)` | Switches active workspace dock panel |
| Dock terminal tab select / close / delete | `WorkspaceDock.tsx:204,213,262` | `onSelectTerminal`, `onDeleteTerminal` | Manages workspace terminal sessions |
| Dock search form | `WorkspaceDock.tsx:309,321` | `setSearchQuery`, submit | Searches workspace dock items |
| Review diff controls (scope, apply selected hunks, commit form, hunk accept/reject) | `WorkspaceReviewDiffPanel.tsx:351-653` | `setScope`, `onApplySelectedHunks`, `toggleHunkDecision` | Inspects & applies/commits reviewed hunks |
| Problems severity filter / scan / open file | `WorkspaceProblemsPanel.tsx:88-147` | `setSeverityFilter`, `scanWorkspaceProblems`, `onOpenProblemFile` | Filters/scans diagnostics and opens file |
| Debug inspect form & back | `WorkspaceDebugPanel.tsx:55-114` | `onBackToTools`, `handleRunInspect` | Runs DAP/inspector check on file/line/expression |
| Browser & Preview panels (Back, Forward, Reload, Address, Open External, Open Preview) | `WorkspaceBrowserPanel.tsx:539-786`, `WorkspaceBrowserPreviewPanel.tsx:230-252` | `handleBack`, `handleForward`, `handleReload`, `navigateTo`, `openExternal` | Controls embedded browser & localhost preview |
| File viewer Back button | `WorkspaceFileViewerPanel.tsx:436` | `onBackToTools` | Returns from file viewer to tool list |

---

## 5. General Agent Mode (`src/features/general/GeneralAgentWorkspace.tsx`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| Clarification / follow-up input | `GeneralAgentWorkspace.tsx:131` | `onFollowUpChange`, `onRevise` | Updates and submits task refinement |
| `Update plan` / `Send` buttons | `GeneralAgentWorkspace.tsx:126,132` | `onRevise` | Updates or sends refinement |
| `Pause` / `Resume` button | `GeneralAgentWorkspace.tsx:146` | `onTogglePause` | Pauses/resumes running General task |
| `Stop Agent` button | `GeneralAgentWorkspace.tsx:147` | `onStop` | Stops active General task |
| `New task` button | `GeneralAgentWorkspace.tsx:148` | `onNewTask` | Resets for a new General task |

---

## 6. History & Retention (`src/features/history/`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| Close history modal (`X`) | `ChatHistoryModal.tsx:52` | `onClose` | Closes history modal |
| Search conversations input | `ChatHistoryModal.tsx:56` | `onSearchChange` | Filters saved sessions |
| `New chat` / `Copy chat` / `Delete all` | `ChatHistoryModal.tsx:67,68,69` | `onNewChat`, `onCopyChat`, `onDeleteAll` | Creates, copies, or clears sessions |
| Open / Delete session | `ChatHistoryModal.tsx:79,85` | `onOpenSession`, `onDeleteSession` | Opens or deletes a saved session |
| Retention select/input | `HistoryRetentionControl.tsx:39,75` | `onChange` | Updates history retention policy |

---

## 7. Transparent Overlay (`src/Overlay.tsx`)

| Control | File & Line | Handler / Prop / State | Expected Behavior |
|---|---|---|---|
| Expand / Hide / Minimize / Close overlay | `Overlay.tsx:740,743,815,818,822` | `expandOverlay`, `hideOverlay`, `minimizeOverlay`, `closeOverlay` | Controls transparent overlay window state |
| Toggle meeting capture | `Overlay.tsx:777` | `toggleMeetingCapture` | Toggles meeting audio capture from overlay |
| Opacity `-` / `+` buttons | `Overlay.tsx:790,801` | `adjustOpacity(-/+) ` | Adjusts overlay window transparency |
| Auto-hide toggle | `Overlay.tsx:811` | `applyPreferences({ autoHideEnabled })` | Toggles overlay auto-hide |
| Inline overlay search form | `Overlay.tsx:849` | `submitOverlaySearch` | Submits quick query from overlay |
