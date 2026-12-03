export interface AnsiTextSegment {
  text: string;
  className: string;
}

const ANSI_FG_CLASSES: Record<number, string> = {
  30: 'text-slate-500',
  31: 'text-rose-400',
  32: 'text-emerald-400',
  33: 'text-amber-300',
  34: 'text-sky-400',
  35: 'text-fuchsia-400',
  36: 'text-cyan-300',
  37: 'text-slate-200',
  90: 'text-slate-500',
  91: 'text-rose-300',
  92: 'text-emerald-300',
  93: 'text-amber-200',
  94: 'text-sky-300',
  95: 'text-fuchsia-300',
  96: 'text-cyan-200',
  97: 'text-white',
};

// eslint-disable-next-line no-control-regex
const ANSI_OSC_REGEX = /\x1b\][\s\S]*?(?:\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const ANSI_CSI_REGEX = /\x1b\[([0-9;]*)m/g;
// eslint-disable-next-line no-control-regex
const NON_SGR_ANSI_REGEX = /\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * Splits terminal output with SGR ANSI escape sequences into styled text segments
 * while stripping OSC sequences, unsupported cursor-control sequences, and stray carriage returns.
 */
export function parseAnsiSegments(rawText: string, defaultClassName = 'text-slate-300'): AnsiTextSegment[] {
  const normalized = String(rawText || '')
    .replace(ANSI_OSC_REGEX, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .replace(NON_SGR_ANSI_REGEX, (match) => (
      match.endsWith('m') ? match : ''
    ));
  if (!normalized) return [];

  const segments: AnsiTextSegment[] = [];
  let currentFg = defaultClassName;
  let isBold = false;
  let lastIndex = 0;

  ANSI_CSI_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANSI_CSI_REGEX.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      const chunk = normalized.slice(lastIndex, match.index);
      segments.push({
        text: chunk,
        className: isBold ? `${currentFg} font-semibold` : currentFg,
      });
    }
    const codes = (match[1] || '0')
      .split(';')
      .filter(Boolean)
      .map((part) => Number.parseInt(part, 10));
    if (codes.length === 0) codes.push(0);
    for (let idx = 0; idx < codes.length; idx += 1) {
      const code = codes[idx];
      if (code === 38 || code === 48) {
        const mode = codes[idx + 1];
        if (mode === 5) {
          idx += 2;
        } else if (mode === 2) {
          idx += 4;
        }
        continue;
      }
      if (code === 0 || code === 39) {
        currentFg = defaultClassName;
        if (code === 0) isBold = false;
      } else if (code === 1) {
        isBold = true;
      } else if (code === 22) {
        isBold = false;
      } else if (ANSI_FG_CLASSES[code]) {
        currentFg = ANSI_FG_CLASSES[code];
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < normalized.length) {
    segments.push({
      text: normalized.slice(lastIndex),
      className: isBold ? `${currentFg} font-semibold` : currentFg,
    });
  }
  return segments;
}
