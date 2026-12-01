import type { Extension } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { markdown } from '@codemirror/lang-markdown';

/**
 * Resolves a CodeMirror language extension dynamically based on file extension.
 * Operates purely on relative file extension; returns null for unknown/plain text files.
 */
export function resolveLanguageExtension(filePath: string): Extension | null {
  if (!filePath || typeof filePath !== 'string') return null;

  // Normalise separators and extract filename
  const cleanPath = filePath.replace(/\\/g, '/');
  const fileName = cleanPath.split('/').pop() || '';
  if (!fileName.includes('.')) return null;

  const ext = fileName.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return javascript({ typescript: true, jsx: true });
    case 'py':
    case 'pyw':
      return python();
    case 'json':
      return json();
    case 'html':
    case 'htm':
      return html();
    case 'css':
    case 'scss':
    case 'less':
      return css();
    case 'md':
    case 'markdown':
      return markdown();
    default:
      return null;
  }
}
