import React, { useState } from 'react';

export interface CodingArtifact {
  id: string;
  kind: 'implementation_plan' | 'walkthrough';
  title: string;
  content: string;
  createdAt: string;
  conversationId: string;
}

export interface InlineReviewComment {
  id: string;
  targetKind: 'artifact' | 'diff';
  targetLabel: string;
  lineNumber?: number;
  lineText?: string;
  comment: string;
}

interface WorkspaceArtifactsPanelProps {
  artifacts: CodingArtifact[];
  activeArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  comments: InlineReviewComment[];
  onAddComment: (comment: Omit<InlineReviewComment, 'id'>) => void;
  onProceedPlan?: (artifact: CodingArtifact) => void;
  busy?: boolean;
}

export function WorkspaceArtifactsPanel({
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  comments,
  onAddComment,
  onProceedPlan,
  busy = false,
}: WorkspaceArtifactsPanelProps) {
  const [commentLine, setCommentLine] = useState<number | null>(null);
  const [commentDraft, setCommentDraft] = useState<string>('');
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview');

  const activeArtifact = artifacts.find((a) => a.id === activeArtifactId) || artifacts[artifacts.length - 1] || null;

  if (!activeArtifact) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
        <p className="font-medium text-slate-300">No Artifacts Yet</p>
        <p className="mt-1 max-w-xs text-[11px] text-slate-500">
          Use <code className="rounded bg-slate-800 px-1.5 py-0.5.5 text-sky-300">/plan</code> to generate an Implementation Plan, or apply edits to generate a Walkthrough.
        </p>
      </div>
    );
  }

  const lines = activeArtifact.content.split(/\r?\n/);

  return (
    <div className="flex h-full flex-col bg-[#08080a] text-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#101012] px-3 py-2 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {artifacts.map((artifact) => {
            const isSelected = artifact.id === activeArtifact.id;
            return (
              <button
                key={artifact.id}
                type="button"
                onClick={() => {
                  onSelectArtifact(artifact.id);
                  setCommentLine(null);
                }}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  isSelected
                    ? 'bg-slate-800 text-sky-300 border border-slate-700'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                }`}
              >
                {artifact.kind === 'implementation_plan' ? '📋 ' : '✅ '}
                {artifact.title}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex rounded border border-slate-700 bg-slate-900 p-0.5 text-[10px]" data-testid="artifact-view-toggle">
            <button
              type="button"
              onClick={() => setViewMode('preview')}
              className={`rounded px-1.5 py-0.5 transition-colors ${viewMode === 'preview' ? 'bg-slate-700 text-sky-200 font-medium' : 'text-slate-400 hover:text-slate-200'}`}
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => setViewMode('raw')}
              className={`rounded px-1.5 py-0.5 transition-colors ${viewMode === 'raw' ? 'bg-slate-700 text-sky-200 font-medium' : 'text-slate-400 hover:text-slate-200'}`}
            >
              Raw
            </button>
          </div>
          {activeArtifact.kind === 'implementation_plan' && onProceedPlan && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onProceedPlan(activeArtifact)}
              className="rounded-md bg-sky-400 px-3 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-300 disabled:opacity-40"
            >
              Proceed
            </button>
          )}
        </div>
      </div>

      {viewMode === 'preview' ? (
        <div className="flex-1 overflow-y-auto p-4 font-sans text-xs leading-relaxed space-y-2" data-testid="artifact-markdown-preview">
          {renderStructuredMarkdown(activeArtifact.content)}
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] leading-relaxed">
        {lines.map((line, idx) => {
          const lineNum = idx + 1;
          const lineComments = comments.filter(
            (c) => c.targetKind === 'artifact' && c.targetLabel === activeArtifact.title && c.lineNumber === lineNum,
          );
          const isCommenting = commentLine === lineNum;
          return (
            <div key={`${activeArtifact.id}-L${lineNum}`} className="group">
              <div className="flex items-start gap-2 rounded px-1.5 py-0.5 hover:bg-slate-800/40">
                <button
                  type="button"
                  onClick={() => {
                    setCommentLine(isCommenting ? null : lineNum);
                    setCommentDraft('');
                  }}
                  title="Add inline review comment on this line"
                  className="w-7 shrink-0 select-none text-right text-[10px] text-slate-600 hover:text-sky-400"
                >
                  {lineNum}
                </button>
                <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${
                  line.startsWith('#') ? 'font-sans text-xs font-semibold text-sky-200' : 'text-slate-300'
                }`}>
                  {line || ' '}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCommentLine(isCommenting ? null : lineNum);
                    setCommentDraft('');
                  }}
                  className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400 opacity-0 transition-opacity hover:border-sky-400/60 hover:text-sky-200 group-hover:opacity-100"
                >
                  Comment
                </button>
              </div>
              {lineComments.map((c) => (
                <div
                  key={c.id}
                  className="ml-9 my-1 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-sans text-[11px] text-amber-100"
                >
                  <span className="font-semibold text-amber-300">Comment:</span> {c.comment}
                </div>
              ))}
              {isCommenting && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!commentDraft.trim()) return;
                    onAddComment({
                      targetKind: 'artifact',
                      targetLabel: activeArtifact.title,
                      lineNumber: lineNum,
                      lineText: line.slice(0, 120),
                      comment: commentDraft.trim(),
                    });
                    setCommentDraft('');
                    setCommentLine(null);
                  }}
                  className="ml-9 my-1.5 flex items-center gap-1.5 font-sans"
                >
                  <input
                    type="text"
                    autoFocus
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    placeholder={`Comment on line ${lineNum}...`}
                    className="min-w-0 flex-1 rounded border border-sky-500/50 bg-slate-950 px-2 py-1 text-xs text-white outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded bg-sky-400 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-300"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setCommentLine(null)}
                    className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const [, label, href] = linkMatch;
      const safeHref = href.startsWith('http://') || href.startsWith('https://') || href.startsWith('file://') ? href : undefined;
      return safeHref ? (
        <a key={idx} href={safeHref} target="_blank" rel="noreferrer" className="text-sky-300 underline hover:text-sky-200">
          {label}
        </a>
      ) : (
        <span key={idx} className="text-sky-300">{label}</span>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return <code key={idx} className="rounded bg-slate-800/90 px-1.5 py-0.5.5 font-mono text-[11px] text-sky-200">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return <strong key={idx} className="font-semibold text-slate-100">{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderStructuredMarkdown(markdown: string): React.ReactNode[] {
  const lines = markdown.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      nodes.push(
        <div key={`code-${i}`} className="rounded-md border border-slate-800 bg-slate-950/90 p-2.5 font-mono text-[11px] text-slate-200 overflow-x-auto">
          {lang && <div className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">{lang}</div>}
          <pre className="whitespace-pre-wrap break-words">{codeLines.join('\n')}</pre>
        </div>,
      );
      i += 1;
      continue;
    }
    if (line.startsWith('### ')) {
      nodes.push(<h3 key={`h3-${i}`} className="pt-1 text-xs font-semibold text-sky-200">{renderInlineMarkdown(line.slice(4))}</h3>);
    } else if (line.startsWith('## ')) {
      nodes.push(<h2 key={`h2-${i}`} className="pt-1.5 text-sm font-semibold text-sky-100 border-b border-slate-800 pb-0.5">{renderInlineMarkdown(line.slice(3))}</h2>);
    } else if (line.startsWith('# ')) {
      nodes.push(<h1 key={`h1-${i}`} className="text-base font-bold text-white">{renderInlineMarkdown(line.slice(2))}</h1>);
    } else if (/^\s*[-*]\s+/.test(line)) {
      nodes.push(<div key={`li-${i}`} className="flex gap-1.5 pl-2 text-slate-300"><span>•</span><span>{renderInlineMarkdown(line.replace(/^\s*[-*]\s+/, ''))}</span></div>);
    } else if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      const tableRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        const cells = lines[i].trim().slice(1, -1).split('|').map((c) => c.trim());
        if (!cells.every((c) => /^[-:]+$/.test(c))) {
          tableRows.push(cells);
        }
        i += 1;
      }
      nodes.push(
        <div key={`tbl-${i}`} className="overflow-x-auto rounded border border-slate-800">
          <table className="w-full text-left text-[11px]">
            <tbody>
              {tableRows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx === 0 ? 'bg-slate-900 font-semibold text-slate-100' : 'border-t border-slate-800/80 text-slate-300'}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-2 py-1">{renderInlineMarkdown(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    } else if (line.trim()) {
      nodes.push(<p key={`p-${i}`} className="text-slate-300">{renderInlineMarkdown(line)}</p>);
    }
    i += 1;
  }
  return nodes;
}
