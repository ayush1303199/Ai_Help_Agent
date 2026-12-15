interface DeveloperInspectedFile {
  path: string;
  lineCount: number;
  byteSize: number;
}

interface DeveloperExploredDirectory {
  path: string;
  entryCount: number;
}

interface DeveloperEngineeringSummary {
  phase: string;
  summary: string;
}

interface GeneralTaskState {
  taskId: string;
  sessionId: string;
  goal: string;
  requirements: string[];
  constraints: string[];
  phase: string;
  currentSite: string | null;
  currentUrl: string | null;
  browserSessionId: string | null;
  pendingAction: {
    actionId: string;
    tool: string;
    args: Record<string, unknown>;
    riskLevel: string;
    target: string;
    preparedAt: string;
    startedAt: string | null;
    confirmedAt: string | null;
    result: { ok: boolean; status: string } | null;
  } | null;
  riskLevel: string;
  confirmationId: string | null;
  authenticationState: string;
  planningStatus: string;
  progressMessage: string;
  trace: {
    taskId: string;
    phase: string;
    intent: string | null;
    capability: string | null;
    provider: string | null;
    currentNode: string | null;
    action: string | null;
    risk: string;
    confirmationState: string;
    verificationState: string;
    failureClassification: string | null;
    retryCount: number;
  };
  structuredRequirements: {
    taskType: string;
    origin: string | null;
    destination: string | null;
    travelDate: string | null;
    resultCount: number | null;
    optimization: string;
    actionIntent: string;
    intent: string;
    currentIntent: string;
    allowedActions: string[];
    forbiddenActions: string[];
    autonomyLevel: string;
    domainRequirements: Record<string, Record<string, unknown>>;
    criticalRequirements: string[];
    requirementStatus: Record<string, string>;
    preferences: Record<string, string | number>;
    executionPolicy: string;
    bookingAllowed: boolean;
    paymentAllowed: boolean;
    submitAllowed: boolean;
    confirmationRequired: boolean;
    refinement: {
      input: string;
      changedFields: string[];
      before: Record<string, unknown> | null;
      after: Record<string, unknown>;
    } | null;
  } | null;
  categories: string[];
  preferences: Record<string, unknown>;
  missingInformation: Array<{ id: string; prompt: string; reason: string; requiredFor: string; criticality?: string }>;
  capabilityRoutes: Array<{
    capability: string;
    description: string;
    allowedActions: string[];
    riskLevel: string;
    requiredPermissions: string[];
    requiredConfirmation: boolean;
    verificationStrategy: string;
    recoveryStrategy: string;
    providerCandidates: Array<{
      providerId: string;
      displayName: string;
      lifecycle: string;
      implemented: boolean;
      ready: boolean;
      supportsFallback: boolean;
    }>;
  }>;
  providers: string[];
  plan: {
    version: number;
    status: string;
    nextAction: string;
    taskGraph: {
      nodes: Array<{ id: string; title: string; capability: string | null; action: string; dependsOn: string[]; status: string }>;
      roots: string[];
      terminalNodeId: string;
    };
  } | null;
  handoff: Record<string, unknown> | null;
  executionActionId: string | null;
  observationVersion: number;
  lastObservation: Record<string, unknown> | null;
  assistantResponse: {
    status: 'COMPLETED' | 'PARTIAL' | 'ERROR';
    content: string;
    provider: string | null;
    model: string | null;
    source: 'LIVE_PROVIDER';
    evidenceAvailable: boolean;
    requestId: string | null;
    receivedAt: string;
  } | null;
  providerError: { category: string; message: string; at: string } | null;
  contextMetrics: {
    estimatedInputChars?: number;
    estimatedInputTokens?: number;
    messageChars?: number;
    toolSchemaChars?: number;
    observationChars?: number;
    budgetChars?: number;
    budgetTokens?: number;
    originalMessageCount?: number;
    messageCount?: number;
    compacted?: boolean;
    compactionMode?: string;
    retryCount?: number;
    compactionStatus?: string;
  } | null;
  actionCount: number;
  retryCount: number;
  navigationDepth: number;
  screenshotCount: number;
  taskMemory: {
    summary: string | null;
    references: Array<{ phrase: string; status: string }>;
    referenceResolution: { status: string; phrase?: string; reason?: string; index?: number } | null;
    currentIntent: string | null;
    currentCapability: string | null;
    structuredRequirements: Record<string, unknown> | null;
    constraints: string[];
    preferences: Record<string, unknown>;
    selectedReferences: Array<{ phrase: string; index?: number; selectedAt: string }>;
    resultSetSummary: { count: number; source: string; updatedAt: string } | null;
    lastRefinement: Record<string, unknown> | null;
    conversationSummary: string;
    pendingAction: { actionId: string; tool: string; target: string } | null;
    riskLevel: string;
    confirmationState: string;
    completed: string[];
    remaining: string[];
    ruledOut: string[];
    observations: Array<Record<string, unknown>>;
  };
  finalStatus: string | null;
  blockedReason: string | null;
  paused: boolean;
  bounds: Record<string, number>;
  history: Array<Record<string, unknown>>;
  createdAt: string;
  updatedAt: string;
}

interface GeneralExecutionAction {
  actionId: string;
  taskId: string;
  generalSessionId: string;
  browserSessionId: string | null;
  capability: string;
  provider: string;
  operation: string;
  target: string | Record<string, unknown>;
  arguments: Record<string, unknown>;
  riskLevel: string;
  requiresConfirmation: boolean;
  expectedOutcome: unknown;
  observationVersion: number;
  state: string;
  lifecycle: Array<{ state: string; at: string; [key: string]: unknown }>;
  confirmationId: string | null;
  confirmedAt: string | null;
  attempts: number;
  retryCount: number;
  result: Record<string, unknown> | null;
  observation: Record<string, unknown> | null;
  verification: Record<string, unknown> | null;
  failure: Record<string, unknown> | null;
}

interface OverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface OverlayRendererState {
  answer?: string;
  question?: string;
  analysis?: string | string[] | null;
  summary?: string | string[] | null;
  actionItems?: unknown;
  status?: string;
  visibility: 'VISIBLE' | 'MINIMIZED' | 'HIDDEN';
  lowVisibility: boolean;
  opacity: number;
  autoHideEnabled: boolean;
  autoHideDelay: number;
  alwaysOnTop: boolean;
  activeTab: 'answer' | 'analysis' | 'summary' | 'action-items' | 'search' | 'history';
  bounds: OverlayBounds;
  expandedBounds: OverlayBounds;
}

interface MeetingOverlayRuntimeState {
  answer: string;
  question: string;
  analysis: string;
  summary: string;
  actionItems: string[];
  transcripts?: Array<{ id: string; source: string; text: string; createdAt: string }>;
  answeredSegments?: Array<{ question: string; answer: string; createdAt?: string }>;
  status: string;
  error: string;
  statusMessage: string;
  statusStartedAt: number;
  agent: 'meeting';
  captureActive: boolean;
  transcribing: boolean;
  audioSignalDetected: boolean;
  meetingActive: boolean;
  version: number;
  updatedAt: number;
}

interface MeetingOverlayCommand {
  type: 'start-listening' | 'stop-listening' | 'cancel-request' | 'open-audio-settings' | 'question';
  question?: string;
  commandId?: string;
}

interface MeetingOverlayCommandResult {
  commandId: string;
  ok: boolean;
  captureActive?: boolean;
  message?: string;
}

interface DeveloperBrowserPreviewLog {
  type: 'log' | 'warning' | 'error';
  message: string;
  line: number | null;
  source: string;
  timestamp: string;
}

interface DeveloperBrowserPreviewInspection {
  available: boolean;
  url: string;
  title: string;
  httpStatus: number | null;
  httpStatusText: string;
  isLoading: boolean;
  lastError: string | null;
  logs: DeveloperBrowserPreviewLog[];
}

interface DeveloperWorkspaceServerReadyEvent {
  projectRoot: string;
  sessionId: string;
  previewUrl: string;
  executionId: string | null;
}

interface Window {
  electronAPI?: {
    openOverlay: () => Promise<OverlayRendererState>;
    showOverlay: () => Promise<OverlayRendererState>;
    hideOverlay: () => Promise<OverlayRendererState>;
    toggleOverlay: () => Promise<OverlayRendererState>;
    minimizeOverlay: () => Promise<OverlayRendererState>;
    expandOverlay: () => Promise<OverlayRendererState>;
    closeOverlay: () => Promise<void>;
    readProviderSecrets: () => Promise<Record<string, string>>;
    assertProviderSecretStorageAvailable: () => Promise<boolean>;
    writeProviderSecrets: (secrets: Record<string, string>) => Promise<{ saved: true }>;
    confirmProviderDeletion: (providerId: string, providerLabel: string) => Promise<boolean>;
    getOverlayPreferences: () => Promise<OverlayRendererState>;
    setOverlayPreferences: (prefs: Partial<{ lowVisibility: boolean; opacity: number; autoHideEnabled: boolean; autoHideDelay: number; alwaysOnTop: boolean; activeTab: 'answer' | 'analysis' | 'summary' | 'action-items' | 'search' | 'history' }>) => Promise<OverlayRendererState>;
    getOverlayBounds: () => Promise<OverlayBounds>;
    setOverlayBounds: (bounds: OverlayBounds) => Promise<OverlayRendererState>;
    setOverlayAlwaysOnTop: (alwaysOnTop: boolean) => Promise<OverlayRendererState>;
    onOverlayState: (callback: (state: OverlayRendererState) => void) => () => void;
    publishMeetingOverlayState: (state: MeetingOverlayRuntimeState) => Promise<MeetingOverlayRuntimeState>;
    getMeetingOverlayState: () => Promise<MeetingOverlayRuntimeState>;
    onMeetingOverlayState: (callback: (state: MeetingOverlayRuntimeState) => void) => () => void;
    sendMeetingOverlayCommand: (command: MeetingOverlayCommand) => Promise<void>;
    onMeetingOverlayCommand: (callback: (command: MeetingOverlayCommand) => void) => () => void;
    reportMeetingOverlayCommandResult: (result: MeetingOverlayCommandResult) => Promise<void>;
    onMeetingOverlayCommandResult: (callback: (result: MeetingOverlayCommandResult) => void) => () => void;
    focusOverlayAnswer: () => Promise<OverlayRendererState>;
    captureScreen: () => Promise<string>;
    onScreenReadShortcut: (callback: () => void) => () => void;
    onBrowserNavigation?: (callback: (url: string) => void) => () => void;
    chooseDeveloperProject: () => Promise<{ canceled: boolean; projectRoot: string | null; reason?: string | null; brokerSyncStatus?: string; brokerSyncError?: string | null }>;
    discoverDeveloperProject: (projectName: string) => Promise<{ matches: string[]; projectRoot: string | null }>;
    getDeveloperProjectState: () => Promise<{ status: 'PROJECT_ATTACHED' | 'PROJECT_DETACHED' | 'PROJECT_MISSING' | 'PROJECT_INACCESSIBLE' | 'PROJECT_NOT_ATTACHED' | 'PROJECT_STALE' | 'PROJECT_SESSION_RECONNECTING'; projectRoot: string | null; reason?: string | null }>;
    getDeveloperAcceptancePreflight: () => Promise<{
      ready: boolean;
      canRunProjectCommands: boolean;
      providerConfigured: boolean;
      projectAttached: boolean;
      projectStatus: string;
      sandbox: {
        available: boolean;
        verified: boolean;
        platformRecognized: boolean;
        platform: string;
        reason: string | null;
        capabilityStates?: Record<string, 'SUPPORTED' | 'UNSUPPORTED' | 'BLOCKED' | 'UNCERTAIN' | 'NOT_ESTABLISHED'>;
      };
      blockers: Array<{ code: string; message: string }>;
    }>;
    getDeveloperBackendAuthToken: () => Promise<string>;
    registerDeveloperMutationConnection: (connectionId: string) => Promise<{ registered: boolean }>;
    attachDeveloperProject: (projectRoot: string) => Promise<{ status: string; projectRoot: string | null; reason?: string | null; brokerSyncStatus?: string; brokerSyncError?: string | null }>;
    clearDeveloperProject: () => Promise<void>;
    revokeDeveloperProject?: (projectRoot: string) => Promise<{ revoked: boolean }>;
    showDeveloperProjectInFolder?: () => Promise<{ shown: boolean }>;
    listDeveloperDirectory: (relativePath?: string) => Promise<Array<{ name: string; type: 'file' | 'directory'; size?: number }>>;
    readDeveloperFile: (relativePath: string) => Promise<{ path: string; content: string }>;
    searchDeveloperCode: (query: string, scope?: string) => Promise<{ query: string; scope?: string; results: Array<{ path: string; line: number; text: string; matchType: 'filename' | 'content' | 'scope-fallback' }>; filesVisited: number; truncated: boolean }>;
    buildDeveloperIndex: () => Promise<{ capabilities: { parser: string; typeResolution: boolean; guaranteedCallGraph: boolean; supportedExtensions: string[] }; files: string[]; cacheHits: number }>;
    searchDeveloperSymbols: (query: string) => Promise<Array<{ name: string; path: string; line: number; kind: string }>>;
    getDeveloperRepositoryMap: () => Promise<{ root: string; packageManager: string; languages: string[]; frameworks: string[]; entryPoints: string[]; sourceDirectories: string[]; testDirectories: string[]; configFiles: string[]; importantFiles: string[]; structure: Array<{ path: string; type: 'file' | 'directory' }> }>;
    findDeveloperReferences: (query: string) => Promise<Array<{ symbol: string; kind: string; file: string; line: number; relationship: 'definition' | 'reference' }>>;
    assembleDeveloperContext: (payload: { query: string; scope?: string; maxTokens?: number }) => Promise<{ tokenCount: number; budget: number; items: unknown[]; diversity: number; cached: boolean }>;
    executeDeveloperTool: (name: string, args: Record<string, unknown>, scope?: string, turnId?: string) => Promise<{ ok: boolean; tool: string; data?: unknown; error?: string }>;
    executeAutonomousCodingWorkflow?: (payload: Record<string, unknown>) => Promise<unknown>;
    executeDependencyPlan?: (payload: Record<string, unknown>) => Promise<unknown>;
    executeBuildPlan?: (payload: Record<string, unknown>) => Promise<unknown>;
    runDeveloperVerification: (script: string) => Promise<{ ok: boolean; script: string; exitCode: number | null; stdout: string; stderr: string; durationMs: number; classification?: string; cancelled?: boolean }>;
    inspectDeveloperGit: (kind: 'status' | 'diff') => Promise<{ args: string[]; stdout: string; stderr: string }>;
    spawnDeveloperPty?: (payload?: { cols?: number; rows?: number }) => Promise<{ sessionId: string; cols: number; rows: number }>;
    writeDeveloperPty?: (payload: { sessionId: string; data: string }) => Promise<boolean>;
    resizeDeveloperPty?: (payload: { sessionId: string; cols: number; rows: number }) => Promise<boolean>;
    closeDeveloperPty?: (payload: { sessionId: string }) => Promise<boolean>;
    onDeveloperPtyData?: (callback: (payload: { sessionId: string; data: string }) => void) => () => void;
    onDeveloperPtyExit?: (callback: (payload: { sessionId: string; code: number }) => void) => () => void;
    commitDeveloperGit?: (payload: { message: string; paths?: string[] }) => Promise<{ ok: boolean; cancelled?: boolean; reason?: string; message?: string; stagedPaths?: string[]; stdout?: string; stderr?: string }>;
    listDeveloperGitBranches?: () => Promise<{ ok: boolean; current: string; branches: string[] }>;
    checkoutDeveloperGitBranch?: (payload: { branch: string; create?: boolean }) => Promise<{ ok: boolean; branch: string }>;
    pushDeveloperGit?: (payload?: { branch?: string }) => Promise<{ ok: boolean; cancelled?: boolean; reason?: string; branch?: string; stdout?: string; prUrl?: string | null }>;
    listDeveloperWorktrees?: () => Promise<{ ok: boolean; isGit: boolean; worktrees: Array<{ slug: string; worktreePath: string; relativePath: string; head: string; branch: string; changedCount: number; statusLines: string[] }> }>;
    createDeveloperWorktree?: (payload?: { workerId?: string }) => Promise<{ ok: boolean; isolated: boolean; reason?: string; slug?: string; worktreePath: string | null; baseHead?: string }>;
    checkDeveloperWorktreeConflicts?: (payload: { worktreePath: string }) => Promise<{ ok: boolean; clean: boolean; hasChanges: boolean; conflictedFiles: string[]; statusLines: string[]; diff: string; message: string }>;
    removeDeveloperWorktree?: (payload: { worktreePath: string }) => Promise<{ ok: boolean }>;
    getDeveloperRenameLocations?: (payload: { filePath: string; line?: number | null; column?: number | null; symbol?: string | null; content?: string | null }) => Promise<{ found: boolean; provider: string; locations: Array<{ filePath: string; line: number; column: number; startOffset: number; length: number; preview: string }> }>;
    getDeveloperDefinition?: (payload: { filePath: string; line?: number | null; column?: number | null; symbol?: string | null; content?: string | null }) => Promise<{ found: boolean; filePath?: string; line?: number; column?: number; provider?: string }>;
    getDeveloperHover?: (payload: { filePath: string; line?: number | null; column?: number | null; symbol?: string | null; content?: string | null }) => Promise<{ found: boolean; signature?: string | null; documentation?: string | null; kind?: string; provider?: string }>;
    embedDeveloperTexts?: (payload: { texts: string[]; modelId?: string }) => Promise<{ ok: boolean; fallback?: boolean; backend: string; modelId?: string; dim: number; vectors: number[][]; reason?: string }>;
    onWorkspaceFileChanged?: (callback: (payload: { projectRoot: string; filePath: string }) => void) => () => void;
    getWorkspaceProblems?: (payload?: { files?: string[] }) => Promise<{ ok: boolean; projectRoot: string; scannedFiles: number; errorCount: number; warningCount: number; problems: Array<{ filePath: string; line: number; column: number; severity: 'error' | 'warning'; message: string; provider?: string; rule?: string }> }>;
    createDeveloperCheckpoint?: (payload?: { label?: string; turnIndex?: number }) => Promise<{ id: string; createdAt: string; turnIndex: number; label: string; fileCount: number }>;
    listDeveloperCheckpoints?: () => Promise<Array<{ id: string; createdAt: string; turnIndex: number; label: string; fileCount: number }>>;
    restoreDeveloperCheckpoint?: (checkpointId: string) => Promise<{ ok: boolean; id: string; turnIndex: number; restoredCount: number; removedCount: number }>;
    listExternalMcpTools?: () => Promise<{ configPath: string | null; serverCount: number; tools: Array<{ server: string; name: string; qualifiedName: string; description: string; inputSchema: Record<string, unknown> }>; errors: Array<{ server: string; error: string }> }>;
    callExternalMcpTool?: (payload: { server: string; tool: string; arguments?: Record<string, unknown> }) => Promise<{ server: string; tool: string; result: unknown }>;
    runDeveloperDebugInspect?: (payload: { filePath: string; breakLine?: number; expression?: string }) => Promise<Record<string, unknown>>;
    beginDeveloperConversation: (request: string, scope?: string, repairToken?: string | null) => Promise<{ turnId: string; state: string; projectRoot: string; scope: string; sessionId?: string }>;
    inspectDeveloperDatabase: (request: string, contextMessages?: Array<{ role: 'user' | 'assistant'; content: string }>) => Promise<{
      ok: boolean;
      handled: boolean;
      intents: string[];
      turnId?: string;
      data: {
        status: string;
        requestedFile: { path: string; role: string; confidence: number; preview: Array<{ line: number; text: string }> } | null;
        configFile: { path: string; role: string; confidence: number; preview: Array<{ line: number; text: string }> } | null;
        dependencies: string[];
        unresolvedDependencies: string[];
        unresolvedSymbols: string[];
        configuration: { engine: string | null; database: string | null; host: string | null; port: string | null; username: string | null; password: string | null; source: string };
        live: { status: string; reason: string };
        excludedCandidates: Array<{ path: string; role: string; confidence: number; databaseConfigEligible: boolean }>;
        report: string;
      } | null;
      error: { code: string; message: string } | null;
    }>;
    advanceDeveloperConversation: (update: { turnId: string; state: 'understanding' | 'completed' | 'failed' | 'cancelled' | 'blocked'; phase?: string; fileCount?: number }) => Promise<{ turnId: string; state: string; updatedAt: string }>;
    createDeveloperProposal: (raw: string, snapshots: Array<{ path: string; hash: string }>, verificationScript?: string | null, scope?: string, conversationTurnId?: string | null, repairToken?: string | null, handoffWorkflowRequestId?: string | null) => Promise<{ id: string; proposalId?: string; manifestHash?: string | null; state: string; lifecycleState?: string; files: Array<{ operation: string; path: string; sourcePath: string | null; hash: string }>; taskPlan?: { schemaVersion: number; status: string; workItems: Array<{ id: string; objective: string; status: string; dependsOn: string[]; requiredEvidence: string[]; verificationCriteria?: Array<{ id: string; type: 'FILE_SHA256'; path: string; sha256: string }>; verificationResult?: { status: string; reason: string; criteriaChecked: string[]; criteriaUnverified: string[] } }> } | null; attemptNumber?: number; maxAttempts?: number; attemptLabel?: string; repairAvailable?: boolean; autoRepairEnabled?: boolean; autoRepairAuthorized?: boolean; autoRepairBlockedReason?: string | null; reviewFlags?: string[]; verificationScripts?: string[]; runtime?: { phase?: string; taskState?: string; planVersion?: number; metrics?: Record<string, unknown>; history?: Array<{ phase?: string; message?: string }> } | null; }>;
    getDeveloperVerificationRepairContext: (id: string) => Promise<{ repairToken: string; attemptNumber: number; maxAttempts: number; attemptLabel: string; check: string | null; classification: string; location: string | null; output: string }>;
    cancelDeveloperVerificationRepairChain: (id: string) => Promise<{ cancelled: boolean }>;
    approveDeveloperProposal: (id: string, options?: { autoRepair?: boolean }) => Promise<{ id: string; taskId?: string; state: string; lifecycleState?: string; autoRepairEnabled?: boolean; autoRepairReason?: string | null; runtime?: { phase?: string; taskState?: string; planVersion?: number; metrics?: Record<string, unknown>; history?: Array<{ phase?: string; message?: string }> } | null; }>;
    rejectDeveloperProposal: (id: string) => Promise<{ id: string; state: string; lifecycleState?: string; runtime?: { phase?: string; taskState?: string; planVersion?: number; metrics?: Record<string, unknown>; history?: Array<{ phase?: string; message?: string }> } | null; }>;
    applyDeveloperProposal: (id: string) => Promise<{
      id: string;
      state: string;
      lifecycleState?: string;
      runtime?: { phase?: string; taskState?: string; planVersion?: number; metrics?: Record<string, unknown>; history?: Array<{ phase?: string; message?: string }> } | null;
      verification?: {
        status?: string;
        classification?: string;
        reason?: string;
        executed?: boolean;
        exitCode?: number | null;
        attempts?: Array<{
          check?: string;
          ok?: boolean;
          executed?: boolean;
          exitCode?: number | null;
          classification?: string;
          stdout?: string;
          stderr?: string;
          extracted?: { file?: string | null; line?: number | null; message?: string };
        }>;
      } | null;
      outcome?: string | null;
      error?: string | null;
      attemptNumber?: number;
      maxAttempts?: number;
      attemptLabel?: string;
      repairAvailable?: boolean;
      chainStatus?: string;
      fileState?: string;
      reviewFlags?: string[];
      evidence?: Array<{
        kind: string;
        operation?: string;
        paths?: string[];
        decision?: string;
        reason?: string;
        status?: string;
        checks?: Array<{
          check?: string | null;
          ok?: boolean;
          classification?: string | null;
          extracted?: { file?: string | null; line?: number | null };
        }>;
        at?: string;
      }>;
    }>;
    executeDeveloperWorkflow: (payload: {
      userRequest: string;
      contextMessages?: Array<{ role: string; content: string }>;
      scope?: string;
      workflowRequestId?: string;
      continuationToken?: string;
      autoRepairEnabled?: boolean;
      maxRepairAttempts?: number;
      tools?: Record<string, unknown> | null;
    }) => Promise<{
      outcome: string;
      phase: string;
      taskId?: string;
      turnId?: string;
      filesModified: string[];
      codeApplied?: boolean;
      codeVerified?: boolean;
      rolledBack?: boolean;
      verificationStatus?: string;
      inspectedFiles?: DeveloperInspectedFile[];
      exploredDirectories?: DeveloperExploredDirectory[];
      engineeringSummary?: DeveloperEngineeringSummary[];
      engineeringAnalysis?: DeveloperEngineeringSummary[];
      workspaceAudit?: {
        findings?: Array<{ message?: string } | string>;
        bugs?: Array<{ path?: string; line?: number | null; description?: string }>;
        syncPlan?: Array<{ path?: string; action?: string; reason?: string }>;
        dependencies?: { declared?: string[]; nodeModulesPresent?: boolean };
        environment?: { envExamplePresent?: boolean; envFilePresent?: boolean; jsxFiles?: string[] };
        inspectedPaths?: string[];
        inspectedFiles?: DeveloperInspectedFile[];
        exploredDirectories?: DeveloperExploredDirectory[];
        engineeringSummary?: DeveloperEngineeringSummary[];
        engineeringAnalysis?: DeveloperEngineeringSummary[];
      } | null;
      detectedWorkspaceIssues?: Array<{ message?: string } | string>;
      hermeticVerification?: {
        passed?: number;
        total?: number;
        workspaceAudit?: {
          findings?: Array<{ message?: string } | string>;
          bugs?: Array<{ path?: string; line?: number | null; description?: string }>;
          syncPlan?: Array<{ path?: string; action?: string; reason?: string }>;
          dependencies?: { declared?: string[]; nodeModulesPresent?: boolean };
          environment?: { envExamplePresent?: boolean; envFilePresent?: boolean; jsxFiles?: string[] };
          inspectedPaths?: string[];
          inspectedFiles?: DeveloperInspectedFile[];
          exploredDirectories?: DeveloperExploredDirectory[];
          engineeringSummary?: DeveloperEngineeringSummary[];
          engineeringAnalysis?: DeveloperEngineeringSummary[];
        } | null;
        detectedWorkspaceIssues?: Array<{ message?: string } | string>;
        inspectedFiles?: DeveloperInspectedFile[];
        exploredDirectories?: DeveloperExploredDirectory[];
        engineeringSummary?: DeveloperEngineeringSummary[];
        engineeringAnalysis?: DeveloperEngineeringSummary[];
      } | null;
      executionVerificationReceipt?: {
        status: string;
        message: string;
        probes?: Array<Record<string, unknown>>;
        workspaceAudit?: {
          findings?: Array<{ message?: string } | string>;
          bugs?: Array<{ path?: string; line?: number | null; description?: string }>;
          syncPlan?: Array<{ path?: string; action?: string; reason?: string }>;
          dependencies?: { declared?: string[]; nodeModulesPresent?: boolean };
          environment?: { envExamplePresent?: boolean; envFilePresent?: boolean; jsxFiles?: string[] };
          inspectedPaths?: string[];
          inspectedFiles?: DeveloperInspectedFile[];
          exploredDirectories?: DeveloperExploredDirectory[];
          engineeringSummary?: DeveloperEngineeringSummary[];
          engineeringAnalysis?: DeveloperEngineeringSummary[];
        } | null;
        detectedWorkspaceIssues?: Array<{ message?: string } | string>;
        inspectedFiles?: DeveloperInspectedFile[];
        exploredDirectories?: DeveloperExploredDirectory[];
        engineeringSummary?: DeveloperEngineeringSummary[];
        engineeringAnalysis?: DeveloperEngineeringSummary[];
      } | null;
      verificationReport?: {
        executionVerificationReceipt?: {
          status: string;
          message: string;
          workspaceAudit?: {
            findings?: Array<{ message?: string } | string>;
            bugs?: Array<{ path?: string; line?: number | null; description?: string }>;
            syncPlan?: Array<{ path?: string; action?: string; reason?: string }>;
            dependencies?: { declared?: string[]; nodeModulesPresent?: boolean };
            environment?: { envExamplePresent?: boolean; envFilePresent?: boolean; jsxFiles?: string[] };
            inspectedPaths?: string[];
            inspectedFiles?: DeveloperInspectedFile[];
            exploredDirectories?: DeveloperExploredDirectory[];
            engineeringSummary?: DeveloperEngineeringSummary[];
            engineeringAnalysis?: DeveloperEngineeringSummary[];
          } | null;
          detectedWorkspaceIssues?: Array<{ message?: string } | string>;
          inspectedFiles?: DeveloperInspectedFile[];
          exploredDirectories?: DeveloperExploredDirectory[];
          engineeringSummary?: DeveloperEngineeringSummary[];
          engineeringAnalysis?: DeveloperEngineeringSummary[];
        } | null;
      } | null;
      hostExecution?: { status: string; reason: string | null } | null;
      workflowReceipt?: {
        verificationReport?: {
          verificationMode?: string;
          hostExecution?: { status: string; reason: string | null } | null;
          executionVerificationReceipt?: {
            status: string;
            message: string;
            probes?: Array<Record<string, unknown>>;
            workspaceAudit?: {
              findings?: Array<{ message?: string } | string>;
              bugs?: Array<{ path?: string; line?: number | null; description?: string }>;
              syncPlan?: Array<{ path?: string; action?: string; reason?: string }>;
              dependencies?: { declared?: string[]; nodeModulesPresent?: boolean };
              environment?: { envExamplePresent?: boolean; envFilePresent?: boolean; jsxFiles?: string[] };
              inspectedPaths?: string[];
              inspectedFiles?: DeveloperInspectedFile[];
              exploredDirectories?: DeveloperExploredDirectory[];
              engineeringSummary?: DeveloperEngineeringSummary[];
              engineeringAnalysis?: DeveloperEngineeringSummary[];
            } | null;
            detectedWorkspaceIssues?: Array<{ message?: string } | string>;
            inspectedFiles?: DeveloperInspectedFile[];
            exploredDirectories?: DeveloperExploredDirectory[];
            engineeringSummary?: DeveloperEngineeringSummary[];
            engineeringAnalysis?: DeveloperEngineeringSummary[];
          } | null;
          integrationVerification?: {
            status?: string;
            liveProbePerformed?: boolean;
            verificationModes?: string[];
            hermeticVerification?: {
              status: string;
              passed: number;
              total: number;
              gates: Array<{ id: string; passed: boolean; evidence: unknown }>;
            } | null;
            syntaxChecks?: Array<{
              path: string;
              status: string;
              parser: string | null;
              reason: string | null;
            }>;
            routeMounts?: Array<{
              method: string;
              path: string;
              files?: string[];
              verificationType: string;
              status: string;
            }>;
          } | null;
          hermeticVerification?: {
          status: string;
          passed: number;
          total: number;
          gates: Array<{ id: string; passed: boolean; evidence: unknown }>;
          } | null;
        };
      };
      integrationVerification?: {
        isValid: boolean;
        verificationModes?: string[];
        hermeticVerification?: {
          status: string;
          passed: number;
          total: number;
          gates: Array<{ id: string; passed: boolean; evidence: unknown }>;
        } | null;
        syntaxChecks?: Array<{
          path: string;
          status: string;
          parser: string | null;
          reason: string | null;
        }>;
        routeMounts?: Array<{
          method: string;
          path: string;
          files?: string[];
          verificationType: string;
          status: string;
        }>;
        rejectionReason?: string | null;
      } | null;
      hermeticVerification?: {
        status: string;
        passed: number;
        total: number;
        gates: Array<{ id: string; passed: boolean; evidence: unknown }>;
        syntaxFailures?: Array<{
          path: string;
          status?: string;
          parser?: string | null;
          reason?: string | null;
        }>;
      } | null;
      rollbackFailed?: boolean;
      error?: string;
      reason?: string;
      message?: string;
      requirements?: Record<string, unknown>;
      findings?: Array<{
        filePath: string;
        symbol: string;
        lines: string;
        codeSnippet: string;
        controlFlow: string;
        expected: string;
        observed: string;
        classification: string;
        isConfirmed: boolean;
        evidenceType: string;
      }>;
      taskState?: {
        objective: {
          request: string;
          scope: string;
          acceptanceCriteria: string[];
        };
        status: string;
        phase: string;
        evidence: {
          searches: Array<Record<string, unknown>>;
          inspectedFiles: string[];
          inspectionEvidence: Array<Record<string, unknown>>;
          findings: Array<Record<string, unknown>>;
        };
        recoveries: Array<Record<string, unknown>>;
        unresolvedQuestions: string[];
        nextAction: Record<string, unknown> | null;
      };
      taskPlan?: {
        schemaVersion: number;
        status: string;
        workItems: Array<{
          id: string;
          objective: string;
          status: string;
          dependsOn: string[];
          requiredEvidence: string[];
        }>;
      };
      clarificationPrompt?: string;
      workspaceInspection?: {
        targets?: Array<{ path: string; classification: string }>;
        inspectedFiles?: string[];
        entriesScanned?: number;
        truncated?: boolean;
      };
      continuation?: Record<string, unknown>;
      worktreeAudit?: Record<string, unknown>;
    }>;
    cancelDeveloperWorkflow?: (requestId: string) => Promise<boolean>;
    onDeveloperActivity?: (callback: (event: Record<string, unknown>) => void) => () => void;
    decideDeveloperWorkflowApproval?: (decision: {
      approvalRequestId: string;
      proposalId: string;
      proposalDigest: string;
      approved: boolean;
      deleteConfirmed?: boolean;
    }) => Promise<{ decisionAccepted: true; approved: boolean }>;
    onDeveloperWorkflowApprovalPending?: (callback: (approval: {
      approvalRequestId: string;
      workflowRequestId: string;
      proposalId: string;
      proposalDigest: string;
      fileOperations: Array<{
        path: string;
        sourcePath: string | null;
        operation: string;
        hash: string | null;
        content: string | null;
      }>;
      diff: string;
      deleteConfirmationRequired: boolean;
      envelope?: {
        proposalId: string;
        proposalDigest: string;
        projectId: string | null;
        summary: string;
        fileBadges: Array<{ filePath: string; action: 'create' | 'modify' | 'delete'; lineCount: number }>;
        diffPreview: Array<{ filePath: string; action: 'create' | 'modify' | 'delete'; lines: string[] }>;
        debugTrace: { stage: string; timestamp: string; sessionId: string | null; verificationStatus: string };
      };
    }) => void) => () => void;
    onDeveloperInlineApprovalTransition?: (callback: (transition: {
      proposalId: string;
      snapshot: {
        stage: string;
        timestamp: string;
        verificationStatus: string;
        sessionId: string | null;
      };
    }) => void) => () => void;
    undoDeveloperProposal: (id: string) => Promise<{ id: string; state: string; lifecycleState?: string; evidence?: Array<{ kind: string; operation?: string; paths?: string[]; decision?: string; reason?: string; at?: string }>; runtime?: { phase?: string; taskState?: string; planVersion?: number; metrics?: Record<string, unknown>; history?: Array<{ phase?: string; message?: string }> } | null; }>;
    getDeveloperProposal: (id: string) => Promise<{ id: string; state: string; lifecycleState?: string; runtime?: { phase?: string; taskState?: string; planVersion?: number; metrics?: Record<string, unknown>; history?: Array<{ phase?: string; message?: string }> } | null; }>;
    getDeveloperSession: () => Promise<{ sessionId: string }>;
    resumeDeveloperSession: (sessionId: string) => Promise<{ sessionId: string }>;
    cancelDeveloperTask: () => Promise<void>;
    listDeveloperRuntimeServices?: () => Promise<Array<Record<string, unknown>>>;
    openDeveloperBrowserPreview?: (previewId: string, url: string, external?: boolean) => Promise<{ allowed: boolean; url: string }>;
    inspectDeveloperBrowserPreview?: (previewId: string) => Promise<DeveloperBrowserPreviewInspection>;
    onDeveloperWorkspaceServerReady?: (callback: (event: DeveloperWorkspaceServerReadyEvent) => void) => () => void;
    stopDeveloperRuntimeService?: (serviceId: string) => Promise<Record<string, unknown>>;
    stopAllDeveloperRuntimeServices?: () => Promise<Record<string, unknown>>;
    readDeveloperRuntimeServiceOutput?: (serviceId: string) => Promise<Record<string, unknown>>;
    writeDeveloperRuntimeServiceStdin?: (serviceId: string, input: string, appendNewline?: boolean) => Promise<Record<string, unknown>>;
    pauseDeveloperTask?: (taskId: string) => Promise<Record<string, unknown>>;
    resumeDeveloperTask?: (taskId: string, targetPhase?: string) => Promise<Record<string, unknown>>;
    steerDeveloperTask?: (taskId: string, payload: { action: string; direction?: string; newGoal?: string }) => Promise<Record<string, unknown>>;
    listDeveloperSkills?: () => Promise<Array<Record<string, unknown>>>;
    assignDeveloperTaskSkill?: (taskId: string, skillId: string) => Promise<Record<string, unknown>>;
    setDeveloperTaskMode?: (taskId: string, mode: string, complexity?: string) => Promise<Record<string, unknown>>;
    listDeveloperMcpTools?: () => Promise<Array<Record<string, unknown>>>;
    invokeDeveloperTaskMcpTool?: (taskId: string, toolName: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    saveDeveloperTaskCheckpointDisk?: (taskId: string, milestone?: string) => Promise<Record<string, unknown>>;
    restoreDeveloperTaskCheckpointDisk?: (taskId: string) => Promise<Record<string, unknown>>;
    validateDeveloperTaskContextFreshness?: (taskId: string, targetSnapshots: Array<{ path: string; hash: string }>) => Promise<{ fresh: boolean; staleFiles: string[] }>;
    refuteDeveloperTaskHypothesis?: (taskId: string, text: string, evidence?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    rollbackDeveloperMultiRepo?: (taskId: string) => Promise<{ ok: boolean; rolledBackRepos: string[]; errors: string[] }>;
    getDeveloperTaskHeartbeat?: (taskId: string) => Promise<Record<string, unknown>>;
    listDeveloperTaskHistory?: (query?: { limit?: number; offset?: number; status?: string; search?: string; projectRoot?: string }) => Promise<{
      tasks: Array<{
        taskId: string;
        title: string;
        status: string;
        terminalStatus?: string | null;
        createdAt: string;
        startedAt?: string | null;
        finishedAt?: string | null;
        durationMs?: number | null;
        projectRoot?: string | null;
        eventCount: number;
        error?: string | null;
      }>;
      total: number;
    }>;
    getDeveloperTaskHistory?: (taskId: string) => Promise<{
      taskId: string;
      title: string;
      status: string;
      terminalStatus?: string | null;
      createdAt: string;
      startedAt?: string | null;
      finishedAt?: string | null;
      durationMs?: number | null;
      projectRoot?: string | null;
      proposal?: Record<string, unknown> | null;
      diffExcerpt?: string | null;
      filesModified: string[];
      testResults: unknown[];
      repairHistory: unknown[];
      verificationEvidence: unknown[];
      error?: string | null;
      events: Array<{
        sequence: number;
        type: string;
        timestamp: string;
        status?: string;
        operation?: string;
        command?: string;
        exitCode?: number | null;
        stdoutExcerpt?: string;
        stderrExcerpt?: string;
        proposalId?: string;
        diffExcerpt?: string;
        filesModified?: string[];
        decision?: string;
        reason?: string;
        error?: string;
        details?: Record<string, unknown>;
      }>;
    } | null>;
    onDeveloperTaskEvent?: (callback: (data: { taskId: string; event: Record<string, unknown>; taskStatus: string }) => void) => () => void;
    disconnectDeveloperTask?: (taskId: string, clientId?: string) => Promise<Record<string, unknown>>;
    reconnectDeveloperTask?: (taskId: string, clientId?: string) => Promise<Record<string, unknown>>;
    replayDeveloperTaskEvents?: (taskId: string) => Promise<Record<string, unknown>>;
    cancelDeveloperTaskWorker?: (taskId: string, workerId: string, reason?: string) => Promise<Record<string, unknown>>;
    captureDeveloperWorktreeBaseline?: (taskId: string, repoRoot: string, files?: string[]) => Promise<Record<string, unknown>>;
    verifyDeveloperWorktreePreserved?: (taskId: string, agentFiles?: string[]) => Promise<{ ok: boolean; preservedCount: number; violations: Array<Record<string, unknown>> }>;
    defineDeveloperHiddenContract?: (taskId: string, contract: Record<string, unknown>) => Promise<boolean>;
    evaluateDeveloperCorrectness?: (taskId: string, patchPayload?: Record<string, unknown>, workspaceContext?: Record<string, unknown>) => Promise<{
      hasHiddenContract: boolean;
      passed: boolean;
      behavioralCorrectness: boolean;
      hiddenTestsPassed: number;
      hiddenTestsTotal: number;
      hiddenTestPassRate: number;
      regressionPassed: boolean;
      securityPassed: boolean;
      violations: string[];
    }>;
    evaluateDeveloperPatchQuality?: (diffText: string, modifiedFiles?: string[], targetScope?: string[]) => Promise<{
      passed: boolean;
      score: number;
      minimalityRatio: number;
      filesChanged: number;
      linesAdded: number;
      linesRemoved: number;
      totalLinesChanged: number;
      unrelatedFiles: string[];
      unnecessaryChanges: string[];
      penalties: Array<Record<string, unknown>>;
    }>;
    reviewDeveloperDiffIndependent?: (diffText: string, taskGoal?: string, modifiedFiles?: string[]) => Promise<{
      whatChanged: string[];
      why: string;
      risks: string[];
      whatIsMissing: string[];
      whatIsUnnecessary: string[];
      disagreementDetected: boolean;
      approved: boolean;
      recommendation?: string;
    }>;
    diagnoseDeveloperDefect?: (errorOutput: string, exitCode?: number, environmentState?: Record<string, unknown>) => Promise<{
      classification: string;
      isCodeDefect: boolean;
      isEnvironmentIssue: boolean;
      reason: string;
      recommendedAction: string;
    }>;
    inspectDeveloperEdgeCases?: (symbolInfo: Record<string, unknown>, preInterface?: Record<string, unknown>, postInterface?: Record<string, unknown>) => Promise<{
      edgeCases: Array<Record<string, unknown>>;
      contract: { preserved: boolean; breakingChanges: string[] };
    }>;
    verifyDeveloperTaskBlindness?: (taskId: string) => Promise<{ isClean: boolean; leakageCount: number; leaks: Array<Record<string, unknown>> }>;
    auditDeveloperOracleDiscovery?: (taskId: string) => Promise<{ accessBlocked: boolean; directAccessDetected: boolean; compromised: boolean }>;
    adjudicateDeveloperWorkerConflict?: (workerA: Record<string, unknown>, workerB: Record<string, unknown>, repositoryEvidence?: Record<string, unknown>) => Promise<{
      conflictDetected: boolean;
      adjudicated: boolean;
      winningWorkerId: string;
      winningTarget?: string;
      losingWorkerId?: string;
      scores: Record<string, number>;
      rationale: string;
    }>;
    classifyDeveloperRealityLevel?: (executionTrace: Record<string, unknown>) => Promise<{
      realityLevel: string;
      levelName: string;
      confidence: string;
      verifiedCapabilities: string[];
    }>;
    revalidateDeveloperBusinessTask?: (taskDef: Record<string, unknown>) => Promise<{
      taskId: string;
      status: string;
      businessVerified: boolean;
      visibleTestPassed: boolean;
      baselineFailedAsExpected?: boolean;
      mutationCaught?: boolean;
      regressionClean?: boolean;
      reason?: string;
      before?: unknown;
      after?: unknown;
    }>;
    redlineDeveloperBusinessClaim?: (claim: Record<string, unknown>) => Promise<{
      taskId: string;
      claimedStatus: string;
      claimedScore: number;
      actualStatus: string;
      isFalsePass: boolean;
      isMockOnly: boolean;
      isVerified: boolean;
      reason: string;
      before?: unknown;
      after?: unknown;
    }>;
    getGeneralSession: () => Promise<{ sessionId: string; taskIds: string[]; tasks: GeneralTaskState[] }>;
    createGeneralTask: (input: { goal: string; requirements?: string[]; constraints?: string[] }) => Promise<GeneralTaskState>;
    getGeneralTask: (taskId: string) => Promise<GeneralTaskState>;
    startGeneralTask: (taskId: string) => Promise<GeneralTaskState>;
    createGeneralBrowserSession: (taskId: string) => Promise<{ browserSessionId: string; task: GeneralTaskState }>;
    generalBrowserOperation: (taskId: string, operation: string, target?: Record<string, unknown> | string) => Promise<{ observation: Record<string, unknown>; task: GeneralTaskState }>;
    planGeneralExecutionAction: (taskId: string, input: {
      capability: string;
      provider: string;
      operation: string;
      target: string | Record<string, unknown>;
      arguments?: Record<string, unknown>;
      riskLevel?: string;
      requiresConfirmation?: boolean;
      expectedOutcome?: unknown;
      observationVersion?: number;
      browserSessionId?: string;
    }) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    getGeneralExecutionAction: (taskId: string, actionId: string) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    validateGeneralExecutionAction: (taskId: string, actionId: string) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    requestGeneralExecutionConfirmation: (taskId: string, actionId: string) => Promise<{ confirmation: Record<string, unknown>; task: GeneralTaskState }>;
    confirmGeneralExecutionAction: (taskId: string, actionId: string, confirmationId: string) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    executeGeneralExecutionAction: (taskId: string, actionId: string) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    observeGeneralExecutionAction: (taskId: string, actionId: string) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    verifyGeneralExecutionAction: (taskId: string, actionId: string, evidence?: Record<string, unknown>) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    recoverGeneralExecutionAction: (taskId: string, actionId: string, options?: Record<string, unknown>) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    cancelGeneralExecutionAction: (taskId: string, actionId: string, reason?: string) => Promise<{ action: GeneralExecutionAction; task: GeneralTaskState }>;
    replanGeneralTask: (taskId: string, input?: { message?: string; requirements?: string[]; constraints?: string[] }) => Promise<GeneralTaskState>;
    prepareGeneralDeveloperHandoff: (taskId: string) => Promise<{ handoff: Record<string, unknown>; task: GeneralTaskState }>;
    getGeneralCapabilities: () => Promise<Array<{
      name: string;
      description: string;
      allowedActions: string[];
      riskLevel: string;
      requiredPermissions: string[];
      requiredConfirmation: boolean;
      supportedProviders: string[];
      verificationStrategy: string;
      recoveryStrategy: string;
    }>>;
    stopGeneralTask: (taskId: string) => Promise<GeneralTaskState>;
    pauseGeneralTask: (taskId: string) => Promise<GeneralTaskState>;
    resumeGeneralTask: (taskId: string) => Promise<GeneralTaskState>;
    recoverGeneralTask: (taskId: string) => Promise<GeneralTaskState>;
    observeGeneralTask: (taskId: string, observation: { kind?: string; url?: string; text?: string; summary?: string }) => Promise<GeneralTaskState>;
    recordGeneralModelResponse: (taskId: string, input: { status?: 'COMPLETED' | 'PARTIAL' | 'ERROR'; content?: string; provider?: string; model?: string; requestId?: string; failureClassification?: string; category?: string; error?: string; contextMetrics?: Record<string, unknown> | null }) => Promise<GeneralTaskState>;
    prepareGeneralAction: (taskId: string, name: string, args?: Record<string, unknown>) => Promise<{ requiresConfirmation: boolean; loginRequired?: boolean; confirmation?: { confirmationId: string; taskId: string; sessionId: string; actionId: string; site: string | null; target: string; riskLevel: string; summary: string; expiresAt: string }; task: GeneralTaskState }>;
    beginGeneralAction: (taskId: string) => Promise<GeneralTaskState>;
    confirmGeneralAction: (taskId: string, confirmationId: string) => Promise<GeneralTaskState>;
    completeGeneralAction: (taskId: string, result: { ok?: boolean; status?: string }) => Promise<GeneralTaskState>;
    verifyGeneralAction: (taskId: string, evidence: { ok?: boolean; evidence?: string; text?: string; status?: string }) => Promise<GeneralTaskState>;
    markGeneralLoginRequired: (taskId: string, reason?: string) => Promise<{ requiresConfirmation: boolean; loginRequired: boolean; task: GeneralTaskState }>;
    setGeneralLoginStatus: (taskId: string, status: 'LOGIN_SUCCESS' | 'LOGIN_FAILED') => Promise<GeneralTaskState>;
    completeGeneralTask: (taskId: string, status: 'COMPLETED' | 'COMPLETED_WITH_LIMITATIONS', evidence: string) => Promise<GeneralTaskState>;
  };
}

interface ElectronBrowserViewElement extends HTMLElement {
  getURL: () => string;
  getTitle: () => string;
  canGoBack: () => boolean;
  goBack: () => void;
  canGoForward: () => boolean;
  goForward: () => void;
  isLoading: () => boolean;
  loadURL: (url: string) => Promise<void>;
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
  reload: () => void;
  reload: () => void;
}

declare namespace JSX {
  interface IntrinsicElements {
    webview: React.DetailedHTMLProps<
      React.HTMLAttributes<ElectronBrowserViewElement>,
      ElectronBrowserViewElement
    > & {
      src?: string;
      allowpopups?: string;
      partition?: string;
    };
  }
}
