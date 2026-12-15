import { Bot, Copy, Loader2, Send, Sparkles, Trash2, User, X } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import type { AssistantMessage } from './useAssistantAgentController';
import { ScreenReadingButton } from '../screen-reading/ScreenReadingButton';

interface AssistantAgentWorkspaceProps {
  messages: AssistantMessage[];
  input: string;
  error: string;
  draftImproving: boolean;
  chatStreaming: boolean;
  copiedItem: string;
  scrollRef: RefObject<HTMLDivElement>;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onImproveDraft: () => void;
  onClearChat: () => void;
  onCopyMessage: (content: string, id: string) => void;
  onSuggestion: (value: string) => void;
  screenReading: boolean;
  screenReadingEnabled: boolean;
  onReadScreen: () => void;
}

export function AssistantAgentWorkspace({
  messages,
  input,
  error,
  draftImproving,
  chatStreaming,
  copiedItem,
  scrollRef,
  onInputChange,
  onSend,
  onImproveDraft,
  onClearChat,
  onCopyMessage,
  onSuggestion,
  screenReading,
  screenReadingEnabled,
  onReadScreen,
}: AssistantAgentWorkspaceProps) {
  const [dismissedError, setDismissedError] = useState('');

  useEffect(() => {
    if (!error) {
      setDismissedError('');
    }
  }, [error]);

  const showError = Boolean(error && error !== dismissedError);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showError && (
        <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" className="font-bold">!</span>
            <span className="break-words">{error}</span>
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
      )}
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {messages.length === 0 && (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-2 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400/20 to-teal-500/20">
              <Bot className="h-7 w-7 text-emerald-400" />
            </div>
            <h2 className="mb-2 text-lg font-semibold text-[var(--color-text)] sm:text-xl">Ask me anything</h2>
            <p className="max-w-md text-sm text-[var(--color-muted)]">
              Upload a PDF and ask questions about it, or just start chatting. Responses stream in real time.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => onSuggestion('Summarize the key points of a good code review process.')} className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-emerald-400 hover:bg-[var(--color-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 sm:text-sm">
                Code review tips
              </button>
              <button type="button" onClick={() => onSuggestion('Explain how WebSocket streaming works in simple terms.')} className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-emerald-400 hover:bg-[var(--color-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 sm:text-sm">
                How WebSocket works
              </button>
            </div>
          </div>
        )}
        {messages.map((message, index) => (
          <div key={message.requestId || `${message.role}-${index}`} className={`flex gap-3 ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            {message.role === 'assistant' && (
              <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-400 to-teal-500">
                <Bot className="h-5 w-5 text-slate-900" />
              </div>
            )}
            <div className={`max-w-[85%] rounded-2xl px-4 py-3 sm:max-w-[75%] ${message.role === 'user' ? 'rounded-tr-sm bg-emerald-600 text-white' : 'rounded-tl-sm border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]'}`}>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                {message.content || (message.streaming ? '' : '(empty)')}
                {message.streaming && !message.content && <span className="ml-1 inline-flex gap-1" aria-label="Assistant is responding"><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-400" /><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-400 [animation-delay:150ms]" /><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-400 [animation-delay:300ms]" /></span>}
                {message.streaming && message.content && <span className="ml-0.5 inline-block h-4 w-1 animate-pulse bg-emerald-400 align-middle" />}
              </p>
              <button type="button" onClick={() => onCopyMessage(message.content, `message-${index}`)} disabled={!message.content} aria-label="Copy message" className={`mt-2 flex items-center gap-1 rounded text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 disabled:opacity-40 ${message.role === 'user' ? 'text-emerald-100/80 hover:text-white' : 'text-[var(--color-muted)] hover:text-emerald-300'}`} title="Copy message">
                <Copy className="h-3 w-3" />{copiedItem === `message-${index}` ? 'Copied' : 'Copy'}
              </button>
            </div>
            {message.role === 'user' && (
              <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-slate-700">
                <User className="h-5 w-5 text-slate-300" />
              </div>
            )}
          </div>
        ))}
        <ScreenReadingButton
          chatStreaming={chatStreaming}
          onReadScreen={onReadScreen}
          screenReading={screenReading}
          enabled={screenReadingEnabled}
        />
      </div>
      <div className="sticky bottom-0 mt-3 flex shrink-0 items-end gap-2 border-t border-[var(--color-border)] bg-[var(--color-bg)]/95 pt-3 backdrop-blur">
        <button type="button" onClick={onClearChat} aria-label="Clear chat" className="flex-shrink-0 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-elevated)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80" title="Clear chat">
          <Trash2 className="h-5 w-5" />
        </button>
        <div className="flex flex-1 items-end gap-2">
          <textarea
            aria-label="Assistant message input"
            value={input}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                onSend();
              }
            }}
            placeholder="Type your message... (Enter to send, Shift+Enter for new line)"
            rows={1}
            className="min-w-0 flex-1 resize-none rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-sm text-[var(--color-text)] placeholder-slate-500 transition-all focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            style={{ maxHeight: '120px' }}
          />
          <button type="button" onClick={onImproveDraft} disabled={!input.trim() || draftImproving || chatStreaming} aria-label="Improve draft with AI" className="flex-shrink-0 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-emerald-300 transition-colors hover:bg-[var(--color-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 disabled:cursor-not-allowed disabled:opacity-40" title="Improve draft with AI">
            {draftImproving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
          </button>
          <button type="button" onClick={onSend} disabled={!input.trim() || chatStreaming || draftImproving} aria-label="Send message" className="flex-shrink-0 rounded-[var(--radius-lg)] bg-gradient-to-br from-emerald-500 to-teal-600 p-3 text-slate-900 shadow-lg shadow-emerald-500/20 transition-all hover:from-emerald-400 hover:to-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-40" title="Send message">
            <Send className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
