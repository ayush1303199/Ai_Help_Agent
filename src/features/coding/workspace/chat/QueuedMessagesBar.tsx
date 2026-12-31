import { useState } from 'react';
import { ArrowRight, ChevronDown, ChevronUp, Pencil, Trash2 } from 'lucide-react';
import type { CodingImageAttachment } from '../../codingSessionStore';

export interface QueuedChatMessage {
  id: string;
  text: string;
  attachments?: CodingImageAttachment[];
  docs?: Array<{ kind: 'document'; label: string; content: string }>;
  createdAt: number;
}

interface QueuedMessagesBarProps {
  items: QueuedChatMessage[];
  onSendNow: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}

export function QueuedMessagesBar({
  items,
  onSendNow,
  onEdit,
  onDelete,
}: QueuedMessagesBarProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (items.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Queued messages"
      data-testid="queued-messages-bar"
      className="mx-auto mb-1.5 w-full max-w-3xl overflow-hidden rounded-xl border border-slate-700/80 bg-[#101012] text-slate-200 shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-200">Queued Messages</span>
          <span className="ui-badge h-4 min-h-4 bg-slate-800 px-1.5 font-mono text-[10px] text-slate-300">
            {items.length}
          </span>
          <span className="hidden truncate text-[11px] text-slate-500 sm:inline">
            Sends after agent finishes working
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-label={collapsed ? 'Expand queued messages' : 'Collapse queued messages'}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
        >
          {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {!collapsed && (
        <div className="max-h-40 divide-y divide-slate-800/80 overflow-y-auto border-t border-slate-800/80">
          {items.map((item) => {
            const firstImg = item.attachments?.[0];
            const thumbSrc = firstImg ? `data:${firstImg.mimeType};base64,${firstImg.dataBase64}` : '';
            const previewText = item.text.trim() || (item.attachments?.length ? `${item.attachments.length} attachment(s)` : 'Queued prompt');

            return (
              <div
                key={item.id}
                className="flex items-center gap-2.5 px-3 py-2 transition-colors hover:bg-slate-800/35"
              >
                {thumbSrc ? (
                  <img
                    src={thumbSrc}
                    alt={firstImg?.name || 'Attachment preview'}
                    className="h-6 w-6 shrink-0 rounded border border-slate-700 object-cover"
                  />
                ) : null}
                <p className="min-w-0 flex-1 truncate text-xs font-medium text-slate-100">
                  {previewText}
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSendNow(item.id)}
                    title="Move to front / send next"
                    aria-label="Send queued message next"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-sky-300 cursor-pointer"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onEdit(item.id)}
                    title="Edit queued message"
                    aria-label="Edit queued message"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(item.id)}
                    title="Remove from queue"
                    aria-label="Delete queued message"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
