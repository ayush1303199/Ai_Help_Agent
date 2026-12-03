/**
 * Stateful VT100/ANSI screen line buffer supporting carriage returns (\r),
 * backspaces (\b), clear-line (\x1b[K), clear-screen (\x1b[2J), and scrollback
 * while preserving SGR color sequences for parseAnsiSegments.
 */

export interface Vt100BufferState {
  lines: string[];
  cursorRow: number;
  cursorCol: number;
  maxLines: number;
  altScreenActive?: boolean;
  savedMainBuffer?: { lines: string[]; cursorRow: number; cursorCol: number } | null;
}

export function createVt100Buffer(maxLines = 400): Vt100BufferState {
  return {
    lines: [''],
    cursorRow: 0,
    cursorCol: 0,
    maxLines,
    altScreenActive: false,
    savedMainBuffer: null,
  };
}

function visualColToRawIndex(line: string, targetCol: number): { rawIdx: number; visibleLen: number } {
  let rawIdx = 0;
  let visible = 0;
  while (rawIdx < line.length) {
    if (line[rawIdx] === '\x1b' && line[rawIdx + 1] === '[') {
      const mIdx = line.indexOf('m', rawIdx + 2);
      if (mIdx !== -1 && /^[0-9;?]*$/.test(line.slice(rawIdx + 2, mIdx))) {
        rawIdx = mIdx + 1;
        continue;
      }
    }
    if (visible >= targetCol) {
      return { rawIdx, visibleLen: visible };
    }
    visible += 1;
    rawIdx += 1;
  }
  return { rawIdx: line.length, visibleLen: visible };
}

function insertSgrAtCol(line: string, col: number, seq: string): string {
  const { rawIdx, visibleLen } = visualColToRawIndex(line, col);
  const pad = col > visibleLen ? ' '.repeat(col - visibleLen) : '';
  return line.slice(0, rawIdx) + pad + seq + line.slice(rawIdx);
}

// Replace characters at visual column while keeping prior ANSI SGR escape sequences cleanly
function writeCharAtCol(line: string, col: number, ch: string): string {
  const { rawIdx, visibleLen } = visualColToRawIndex(line, col);
  if (col >= visibleLen) {
    const pad = col > visibleLen ? ' '.repeat(col - visibleLen) : '';
    return line.slice(0, rawIdx) + pad + ch + line.slice(rawIdx);
  }
  return line.slice(0, rawIdx) + ch + line.slice(rawIdx + 1);
}

export function applyVt100Chunk(prev: Vt100BufferState, chunk: string): Vt100BufferState {
  const state: Vt100BufferState = {
    lines: [...prev.lines],
    cursorRow: prev.cursorRow,
    cursorCol: prev.cursorCol,
    maxLines: prev.maxLines,
    altScreenActive: Boolean(prev.altScreenActive),
    savedMainBuffer: prev.savedMainBuffer ? {
      lines: [...prev.savedMainBuffer.lines],
      cursorRow: prev.savedMainBuffer.cursorRow,
      cursorCol: prev.savedMainBuffer.cursorCol,
    } : null,
  };
  let i = 0;
  const len = chunk.length;

  const ensureRow = (row: number) => {
    while (state.lines.length <= row) {
      state.lines.push('');
    }
    if (state.lines.length > state.maxLines) {
      const overflow = state.lines.length - state.maxLines;
      state.lines.splice(0, overflow);
      state.cursorRow = Math.max(0, state.cursorRow - overflow);
    }
  };

  while (i < len) {
    const ch = chunk[i];

    // Escape sequence handling
    if (ch === '\x1b') {
      const next = chunk[i + 1];
      if (next === '[') {
        // CSI sequence
        let j = i + 2;
        while (j < len && !/[A-Za-z~]/.test(chunk[j])) {
          j += 1;
        }
        if (j < len) {
          const params = chunk.slice(i + 2, j);
          const cmd = chunk[j];
          if ((params === '?1049' || params === '?47' || params === '?1047') && cmd === 'h') {
            if (!state.altScreenActive) {
              state.savedMainBuffer = {
                lines: [...state.lines],
                cursorRow: state.cursorRow,
                cursorCol: state.cursorCol,
              };
              state.lines = [''];
              state.cursorRow = 0;
              state.cursorCol = 0;
              state.altScreenActive = true;
            }
          } else if ((params === '?1049' || params === '?47' || params === '?1047') && cmd === 'l') {
            if (state.altScreenActive && state.savedMainBuffer) {
              state.lines = [...state.savedMainBuffer.lines];
              state.cursorRow = state.savedMainBuffer.cursorRow;
              state.cursorCol = state.savedMainBuffer.cursorCol;
              state.savedMainBuffer = null;
              state.altScreenActive = false;
            }
          } else if (cmd === 'm') {
            // Preserve SGR color code at the current visual cursor column
            ensureRow(state.cursorRow);
            const seq = chunk.slice(i, j + 1);
            state.lines[state.cursorRow] = insertSgrAtCol(state.lines[state.cursorRow], state.cursorCol, seq);
          } else if (cmd === 'J' && (params === '2' || params === '3' || params === '')) {
            state.lines = [''];
            state.cursorRow = 0;
            state.cursorCol = 0;
          } else if (cmd === 'K') {
            ensureRow(state.cursorRow);
            const mode = Number.parseInt(params || '0', 10) || 0;
            if (mode === 2) {
              state.lines[state.cursorRow] = '';
            } else {
              const { rawIdx } = visualColToRawIndex(state.lines[state.cursorRow], state.cursorCol);
              state.lines[state.cursorRow] = state.lines[state.cursorRow].slice(0, rawIdx);
            }
          } else if (cmd === 'H' || cmd === 'f') {
            const parts = params.split(';');
            const targetRow = Math.max(1, Number.parseInt(parts[0] || '1', 10) || 1) - 1;
            const targetCol = Math.max(1, Number.parseInt(parts[1] || '1', 10) || 1) - 1;
            state.cursorRow = Math.min(state.maxLines - 1, targetRow);
            state.cursorCol = Math.min(400, targetCol);
            ensureRow(state.cursorRow);
          } else if (cmd === 'A') {
            const count = Math.max(1, Number.parseInt(params || '1', 10) || 1);
            state.cursorRow = Math.max(0, state.cursorRow - count);
          } else if (cmd === 'B') {
            const count = Math.max(1, Number.parseInt(params || '1', 10) || 1);
            state.cursorRow = Math.min(state.maxLines - 1, state.cursorRow + count);
            ensureRow(state.cursorRow);
          } else if (cmd === 'G') {
            const colNum = Math.max(1, Number.parseInt(params || '1', 10) || 1);
            state.cursorCol = colNum - 1;
          } else if (cmd === 'C') {
            const count = Math.max(1, Number.parseInt(params || '1', 10) || 1);
            state.cursorCol += count;
          } else if (cmd === 'D') {
            const count = Math.max(1, Number.parseInt(params || '1', 10) || 1);
            state.cursorCol = Math.max(0, state.cursorCol - count);
          }
          i = j + 1;
          continue;
        }
      } else if (next === ']') {
        // OSC title sequence: skip until BEL (\x07) or ST (\x1b\\)
        let j = i + 2;
        while (j < len && chunk[j] !== '\x07' && !(chunk[j] === '\x1b' && chunk[j + 1] === '\\')) {
          j += 1;
        }
        i = chunk[j] === '\x1b' ? j + 2 : j + 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === '\r') {
      state.cursorCol = 0;
      i += 1;
      continue;
    }
    if (ch === '\n') {
      state.cursorRow += 1;
      state.cursorCol = 0;
      ensureRow(state.cursorRow);
      i += 1;
      continue;
    }
    if (ch === '\b') {
      state.cursorCol = Math.max(0, state.cursorCol - 1);
      i += 1;
      continue;
    }
    if (ch === '\t') {
      const spaces = 4 - (state.cursorCol % 4);
      ensureRow(state.cursorRow);
      for (let s = 0; s < spaces; s += 1) {
        state.lines[state.cursorRow] = writeCharAtCol(state.lines[state.cursorRow], state.cursorCol, ' ');
        state.cursorCol += 1;
      }
      i += 1;
      continue;
    }
    if (ch >= ' ') {
      ensureRow(state.cursorRow);
      if (state.cursorCol === 0 && state.lines[state.cursorRow] && chunk[i - 1] === '\r') {
        // Overwriting spinner/progress line cleanly from start
        state.lines[state.cursorRow] = ch;
      } else {
        state.lines[state.cursorRow] = writeCharAtCol(state.lines[state.cursorRow], state.cursorCol, ch);
      }
      state.cursorCol += 1;
    }
    i += 1;
  }

  return state;
}
