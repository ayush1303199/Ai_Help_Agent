import { useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { AnswerSessionView } from '../../ui/AnswerSessionView';
import type { MeetingAudioMode } from '../../app/appTypes';
import type { MeetingHistoryRetentionDays } from '../../history/historyService';
import type { MeetingTranscriptionLanguage } from './useMeetingAssistantController';
import { ScreenReadingButton } from '../screen-reading/ScreenReadingButton';
import { HistoryRetentionControl } from '../history/HistoryRetentionControl';
import { meetingAudioDiagnostic } from './meetingTranscriptQuality';

interface AnsweredSegment {
  question: string;
  answer: string;
}

interface SavedTranscript {
  id: string;
  source: string;
  text: string;
  createdAt?: string;
}

interface StageTimings {
  transcriptionMs?: number;
  answerMs?: number;
}

interface MeetingAssistantWorkspaceProps {
  sessionActive: boolean;
  meetingAudioMode: MeetingAudioMode;
  transcriptionLanguage: MeetingTranscriptionLanguage;
  reviewBeforeSend: boolean;
  pendingTranscriptReviews: { id: string; text: string }[];
  displayedAudioSourceLabel: string;
  displayedAudioStatus: string;
  microphoneStatus: string;
  microphoneUnavailable: boolean;
  systemAudioStatus: string;
  audioLevel: number;
  audioSignalDetected: boolean;
  meetingMenuOpen: boolean;
  statusLabel: string;
  pipelineStatus: string;
  pipelineElapsedMs: number;
  lastStageTimings: StageTimings;
  liveTranscript: string;
  lastQuestion: string;
  lastAnswer: string;
  answeredSegments: AnsweredSegment[];
  transcripts: SavedTranscript[];
  transcriptSearch: string;
  filteredTranscripts: SavedTranscript[];
  transcriptOpen: boolean;
  error: string;
  input: string;
  isRecording: boolean;
  isTranscribing: boolean;
  chatStreaming: boolean;
  onAudioModeChange: (mode: MeetingAudioMode) => void;
  onTranscriptionLanguageChange: (language: MeetingTranscriptionLanguage) => void;
  onReviewBeforeSendChange: (enabled: boolean) => void;
  onSendReviewedTranscript: (id: string, text: string) => void;
  onSkipReviewedTranscript: (id: string) => void;
  onTestAudio: () => void;
  onStartCapture: () => void;
  onStopCapture: () => void;
  onCancelRequest: () => boolean;
  onOpenAudioSettings: () => void;
  onTranscriptToggle: () => void;
  onInputChange: (value: string) => void;
  onSendMessage: () => void;
  onReadScreen: () => void;
  screenReading: boolean;
  screenReadingEnabled: boolean;
  onTranscriptSearchChange: (value: string) => void;
  onUseTranscript: (transcript: SavedTranscript) => void;
  onSaveTranscript: () => void;
  onSendTranscript: (text: string) => void;
  onDeleteTranscript: (id: string) => void;
  onClearHistory: () => void;
  historyRetentionDays: MeetingHistoryRetentionDays;
  onRetentionDaysChange: (days: MeetingHistoryRetentionDays) => void;
}

function SavedMeetingHistory({
  transcripts,
  filteredTranscripts,
  transcriptSearch,
  answeredCount,
  onTranscriptSearchChange,
  onUseTranscript,
  onDeleteTranscript,
  onClearHistory,
}: {
  transcripts: SavedTranscript[];
  filteredTranscripts: SavedTranscript[];
  transcriptSearch: string;
  answeredCount: number;
  onTranscriptSearchChange: (value: string) => void;
  onUseTranscript: (transcript: SavedTranscript) => void;
  onDeleteTranscript: (id: string) => void;
  onClearHistory: () => void;
}) {
  const [copiedTranscriptId, setCopiedTranscriptId] = useState('');
  const [transcriptActionError, setTranscriptActionError] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const copyTranscript = async (transcript: SavedTranscript) => {
    try {
      await navigator.clipboard.writeText(transcript.text);
      setCopiedTranscriptId(transcript.id);
      setTranscriptActionError('');
    } catch (error) {
      setTranscriptActionError(error instanceof Error
        ? `Could not copy transcript: ${error.message}`
        : 'Could not copy transcript. Check clipboard permission.');
    }
  };

  return (
    <div className="space-y-3 border-t border-slate-800 pt-3">
      {transcripts.length > 0 ? (
        <>
          <input value={transcriptSearch} onChange={(event) => onTranscriptSearchChange(event.target.value)} placeholder="Search saved transcripts" aria-label="Search saved transcripts" className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 outline-none" />
          <div className="max-h-40 space-y-1 overflow-y-auto">
            {filteredTranscripts.map((transcript) => (
              <div key={transcript.id} className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-slate-800">
                <button type="button" onClick={() => onUseTranscript(transcript)} className="min-w-0 flex-1 text-left text-xs text-slate-300">
                  <span className="text-emerald-300">{transcript.source}</span> {transcript.text}
                </button>
                <button type="button" onClick={() => void copyTranscript(transcript)} className="shrink-0 text-[11px] text-slate-400 hover:text-emerald-300">
                  {copiedTranscriptId === transcript.id ? 'Copied' : 'Copy'}
                </button>
                <button type="button" onClick={() => onDeleteTranscript(transcript.id)} className="shrink-0 text-[11px] text-slate-400 hover:text-rose-300" aria-label={`Delete transcript from ${transcript.source}`}>
                  Delete
                </button>
              </div>
            ))}
          </div>
        </>
      ) : <p className="text-xs text-slate-500">No saved transcripts. {answeredCount} saved answer{answeredCount === 1 ? '' : 's'}.</p>}
      <div className="border-t border-slate-800 pt-3">
        {confirmClearHistory ? (
          <div role="alert" className="space-y-2">
            <p className="text-xs text-amber-200">Delete all locally saved Meeting transcripts and answers? Other agent history will stay unchanged.</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setConfirmClearHistory(false)} className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300">Cancel</button>
              <button type="button" onClick={() => { onClearHistory(); setConfirmClearHistory(false); }} className="rounded-md border border-rose-500/40 px-3 py-1.5 text-xs text-rose-300">Delete Meeting data</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmClearHistory(true)} className="text-xs text-rose-300 hover:text-rose-200">
            Clear saved Meeting data
          </button>
        )}
      </div>
      {transcriptActionError && <p role="alert" className="text-xs text-rose-300">{transcriptActionError}</p>}
    </div>
  );
}

export function MeetingAssistantWorkspace({
  sessionActive,
  meetingAudioMode,
  transcriptionLanguage,
  reviewBeforeSend,
  pendingTranscriptReviews,
  displayedAudioSourceLabel,
  displayedAudioStatus,
  microphoneStatus,
  microphoneUnavailable,
  systemAudioStatus,
  audioLevel,
  audioSignalDetected,
  meetingMenuOpen,
  statusLabel,
  pipelineStatus,
  pipelineElapsedMs,
  lastStageTimings,
  liveTranscript,
  lastQuestion,
  lastAnswer,
  answeredSegments,
  transcripts,
  transcriptSearch,
  filteredTranscripts,
  transcriptOpen,
  error,
  input,
  isRecording,
  isTranscribing,
  chatStreaming,
  onAudioModeChange,
  onTranscriptionLanguageChange,
  onReviewBeforeSendChange,
  onSendReviewedTranscript,
  onSkipReviewedTranscript,
  onTestAudio,
  onStartCapture,
  onStopCapture,
  onCancelRequest,
  onOpenAudioSettings,
  onTranscriptToggle,
  onInputChange,
  onSendMessage,
  onReadScreen,
  screenReading,
  screenReadingEnabled,
  onTranscriptSearchChange,
  onUseTranscript,
  onSaveTranscript,
  onSendTranscript,
  onDeleteTranscript,
  onClearHistory,
  historyRetentionDays,
  onRetentionDaysChange,
}: MeetingAssistantWorkspaceProps) {
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [editedTranscript, setEditedTranscript] = useState(liveTranscript);
  const [reviewedTranscript, setReviewedTranscript] = useState('');
  const [dismissedError, setDismissedError] = useState('');
  const [setupSettingsOpen, setSetupSettingsOpen] = useState(false);
  const activeReview = pendingTranscriptReviews[0] || null;
  useEffect(() => {
    setEditedTranscript(liveTranscript);
    setEditingTranscript(false);
  }, [liveTranscript]);
  useEffect(() => {
    setReviewedTranscript(activeReview?.text || '');
  }, [activeReview?.id, activeReview?.text]);
  useEffect(() => {
    if (!error) setDismissedError('');
  }, [error]);
  const showError = Boolean(error && error !== dismissedError);
  const errorBanner = showError ? (
    <div role="alert" aria-live="assertive" className="mb-3 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
      <div className="flex min-w-0 items-center gap-2">
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
        <span className="min-w-0 break-words">{error}</span>
      </div>
      <button
        type="button"
        onClick={() => setDismissedError(error)}
        aria-label="Dismiss error banner"
        title="Dismiss"
        className="shrink-0 rounded p-1 text-rose-200/80 transition-colors hover:bg-rose-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ) : null;

  const audioDiagnostic = meetingAudioDiagnostic({
    microphoneUnavailable,
    systemAudioMode: meetingAudioMode !== 'microphone',
    isRecording: isRecording && pipelineStatus === 'listening',
    signalDetected: audioSignalDetected,
    elapsedMs: pipelineElapsedMs,
  });
  const hasMeetingData = Boolean(liveTranscript || transcripts.length || answeredSegments.length);
  const questionComposer = (
    <div className="flex gap-2">
      <input
        aria-label="Ask the meeting assistant"
        value={input}
        onChange={(event) => onInputChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            onSendMessage();
          }
        }}
        placeholder="Ask the assistant..."
        className="min-w-0 flex-1 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-sm text-[var(--color-text)] outline-none focus:border-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-400/50"
      />
      {screenReadingEnabled && (
        <ScreenReadingButton
          chatStreaming={chatStreaming}
          onReadScreen={onReadScreen}
          screenReading={screenReading}
          enabled={screenReadingEnabled}
        />
      )}
      <button
        type="button"
        onClick={onSendMessage}
        disabled={!input.trim() || chatStreaming}
        aria-label="Send meeting question"
        title={!input.trim() ? 'Type a question first' : 'Send'}
        className="shrink-0 rounded-[var(--radius-md)] bg-emerald-500 px-4 text-sm font-medium text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Send
      </button>
    </div>
  );
  const transcriptionSettings = (
    <div className="space-y-3 rounded-lg border border-slate-700 bg-slate-900/70 p-3">
      <label className="block text-xs font-medium text-slate-300">
        Transcription language
        <select
          value={transcriptionLanguage}
          disabled={isRecording || isTranscribing}
          onChange={(event) => onTranscriptionLanguageChange(event.target.value as MeetingTranscriptionLanguage)}
          aria-label="Transcription language"
          className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-200"
        >
          <option value="auto">Auto-detect (recommended)</option>
          <option value="en">English</option>
          <option value="hi">Hindi</option>
          <option value="hinglish">Hindi + English (mixed)</option>
        </select>
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={reviewBeforeSend}
            disabled={isRecording || isTranscribing}
            onChange={(event) => onReviewBeforeSendChange(event.target.checked)}
            aria-label="Review transcript before sending"
            className="mt-0.5 accent-emerald-400"
          />
          <span>
            Review transcript before sending
            <span className="mt-1 block text-[11px] text-slate-500">Check or edit each spoken question before it goes to the AI.</span>
          </span>
      </label>
    </div>
  );
  if (!sessionActive) {
    return (
      <section className="m-auto w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-md)] sm:p-6">
        <div className="space-y-4">
          {errorBanner}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="rounded-full border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-teal-200">
                Meeting AI Assistant
              </span>
              <p className="mt-1.5 text-xs text-[var(--color-muted)]">Set up and test audio, then start listening for questions.</p>
            </div>
            <span role="status" aria-live="polite" aria-atomic="true" className="rounded-full border border-[var(--color-border)] bg-[var(--color-bg)]/60 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
              ● {statusLabel}
            </span>
          </div>

          <label className="block text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">
            Audio source
            <select
              value={meetingAudioMode}
              onChange={(event) => onAudioModeChange(event.target.value as MeetingAudioMode)}
              aria-label="Audio source"
              className="mt-1.5 w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm text-[var(--color-text)] outline-none focus-visible:border-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-400/50"
            >
              <option value="microphone">Microphone (spoken questions)</option>
              <option value="system">System / Internal Audio (meeting sound)</option>
              <option value="meeting">Microphone + System / Internal Audio</option>
            </select>
          </label>

          <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)]/50 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--color-muted)]">Device</span>
              <span className="max-w-[14rem] truncate text-[var(--color-text)]">{displayedAudioSourceLabel}</span>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
              <div className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1">
                <span className="text-[var(--color-muted)]">Status: </span>
                <span className="text-emerald-300">{displayedAudioStatus}</span>
              </div>
              <div className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1">
                <span className="text-[var(--color-muted)]">Mic: </span>
                <span className={`font-semibold ${microphoneStatus === 'connected' ? 'text-emerald-300' : 'text-[var(--color-muted)]'}`}>{microphoneStatus === 'connected' ? 'ON' : 'OFF'}</span>
              </div>
              <div className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1">
                <span className="text-[var(--color-muted)]">Sys: </span>
                <span className={`font-semibold ${systemAudioStatus === 'connected' || systemAudioStatus === 'testing' ? 'text-emerald-300' : 'text-[var(--color-muted)]'}`}>{systemAudioStatus === 'testing' ? 'TESTING' : systemAudioStatus === 'connected' ? 'ON' : 'OFF'}</span>
              </div>
            </div>
            <div className="mt-2.5">
              <div className="mb-1 flex justify-between text-[11px] text-[var(--color-muted)]">
                <span>Audio level</span>
                <span>{audioLevel}%</span>
              </div>
              <div className="flex h-2 gap-1">
                {Array.from({ length: 10 }, (_, index) => (
                  <span key={index} className={`flex-1 rounded ${audioLevel >= (index + 1) * 10 ? 'bg-emerald-400' : 'bg-slate-700'}`} />
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={onTestAudio}
              aria-label={meetingAudioMode === 'microphone' ? 'Test Microphone' : meetingAudioMode === 'system' ? 'Test System Audio' : 'Test Both Sources'}
              className="flex-1 rounded-[var(--radius-md)] border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-sm font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {meetingAudioMode === 'microphone' ? 'Test Microphone' : meetingAudioMode === 'system' ? 'Test System Audio' : 'Test Both Sources'}
            </button>
            <button
              type="button"
              onClick={onStartCapture}
              aria-label="Start Listening"
              className="flex-1 rounded-[var(--radius-md)] bg-emerald-500 px-3 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              Start Listening
            </button>
          </div>

          <p className="text-center text-[11px] text-[var(--color-muted)]">
            In a browser, select the tab playing audio and enable Share with tab audio; you do not need to share the whole screen. Electron captures system audio without a share picker.
          </p>

          <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)]/40 p-3">
            <button
              type="button"
              onClick={() => setSetupSettingsOpen((open) => !open)}
              aria-expanded={setupSettingsOpen}
              className="flex w-full items-center justify-between text-xs font-medium text-slate-200 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
            >
              <span>Speech, Screen &amp; History Settings</span>
              <span className="text-[11px] text-[var(--color-muted)]">{setupSettingsOpen ? 'Hide' : 'Show'}</span>
            </button>
            {setupSettingsOpen && (
              <div className="mt-3 space-y-3 border-t border-[var(--color-border)] pt-3">
                {transcriptionSettings}
                <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                  <HistoryRetentionControl
                    value={historyRetentionDays}
                    onChange={onRetentionDaysChange}
                    label="Auto-delete saved history"
                    ariaLabel="Meeting history retention"
                  />
                </div>
              </div>
            )}
          </div>

          {(transcripts.length > 0 || answeredSegments.length > 0) && (
            <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)]/40 p-3">
              <button type="button" onClick={onTranscriptToggle} aria-expanded={transcriptOpen} className="text-xs text-emerald-300 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80">
                {transcriptOpen ? 'Hide saved Meeting data' : 'Manage saved Meeting data'}
              </button>
              {transcriptOpen && (
                <div className="mt-3">
                  <SavedMeetingHistory
                    transcripts={transcripts}
                    filteredTranscripts={filteredTranscripts}
                    transcriptSearch={transcriptSearch}
                    answeredCount={answeredSegments.length}
                    onTranscriptSearchChange={onTranscriptSearchChange}
                    onUseTranscript={onUseTranscript}
                    onDeleteTranscript={onDeleteTranscript}
                    onClearHistory={onClearHistory}
                  />
                </div>
              )}
            </div>
          )}
          {audioDiagnostic && (
            <div className="space-y-2 text-center">
              <p role="status" className={`text-xs ${audioSignalDetected ? 'text-emerald-300' : 'text-amber-300'}`}>{audioDiagnostic}</p>
              {!audioSignalDetected && <button type="button" onClick={onOpenAudioSettings} className="text-xs text-emerald-300 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">Check audio device settings</button>}
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      {errorBanner}
      <div className="mb-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 shadow-[var(--shadow-sm)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p role="status" aria-live="polite" aria-atomic="true" className={`text-sm font-semibold ${pipelineStatus === 'error' ? 'text-rose-300' : pipelineStatus === 'answer' ? 'text-emerald-300' : 'text-sky-300'}`}>● {statusLabel}</p>
              <span className="max-w-[12rem] truncate rounded-full border border-[var(--color-border)] bg-[var(--color-bg)]/60 px-2 py-0.5 text-[10px] text-[var(--color-muted)]">
                {displayedAudioSourceLabel}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              {pipelineStatus === 'listening'
                ? 'Listening for a question'
                : pipelineStatus === 'transcribing'
                  ? 'Converting speech to text'
                  : pipelineStatus === 'thinking'
                    ? 'Preparing your answer'
                    : pipelineStatus === 'answer'
                      ? 'Your latest answer is ready'
                      : pipelineStatus === 'error'
                        ? 'Check the message above and try again'
                        : 'Type a question or start listening'}
              {['listening', 'transcribing', 'thinking'].includes(pipelineStatus) && (
                <span className="ml-2 text-slate-500" aria-live="off">{Math.floor(pipelineElapsedMs / 1000)}s</span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {isRecording || isTranscribing
              ? <button type="button" onClick={onStopCapture} aria-label="Stop Listening" className="rounded-[var(--radius-md)] border border-rose-400/60 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400">Stop Listening</button>
              : <button type="button" onClick={onStartCapture} aria-label="Start Listening" className="rounded-[var(--radius-md)] border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">Start Listening</button>}
            {(isTranscribing || chatStreaming) && (
              <button type="button" onClick={onCancelRequest} className="rounded-[var(--radius-md)] border border-amber-500/40 px-3 py-2 text-xs text-amber-300 hover:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                Cancel {chatStreaming ? 'answer' : 'transcription'}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAudioSettings}
              aria-expanded={meetingMenuOpen}
              className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-2 text-xs text-slate-200 hover:border-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
            >
              {meetingMenuOpen ? 'Hide settings' : 'Audio settings'}
            </button>
          </div>
        </div>
        {meetingMenuOpen && <div className="mt-3 border-t border-[var(--color-border)] pt-3">{transcriptionSettings}</div>}
        {lastStageTimings.transcriptionMs !== undefined && lastStageTimings.answerMs !== undefined && (
          <p className="mt-2 border-t border-[var(--color-border)] pt-2 text-[11px] text-[var(--color-muted)]">
            Last request: transcription {(lastStageTimings.transcriptionMs / 1000).toFixed(1)}s · AI {(lastStageTimings.answerMs / 1000).toFixed(1)}s
          </p>
        )}
        {audioDiagnostic && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-amber-500/5 px-3 py-2">
            <p role="status" className={`text-xs ${audioSignalDetected ? 'text-emerald-300' : 'text-amber-300'}`}>{audioDiagnostic}</p>
            {!audioSignalDetected && <button type="button" onClick={onOpenAudioSettings} className="shrink-0 text-xs text-emerald-300 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">Check audio device settings</button>}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        <AnswerSessionView lastQuestion={lastQuestion} lastAnswer={lastAnswer} answeredSegments={answeredSegments} />

        {liveTranscript && <div className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)]/50 px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">Last heard</p>
            <p className="break-words text-sm leading-relaxed text-slate-300" style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}>{liveTranscript}</p>
          </div>
          <button type="button" onClick={onSaveTranscript} className="shrink-0 rounded-[var(--radius-sm)] border border-emerald-500/40 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">Save transcript</button>
        </div>}

        {activeReview && (
          <div className="space-y-2 rounded-[var(--radius-md)] border border-amber-500/40 bg-amber-500/5 p-3">
            <p className="text-xs font-medium text-amber-200">
              Review spoken question{pendingTranscriptReviews.length > 1 ? ` (${pendingTranscriptReviews.length} waiting)` : ''}
            </p>
            <textarea
              value={reviewedTranscript}
              onChange={(event) => setReviewedTranscript(event.target.value)}
              aria-label="Review recognized transcript before sending"
              rows={2}
              className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm text-[var(--color-text)] outline-none focus:border-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-400/50"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onSendReviewedTranscript(activeReview.id, reviewedTranscript)}
                disabled={!reviewedTranscript.trim() || chatStreaming}
                className="rounded-[var(--radius-sm)] bg-emerald-500 px-3 py-1.5 text-xs font-medium text-slate-950 disabled:opacity-40"
              >
                Send to AI
              </button>
              <button
                type="button"
                onClick={() => onSkipReviewedTranscript(activeReview.id)}
                disabled={chatStreaming}
                className="rounded-[var(--radius-sm)] border border-[var(--color-border)] px-3 py-1.5 text-xs text-slate-300 disabled:opacity-40"
              >
                Skip
              </button>
            </div>
          </div>
        )}

        {liveTranscript && (
          <div>
            <button
              type="button"
              className="text-xs text-emerald-300 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              onClick={() => setEditingTranscript((editing) => !editing)}
            >
              {editingTranscript ? 'Cancel transcript edit' : 'Edit transcript before sending'}
            </button>
            {editingTranscript && (
              <div className="mt-2 space-y-2">
                <textarea
                  value={editedTranscript}
                  onChange={(event) => setEditedTranscript(event.target.value)}
                  aria-label="Edit recognized transcript"
                  rows={3}
                  className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-sm text-[var(--color-text)] outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => onSendTranscript(editedTranscript)}
                  disabled={!editedTranscript.trim() || chatStreaming}
                  className="rounded-[var(--radius-sm)] border border-emerald-500/40 px-3 py-1.5 text-xs text-emerald-300 disabled:opacity-40"
                >
                  Send edited question
                </button>
              </div>
            )}
          </div>
        )}

        {hasMeetingData && (
          <div className="flex items-center justify-between">
            <button type="button" onClick={onTranscriptToggle} className="text-xs text-emerald-300 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">
              {transcriptOpen ? 'Hide transcript & history' : liveTranscript ? 'View full transcript' : 'View saved Meeting data'}
            </button>
          </div>
        )}
        {transcriptOpen && hasMeetingData && (
          <div className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
            {liveTranscript && <p className="text-sm leading-relaxed text-slate-300">{liveTranscript}</p>}
            <HistoryRetentionControl
              value={historyRetentionDays}
              onChange={onRetentionDaysChange}
              label="Auto-delete saved history"
              ariaLabel="Meeting history retention"
            />
            {(transcripts.length > 0 || answeredSegments.length > 0) && (
              <SavedMeetingHistory
                transcripts={transcripts}
                filteredTranscripts={filteredTranscripts}
                transcriptSearch={transcriptSearch}
                answeredCount={answeredSegments.length}
                onTranscriptSearchChange={onTranscriptSearchChange}
                onUseTranscript={onUseTranscript}
                onDeleteTranscript={onDeleteTranscript}
                onClearHistory={onClearHistory}
              />
            )}
          </div>
        )}
      </div>

      <div className="sticky bottom-0 mt-3 shrink-0 border-t border-[var(--color-border)] bg-[var(--color-bg)]/95 pt-3 backdrop-blur">
        {questionComposer}
      </div>
    </section>
  );
}
