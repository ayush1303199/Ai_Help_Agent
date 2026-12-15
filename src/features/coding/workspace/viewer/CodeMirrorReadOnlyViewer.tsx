import { useEffect, useRef } from 'react';
import { EditorState, Extension, Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, hoverTooltip, lineNumbers, keymap } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter } from '@codemirror/language';
import { resolveLanguageExtension } from './languageSupport';

import type { ParsedDiffHunk } from '../../codingDiff';
import { buildInlineDiffExtension } from './diffDecorations';

export interface InlineSelectionRange {
  selectedText: string;
  startLine: number;
  endLine: number;
}

export interface GhostSuggestionState {
  pos: number;
  text: string;
}

export interface ViewerProblemMarker {
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface ViewerHoverInfo {
  signature?: string | null;
  documentation?: string | null;
  kind?: string;
}

export interface CodeMirrorReadOnlyViewerProps {
  content: string;
  path: string;
  wrapLines?: boolean;
  diffHunks?: ParsedDiffHunk[];
  editableDraft?: boolean;
  targetLine?: number | null;
  problems?: ViewerProblemMarker[];
  breakpoints?: number[];
  ghostSuggestion?: GhostSuggestionState | null;
  onDraftChange?: (nextContent: string, cursorPos: number, selection: InlineSelectionRange) => void;
  onRequestInlineComplete?: (context: { prefix: string; suffix: string; pos: number }) => void;
  onAcceptGhostSuggestion?: () => void;
  onDismissGhostSuggestion?: () => void;
  onOpenInlineEdit?: (selection: InlineSelectionRange) => void;
  onRequestRename?: (info: { symbol: string; line: number; selection: InlineSelectionRange }) => void;
  onRequestHover?: (pos: { line: number; column: number }) => Promise<ViewerHoverInfo | null>;
  onRequestDefinition?: (pos: { line: number; column: number }) => Promise<void> | void;
  onToggleBreakpoint?: (line: number) => void;
  onSaveDraft?: (content: string) => void | Promise<void>;
}

class GhostTextWidget extends WidgetType {
  readonly text: string;

  constructor(text: string) {
    super();
    this.text = text;
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-ghost-suggestion';
    span.style.opacity = '0.45';
    span.style.fontStyle = 'italic';
    span.style.color = '#7dd3fc';
    span.style.pointerEvents = 'none';
    span.textContent = this.text;
    return span;
  }
}

const setGhostEffect = StateEffect.define<GhostSuggestionState | null>();

const ghostDecorationField = StateField.define({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setGhostEffect)) {
        const val = effect.value;
        if (!val || !val.text) {
          next = Decoration.none;
        } else {
          const safePos = Math.max(0, Math.min(tr.state.doc.length, val.pos));
          next = Decoration.set([
            Decoration.widget({
              widget: new GhostTextWidget(val.text),
              side: 1,
            }).range(safePos),
          ]);
        }
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// Antigravity dark theme for CodeMirror 6
const antigravityDarkTheme = EditorView.theme(
  {
    '&': {
      color: '#e2e8f0',
      backgroundColor: '#0a0c10',
      height: '100%',
      fontSize: '11px',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    },
    '.cm-scroller': {
      overflow: 'auto',
      lineHeight: '1.5',
      scrollbarWidth: 'thin',
      scrollbarColor: 'rgba(255, 255, 255, 0.2) transparent',
    },
    '.cm-scroller::-webkit-scrollbar': {
      width: '6px',
      height: '6px',
    },
    '.cm-scroller::-webkit-scrollbar-track': {
      background: 'transparent',
    },
    '.cm-scroller::-webkit-scrollbar-thumb': {
      backgroundColor: 'rgba(255, 255, 255, 0.2)',
      borderRadius: '9999px',
    },
    '.cm-scroller::-webkit-scrollbar-thumb:hover': {
      backgroundColor: 'rgba(255, 255, 255, 0.35)',
    },
    '.cm-scroller::-webkit-scrollbar-corner': {
      backgroundColor: 'transparent',
    },
    '.cm-scroller::-webkit-scrollbar-button': {
      display: 'none',
      width: '0px',
      height: '0px',
    },
    '.cm-content': {
      padding: '8px 12px',
    },
    '&.cm-focused': {
      outline: 'none',
    },
    '.cm-gutters': {
      backgroundColor: '#0b0d13',
      color: '#475569',
      borderRight: '1px solid #1e293b',
      userSelect: 'none',
      paddingRight: '4px',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px 0 6px',
      minWidth: '28px',
      textAlign: 'right',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(56, 189, 248, 0.04)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'transparent',
      color: '#94a3b8',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'rgba(56, 189, 248, 0.25)',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(56, 189, 248, 0.28) !important',
    },
    '.cm-foldGutter span': {
      color: '#475569',
      cursor: 'pointer',
    },
  },
  { dark: true }
);

export function CodeMirrorReadOnlyViewer({
  content,
  path,
  wrapLines = true,
  diffHunks,
  editableDraft = false,
  targetLine = null,
  problems = [],
  breakpoints = [],
  ghostSuggestion = null,
  onDraftChange,
  onRequestInlineComplete,
  onAcceptGhostSuggestion,
  onDismissGhostSuggestion,
  onOpenInlineEdit,
  onRequestRename,
  onRequestHover,
  onRequestDefinition,
  onToggleBreakpoint,
  onSaveDraft,
}: CodeMirrorReadOnlyViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const ghostRef = useRef<GhostSuggestionState | null>(ghostSuggestion);
  ghostRef.current = ghostSuggestion;
  const latestContentRef = useRef(content);
  latestContentRef.current = content;
  const readOnlyDoc = editableDraft ? '' : content;

  const callbacksRef = useRef({
    onDraftChange,
    onRequestInlineComplete,
    onAcceptGhostSuggestion,
    onDismissGhostSuggestion,
    onOpenInlineEdit,
    onRequestRename,
    onRequestHover,
    onRequestDefinition,
    onToggleBreakpoint,
    onSaveDraft,
  });
  callbacksRef.current = {
    onDraftChange,
    onRequestInlineComplete,
    onAcceptGhostSuggestion,
    onDismissGhostSuggestion,
    onOpenInlineEdit,
    onRequestRename,
    onRequestHover,
    onRequestDefinition,
    onToggleBreakpoint,
    onSaveDraft,
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const langExt = resolveLanguageExtension(path);

    const readSelectionInfo = (state: EditorState): InlineSelectionRange => {
      const sel = state.selection.main;
      const startLine = state.doc.lineAt(sel.from).number;
      const endLine = state.doc.lineAt(sel.to).number;
      return {
        selectedText: state.sliceDoc(sel.from, sel.to),
        startLine,
        endLine,
      };
    };

    const inlineKeymap = Prec.highest(keymap.of([
      {
        key: 'Mod-s',
        run: (view) => {
          if (!editableDraft || !callbacksRef.current.onSaveDraft) return false;
          void callbacksRef.current.onSaveDraft(view.state.doc.toString());
          return true;
        },
      },
      {
        key: 'Mod-k',
        run: (view) => {
          callbacksRef.current.onOpenInlineEdit?.(readSelectionInfo(view.state));
          return true;
        },
      },
      {
        key: 'F2',
        run: (view) => {
          const selection = readSelectionInfo(view.state);
          const pos = view.state.selection.main.head;
          const lineObj = view.state.doc.lineAt(pos);
          let symbol = selection.selectedText.trim();
          if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(symbol)) {
            const col = Math.max(0, pos - lineObj.from);
            const left = lineObj.text.slice(0, col).match(/[A-Za-z0-9_$]+$/)?.[0] || '';
            const right = lineObj.text.slice(col).match(/^[A-Za-z0-9_$]+/)?.[0] || '';
            symbol = `${left}${right}`;
          }
          callbacksRef.current.onRequestRename?.({
            symbol: /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(symbol) ? symbol : '',
            line: lineObj.number,
            selection,
          });
          return true;
        },
      },
      {
        key: 'Tab',
        run: (view) => {
          const activeGhost = ghostRef.current;
          if (!editableDraft || !activeGhost || !activeGhost.text) return false;
          const pos = view.state.selection.main.head;
          view.dispatch({
            changes: { from: pos, to: pos, insert: activeGhost.text },
            selection: { anchor: pos + activeGhost.text.length },
            effects: setGhostEffect.of(null),
          });
          callbacksRef.current.onAcceptGhostSuggestion?.();
          return true;
        },
      },
      {
        key: 'Escape',
        run: (view) => {
          if (ghostRef.current && ghostRef.current.text) {
            view.dispatch({ effects: setGhostEffect.of(null) });
            callbacksRef.current.onDismissGhostSuggestion?.();
            return true;
          }
          return false;
        },
      },
      {
        key: 'Alt-\\',
        run: (view) => {
          if (!editableDraft) return false;
          const pos = view.state.selection.main.head;
          const fullDoc = view.state.doc.toString();
          callbacksRef.current.onRequestInlineComplete?.({
            prefix: fullDoc.slice(Math.max(0, pos - 3500), pos),
            suffix: fullDoc.slice(pos, Math.min(fullDoc.length, pos + 1500)),
            pos,
          });
          return true;
        },
      },
    ]));

    const extensions: Extension[] = [
      antigravityDarkTheme,
      lineNumbers(),
      foldGutter(),
      bracketMatching(),
      highlightSelectionMatches(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      inlineKeymap,
      keymap.of([...defaultKeymap, ...searchKeymap]),
      ghostDecorationField,
      hoverTooltip(async (view, pos) => {
        if (!callbacksRef.current.onRequestHover) return null;
        const lineObj = view.state.doc.lineAt(pos);
        const info = await callbacksRef.current.onRequestHover({
          line: lineObj.number,
          column: Math.max(1, pos - lineObj.from + 1),
        }).catch(() => null);
        if (!info || (!info.signature && !info.documentation)) return null;
        return {
          pos,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-lsp-tooltip';
            if (info.signature) {
              const sigEl = document.createElement('div');
              sigEl.style.fontFamily = 'monospace';
              sigEl.style.color = '#7dd3fc';
              sigEl.textContent = info.signature;
              dom.appendChild(sigEl);
            }
            if (info.documentation) {
              const docEl = document.createElement('div');
              docEl.style.marginTop = '4px';
              docEl.style.color = '#cbd5e1';
              docEl.textContent = info.documentation.slice(0, 300);
              dom.appendChild(docEl);
            }
            return { dom };
          },
        };
      }),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if (!(event.ctrlKey || event.metaKey) || !callbacksRef.current.onRequestDefinition) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos === null) return false;
          const lineObj = view.state.doc.lineAt(pos);
          void callbacksRef.current.onRequestDefinition({
            line: lineObj.number,
            column: Math.max(1, pos - lineObj.from + 1),
          });
          return true;
        },
      }),
    ];

    if (onToggleBreakpoint) {
      const bpMarker = new (class extends GutterMarker {
        toDOM() {
          const el = document.createElement('span');
          el.textContent = '●';
          el.style.color = '#f43f5e';
          el.style.fontSize = '10px';
          el.style.cursor = 'pointer';
          return el;
        }
      })();
      const bpSet = new Set(breakpoints);
      extensions.push(
        gutter({
          class: 'cm-breakpoint-gutter',
          lineMarker(view, line) {
            const lineNum = view.state.doc.lineAt(line.from).number;
            return bpSet.has(lineNum) ? bpMarker : null;
          },
          domEventHandlers: {
            mousedown(view, line) {
              const lineNum = view.state.doc.lineAt(line.from).number;
              callbacksRef.current.onToggleBreakpoint?.(lineNum);
              return true;
            },
          },
        }),
      );
    }

    if (problems.length > 0) {
      extensions.push(
        EditorView.baseTheme({
          '.cm-lsp-error': { textDecoration: 'underline wavy #f43f5e', textUnderlineOffset: '2px' },
          '.cm-lsp-warning': { textDecoration: 'underline wavy #f59e0b', textUnderlineOffset: '2px' },
          '.cm-tooltip.cm-lsp-tooltip': {
            backgroundColor: '#0f172a',
            border: '1px solid #334155',
            borderRadius: '6px',
            color: '#e2e8f0',
            padding: '6px 8px',
            fontSize: '11px',
            maxWidth: '420px',
          },
        }),
      );
      const problemDecos = EditorView.decorations.compute([], (state) => {
        const ranges: Array<ReturnType<ReturnType<typeof Decoration.mark>['range']>> = [];
        for (const prob of problems) {
          if (prob.line < 1 || prob.line > state.doc.lines) continue;
          const lineObj = state.doc.line(prob.line);
          const colOffset = Math.max(0, Math.min(lineObj.length, (prob.column || 1) - 1));
          const from = lineObj.from + colOffset;
          const to = Math.min(lineObj.to, Math.max(from + 1, lineObj.to));
          if (from < to) {
            ranges.push(
              Decoration.mark({
                class: prob.severity === 'error' ? 'cm-lsp-error' : 'cm-lsp-warning',
                attributes: { title: `${prob.severity.toUpperCase()}: ${prob.message}` },
              }).range(from, to),
            );
          }
        }
        return Decoration.set(ranges, true);
      });
      extensions.push(problemDecos);
    }

    if (editableDraft) {
      extensions.push(
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const pos = update.state.selection.main.head;
            callbacksRef.current.onDraftChange?.(
              update.state.doc.toString(),
              pos,
              readSelectionInfo(update.state),
            );
          }
        }),
      );
    } else {
      // Triple read-only enforcement when not in explicit Draft Edit mode
      extensions.push(
        EditorView.theme({ '.cm-content': { caretColor: 'transparent' } }),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorState.transactionFilter.of((tr) => (tr.docChanged ? [] : tr)),
      );
    }

    if (langExt) {
      extensions.push(langExt);
    }

    if (wrapLines) {
      extensions.push(EditorView.lineWrapping);
    }

    const diffExt = buildInlineDiffExtension(diffHunks);
    if (diffExt) {
      extensions.push(diffExt);
    }

    const state = EditorState.create({
      doc: editableDraft ? latestContentRef.current : readOnlyDoc,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    editorViewRef.current = view;

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [path, wrapLines, diffHunks, editableDraft, readOnlyDoc, problems, breakpoints, onToggleBreakpoint]);

  // Sync external document updates in draft mode (e.g. Apply NES) and ghost suggestions dynamically
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view || !editableDraft) return;
    if (content !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
      });
    }
  }, [content, editableDraft]);

  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({ effects: setGhostEffect.of(ghostSuggestion || null) });
  }, [ghostSuggestion]);

  useEffect(() => {
    const view = editorViewRef.current;
    if (!view || !targetLine || targetLine < 1) return;
    const boundedLine = Math.max(1, Math.min(view.state.doc.lines, targetLine));
    const lineInfo = view.state.doc.line(boundedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
  }, [targetLine, path]);

  return (
    <div
      ref={containerRef}
      data-testid="codemirror-readonly-viewer"
      className="h-full w-full overflow-hidden select-text"
      aria-label={editableDraft ? 'In-memory draft code editor' : 'Read-only code viewer'}
    />
  );
}
