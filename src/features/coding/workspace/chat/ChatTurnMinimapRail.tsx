import { useEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';

export type ChatTurnStatus = 'completed' | 'edited' | 'running' | 'incomplete';

export interface ChatTurnMarker {
  messageIndex: number;
  label: string;
  status?: ChatTurnStatus;
  durationMs?: number;
  changedFilesCount?: number;
  replyLength?: number;
  createdAt?: string;
}

interface ChatTurnMinimapRailProps {
  turns: ChatTurnMarker[];
  activeMessageIndex: number | null;
  onJumpToMessage: (messageIndex: number) => void;
  onContinueFromTurn?: (turn: ChatTurnMarker) => void;
  onRestoreCheckpointTurn?: (turnIndex: number) => void;
  canDirectResumeLatest?: boolean;
  storageKey?: string;
  conversationTitle?: string;
}

function truncateLabel(raw: string, maxChars = 44): string {
  const compact = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!compact) return 'User prompt';
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}...` : compact;
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDateRange(firstIso?: string, lastIso?: string, count?: number): string {
  const parts: string[] = [];
  if (firstIso) {
    const d1 = new Date(firstIso);
    if (!Number.isNaN(d1.getTime())) {
      const dateStr = d1.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      const t1 = d1.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      if (lastIso) {
        const d2 = new Date(lastIso);
        if (!Number.isNaN(d2.getTime())) {
          const t2 = d2.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          parts.push(t1 === t2 ? `${dateStr}, ${t1}` : `${dateStr}, ${t1} – ${t2}`);
        } else {
          parts.push(`${dateStr}, ${t1}`);
        }
      } else {
        parts.push(`${dateStr}, ${t1}`);
      }
    }
  }
  if (typeof count === 'number') {
    parts.push(`${count} turn${count === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}

export function ChatTurnMinimapRail({
  turns,
  activeMessageIndex,
  onJumpToMessage,
  onContinueFromTurn,
  conversationTitle,
}: ChatTurnMinimapRailProps) {
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const [railHidden, setRailHidden] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHide = () => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setPopoverPos(null);
      hideTimerRef.current = null;
    }, 180);
  };

  useEffect(() => () => clearHideTimer(), []);

  const effectiveActiveIdx = useMemo(() => {
    if (activeMessageIndex !== null) {
      const found = turns.findIndex((t) => t.messageIndex === activeMessageIndex);
      if (found !== -1) return found;
    }
    return turns.length - 1;
  }, [turns, activeMessageIndex]);

  const prevTurn = effectiveActiveIdx > 0 ? turns[effectiveActiveIdx - 1] : null;
  const nextTurn = effectiveActiveIdx < turns.length - 1 ? turns[effectiveActiveIdx + 1] : null;

  useEffect(() => {
    if (turns.length < 2) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '.') {
        e.preventDefault();
        setRailHidden((v) => !v);
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'ArrowUp' && prevTurn) {
        e.preventDefault();
        onJumpToMessage(prevTurn.messageIndex);
      } else if (e.key === 'ArrowDown' && nextTurn) {
        e.preventDefault();
        onJumpToMessage(nextTurn.messageIndex);
      } else if (e.key === 'Home' && turns[0]) {
        e.preventDefault();
        onJumpToMessage(turns[0].messageIndex);
      } else if (e.key === 'End' && turns.length > 0) {
        e.preventDefault();
        onJumpToMessage(turns[turns.length - 1].messageIndex);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [turns, prevTurn, nextTurn, onJumpToMessage]);

  if (turns.length < 2 || railHidden) {
    return null;
  }

  // Exact Antigravity rail rhythm: dashes for older/active context cluster, dots for trailing turns.
  const dashCount = turns.length <= 4 ? turns.length - 1 : Math.min(Math.ceil(turns.length * 0.45), 10);
  const headerTitle = (conversationTitle || truncateLabel(turns[0]?.label || 'Conversation', 52)).trim();
  const dateRangeLabel = formatDateRange(
    turns[0]?.createdAt,
    turns[turns.length - 1]?.createdAt,
    turns.length,
  );

  return (
    <>
      <nav
        aria-label="Conversation turn navigator"
        data-testid="chat-turn-minimap-rail"
        onMouseEnter={(e) => {
          clearHideTimer();
          const rect = e.currentTarget.getBoundingClientRect();
          setPopoverPos({
            top: Math.max(16, Math.min(window.innerHeight - 360, rect.top)),
            left: rect.right + 14,
          });
        }}
        onMouseLeave={scheduleHide}
        className="pointer-events-auto absolute left-2 top-1/2 z-20 flex max-h-[78%] -translate-y-1/2 flex-col items-center gap-[5px] py-1.5"
      >
        {turns.map((turn, idx) => {
          const status: ChatTurnStatus = turn.status || 'completed';
          const isActive = idx === effectiveActiveIdx;
          const isDash = idx < dashCount;
          const isLast = idx === turns.length - 1;

          let markerCls = isDash
            ? isActive
              ? 'block h-[14px] w-[4px] rounded-full bg-zinc-200 transition-all'
              : 'block h-[10px] w-[2px] rounded-full bg-zinc-600/80 transition-all group-hover:bg-zinc-300'
            : isActive || (isLast && activeMessageIndex === null)
              ? 'block h-[5px] w-[5px] rounded-full bg-zinc-100 shadow-[0_0_5px_rgba(255,255,255,0.45)] transition-all'
              : 'block h-[5px] w-[5px] rounded-full bg-zinc-600/75 transition-all group-hover:bg-zinc-300';

          if (status === 'running') {
            markerCls = 'block h-[5px] w-[5px] animate-pulse rounded-full bg-sky-400 transition-all';
          } else if (status === 'incomplete') {
            markerCls = isDash
              ? 'block h-[10px] w-[3px] rounded-full bg-amber-400/90 transition-all group-hover:bg-amber-300'
              : 'block h-[5px] w-[5px] rounded-full bg-amber-400 transition-all group-hover:bg-amber-300';
          }

          return (
            <button
              key={`turn-marker-${turn.messageIndex}`}
              type="button"
              onClick={() => onJumpToMessage(turn.messageIndex)}
              aria-label={`Jump to turn ${idx + 1}: ${truncateLabel(turn.label, 52)}`}
              aria-current={isActive ? 'true' : undefined}
              className="group flex w-4 shrink-0 items-center justify-center rounded-sm py-[1px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 cursor-pointer"
            >
              <span className={markerCls} />
            </button>
          );
        })}
      </nav>

      {popoverPos && (
        <div
          role="tooltip"
          onMouseEnter={clearHideTimer}
          onMouseLeave={scheduleHide}
          style={{ top: popoverPos.top, left: popoverPos.left }}
          className="pointer-events-auto fixed z-50 w-[332px] rounded-2xl border border-white/10 bg-[#18181b]/98 p-3.5 text-zinc-100 shadow-[0_16px_48px_rgba(0,0,0,0.65)] backdrop-blur-md"
        >
          <div className="mb-2.5">
            <h4 className="line-clamp-2 text-[14px] font-semibold leading-snug tracking-[-0.01em] text-zinc-100">
              {headerTitle}
            </h4>
            {dateRangeLabel && (
              <p className="mt-1 text-[11px] text-zinc-400">{dateRangeLabel}</p>
            )}
          </div>

          <div className="max-h-[260px] space-y-0.5 overflow-y-auto pr-1">
            {turns.map((turn, idx) => {
              const isAct = idx === effectiveActiveIdx;
              const tStr = formatTime(turn.createdAt);
              const status: ChatTurnStatus = turn.status || 'completed';

              return (
                <div
                  key={`cluster-row-${turn.messageIndex}`}
                  className={`flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors ${
                    isAct
                      ? 'bg-white/[0.08] text-white'
                      : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onJumpToMessage(turn.messageIndex);
                      setPopoverPos(null);
                    }}
                    className="flex min-w-0 flex-1 items-baseline gap-2.5 text-left cursor-pointer"
                  >
                    <span className="w-[54px] shrink-0 text-[11px] tabular-nums text-zinc-500">
                      {tStr || `Turn ${idx + 1}`}
                    </span>
                    <span className="truncate text-[12px] font-normal">
                      {truncateLabel(turn.label, 42)}
                    </span>
                  </button>

                  {status === 'incomplete' && onContinueFromTurn && (
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToMessage(turn.messageIndex);
                        onContinueFromTurn(turn);
                        setPopoverPos(null);
                      }}
                      title="Continue incomplete task"
                      aria-label="Continue incomplete task"
                      className="shrink-0 rounded p-0.5 text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                    >
                      <Play className="h-2.5 w-2.5 fill-current" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
