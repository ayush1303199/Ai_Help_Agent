import React, { useEffect, useRef } from 'react';
import { EditorState, Extension } from '@codemirror/state';
import { EditorView, lineNumbers, keymap } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter } from '@codemirror/language';
import { resolveLanguageExtension } from './languageSupport';

import type { ParsedDiffHunk } from '../../codingDiff';
import { buildInlineDiffExtension } from './diffDecorations';

export interface CodeMirrorReadOnlyViewerProps {
  content: string;
  path: string;
  wrapLines?: boolean;
  diffHunks?: ParsedDiffHunk[];
}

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
      caretColor: 'transparent', // Read-only: hide blinking text caret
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

export function CodeMirrorReadOnlyViewer({ content, path, wrapLines = true, diffHunks }: CodeMirrorReadOnlyViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    // 1. Resolve dynamic language parser (if supported for this extension)
    const langExt = resolveLanguageExtension(path);

    // 2. Build extensions array with triple read-only enforcement:
    // - EditorState.readOnly.of(true) (model immutability)
    // - EditorView.editable.of(false) (DOM contenteditable="false")
    // - transactionFilter rejecting any docChanged transaction
    const extensions: Extension[] = [
      antigravityDarkTheme,
      lineNumbers(),
      foldGutter(),
      bracketMatching(),
      highlightSelectionMatches(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      keymap.of([...defaultKeymap, ...searchKeymap]),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorState.transactionFilter.of((tr) => (tr.docChanged ? [] : tr)),
    ];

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

    // 3. Create initial state
    const state = EditorState.create({
      doc: content,
      extensions,
    });

    // 4. Instantiate EditorView inside container
    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    editorViewRef.current = view;

    // 5. Cleanup on unmount or when dependencies change
    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [content, path, wrapLines, diffHunks]);

  return (
    <div
      ref={containerRef}
      data-testid="codemirror-readonly-viewer"
      className="h-full w-full overflow-hidden select-text"
      aria-label="Read-only code viewer"
    />
  );
}
