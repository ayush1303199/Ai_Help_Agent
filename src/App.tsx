import {
  Bot,
  Loader2,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { questionFingerprintForComparison } from './audio/transcriptUtils';
import {
  INTERVIEW_BACKGROUND_OPTIONS,
  INTERVIEW_DOMAIN_OPTIONS,
  microphoneDisplayLabel,
  readPersistedInterviewContext,
  writePersistedInterviewContext,
  type InterviewContextConfig,
} from './ai/interviewContext';
import { truncateContextText } from './context/contextResolver';
import {
  normalizeSandboxProjectKey,
  readCodingExecutionSettings,
  writeCodingExecutionSettings,
  type CodingExecutionSettings,
  type CodingSandboxPreset,
  type CodingSandboxRules,
} from './features/coding/codingExecutionSettings';
import { readCodingConversationStates, readSavedCodingProjects } from './features/coding/codingSessionStore';
import { McpServersSettingsTab } from './features/coding/McpServersSettingsTab';
import { PluginsSettingsTab } from './ui/PluginsSettingsTab';
import {
  allowsCustomModel,
  getDefaultModel,
  getModelsForProvider,
  getProviderConfig,
  getProviderIds,
  getProviderModelValidationError,
  isValidCustomProviderEndpoint,
  isProviderEndpointConfigurable,
  isProviderEndpointRequired,
  providerRequiresApiKey,
  type ProviderId,
} from './config/providerRegistry.helpers';
import {
  deleteProviderSecretStore,
  ensureProviderSecretStorage,
  getProviderSecret,
  persistProviderSecrets,
  readProviderSecrets,
  removeProviderSecret,
  setProviderSecret,
} from './config/providerSecretStore';
import { clearAppState, writeAppState } from './config/appStateStorage.ts';
import { authenticatedBackendFetch, isBrowserDevelopment } from './config/backendAuth';
import { ProviderHydrationRequestError, retryProviderHydration } from './config/providerHydration';
import {
  readPersistedProviderSettings,
  writePersistedProviderSettings,
} from './config/providerPersistence';
import { runtimeConfig } from './config/runtimeConfig';
import { createPastedDocument, extractPdfDocuments, type NormalizedDocument } from './documents/documentService';
import { ConfiguredProvidersPanel } from './ui/ConfiguredProvidersPanel';
import { ConfirmationDialog } from './ui/ConfirmationDialog';
import { ContextInputDialog } from './ui/ContextInputDialog';
import type { CodingHistoryRestoreRequest } from './features/coding/CodingAgentPage';
import type { MeetingControllerSnapshot } from './features/meeting/MeetingAssistantPage';

const CodingAgentPage = lazy(() =>
  import('./features/coding/CodingAgentPage').then((mod) => ({ default: mod.CodingAgentPage })),
);
const MeetingAssistantPage = lazy(() =>
  import('./features/meeting/MeetingAssistantPage').then((mod) => ({ default: mod.MeetingAssistantPage })),
);
import type { MeetingRequestContext } from './features/meeting/meetingRequestBuilder';
import { ChatHistoryModal } from './features/history/ChatHistoryModal';
import { AppHeader } from './ui/header/AppHeader';
import { ContextButton, ContextPanel, FontSizeControls, HistoryButton, OverlayButton, ScreenReadingToggle, SettingsButton } from './ui/header/HeaderActions';
import { ModeControls } from './ui/header/ModeControls';
import type { AppMode } from './app/appTypes';
import { DEFAULT_MEETING_HISTORY_RETENTION_DAYS, isMeetingHistoryRetentionDue, pruneHistorySessions, readHistory, readMeetingHistoryRetention, removeHistorySession, searchHistory, upsertHistory, writeHistory, writeMeetingHistoryRetention, type HistorySession, type MeetingHistoryRetentionDays } from './history/historyService';
const EMPTY_MEETING_CONTROLLER: MeetingControllerSnapshot = {
  meetingAudioMode: 'microphone',
  setMeetingAudioMode: () => {},
  selectMicrophoneDevice: () => {},
  restoreMeetingHistory: () => {},
  meetingConversationId: '',
  transcriptionLanguage: 'auto',
  setTranscriptionLanguage: () => {},
  reviewBeforeSend: false,
  setReviewBeforeSend: () => {},
  pendingTranscriptReviews: [],
  sendReviewedTranscript: async () => {},
  skipReviewedTranscript: () => {},
  meetingMenuOpen: false,
  setMeetingMenuOpen: () => {},
  microphoneDevices: [],
  microphoneUnavailable: false,
  transcriptOpen: false,
  setTranscriptOpen: () => {},
  isRecording: false,
  isTranscribing: false,
  audioSourceLabel: '',
  audioLevel: 0,
  audioStatus: 'disabled',
  systemAudioStatus: 'off',
  microphoneStatus: 'off',
  pipelineStatus: 'ready',
  pipelineStatusSince: 0,
  audioSignalDetected: false,
  lastStageTimings: {},
  setPipelineStatus: () => {},
  input: '',
  setInput: () => {},
  chatBusy: false,
  answeredSegments: [],
  meetingError: '',
  meetingStatusMessage: '',
  reportError: () => {},
  lastQuestion: '',
  lastAnswer: '',
  liveTranscript: '',
  transcripts: [],
  transcriptSearch: '',
  setTranscriptSearch: () => {},
  filteredTranscripts: [],
  selectedMicrophone: null,
  selectedMicrophoneLabel: '',
  microphoneDevicePresent: false,
  configuredMicrophoneLabel: '',
  displayedAudioSourceLabel: '',
  displayedAudioStatus: '',
  refreshMicrophoneDevices: async () => {},
  stopMeetingCapture: () => {},
  startMeetingCapture: async () => false,
  testMeetingAudio: async () => {},
  saveMeetingTranscript: () => undefined,
  deleteMeetingTranscript: () => undefined,
  clearMeetingHistory: () => undefined,
  historyRetentionDays: DEFAULT_MEETING_HISTORY_RETENTION_DAYS,
  setHistoryRetentionDays: () => true,
  sendQuestion: async () => false,
  sendTypedQuestion: () => undefined,
  sendEditedTranscript: () => undefined,
  cancelCurrentRequest: () => false,
};

type ChatSession = HistorySession;

type SessionDocument = NormalizedDocument;

interface TrainedProfile {
  id: string;
  name: string;
  summary: string;
  context: string;
  createdAt: number;
}

interface ConfiguredProvider {
  id: string;
  label: string;
  adapterType: string;
  model: string;
  baseURL?: string;
  enabled: boolean;
  priority: number;
  status?: string;
  hasApiKey?: boolean;
  assistantCapable?: boolean;
  developerToolCalling?: boolean;
  developerToolCallingVerified?: boolean;
  developerStatus?: string;
  capabilities?: { chat?: boolean; toolCalling?: boolean; streaming?: boolean; stt?: boolean };
  capabilityStates?: Record<string, 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN'>;
  failureCategory?: string;
  failureDetails?: {
    category?: string;
    reason?: string;
    statusCode?: number | null;
    rawMessage?: string;
    requestCapture?: { method?: string; url?: string; body?: string };
  };
  configurationValid?: boolean;
  configurationError?: { code?: string; message?: string };
  lastLatencyMs?: number;
}

interface ConfirmationRequest {
  title: string;
  description: string;
  confirmLabel?: string;
  variant?: 'danger' | 'primary';
  onConfirm: () => void | Promise<void>;
}

interface ScreenReadingPreference {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

const HTTP_URL = runtimeConfig.httpUrl;
const CUSTOM_PROVIDER_MODEL = '__custom_provider_model__';
const {
  maxChatHistoryMessages: MAX_CHAT_HISTORY_MESSAGES,
  maxContextChars: MAX_CONTEXT_CHARS,
} = runtimeConfig.limits;
const PDF_CONTEXT_CHAR_BUDGET = Math.floor(MAX_CONTEXT_CHARS * runtimeConfig.limits.pdfContextBudgetRatio);
function providerResponseError(data: Record<string, unknown>, fallback: string): string {
  if (typeof data.error === 'string') return data.error;
  if (typeof data.detail === 'string') return data.detail;
  if (data.detail && typeof data.detail === 'object' && typeof (data.detail as { message?: unknown }).message === 'string') {
    return (data.detail as { message: string }).message;
  }
  return fallback;
}
function App() {
  const browserDevelopment = isBrowserDevelopment();
  const [chatHistory, setChatHistory] = useState<ChatSession[]>(readHistory);
  const [historyRetention, setHistoryRetention] = useState<MeetingHistoryRetentionDays>(readMeetingHistoryRetention);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
  const [appMode, setAppMode] = useState<AppMode>(() => {
    try {
      const saved = localStorage.getItem('ai-help-agent-active-mode-v1');
      return saved === 'developer' || saved === 'meeting' ? saved : 'meeting';
    } catch {
      return 'meeting';
    }
  });
  useEffect(() => {
    try {
      writeAppState('ai-help-agent-active-mode-v1', appMode);
    } catch {
      // Ignore unavailable storage
    }
  }, [appMode]);
  const [visitedModes, setVisitedModes] = useState<{ meeting: boolean; developer: boolean }>(() => ({
    meeting: appMode === 'meeting',
    developer: appMode === 'developer',
  }));
  useEffect(() => {
    setVisitedModes((prev) => (prev[appMode] ? prev : { ...prev, [appMode]: true }));
  }, [appMode]);
  const [pdfName, setPdfName] = useState('');
  const [pdfLoading, setPdfLoading] = useState(false);
  const [, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [health, setHealth] = useState<{ provider: string; model: string; sttReady?: boolean; sttProvider?: string } | null>(null);
  const [meetingController, setMeetingController] = useState<MeetingControllerSnapshot | null>(null);
  const [meetingScreenReading, setMeetingScreenReading] = useState<ScreenReadingPreference | null>(null);
  const [codingBusy, setCodingBusy] = useState(false);
  const [codingWaitingApproval, setCodingWaitingApproval] = useState(false);
  const [codingRestoreRequest, setCodingRestoreRequest] = useState<CodingHistoryRestoreRequest | null>(null);
  const codingRestoreKeyRef = useRef(0);
  const [sessionDocuments, setSessionDocuments] = useState<SessionDocument[]>([]);
  const [trainedProfiles, setTrainedProfiles] = useState<TrainedProfile[]>(() => {
    try {
      const raw = localStorage.getItem('trained-profiles-v1');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [activeProfileId, setActiveProfileId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('active-profile-id-v1') || null;
    } catch {
      return null;
    }
  });
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [profileTraining, setProfileTraining] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [jobDescription, setJobDescription] = useState('');
  const [interviewConfig, setInterviewConfig] = useState<InterviewContextConfig>(() => readPersistedInterviewContext());
  const [backgroundSearch, setBackgroundSearch] = useState('');
  const [backgroundOptionsOpen, setBackgroundOptionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'providers' | 'permissions' | 'mcp' | 'plugins'>('providers');
  useEffect(() => {
    const onOpenProviders = () => {
      setSettingsTab('providers');
      setSettingsOpen(true);
    };
    window.addEventListener('ai-help-agent:open-providers', onOpenProviders);
    return () => window.removeEventListener('ai-help-agent:open-providers', onOpenProviders);
  }, []);
  const [codingSandboxSettings, setCodingSandboxSettings] = useState<CodingExecutionSettings>(() => readCodingExecutionSettings());
  const [selectedSandboxProjectKey, setSelectedSandboxProjectKey] = useState<string>('');
  const [brokerProjectRoots, setBrokerProjectRoots] = useState<string[]>([]);
  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'permissions') return;
    let active = true;
    void fetch(`${runtimeConfig.services.http.baseUrl}/api/coding/project-state`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !Array.isArray(data.registeredProjects)) return;
        setBrokerProjectRoots(data.registeredProjects.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [settingsOpen, settingsTab]);
  const savedCodingProjects = useMemo(() => {
    if (!settingsOpen) return [];
    const byKey = new Map<string, { root: string; name: string }>();
    const addRoot = (rawRoot: string | null | undefined, name?: string) => {
      const clean = String(rawRoot || '').trim();
      const key = normalizeSandboxProjectKey(clean);
      if (!clean || !key || byKey.has(key)) return;
      const fallbackName = clean.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean).pop() || clean;
      byKey.set(key, { root: clean, name: name || fallbackName });
    };
    for (const p of readSavedCodingProjects()) {
      addRoot(p.root, p.name);
    }
    for (const conv of readCodingConversationStates()) {
      addRoot(conv.projectRoot);
    }
    try {
      addRoot(localStorage.getItem('ai_help_agent_coding_project_root'));
    } catch {
      // ignore storage errors
    }
    for (const root of brokerProjectRoots) {
      addRoot(root);
    }
    return Array.from(byKey.values());
  }, [brokerProjectRoots, settingsOpen]);
  const activeSandboxOverride = selectedSandboxProjectKey
    ? codingSandboxSettings.projectOverrides?.[selectedSandboxProjectKey]
    : undefined;
  const activeSandboxRules: CodingSandboxRules = selectedSandboxProjectKey
    ? {
        allowRules: activeSandboxOverride?.sandboxRules?.allowRules || [],
        denyRules: activeSandboxOverride?.sandboxRules?.denyRules || [],
        askRules: activeSandboxOverride?.sandboxRules?.askRules || [],
        readOnlyPaths: activeSandboxOverride?.sandboxRules?.readOnlyPaths || [],
        writablePaths: activeSandboxOverride?.sandboxRules?.writablePaths || [],
        allowedNetworkDestinations: activeSandboxOverride?.sandboxRules?.allowedNetworkDestinations || [],
      }
    : codingSandboxSettings.sandboxRules;
  const updateCodingSandboxSettings = (next: Partial<CodingExecutionSettings>) => {
    const updated = { ...readCodingExecutionSettings(), ...next };
    writeCodingExecutionSettings(updated);
    setCodingSandboxSettings(updated);
  };
  const updateCodingSandboxRules = (field: keyof CodingSandboxRules, rawValue: string) => {
    const parsed = Array.from(new Set(rawValue.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean)));
    const current = readCodingExecutionSettings();
    if (!selectedSandboxProjectKey) {
      updateCodingSandboxSettings({
        sandboxRules: {
          ...current.sandboxRules,
          [field]: parsed,
        },
      });
      return;
    }
    const prevOverride = current.projectOverrides?.[selectedSandboxProjectKey] || {};
    updateCodingSandboxSettings({
      projectOverrides: {
        ...current.projectOverrides,
        [selectedSandboxProjectKey]: {
          ...prevOverride,
          sandboxRules: {
            ...(prevOverride.sandboxRules || {}),
            [field]: parsed,
          },
        },
      },
    });
  };
  const [providerId, setProviderId] = useState<ProviderId | null>(null);
  const [providerKey, setProviderKey] = useState('');
  const [providerModel, setProviderModel] = useState('');
  const [providerModelIsCustom, setProviderModelIsCustom] = useState(false);
  const [providerBaseURL, setProviderBaseURL] = useState('');
  const [providerSaving, setProviderSaving] = useState(false);
  const [providerRefreshing, setProviderRefreshing] = useState(false);
  const [discoveringLocal, setDiscoveringLocal] = useState(false);
  const [localProviders, setLocalProviders] = useState<Array<{ id: string; type: string; name: string; baseUrl: string; models: string[]; defaultModel: string }>>([]);
  const [localDiscoveryMessage, setLocalDiscoveryMessage] = useState('');
  const providerHydrationPromiseRef = useRef<Promise<void> | null>(null);
  const providerHydrationAbortControllerRef = useRef<AbortController | null>(null);
  const [selfTestingProviderId, setSelfTestingProviderId] = useState<string | null>(null);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [configuredProviders, setConfiguredProviders] = useState<ConfiguredProvider[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string | null>(null);
  const [speechProviderId, setSpeechProviderId] = useState('');
  const [allowWeakFallback, setAllowWeakFallback] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('ai_help_agent_allow_weak_fallback_on_429') === '1';
    } catch {
      return false;
    }
  });
  const handleAllowWeakFallbackChange = (enabled: boolean) => {
    setAllowWeakFallback(enabled);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('ai_help_agent_allow_weak_fallback_on_429', enabled ? '1' : '0');
      }
    } catch {
      // ignore storage errors
    }
  };
  const [approvedRoots, setApprovedRoots] = useState<string[]>(() => {
    try {
      if (typeof window === 'undefined') return [];
      const raw = window.localStorage.getItem('ai_help_agent_approved_roots');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
    } catch {
      return [];
    }
  });
  const handleAddApprovedRoot = (folderPath: string): string | null => {
    const cleaned = String(folderPath || '').trim();
    if (!cleaned) return 'Folder path is required.';
    const norm = cleaned.replace(/\\/g, '/').toLowerCase();
    const blocked = (
      norm === 'c:/windows' || norm.startsWith('c:/windows/')
      || norm === 'c:/program files' || norm.startsWith('c:/program files/')
      || norm === 'c:/program files (x86)' || norm.startsWith('c:/program files (x86)/')
      || norm === 'c:/programdata' || norm.startsWith('c:/programdata/')
      || /(?:^|\/)(?:\.ssh|\.gnupg|\.aws)(?:\/|$)/i.test(norm)
      || /\/google\/chrome\/user data|\/microsoft\/edge\/user data|\/mozilla\/firefox\/profiles|\/login data|\/web data/i.test(norm)
    );
    if (blocked) {
      return 'PATH_DENYLISTED: Protected system or credential path cannot be added.';
    }
    setApprovedRoots((prev) => {
      if (prev.some((p) => p.toLowerCase() === cleaned.toLowerCase())) return prev;
      const next = [...prev, cleaned].slice(0, 8);
      try {
        window.localStorage.setItem('ai_help_agent_approved_roots', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
    return null;
  };
  const handleRemoveApprovedRoot = (folderPath: string) => {
    setApprovedRoots((prev) => {
      const next = prev.filter((p) => p !== folderPath);
      try {
        window.localStorage.setItem('ai_help_agent_approved_roots', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const [effectiveSpeechProviderId, setEffectiveSpeechProviderId] = useState('');
  const [providerLabel, setProviderLabel] = useState('');
  const [providerEnabled, setProviderEnabled] = useState(true);
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resumeFileInputRef = useRef<HTMLInputElement>(null);
  const jobDescriptionFileInputRef = useRef<HTMLInputElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const activeProfile = trainedProfiles.find((profile) => profile.id === activeProfileId) ?? null;
  const microphoneDevicePresent = meetingController?.microphoneDevicePresent ?? false;
  const meetingRequestContext = useMemo<MeetingRequestContext>(() => ({
    sessionDocuments,
    activeProfile,
    interviewConfig,
    microphoneDevicePresent,
    contextCharBudget: PDF_CONTEXT_CHAR_BUDGET,
    maxHistoryMessages: MAX_CHAT_HISTORY_MESSAGES,
    maxContextChars: MAX_CONTEXT_CHARS,
  }), [activeProfile, interviewConfig, microphoneDevicePresent, sessionDocuments]);
  const acceptedQuestionHistoryRef = useRef<string[]>([]);
  const rememberAcceptedQuestion = useCallback((question: string) => {
    const fingerprint = questionFingerprintForComparison(question);
    const history = acceptedQuestionHistoryRef.current;
    if (!fingerprint || history.includes(fingerprint)) return false;
    acceptedQuestionHistoryRef.current = [...history, fingerprint].slice(-5);
    return true;
  }, []);
  const meeting = meetingController ?? EMPTY_MEETING_CONTROLLER;
  const {
    meetingMenuOpen, setMeetingMenuOpen,
    microphoneDevices, microphoneUnavailable, selectedMicrophoneLabel,
    isRecording, isTranscribing,
    pipelineStatus, chatBusy: meetingChatBusy,
    answeredSegments: meetingAnsweredSegments,
  } = meeting;
  const requestConfirmation = useCallback((request: ConfirmationRequest) => {
    setConfirmation(request);
  }, []);

  const addMeetingHistoryEntry = useCallback((entry: HistorySession) => {
    setChatHistory((previous) => upsertHistory(previous, entry));
  }, []);

  const clearMeetingHistory = useCallback(() => {
    setChatHistory((previous) => previous.filter((session) => session.mode !== 'meeting'));
  }, []);

  const changeHistoryRetention = useCallback((retention: MeetingHistoryRetentionDays) => {
    const saved = meetingController?.setHistoryRetentionDays(retention);
    if (saved === false || (saved === undefined && !writeMeetingHistoryRetention(retention))) {
      throw new Error('Could not save the history retention setting.');
    }
    setHistoryRetention(retention);
    setChatHistory((previous) => pruneHistorySessions(previous, retention));
  }, [meetingController]);

  const closeConfirmation = useCallback(() => {
    setConfirmation(null);
  }, []);

  useEffect(() => {
    if (!writeHistory(chatHistory)) {
      setError('Chat history could not be saved because browser storage is full or unavailable.');
    }
  }, [chatHistory]);
  useEffect(() => {
    const pruneExpiredHistory = () => {
      const retention = readMeetingHistoryRetention();
      setChatHistory((current) => {
        const retained = pruneHistorySessions(current, retention);
        return retained.length === current.length ? current : retained;
      });
      if (isMeetingHistoryRetentionDue(retention)) {
        if (writeMeetingHistoryRetention(DEFAULT_MEETING_HISTORY_RETENTION_DAYS)) {
          setHistoryRetention(DEFAULT_MEETING_HISTORY_RETENTION_DAYS);
        } else {
          setError('Scheduled history was deleted, but the retention setting could not be reset. Update it in Chat history.');
        }
      }
    };
    pruneExpiredHistory();
    const timer = window.setInterval(pruneExpiredHistory, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const resetProviderForm = useCallback(() => {
    setEditingProviderId(null);
    setProviderId(null);
    setProviderKey('');
    setProviderModel('');
    setProviderModelIsCustom(false);
    setProviderBaseURL('');
    setProviderLabel('');
    setProviderEnabled(true);
  }, []);

  useEffect(() => {
    if (settingsOpen) return;
    resetProviderForm();
  }, [resetProviderForm, settingsOpen]);

  useEffect(() => {
    if (configuredProviders.length === 0) return;
    const selectedProviderType = configuredProviders.find((provider) => provider.id === activeProviderId)?.adapterType || null;
    const persisted = writePersistedProviderSettings(selectedProviderType, configuredProviders.map((provider) => ({
      id: provider.id,
      label: provider.label,
      adapterType: provider.adapterType,
      model: provider.model,
      baseURL: provider.baseURL || '',
      enabled: provider.enabled,
      priority: provider.priority,
      status: provider.status || 'unknown',
    })));
    if (!persisted) setError('Provider settings could not be saved in browser storage.');
  }, [activeProviderId, configuredProviders]);

  useEffect(() => {
    writeAppState('trained-profiles-v1', JSON.stringify(trainedProfiles));
  }, [trainedProfiles]);

  useEffect(() => {
    if (activeProfileId) {
      writeAppState('active-profile-id-v1', activeProfileId);
    } else {
      clearAppState('active-profile-id-v1');
    }
  }, [activeProfileId]);

  useEffect(() => {
    writePersistedInterviewContext(interviewConfig);
  }, [interviewConfig]);

  const savedJobDescription = sessionDocuments.find((document) => document.name === 'Job Description: Pasted text')?.text || '';
  const closeContextMenu = useCallback(() => {
    setContextMenuOpen(false);
    setBackgroundOptionsOpen(false);
    setBackgroundSearch('');
    setJobDescription(savedJobDescription);
  }, [savedJobDescription]);

  const openContextMenu = useCallback(() => {
    setJobDescription(savedJobDescription);
    setContextMenuOpen(true);
  }, [savedJobDescription]);

  useEffect(() => {
    if (!settingsOpen && !historyOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (confirmation || profileDialogOpen) return;
      if (settingsOpen && providerSaving) return;
      if (settingsOpen) setSettingsOpen(false);
      if (historyOpen) setHistoryOpen(false);
    };

    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [confirmation, historyOpen, profileDialogOpen, providerSaving, settingsOpen]);

  useEffect(() => {
    if ((!contextMenuOpen && !meetingMenuOpen) || confirmation || profileDialogOpen) return;
    const closePopoverOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (contextMenuOpen) closeContextMenu();
      if (meetingMenuOpen) setMeetingMenuOpen(false);
    };
    const closeContextOnOutsidePointer = (event: MouseEvent) => {
      if (!contextMenuOpen || !(event.target instanceof Node)) return;
      const target = event.target as Element;
      if (contextMenuRef.current?.contains(target) || target.closest('[data-context-toggle]')) return;
      closeContextMenu();
    };
    document.addEventListener('keydown', closePopoverOnEscape);
    document.addEventListener('mousedown', closeContextOnOutsidePointer);
    return () => {
      document.removeEventListener('keydown', closePopoverOnEscape);
      document.removeEventListener('mousedown', closeContextOnOutsidePointer);
    };
  }, [closeContextMenu, confirmation, contextMenuOpen, meetingMenuOpen, profileDialogOpen, setMeetingMenuOpen]);

  // --- Fetch health info on mount ---
  useEffect(() => {
    fetch(`${HTTP_URL}/api/health`)
      .then((r) => r.json())
      .then((data) => setHealth({ provider: data.provider, model: data.model }))
      .catch(() => setError(`Cannot reach the AI server at ${HTTP_URL}.`));
  }, []);

  const { domain, background, microphoneDeviceId } = interviewConfig;
  const filteredBackgroundOptions = INTERVIEW_BACKGROUND_OPTIONS.filter((option) => (
    !background.includes(option)
    && (!backgroundSearch.trim() || option.toLowerCase().includes(backgroundSearch.trim().toLowerCase()))
  ));

  const selectDomain = (value: string) => {
    setInterviewConfig((current) => ({ ...current, domain: value || null }));
  };

  const toggleBackground = (technology: string) => {
    setInterviewConfig((current) => ({
      ...current,
      background: current.background.includes(technology)
        ? current.background.filter((item) => item !== technology)
        : [...current.background, technology],
    }));
  };

  const clearSessionContext = useCallback(() => {
    setSessionDocuments([]);
    setPdfName('');
    setJobDescription('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (resumeFileInputRef.current) resumeFileInputRef.current.value = '';
    if (jobDescriptionFileInputRef.current) jobDescriptionFileInputRef.current.value = '';
    setStatusMessage('Session context cleared.');
  }, []);

  const requestClearSessionContext = useCallback(() => {
    requestConfirmation({
      title: 'Clear session uploads?',
      description: 'This removes the uploaded Resume and Job Description from the current session. Trained profiles are kept.',
      confirmLabel: 'Clear uploads',
      onConfirm: clearSessionContext,
    });
  }, [clearSessionContext, requestConfirmation]);

  const deleteProfile = useCallback((profileId: string) => {
    const profile = trainedProfiles.find((item) => item.id === profileId);
    if (!profile) return;
    requestConfirmation({
      title: 'Delete trained profile?',
      description: `Delete "${profile.name}" permanently? The currently uploaded session documents will not be changed.`,
      confirmLabel: 'Delete profile',
      onConfirm: () => {
        setTrainedProfiles((prev) => prev.filter((item) => item.id !== profileId));
        setActiveProfileId((current) => (current === profileId ? null : current));
        setStatusMessage('Profile deleted.');
      },
    });
  }, [requestConfirmation, trainedProfiles]);

  const replaceSessionDocuments = useCallback((documentLabel: string, documents: SessionDocument[]) => {
    setSessionDocuments((previous) => [
      ...previous.filter((document) => !document.name.startsWith(`${documentLabel}:`)),
      ...documents,
    ]);
  }, []);

  const removeSessionDocuments = useCallback((documentLabel: string) => {
    setSessionDocuments((previous) => previous.filter((document) => !document.name.startsWith(`${documentLabel}:`)));
    if (documentLabel === 'Resume') setPdfName('');
    if (documentLabel === 'Job Description') setJobDescription('');
  }, []);

  const requestRemoveResume = useCallback(() => {
    requestConfirmation({
      title: 'Remove Resume?',
      description: 'Remove the current Resume from this session context. The Job Description and trained profiles will remain.',
      confirmLabel: 'Remove Resume',
      onConfirm: () => {
        removeSessionDocuments('Resume');
        setStatusMessage('Resume removed from session context.');
      },
    });
  }, [removeSessionDocuments, requestConfirmation]);

  const requestRemoveJobDescription = useCallback(() => {
    requestConfirmation({
      title: 'Remove Job Description?',
      description: 'Remove the current Job Description from this session context. The Resume will remain.',
      confirmLabel: 'Remove Job Description',
      onConfirm: () => {
        removeSessionDocuments('Job Description');
        setStatusMessage('Job Description removed from session context.');
      },
    });
  }, [removeSessionDocuments, requestConfirmation]);

  const handlePdfUpload = useCallback(async (event: React.ChangeEvent<HTMLInputElement>, documentType: 'resume' | 'job-description' | 'session' = 'session') => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    setPdfLoading(true);
    setError('');
    setStatusMessage('');

    try {
      const extractedDocs = await extractPdfDocuments(files, documentType, runtimeConfig);

      if (!extractedDocs.length) return;
      const documentLabel = documentType === 'resume'
        ? 'Resume'
        : documentType === 'job-description'
          ? 'Job Description'
          : 'Session Document';
      replaceSessionDocuments(documentLabel, extractedDocs);
      if (documentLabel === 'Resume') {
        setPdfName(extractedDocs.map((doc) => doc.name).join(', '));
      }
      if (documentLabel === 'Job Description') setJobDescription('');
      setStatusMessage(`${extractedDocs.length} PDF document${extractedDocs.length > 1 ? 's were' : ' was'} added to session context.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPdfLoading(false);
      event.target.value = '';
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [replaceSessionDocuments]);

  const handleResumeUpload = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    void handlePdfUpload(event, 'resume');
  }, [handlePdfUpload]);

  const handleJobDescriptionPdfUpload = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    await handlePdfUpload(event, 'job-description');
  }, [handlePdfUpload]);

  const saveJobDescription = useCallback(() => {
    const text = jobDescription.trim();
    if (!text) return;

    const pastedDocument = createPastedDocument(jobDescription);
    if (!pastedDocument) return;
    setSessionDocuments((previous) => [
      ...previous.filter((document) => !document.name.startsWith('Job Description:')),
      pastedDocument,
    ]);
    setStatusMessage('Pasted job description added to session context.');
    setError('');
  }, [jobDescription]);

  const trainProfile = useCallback(() => {
    if (!sessionDocuments.length) {
      setError('Upload at least one readable PDF before creating a trained profile.');
      return;
    }

    const suggestedName = sessionDocuments[0]?.name.replace(/\.pdf$/i, '') || 'Profile';
    setProfileNameDraft(suggestedName);
    setProfileDialogOpen(true);
    setError('');
  }, [sessionDocuments]);

  const completeProfileTraining = useCallback(async (profileName: string) => {
    if (profileTraining) return;
    setProfileTraining(true);
    const trimmedName = profileName.trim();
    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      const context = sessionDocuments
        .map((doc) => `Document: ${doc.name}\n${doc.text}`)
        .join('\n\n');
      const summary = `Session context from ${sessionDocuments.length} document${sessionDocuments.length > 1 ? 's' : ''}.`;

      setTrainedProfiles((prev) => {
        const normalized = trimmedName.toLowerCase();
        const existingIndex = prev.findIndex((profile) => profile.name.toLowerCase() === normalized);
        const profile: TrainedProfile = {
          id: existingIndex >= 0 ? prev[existingIndex].id : crypto.randomUUID(),
          name: trimmedName,
          summary,
          context: truncateContextText(context, MAX_CONTEXT_CHARS),
          createdAt: Date.now(),
        };
        if (existingIndex >= 0) {
          const next = [...prev];
          next[existingIndex] = profile;
          return next;
        }
        return [profile, ...prev];
      });
      setStatusMessage(`Profile "${trimmedName}" is ready.`);
      setError('');
      setProfileDialogOpen(false);
      setProfileNameDraft('');
    } catch (err) {
      setError(`Training failed: ${(err as Error).message}`);
    } finally {
      setProfileTraining(false);
    }
  }, [profileTraining, sessionDocuments]);

  const chooseProvider = (value: ProviderId) => {
    if (editingProviderId) return;
    setProviderId(value);
    setProviderKey('');
    setProviderModel('');
    setProviderModelIsCustom(false);
    setProviderBaseURL(getProviderConfig(value)?.baseURL || '');
  };
  const providerModelChoices = providerId ? getModelsForProvider(providerId) : [];
  const isCustomProvider = providerId ? allowsCustomModel(providerId) : false;
  const requiresApiKey = providerId ? providerRequiresApiKey(providerId) : true;
  const providerModelError = providerId
    ? getProviderModelValidationError(providerId, providerModel)
      || (isProviderEndpointRequired(providerId)
        && !isValidCustomProviderEndpoint(providerBaseURL)
        ? 'Enter a valid HTTP(S) endpoint URL for this provider.'
        : null)
    : null;
  const editingProvider = configuredProviders.find((provider) => provider.id === editingProviderId);
  const providerFormDirty = !editingProvider || (
    providerLabel.trim() !== editingProvider.label
    || providerEnabled !== editingProvider.enabled
    || providerModel !== editingProvider.model
    || (providerBaseURL || '') !== (editingProvider.baseURL || '')
    || Boolean(providerKey.trim())
  );
  const canSaveProvider = !providerSaving
    && Boolean(providerId)
    && !providerModelError
    && providerFormDirty
    && (!requiresApiKey || Boolean(providerKey.trim()) || Boolean(editingProvider));

  const loadConfiguredProviders = useCallback(async (signal: AbortSignal) => {
    const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers`, { signal });
    if (!response.ok) {
      throw new ProviderHydrationRequestError(
        `Could not load providers (HTTP ${response.status}).`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    const data = await response.json();
    let providers = Array.isArray(data.providers) ? data.providers : [];
    const savedProviderSettings = readPersistedProviderSettings();
    const backendHasEveryProviderKey = providers.length > 0
      && providers.every((provider: ConfiguredProvider) => provider.hasApiKey === true);
    const persistedSecrets = browserDevelopment || backendHasEveryProviderKey
      ? {}
      : await readProviderSecrets();
    const failedSecretRestores: string[] = [];

    // In desktop mode, rehydrate OS-stored secrets after a backend restart.
    // Browser preview deliberately has no renderer-side credential store.
    for (const provider of providers) {
      const adapterType = provider.adapterType;
      const apiKey = adapterType
        ? getProviderSecret(persistedSecrets, String(provider.id || ''), adapterType)
        : '';
      if (!adapterType || !apiKey || provider.hasApiKey === true) continue;
      const hydrated = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers/${encodeURIComponent(provider.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey }),
        signal,
      });
      const hydratedData = await hydrated.json();
      const restoredProvider = Array.isArray(hydratedData.providers)
        ? hydratedData.providers.find((item: ConfiguredProvider) => item.id === provider.id)
        : undefined;
      if (hydrated.ok && Array.isArray(hydratedData.providers) && restoredProvider?.hasApiKey === true) {
        providers = hydratedData.providers;
        const providerId = String(provider.id || '');
        if (providerId) {
          Object.assign(
            persistedSecrets,
            setProviderSecret(persistedSecrets, providerId, adapterType, apiKey),
          );
          delete persistedSecrets[adapterType];
        }
      } else {
        if (hydrated.status === 408 || hydrated.status === 429 || hydrated.status >= 500) {
          throw new ProviderHydrationRequestError(
            `Could not restore a saved API key for ${provider.label} (HTTP ${hydrated.status}).`,
            true,
          );
        }
        failedSecretRestores.push(String(provider.label || adapterType));
        providers = providers.map((item: ConfiguredProvider) => item.id === provider.id
          ? { ...item, hasApiKey: false, status: 'UNCONFIGURED' }
          : item);
      }
    }

    setConfiguredProviders(providers);
    const activeProvider = typeof data.activeProvider === 'string'
      ? providers.find((provider: ConfiguredProvider) => provider.id === data.activeProvider)
      : undefined;
    setActiveProviderId(typeof data.activeProvider === 'string' ? data.activeProvider : null);
    if (typeof data.fallbackEnabled === 'boolean') setFallbackEnabled(data.fallbackEnabled);
    setSpeechProviderId(typeof data.sttProvider === 'string' ? data.sttProvider : '');
    setEffectiveSpeechProviderId(typeof data.effectiveSttProvider === 'string' ? data.effectiveSttProvider : '');
    if (providers.length === 0) {
      const savedProviderMetadata = savedProviderSettings.providers;
      const savedProviders = savedProviderMetadata.flatMap((saved) => {
        const adapterType = typeof saved.adapterType === 'string' ? saved.adapterType : '';
        const savedId = typeof saved.id === 'string' ? saved.id : '';
        const apiKey = adapterType ? getProviderSecret(persistedSecrets, savedId, adapterType) : '';
        if (!adapterType || !getProviderConfig(adapterType)) return [];
        return [{
          ...(savedId ? { providerId: savedId, createNew: true } : { createNew: true }),
          label: String(saved.label || adapterType),
          adapterType,
          apiKey,
          model: String(saved.model || getDefaultModel(adapterType)),
          baseURL: String(saved.baseURL || getProviderConfig(adapterType)?.baseURL || ''),
          enabled: typeof saved.enabled === 'boolean' ? saved.enabled : true,
        }];
      });
      const restoredAdapters = new Set(savedProviders.map((provider) => provider.adapterType));
      const legacySavedProviders = getProviderIds().flatMap((name) => {
        const preset = getProviderConfig(name);
        if (!preset || !persistedSecrets[name] || restoredAdapters.has(name)) return [];
        return [{
          createNew: true,
          label: preset.displayName,
          adapterType: name,
          apiKey: persistedSecrets[name],
          model: preset.defaultModel,
          baseURL: preset.baseURL,
          enabled: true,
        }];
      });
      for (const provider of [...savedProviders, ...legacySavedProviders]) {
        const restored = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(provider),
          signal,
        });
        const restoredData = await restored.json();
        if (!restored.ok) {
          if (restored.status === 408 || restored.status === 429 || restored.status >= 500) {
            throw new ProviderHydrationRequestError(
              `Could not restore a saved provider (${restored.status}).`,
              true,
            );
          }
          failedSecretRestores.push(provider.label);
          continue;
        }
        const savedProviderId = String(restoredData.provider?.id || '');
        if (savedProviderId && provider.apiKey) {
          Object.assign(
            persistedSecrets,
            setProviderSecret(persistedSecrets, savedProviderId, provider.adapterType, provider.apiKey),
          );
          delete persistedSecrets[provider.adapterType];
        }
      }
      const hydrated = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers`, { signal });
      if (!hydrated.ok) {
        throw new ProviderHydrationRequestError(
          `Could not reload providers after credential restoration (HTTP ${hydrated.status}).`,
          hydrated.status === 408 || hydrated.status === 429 || hydrated.status >= 500,
        );
      }
      const hydratedData = await hydrated.json();
      const restoredProviders = Array.isArray(hydratedData.providers) ? hydratedData.providers : [];
      providers = restoredProviders;
      setConfiguredProviders(restoredProviders);
      setActiveProviderId(typeof hydratedData.activeProvider === 'string' ? hydratedData.activeProvider : null);
      if (typeof hydratedData.fallbackEnabled === 'boolean') setFallbackEnabled(hydratedData.fallbackEnabled);
      setSpeechProviderId(typeof hydratedData.sttProvider === 'string' ? hydratedData.sttProvider : '');
      setEffectiveSpeechProviderId(typeof hydratedData.effectiveSttProvider === 'string' ? hydratedData.effectiveSttProvider : '');
      const restoredActiveProvider = typeof hydratedData.activeProvider === 'string'
        ? restoredProviders.find((provider: ConfiguredProvider) => provider.id === hydratedData.activeProvider)
        : undefined;
      if (restoredProviders.length > 0) {
        const persisted = writePersistedProviderSettings(
          restoredActiveProvider?.adapterType || restoredProviders[0]?.adapterType || null,
          restoredProviders.map((provider: ConfiguredProvider) => ({
            id: provider.id,
            label: provider.label,
            adapterType: provider.adapterType,
            model: provider.model,
            baseURL: provider.baseURL || '',
            enabled: provider.enabled,
            priority: provider.priority,
            status: provider.status,
          })),
        );
        if (!persisted && restoredProviders.some((provider: ConfiguredProvider) => provider.hasApiKey)) {
          setError('Provider keys are available for this session but could not be saved for restart recovery.');
        }
      }
    } else {
      const persisted = writePersistedProviderSettings(
        activeProvider?.adapterType || providers[0]?.adapterType || null,
        providers.map((provider: ConfiguredProvider) => ({
          id: provider.id,
          label: provider.label,
          adapterType: provider.adapterType,
          model: provider.model,
          baseURL: provider.baseURL || '',
          enabled: provider.enabled,
          priority: provider.priority,
          status: provider.status,
        })),
      );
      if (!persisted && providers.some((provider: ConfiguredProvider) => provider.hasApiKey)) {
        setError('Provider keys are available for this session but could not be saved for restart recovery.');
      }
    }
    if (failedSecretRestores.length > 0) {
      setError(`Could not restore a saved API key for ${failedSecretRestores.join(', ')}. Re-enter the key in provider settings.`);
    }
  }, [browserDevelopment]);

  const refreshConfiguredProviders = useCallback(() => {
    if (providerHydrationPromiseRef.current) return providerHydrationPromiseRef.current;
    const controller = new AbortController();
    providerHydrationAbortControllerRef.current = controller;
    setProviderRefreshing(true);
    setError('');
    const hydration = retryProviderHydration(
      (signal) => loadConfiguredProviders(signal),
      { signal: controller.signal, delaysMs: runtimeConfig.providerHydration.retryDelaysMs },
    ).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      setError(`Could not load providers: ${(err as Error).message}`);
      throw err;
    }).finally(() => {
      if (providerHydrationPromiseRef.current === hydration) {
        providerHydrationPromiseRef.current = null;
        providerHydrationAbortControllerRef.current = null;
        setProviderRefreshing(false);
      }
    });
    providerHydrationPromiseRef.current = hydration;
    return hydration;
  }, [loadConfiguredProviders]);

  useEffect(() => {
    void refreshConfiguredProviders().catch(() => undefined);
  }, [refreshConfiguredProviders, settingsOpen]);

  useEffect(() => () => {
    const controller = providerHydrationAbortControllerRef.current;
    providerHydrationPromiseRef.current = null;
    providerHydrationAbortControllerRef.current = null;
    controller?.abort();
  }, []);

  const saveConfiguredProvider = async () => {
    if (!providerId) {
      setError('Select a provider.');
      return;
    }
    const editingProvider = configuredProviders.find((provider) => provider.id === editingProviderId);
    const needsKey = providerRequiresApiKey(providerId);
    if (!providerModel.trim() || (!editingProvider && needsKey && !providerKey.trim())) {
      setError(editingProvider ? 'Model is required.' : needsKey ? 'API key and model are required.' : 'Model is required.');
      return;
    }
    const modelError = providerModelError;
    if (modelError) {
      setError(modelError);
      return;
    }
    setProviderSaving(true);
    setError('');
    try {
      if (providerKey.trim() && !browserDevelopment) await ensureProviderSecretStorage();
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(editingProvider ? { providerId: editingProvider.id } : { createNew: true }),
          label: providerLabel || getProviderConfig(providerId)?.displayName || providerId,
          adapterType: providerId,
          apiKey: providerKey,
          model: providerModel,
          baseURL: providerBaseURL,
          enabled: providerEnabled,
          fallbackEnabled,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Could not save provider.'));
      if (providerKey.trim() && data.provider?.hasApiKey !== true) {
        throw new Error('Provider settings were not saved with the API key. The backend did not confirm the credential.');
      }
      const secrets = browserDevelopment ? {} : await readProviderSecrets();
      const savedProviderId = String(data.provider?.id || '');
      if (!savedProviderId) throw new Error('Provider was saved but its instance ID was not returned.');
      if (providerKey.trim()) {
        Object.assign(secrets, setProviderSecret(secrets, savedProviderId, providerId, providerKey));
        delete secrets[providerId];
      }
      const providers = Array.isArray(data.providers) ? data.providers : [];
      const activeProviderType = typeof data.activeProvider === 'string'
        ? providers.find((provider: ConfiguredProvider) => provider.id === data.activeProvider)?.adapterType || null
        : null;
      if (!browserDevelopment) await persistProviderSecrets(secrets);
      const persisted = writePersistedProviderSettings(activeProviderType, providers);
      setConfiguredProviders(providers);
      setActiveProviderId(typeof data.activeProvider === 'string' ? data.activeProvider : null);
      setSpeechProviderId(typeof data.sttProvider === 'string' ? data.sttProvider : '');
      setEffectiveSpeechProviderId(typeof data.effectiveSttProvider === 'string' ? data.effectiveSttProvider : '');
      setFallbackEnabled(typeof data.fallbackEnabled === 'boolean' ? data.fallbackEnabled : fallbackEnabled);
      resetProviderForm();
      setStatusMessage(browserDevelopment
        ? 'Provider and key saved in the encrypted local vault. Browser and Electron can use it on this Windows account.'
        : persisted
          ? 'Provider saved.'
          : 'Provider is available for this session, but its key could not be saved for restart recovery.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProviderSaving(false);
    }
  };

  const editConfiguredProvider = (provider: ConfiguredProvider) => {
    setEditingProviderId(provider.id);
    setProviderId(provider.adapterType as ProviderId);
    setProviderModel(provider.model);
    setProviderModelIsCustom(
      allowsCustomModel(provider.adapterType)
      && !getModelsForProvider(provider.adapterType).some((model) => model.id === provider.model),
    );
    setProviderBaseURL(provider.baseURL || '');
    setProviderLabel(provider.label);
    setProviderEnabled(provider.enabled);
    setProviderKey('');
    setError('');
  };

  const cancelProviderEdit = () => {
    resetProviderForm();
    setError('');
  };

  const detectLocalProviders = async () => {
    setDiscoveringLocal(true);
    setLocalDiscoveryMessage('');
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/providers/local/discover`);
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Could not probe local providers.'));
      const found = Array.isArray(data.providers) ? data.providers : [];
      setLocalProviders(found);
      setLocalDiscoveryMessage(
        found.length > 0
          ? `Detected ${found.length} local provider${found.length > 1 ? 's' : ''}. Click a model below to fill the form.`
          : 'No running Ollama (11434) or LM Studio (1234) server was found on localhost.',
      );
    } catch (err) {
      setLocalProviders([]);
      setLocalDiscoveryMessage((err as Error).message);
    } finally {
      setDiscoveringLocal(false);
    }
  };

  const applyDetectedLocalModel = (
    localProvider: { id: string; type: string; name: string; baseUrl: string },
    modelId: string,
  ) => {
    const mappedType = (localProvider.type === 'ollama' ? 'ollama' : 'lmstudio') as ProviderId;
    setEditingProviderId(null);
    setProviderId(mappedType);
    setProviderKey('');
    setProviderLabel(localProvider.name);
    setProviderBaseURL(localProvider.baseUrl);
    setProviderModel(modelId);
    setProviderModelIsCustom(true);
    setProviderEnabled(true);
    setError('');
  };

  const setConfiguredActiveProvider = async (provider: ConfiguredProvider) => {
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/active-provider`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerId: provider.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Could not activate provider.'));
      const providers = Array.isArray(data.providers) ? data.providers : configuredProviders;
      setConfiguredProviders(providers);
      setActiveProviderId(typeof data.activeProvider === 'string' ? data.activeProvider : null);
      writePersistedProviderSettings(provider.adapterType, providers);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const changeFallbackEnabled = async (enabled: boolean) => {
    setProviderSaving(true);
    setError('');
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/fallback`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Could not update provider fallback.'));
      setFallbackEnabled(data.fallbackEnabled === true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProviderSaving(false);
    }
  };

  const selfTestConfiguredProvider = async (provider: ConfiguredProvider) => {
    setSelfTestingProviderId(provider.id);
    setError('');
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers/self-test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider_id: provider.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Provider self-test failed.'));
      setConfiguredProviders((current) => current.map((item) => item.id === provider.id
        ? {
          ...item,
          status: String(data.status || item.status || 'UNKNOWN'),
          failureCategory: typeof data.failureCategory === 'string' ? data.failureCategory : undefined,
          failureDetails: data.failureDetails && typeof data.failureDetails === 'object'
            ? data.failureDetails
            : undefined,
          developerToolCallingVerified: data.toolCalling === true,
          lastLatencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : item.lastLatencyMs,
        }
        : item));
      const latencyNote = typeof data.latencyMs === 'number'
        ? ` (${data.latencyMs >= 1000 ? `${(data.latencyMs / 1000).toFixed(1)}s` : `${data.latencyMs}ms`})`
        : '';
      if (data.status === 'READY') setStatusMessage(`${provider.label} self-test passed${latencyNote}.`);
      else setError(data.failureDetails?.reason || data.configurationError?.message || data.error || `Self-test status: ${data.status || 'UNKNOWN'}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSelfTestingProviderId(null);
    }
  };

  const updateConfiguredProviderState = async (provider: ConfiguredProvider, changes: Partial<ConfiguredProvider>) => {
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers/${encodeURIComponent(provider.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(changes),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Could not update provider.'));
      const providers = Array.isArray(data.providers) ? data.providers : [];
      const activeProviderId = typeof data.activeProvider === 'string' ? data.activeProvider : null;
      const activeProviderType = providers.find((item: ConfiguredProvider) => item.id === activeProviderId)?.adapterType || null;
      writePersistedProviderSettings(activeProviderType, providers);
      setConfiguredProviders(providers);
      setActiveProviderId(activeProviderId);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const deleteConfiguredProvider = (provider: ConfiguredProvider) => {
    const deletingSpeechProvider = provider.id === effectiveSpeechProviderId;
    const suggestedSpeechProvider = configuredProviders.find((candidate) => (
      candidate.id !== provider.id
      && candidate.enabled
      && candidate.hasApiKey
      && candidate.capabilities?.stt
    ));
    const speechWarning = deletingSpeechProvider
      ? suggestedSpeechProvider
        ? ` ${provider.label} is currently used for Meeting transcription. After removal, automatic selection will use ${suggestedSpeechProvider.label}, the next eligible speech provider by priority.`
        : ` ${provider.label} is currently used for Meeting transcription. Meeting transcription will be unavailable until an eligible Groq, OpenAI, or Gemini provider is added.`
      : '';
    requestConfirmation({
      title: 'Remove provider?',
      description: `Remove "${provider.label}" from the runtime provider list?${speechWarning}`,
      confirmLabel: 'Remove provider',
      onConfirm: async () => {
        try {
          if (!browserDevelopment) {
            const confirmed = await deleteProviderSecretStore(provider.id, provider.label);
            if (!confirmed) return;
          }
          const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers/${encodeURIComponent(provider.id)}`, { method: 'DELETE' });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Could not remove provider.');
          if (!browserDevelopment) {
            const secrets = await readProviderSecrets();
            const updatedSecrets = removeProviderSecret(
              secrets,
              provider.id,
              provider.adapterType,
            );
            await persistProviderSecrets(updatedSecrets);
          }
          const providers = Array.isArray(data.providers) ? data.providers : [];
          const activeProviderId = typeof data.activeProvider === 'string' ? data.activeProvider : null;
          const activeProviderType = providers.find((item: ConfiguredProvider) => item.id === activeProviderId)?.adapterType || null;
          const persisted = writePersistedProviderSettings(activeProviderType, providers);
          setConfiguredProviders(providers);
          setActiveProviderId(activeProviderId);
          setSpeechProviderId(typeof data.sttProvider === 'string' ? data.sttProvider : '');
          setEffectiveSpeechProviderId(typeof data.effectiveSttProvider === 'string' ? data.effectiveSttProvider : '');
          if (!persisted) setError('Provider was removed, but its metadata could not be saved to browser storage.');
        } catch (err) {
          setError((err as Error).message);
        }
      },
    });
  };

  const changeSpeechProvider = async (selectedProviderId: string) => {
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/stt-provider`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerId: selectedProviderId || null }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(providerResponseError(data, 'Could not update speech provider.'));
      setSpeechProviderId(typeof data.sttProvider === 'string' ? data.sttProvider : '');
      setEffectiveSpeechProviderId(typeof data.effectiveSttProvider === 'string' ? data.effectiveSttProvider : '');
      setHealth((current) => current ? {
        ...current,
        sttProvider: typeof data.effectiveSttProvider === 'string' ? data.effectiveSttProvider : undefined,
        sttReady: Boolean(data.effectiveSttProvider),
      } : current);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const moveConfiguredProvider = async (provider: ConfiguredProvider, direction: -1 | 1) => {
    const index = configuredProviders.findIndex((item) => item.id === provider.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= configuredProviders.length) return;
    const ids = configuredProviders.map((item) => item.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      const response = await authenticatedBackendFetch(`${HTTP_URL}/api/settings/providers/reorder`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not reorder providers.');
      setConfiguredProviders(data.providers || []);
      setActiveProviderId(typeof data.activeProvider === 'string' ? data.activeProvider : activeProviderId);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const openConfiguration = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  // --- PDF upload ---
  const openHistorySession = (session: ChatSession) => {
    if (session.mode === 'meeting') {
      setAppMode('meeting');
      meeting.restoreMeetingHistory(session);
    } else {
      setAppMode('developer');
      setCodingRestoreRequest({ key: ++codingRestoreKeyRef.current, session });
    }
    setError('');
    setHistoryOpen(false);
  };

  const deleteHistorySession = (sessionId: string) => {
    setChatHistory((previous) => removeHistorySession(previous, sessionId));
    if (sessionId === `meeting-${meetingController?.meetingConversationId}`) {
      meetingController?.clearMeetingHistory();
    }
  };

  const requestDeleteHistorySession = (session: ChatSession) => {
    requestConfirmation({
      title: 'Delete this conversation?',
      description: 'This permanently removes the selected conversation from local history.',
      confirmLabel: 'Delete',
      onConfirm: () => deleteHistorySession(session.id),
    });
  };

  const requestDeleteAllHistory = useCallback(() => {
    if (chatHistory.length === 0) return;
    requestConfirmation({
      title: 'Delete all chat history?',
      description: 'This permanently removes every saved conversation from local history.',
      confirmLabel: 'Delete all',
      onConfirm: () => {
        meetingController?.clearMeetingHistory();
        setChatHistory([]);
        setError('');
        setHistoryOpen(false);
      },
    });
  }, [chatHistory.length, meetingController, requestConfirmation]);

  const filteredChatHistory = searchHistory(chatHistory, historySearch);
  const activeScreenReading = appMode === 'meeting' ? meetingScreenReading : null;

  const sessionActive = isRecording || isTranscribing || meetingChatBusy || meetingAnsweredSegments.length > 0 || ['question', 'thinking', 'answer'].includes(pipelineStatus);
  const statusPipeline = appMode === 'meeting' ? pipelineStatus : codingWaitingApproval ? 'waiting_approval' : codingBusy ? 'thinking' : 'ready';
  const statusLabel = statusPipeline === 'listening' ? 'Listening...' : statusPipeline === 'transcribing' ? 'Transcribing...' : statusPipeline === 'question' ? 'Question detected' : statusPipeline === 'waiting_approval' ? 'Waiting for approval' : statusPipeline === 'thinking' ? 'Thinking...' : statusPipeline === 'answer' ? 'Answer ready' : statusPipeline === 'stopped' ? 'Stopped' : statusPipeline === 'error' ? 'Unable to connect' : 'Ready';
  const statusTone = statusPipeline === 'error' ? 'text-rose-300' : statusPipeline === 'answer' ? 'text-emerald-300' : statusPipeline === 'waiting_approval' ? 'text-amber-400' : 'text-sky-300';
  const pageTitle = appMode === 'meeting' ? 'Meeting AI Assistant' : 'Coding Agent';

  const [fontScale, setFontScale] = useState(() => {
    const saved = Number(localStorage.getItem('ui-font-scale'));
    return Number.isFinite(saved) && saved >= 0.9 && saved <= 1.2 ? saved : 1;
  });

  useEffect(() => {
    writeAppState('ui-font-scale', String(fontScale));
    document.documentElement.style.setProperty('--app-font-scale', String(fontScale));
  }, [fontScale]);

  return (
    <div className={`app-shell flex flex-col ${appMode === 'developer' ? 'h-dvh overflow-hidden' : 'min-h-screen'} bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 text-slate-100`} style={{ '--app-font-scale': fontScale } as CSSProperties}>
      <AppHeader>
          <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-400"><Bot className="h-5 w-5 text-slate-950" /></div>
            <div className="min-w-0"><h1 className="break-words text-sm font-semibold">{pageTitle}</h1><p className={`truncate text-[11px] ${statusTone}`}>● {statusLabel}</p></div>
          </div>
          <div className="flex min-w-0 flex-[3_1_34rem] flex-wrap items-center justify-end gap-2">
            <ModeControls
              appMode={appMode}
              disabled={false}
              onAppModeChange={setAppMode}
            />
            <OverlayButton visible={appMode === 'meeting'} onClick={() => {
              if (window.electronAPI) {
                void window.electronAPI.toggleOverlay();
              } else {
                setError('Overlay mode is available in the Electron desktop app.');
              }
            }} />
            {appMode === 'meeting' && activeScreenReading && (
              <ScreenReadingToggle
                enabled={activeScreenReading.enabled}
                onClick={() => activeScreenReading.setEnabled(!activeScreenReading.enabled)}
              />
            )}
            {appMode === 'meeting' && sessionActive && <button type="button" onClick={() => setMeetingMenuOpen((open) => !open)} aria-expanded={meetingMenuOpen} className="ui-button border border-slate-700 text-slate-300 hover:border-emerald-400">⚙ Audio</button>}
            <div className={`${appMode === 'meeting' ? '' : 'hidden'} relative`}>
              <ContextButton open={contextMenuOpen} onClick={() => (contextMenuOpen ? closeContextMenu() : openContextMenu())} />
              {contextMenuOpen && (
                <ContextPanel ref={contextMenuRef} onClose={closeContextMenu}>
                  {appMode === 'meeting' && (
                    <p className="mb-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] leading-relaxed text-sky-200">
                      Meeting questions use the selected domain, technical background, and uploaded documents. Screen-reading requests stay focused on the visible question.
                    </p>
                  )}
                  {(sessionDocuments.length > 0 || activeProfile || domain || background.length > 0) && (
                    <p className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
                      Interview context is attached to the next meeting request.
                    </p>
                  )}
                  <input ref={resumeFileInputRef} type="file" accept="application/pdf" onChange={handleResumeUpload} className="hidden" />
                  <input ref={jobDescriptionFileInputRef} type="file" accept="application/pdf" onChange={handleJobDescriptionPdfUpload} className="hidden" />
                  <div className="space-y-3">
                    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <p className="text-xs font-medium text-slate-200">Resume / document</p>
                        <button type="button" onClick={() => resumeFileInputRef.current?.click()} disabled={pdfLoading} className="rounded-md border border-emerald-500/40 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40">
                          {pdfLoading ? 'Reading...' : 'Upload PDF'}
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <p className="min-w-0 flex-1 truncate text-[11px] text-slate-500">{pdfName || 'No resume uploaded'}</p>
                        {pdfName && <button type="button" onClick={requestRemoveResume} disabled={pdfLoading} className="shrink-0 text-[11px] text-rose-300 hover:text-rose-200 disabled:opacity-40">Remove</button>}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <p className="text-xs font-medium text-slate-200">Job Description</p>
                        <button type="button" onClick={() => jobDescriptionFileInputRef.current?.click()} disabled={pdfLoading} className="rounded-md border border-emerald-500/40 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40">
                          Upload PDF
                        </button>
                      </div>
                      <textarea id="job-description" value={jobDescription} onChange={(event) => setJobDescription(event.target.value)} placeholder="Paste the job description here..." rows={4} className="w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2 py-2 text-xs text-slate-200 outline-none focus:border-emerald-400" />
                      <div className="mt-2 flex items-center gap-2">
                        <button type="button" onClick={saveJobDescription} disabled={!jobDescription.trim()} className="rounded-md bg-slate-700 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-600 disabled:opacity-40">Add pasted text</button>
                        {sessionDocuments.some((document) => document.name.startsWith('Job Description:')) && <button type="button" onClick={requestRemoveJobDescription} disabled={pdfLoading} className="text-[11px] text-rose-300 hover:text-rose-200 disabled:opacity-40">Remove</button>}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
                      <label htmlFor="interview-domain" className="block text-xs font-medium text-slate-200">Domain</label>
                      <p className="mb-2 text-[11px] text-slate-500">Primary interview domain</p>
                      <select
                        id="interview-domain"
                        value={domain ?? ''}
                        onChange={(event) => selectDomain(event.target.value)}
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-2 text-xs text-slate-200 outline-none focus:border-emerald-400"
                      >
                        <option value="">No domain selected</option>
                        {INTERVIEW_DOMAIN_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <label htmlFor="technical-background-search" className="block text-xs font-medium text-slate-200">Background</label>
                          <p className="mb-2 text-[11px] text-slate-500">Technologies and topics to focus on</p>
                        </div>
                        {background.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setInterviewConfig((current) => ({ ...current, background: [] }))}
                            className="text-[11px] text-slate-400 hover:text-slate-200"
                          >
                            Clear all
                          </button>
                        )}
                      </div>
                      {background.length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-1.5" aria-label="Selected technical background">
                          {background.map((technology) => (
                            <span key={technology} className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-200">
                              {technology}
                              <button
                                type="button"
                                onClick={() => toggleBackground(technology)}
                                aria-label={`Remove ${technology}`}
                                className="rounded-full text-emerald-300 hover:text-white"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <input
                        id="technical-background-search"
                        value={backgroundSearch}
                        onChange={(event) => {
                          setBackgroundSearch(event.target.value);
                          setBackgroundOptionsOpen(true);
                        }}
                        onFocus={() => setBackgroundOptionsOpen(true)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') setBackgroundOptionsOpen(false);
                        }}
                        placeholder="Search technologies..."
                        autoComplete="off"
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-2 text-xs text-slate-200 outline-none focus:border-emerald-400"
                      />
                      {backgroundOptionsOpen && filteredBackgroundOptions.length > 0 && (
                        <div className="mt-1 max-h-36 overflow-y-auto rounded-md border border-slate-700 bg-slate-900 p-1" role="listbox" aria-label="Technical background options">
                          {filteredBackgroundOptions.map((option) => (
                            <button
                              key={option}
                              type="button"
                              role="option"
                              aria-selected="false"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => {
                                toggleBackground(option);
                                setBackgroundSearch('');
                                setBackgroundOptionsOpen(true);
                              }}
                              className="block w-full rounded px-2 py-1.5 text-left text-[11px] text-slate-300 hover:bg-slate-800 hover:text-emerald-200"
                            >
                              {option}
                            </button>
                          ))}
                        </div>
                      )}
                      {backgroundOptionsOpen && backgroundSearch.trim() && filteredBackgroundOptions.length === 0 && (
                        <p className="mt-2 text-[11px] text-slate-500">No matching background option.</p>
                      )}
                    </div>
                    <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
                      <label htmlFor="interview-microphone" className="block text-xs font-medium text-slate-200">Audio</label>
                      <p className="mb-2 text-[11px] text-slate-500">Microphone</p>
                      <select
                        id="interview-microphone"
                        value={microphoneDeviceId ?? ''}
                        onChange={(event) => setInterviewConfig((current) => ({
                          ...current,
                          microphoneDeviceId: event.target.value || null,
                        }))}
                        disabled={microphoneUnavailable && microphoneDevices.length === 0}
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-2 text-xs text-slate-200 outline-none focus:border-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {microphoneDevices.length === 0 ? (
                          <option value="">Microphone unavailable</option>
                        ) : (
                          microphoneDevices.map((device) => (
                            <option key={device.deviceId} value={device.deviceId}>
                              {microphoneDisplayLabel(device)}
                            </option>
                          ))
                        )}
                      </select>
                      <p className="mt-2 text-[11px] text-slate-500">
                        {microphoneUnavailable ? 'Microphone unavailable. Check permission or connect a device.' : `Selected: ${selectedMicrophoneLabel}`}
                      </p>
                    </div>
                    {sessionDocuments.length > 0 && (
                      <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3">
                        <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-500">Session uploads</p>
                        <div className="space-y-1">
                          {sessionDocuments.map((document) => <p key={document.id} className="truncate text-[11px] text-slate-300">✓ {document.name}</p>)}
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <select value={activeProfileId ?? 'none'} onChange={(event) => setActiveProfileId(event.target.value === 'none' ? null : event.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-2 text-xs text-slate-200 outline-none focus:border-emerald-400">
                        <option value="none">None (Normal)</option>
                        {trainedProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
                      </select>
                      <button type="button" onClick={trainProfile} disabled={pdfLoading || profileTraining || sessionDocuments.length === 0} className="rounded-md bg-emerald-500 px-3 py-2 text-xs font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-40">{profileTraining ? 'Training...' : 'Train'}</button>
                    </div>
                    {activeProfile && (
                      <div className="flex items-center justify-between rounded-md border border-slate-700 bg-slate-800/60 px-2.5 py-2">
                        <span className="truncate text-[11px] text-slate-300">Active: {activeProfile.name}</span>
                        <button type="button" onClick={() => deleteProfile(activeProfile.id)} className="ml-2 shrink-0 text-[11px] text-rose-300 hover:text-rose-200">Delete profile</button>
                      </div>
                    )}
                    {(sessionDocuments.length > 0 || activeProfile) && <button type="button" onClick={requestClearSessionContext} className="text-[11px] text-slate-400 hover:text-slate-200">Clear session upload</button>}
                  </div>
                </ContextPanel>
              )}
            </div>
            <SettingsButton onClick={openConfiguration} />
            <HistoryButton onClick={() => setHistoryOpen(true)} />
            <FontSizeControls value={fontScale} onChange={setFontScale} />
          </div>
      </AppHeader>
      {statusMessage && (
        <div className="mx-auto mt-3 w-full max-w-4xl rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200">
          {statusMessage}
        </div>
      )}

      <ContextInputDialog
        open={profileDialogOpen}
        title="Name this trained profile"
        description="Give this selected session context a reusable name. Cancel keeps the existing context unchanged."
        label="Profile name"
        initialValue={profileNameDraft}
        confirmLabel="Train profile"
        onCancel={() => {
          if (profileTraining) return;
          setProfileDialogOpen(false);
          setProfileNameDraft('');
        }}
        onConfirm={completeProfileTraining}
      />

      <ConfirmationDialog
        open={Boolean(confirmation)}
        title={confirmation?.title || ''}
        description={confirmation?.description || ''}
        confirmLabel={confirmation?.confirmLabel}
        variant={confirmation?.variant}
        onCancel={closeConfirmation}
        onConfirm={async () => {
          await confirmation?.onConfirm();
          setConfirmation(null);
        }}
      />

      {historyOpen && <ChatHistoryModal sessions={chatHistory} filteredSessions={filteredChatHistory} search={historySearch} historyRetention={historyRetention} onRetentionChange={changeHistoryRetention} onSearchChange={setHistorySearch} onClose={() => setHistoryOpen(false)} onDeleteAll={requestDeleteAllHistory} onOpenSession={openHistorySession} onDeleteSession={requestDeleteHistorySession} />}

      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !providerSaving) setSettingsOpen(false);
          }}
        >
          <div
            className="relative max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 p-5 shadow-2xl sm:p-6"
            style={{ backgroundColor: '#08080a' }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="configuration-title"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-5 flex items-start justify-between">
              <div>
                <h2 id="configuration-title" className="text-lg font-semibold text-slate-100">Configuration</h2>
                <p className="mt-1 text-xs text-slate-400">Choose a provider and connect its API key at runtime.</p>
              </div>
              <button type="button" onClick={() => { if (!providerSaving) setSettingsOpen(false); }} disabled={providerSaving} aria-label="Close configuration" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"><X className="h-4 w-4" /></button>
            </div>
            <div className="mb-5 grid grid-cols-3 gap-1 rounded-lg border border-slate-700 bg-slate-800 p-1">
              <button type="button" onClick={() => setSettingsTab('providers')} className={`rounded-md px-3 py-2 text-xs font-medium ${settingsTab === 'providers' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>AI Providers</button>
              <button type="button" onClick={() => setSettingsTab('permissions')} className={`rounded-md px-3 py-2 text-xs font-medium ${settingsTab === 'permissions' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>Permissions</button>
              <button type="button" data-testid="settings-tab-mcp" onClick={() => setSettingsTab('mcp')} className={`rounded-md px-3 py-2 text-xs font-medium ${settingsTab === 'mcp' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>MCP Servers</button>
              <button type="button" data-testid="settings-tab-plugins" onClick={() => setSettingsTab('plugins')} className={`rounded-md px-3 py-2 text-xs font-medium ${settingsTab === 'plugins' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>Plugins</button>
            </div>
            {settingsTab === 'providers' && (
              <>
            <ConfiguredProvidersPanel
              providers={configuredProviders}
              activeProviderId={activeProviderId}
              speechProviderId={speechProviderId}
              onSpeechProviderChange={(value) => void changeSpeechProvider(value)}
              allowWeakFallback={allowWeakFallback}
              onAllowWeakFallbackChange={handleAllowWeakFallbackChange}
              approvedRoots={approvedRoots}
              onAddApprovedRoot={handleAddApprovedRoot}
              onRemoveApprovedRoot={handleRemoveApprovedRoot}
              onQuickSelectProvider={(adapterType) => {
                cancelProviderEdit();
                chooseProvider(adapterType as ProviderId);
              }}
              selfTestingProviderId={selfTestingProviderId}
              providerRefreshing={providerRefreshing}
              onRefresh={() => void refreshConfiguredProviders()}
              onMove={(provider, direction) => void moveConfiguredProvider(provider, direction)}
              onToggle={(provider) => void updateConfiguredProviderState(provider, { enabled: !provider.enabled })}
              onRemove={(provider) => void deleteConfiguredProvider(provider)}
              onEdit={editConfiguredProvider}
              onSetActive={(provider) => void setConfiguredActiveProvider(provider)}
              onSelfTest={(provider) => void selfTestConfiguredProvider(provider)}
            />
            <div className="mb-2 flex items-center justify-between gap-2">
              <label className="block text-xs font-medium text-slate-300">{editingProvider ? `Edit ${editingProvider.label}` : 'Add provider instance'}</label>
              <div className="flex items-center gap-2">
                {!editingProvider && (
                  <button type="button" onClick={() => void detectLocalProviders()} disabled={discoveringLocal || providerSaving} className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:border-emerald-400 disabled:opacity-50">
                    {discoveringLocal ? 'Detecting...' : 'Detect Local Models'}
                  </button>
                )}
                {editingProvider && <button type="button" onClick={cancelProviderEdit} disabled={providerSaving} className="text-[11px] text-slate-400 hover:text-white">Cancel edit</button>}
              </div>
            </div>
            {!editingProvider && (localDiscoveryMessage || localProviders.length > 0) && (
              <div className="mb-3 rounded-lg border border-slate-700/80 bg-slate-800/70 p-2.5">
                {localDiscoveryMessage && <p className="text-[11px] text-slate-300">{localDiscoveryMessage}</p>}
                {localProviders.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {localProviders.map((lp) => (
                      <div key={lp.id} className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-slate-400">{lp.name}:</span>
                        {lp.models.map((modelId) => (
                          <button
                            type="button"
                            key={`${lp.id}:${modelId}`}
                            onClick={() => applyDetectedLocalModel(lp, modelId)}
                            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                          >
                            {modelId}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <label className="mb-2 block text-[11px] font-medium text-slate-400">Provider</label>
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {getProviderIds().map((id) => (
                <button type="button" key={id} disabled={Boolean(editingProvider) || providerSaving} onClick={() => chooseProvider(id as ProviderId)} className={`rounded-lg border px-2 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${providerId === id ? 'border-emerald-400 bg-emerald-500/10 text-emerald-300' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-500'}`}>
                  {getProviderConfig(id)?.displayName || id}
                </button>
              ))}
            </div>
            <label className="mb-2 block text-xs font-medium text-slate-300">Instance label</label>
            <input value={providerLabel} onChange={(event) => setProviderLabel(event.target.value)} placeholder="Label (for example: Backup provider)" disabled={providerSaving} className="mb-3 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-emerald-400 disabled:opacity-50" />
            <label className="mb-3 flex cursor-pointer items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={providerEnabled} onChange={(event) => setProviderEnabled(event.target.checked)} disabled={providerSaving} className="h-4 w-4 accent-emerald-500" /> Enabled for requests</label>
            {requiresApiKey ? (
              <>
                <label className="mb-2 block text-xs font-medium text-slate-300">API key</label>
                <input type="password" value={providerKey} onChange={(event) => setProviderKey(event.target.value)} placeholder={editingProvider ? 'Leave blank to keep the current key' : 'Paste API key'} autoComplete="new-password" disabled={providerSaving} className="mb-4 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-emerald-400 disabled:opacity-50" />
              </>
            ) : (
              <p className="mb-4 rounded-lg border border-slate-700/80 bg-slate-800/50 px-3 py-2 text-xs text-slate-400">
                No API key required for this local provider.
              </p>
            )}
            <label className="mb-2 block text-xs font-medium text-slate-300">Model</label>
            <select
              value={providerModelIsCustom ? CUSTOM_PROVIDER_MODEL : providerModel}
              onChange={(event) => {
                const selectedModel = event.target.value;
                setProviderModelIsCustom(selectedModel === CUSTOM_PROVIDER_MODEL);
                setProviderModel(selectedModel === CUSTOM_PROVIDER_MODEL ? '' : selectedModel);
              }}
              disabled={!providerId || providerSaving}
              className="mb-2 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-emerald-400 disabled:opacity-50"
            >
              <option value="" disabled>{providerId ? 'Select a model' : 'Select a provider first'}</option>
              {providerModelChoices.map((model) => <option key={model.id} value={model.id}>{model.displayName}</option>)}
              {isCustomProvider && <option value={CUSTOM_PROVIDER_MODEL}>Custom model ID…</option>}
            </select>
            {providerModelIsCustom && (
              <input value={providerModel} onChange={(event) => setProviderModel(event.target.value)} placeholder="Enter a model ID for this provider" disabled={providerSaving} className="mb-2 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-emerald-400 disabled:opacity-50" />
            )}
            {providerModelError && <p role="alert" className="mb-4 text-xs text-rose-300">{providerModelError}</p>}
            {providerId && isProviderEndpointConfigurable(providerId) && <>
              <label className="mb-2 block text-xs font-medium text-slate-300">Base URL {isProviderEndpointRequired(providerId) ? '(required)' : '(optional override)'}</label>
              <input value={providerBaseURL} onChange={(event) => setProviderBaseURL(event.target.value)} placeholder="https://api.example.com/v1" disabled={providerSaving} className="mb-5 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-emerald-400 disabled:opacity-50" />
            </>}
            <label className="mb-5 flex cursor-pointer items-center justify-between rounded-lg border border-slate-700 bg-slate-800 px-3 py-2.5">
              <span><span className="block text-xs font-medium text-slate-200">Auto fallback</span><span className="block text-[11px] text-slate-500">Try another connected AI if quota or rate limit is reached</span></span>
              <input type="checkbox" checked={fallbackEnabled} onChange={(event) => void changeFallbackEnabled(event.target.checked)} disabled={providerSaving} className="h-4 w-4 accent-emerald-500 disabled:opacity-50" />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-slate-500">{browserDevelopment
                ? 'Development browser preview: provider keys are saved in the Windows-encrypted local vault shared with Electron on this account. Keys are never stored in browser storage.'
                : 'Provider keys are stored in the Windows-encrypted local vault shared with the browser preview. Browser storage never contains credentials.'}</p>
              {!editingProvider && (providerId || providerKey || providerModel || providerLabel) ? (
                <button type="button" onClick={cancelProviderEdit} disabled={providerSaving} className="shrink-0 rounded-lg border border-slate-600 px-4 py-2.5 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50">Cancel</button>
              ) : null}
              <button type="button" onClick={() => void saveConfiguredProvider()} disabled={!canSaveProvider} className="flex shrink-0 items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-50">{providerSaving && <Loader2 className="h-4 w-4 animate-spin" />}{providerSaving ? 'Saving...' : editingProvider ? 'Save changes' : 'Add provider'}</button>
            </div>
              </>
            )}
            {settingsTab === 'permissions' && (
              <div>
                <div className="mt-4 border-t border-slate-800 pt-3">
                  <p className="text-sm font-medium text-slate-200">Coding Sandbox Permissions</p>
                  <p className="mb-3 mt-1 text-[11px] text-slate-500">Controls command/path evaluation inside the Coding Agent sandbox (`hostFallback: ZERO`).</p>
                  <label className="mb-2 block text-xs text-slate-300">
                    <span className="mb-1 block">Permission scope</span>
                    <select
                      aria-label="Coding sandbox permission scope"
                      value={selectedSandboxProjectKey}
                      onChange={(event) => setSelectedSandboxProjectKey(event.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-400"
                    >
                      <option value="">Global (all projects)</option>
                      {savedCodingProjects.map((project) => {
                        const key = normalizeSandboxProjectKey(project.root);
                        return <option key={key} value={key}>{project.name} ({project.root})</option>;
                      })}
                    </select>
                  </label>
                  <label className="mb-3 block text-xs text-slate-300">
                    <span className="mb-1 block">Sandbox permission preset</span>
                    <select
                      aria-label="Coding sandbox permission preset"
                      value={selectedSandboxProjectKey ? (activeSandboxOverride?.sandboxPreset || 'INHERIT') : codingSandboxSettings.sandboxPreset}
                      onChange={(event) => {
                        const val = event.target.value;
                        if (selectedSandboxProjectKey) {
                          const current = readCodingExecutionSettings();
                          const prevOverride = current.projectOverrides?.[selectedSandboxProjectKey] || {};
                          const nextPreset: CodingSandboxPreset | undefined = val === 'AUTO' || val === 'REQUEST_REVIEW' || val === 'DEFAULT' ? val : undefined;
                          updateCodingSandboxSettings({
                            projectOverrides: {
                              ...current.projectOverrides,
                              [selectedSandboxProjectKey]: { ...prevOverride, sandboxPreset: nextPreset },
                            },
                          });
                          return;
                        }
                        const preset: CodingSandboxPreset = val === 'AUTO' || val === 'REQUEST_REVIEW' ? val : 'DEFAULT';
                        updateCodingSandboxSettings({ sandboxPreset: preset });
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-400"
                    >
                      {selectedSandboxProjectKey && <option value="INHERIT">Inherit Global ({codingSandboxSettings.sandboxPreset})</option>}
                      <option value="DEFAULT">Default (Sandboxed; ask outside)</option>
                      <option value="AUTO">Auto (Sandboxed; auto-evaluate)</option>
                      <option value="REQUEST_REVIEW">Request Review (Always ask)</option>
                    </select>
                  </label>
                  <div key={selectedSandboxProjectKey || 'global'} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="block text-[11px] text-slate-300">
                      <span className="mb-1 block">Allow command rules</span>
                      <input
                        aria-label="Sandbox allow command rules"
                        defaultValue={activeSandboxRules.allowRules.join(', ')}
                        onBlur={(event) => updateCodingSandboxRules('allowRules', event.target.value)}
                        placeholder="npm test, git status"
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-300">
                      <span className="mb-1 block">Deny command rules</span>
                      <input
                        aria-label="Sandbox deny command rules"
                        defaultValue={activeSandboxRules.denyRules.join(', ')}
                        onBlur={(event) => updateCodingSandboxRules('denyRules', event.target.value)}
                        placeholder="rm -rf, sudo"
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-300">
                      <span className="mb-1 block">Ask command rules</span>
                      <input
                        aria-label="Sandbox ask command rules"
                        defaultValue={activeSandboxRules.askRules.join(', ')}
                        onBlur={(event) => updateCodingSandboxRules('askRules', event.target.value)}
                        placeholder="git push, npm publish"
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-300">
                      <span className="mb-1 block">Allowed network domains</span>
                      <input
                        aria-label="Sandbox allowed network domains"
                        defaultValue={activeSandboxRules.allowedNetworkDestinations.join(', ')}
                        onBlur={(event) => updateCodingSandboxRules('allowedNetworkDestinations', event.target.value)}
                        placeholder="registry.npmjs.org"
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-300">
                      <span className="mb-1 block">Read-only paths</span>
                      <input
                        aria-label="Sandbox read-only paths"
                        defaultValue={activeSandboxRules.readOnlyPaths.join(', ')}
                        onBlur={(event) => updateCodingSandboxRules('readOnlyPaths', event.target.value)}
                        placeholder="C:\shared\docs"
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                      />
                    </label>
                    <label className="block text-[11px] text-slate-300">
                      <span className="mb-1 block">Writable paths</span>
                      <input
                        aria-label="Sandbox writable paths"
                        defaultValue={activeSandboxRules.writablePaths.join(', ')}
                        onBlur={(event) => updateCodingSandboxRules('writablePaths', event.target.value)}
                        placeholder="C:\temp\build-out"
                        className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
                      />
                    </label>
                  </div>
                </div>

              </div>
            )}
            {settingsTab === 'mcp' && (
              <McpServersSettingsTab />
            )}
            {settingsTab === 'plugins' && (
              <PluginsSettingsTab />
            )}
          </div>
        </div>
      )}

      <main className={`${
        appMode === 'developer'
          ? 'flex flex-1 min-h-0 w-full flex-col overflow-hidden p-0'
          : 'mx-auto flex min-h-[calc(100dvh-57px)] w-full max-w-3xl flex-col px-4 py-6'
      }`}>
        <Suspense
          fallback={
            <div className="flex flex-1 min-h-[40vh] w-full items-center justify-center bg-[#08080a] text-xs text-slate-400">
              Loading workspace...
            </div>
          }
        >
          {visitedModes.developer && (
            <CodingAgentPage
              active={appMode === 'developer'}
              defaultProvider={health ? { id: health.provider, label: health.provider, model: health.model } : null}
              providers={configuredProviders}
              onProviderStorageError={setError}
              restoreRequest={codingRestoreRequest}
              onBusyChange={setCodingBusy}
              onWaitingForApprovalChange={setCodingWaitingApproval}
              onOpenMcpSettings={() => {
                setSettingsTab('mcp');
                setSettingsOpen(true);
              }}
            />
          )}
          {visitedModes.meeting && (
            <MeetingAssistantPage
              active={appMode === 'meeting'}
              providers={configuredProviders}
              onProviderStorageError={setError}
              interviewConfig={interviewConfig}
              setInterviewConfig={setInterviewConfig}
              refreshConfiguredProviders={refreshConfiguredProviders}
              shouldAcceptQuestion={rememberAcceptedQuestion}
              requestContext={meetingRequestContext}
              onControllerChange={setMeetingController}
              onScreenReadingChange={setMeetingScreenReading}
              onHistoryEntry={addMeetingHistoryEntry}
              onClearHistory={clearMeetingHistory}
              onHistoryRetentionChange={changeHistoryRetention}
            />
          )}
        </Suspense>
      </main>

      {/* Main content */}

    </div>
  );
}

export default App;