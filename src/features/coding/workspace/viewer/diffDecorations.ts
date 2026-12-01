import { StateField, type Text, type Extension } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import type { ParsedDiffHunk } from '../../codingDiff';

class AddedDiffBlockWidget extends WidgetType {
  private readonly lines: string[];

  constructor(lines: string[]) {
    super();
    this.lines = lines;
  }

  eq(other: AddedDiffBlockWidget): boolean {
    if (this.lines.length !== other.lines.length) return false;
    return this.lines.every((line, idx) => line === other.lines[idx]);
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-diff-added-block';
    wrapper.setAttribute('data-testid', 'codemirror-inline-added-hunk');
    wrapper.style.backgroundColor = 'rgba(16, 185, 129, 0.12)';
    wrapper.style.borderLeft = '2px solid rgba(52, 211, 153, 0.8)';
    wrapper.style.margin = '2px 0';
    wrapper.style.padding = '2px 0';
    wrapper.style.fontFamily = 'inherit';

    for (const line of this.lines) {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.alignItems = 'baseline';
      row.style.padding = '0 10px 0 8px';
      row.style.color = '#a7f3d0';
      row.style.whiteSpace = 'pre-wrap';

      const marker = document.createElement('span');
      marker.textContent = '+ ';
      marker.style.color = '#34d399';
      marker.style.userSelect = 'none';
      marker.style.fontWeight = '600';

      const code = document.createElement('span');
      code.textContent = line;

      row.appendChild(marker);
      row.appendChild(code);
      wrapper.appendChild(row);
    }

    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const removedLineDeco = Decoration.line({
  attributes: {
    class: 'cm-diff-removed-line',
    style: 'background-color: rgba(244, 63, 94, 0.14); border-left: 2px solid rgba(251, 113, 133, 0.8);',
  },
});

const addedLineDeco = Decoration.line({
  attributes: {
    class: 'cm-diff-added-line',
    style: 'background-color: rgba(16, 185, 129, 0.14); border-left: 2px solid rgba(52, 211, 153, 0.8);',
  },
});

export function buildDiffDecorations(doc: Text, hunks: ParsedDiffHunk[]): DecorationSet {
  const ranges: ReturnType<Decoration['range']>[] = [];
  if (!hunks || hunks.length === 0 || doc.lines === 0) {
    return Decoration.none;
  }

  for (const hunk of hunks) {
    if (hunk.operation === 'create') {
      const endLine = Math.min(doc.lines, Math.max(1, hunk.lines.length));
      for (let ln = 1; ln <= endLine; ln += 1) {
        ranges.push(addedLineDeco.range(doc.line(ln).from));
      }
      continue;
    }

    let currentOldLine = Math.max(1, hunk.oldStart);
    let pendingAdded: string[] = [];

    const flushAddedWidget = (anchorOldLine: number) => {
      if (pendingAdded.length === 0) return;
      const widget = Decoration.widget({
        widget: new AddedDiffBlockWidget(pendingAdded),
        block: true,
        side: anchorOldLine <= 1 ? -1 : 1,
      });
      if (anchorOldLine <= 1) {
        ranges.push(widget.range(doc.line(1).from));
      } else {
        const clamped = Math.min(doc.lines, anchorOldLine - 1);
        ranges.push(widget.range(doc.line(clamped).to));
      }
      pendingAdded = [];
    };

    for (const rawLine of hunk.lines) {
      if (rawLine.startsWith('\\')) continue;
      if (rawLine.startsWith('+')) {
        pendingAdded.push(rawLine.slice(1));
      } else if (rawLine.startsWith('-')) {
        flushAddedWidget(currentOldLine);
        if (currentOldLine >= 1 && currentOldLine <= doc.lines) {
          ranges.push(removedLineDeco.range(doc.line(currentOldLine).from));
        }
        currentOldLine += 1;
      } else {
        flushAddedWidget(currentOldLine);
        currentOldLine += 1;
      }
    }
    flushAddedWidget(currentOldLine);
  }

  return Decoration.set(ranges, true);
}

export function buildInlineDiffExtension(hunks?: ParsedDiffHunk[]): Extension | null {
  if (!hunks || hunks.length === 0) return null;
  const field = StateField.define<DecorationSet>({
    create(state) {
      return buildDiffDecorations(state.doc, hunks);
    },
    update(decorations) {
      return decorations;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return field;
}
