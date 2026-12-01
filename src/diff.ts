import { structuredPatch } from 'diff';

/**
 * A contiguous change between a baseline text and the current text.
 * Indexes are 0-based line numbers into the text split on "\n" (VS Code's line model).
 * Counts come from jsdiff, which does not count the empty line after a final newline;
 * slices stay inside that range, so the results are still correct.
 */
export interface Hunk {
  /** First line of the change in the current text. For a pure deletion, the line that follows the gap. */
  newIdx: number;
  /** Number of current lines in the change (0 for a pure deletion). */
  newCount: number;
  /** First line of the change in the baseline text. */
  oldIdx: number;
  /** Number of baseline lines in the change (0 for a pure addition). */
  oldCount: number;
}

export function splitLines(text: string): string[] {
  return text.split('\n');
}

/** Line-based changes between baseline and current, without context lines. */
export function computeHunks(baseline: string, current: string): Hunk[] {
  if (baseline === current) {
    return [];
  }
  const patch = structuredPatch('baseline', 'current', baseline, current, '', '', { context: 0 });
  return patch.hunks.map((hunk) => ({
    // jsdiff reports an empty side with the line number before the gap, so both cases are start - 1.
    newIdx: Math.max(0, hunk.newStart - 1),
    newCount: hunk.newLines,
    oldIdx: Math.max(0, hunk.oldStart - 1),
    oldCount: hunk.oldLines,
  }));
}

/** Baseline after accepting one hunk: the baseline lines of the hunk are replaced by the current lines. */
export function acceptHunk(baseline: string, current: string, hunk: Hunk): string {
  const base = splitLines(baseline);
  const cur = splitLines(current);
  return [
    ...base.slice(0, hunk.oldIdx),
    ...cur.slice(hunk.newIdx, hunk.newIdx + hunk.newCount),
    ...base.slice(hunk.oldIdx + hunk.oldCount),
  ].join('\n');
}

/** Lines that the current text should have after reverting one hunk to the baseline. */
export function revertedLines(baseline: string, current: string, hunk: Hunk): string[] {
  const base = splitLines(baseline);
  return base.slice(hunk.oldIdx, hunk.oldIdx + hunk.oldCount);
}

/** A replacement expressed in VS Code positions (line and UTF-16 character). */
export interface LineEditPlan {
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
  newText: string;
}

/** Length of a line without its "\r" (VS Code keeps the "\r" out of the line content). */
function contentLength(line: string): number {
  return line.endsWith('\r') ? line.length - 1 : line.length;
}

/**
 * Plan the edit that replaces lines [start, end) of `text` with `newLines`.
 * Works on the whole-line model, so inserting, deleting and replacing at the
 * top, middle and end of a file all produce the same text as the line arrays.
 */
export function planReplaceLines(text: string, start: number, end: number, newLines: string[]): LineEditPlan {
  const lines = splitLines(text);
  const count = lines.length;
  if (end < count) {
    return {
      startLine: start,
      startChar: 0,
      endLine: end,
      endChar: 0,
      newText: newLines.map((line) => line + '\n').join(''),
    };
  }
  if (start > 0) {
    // The range ends with the last line, so take the newline that precedes `start` as part of the edit.
    return {
      startLine: start - 1,
      startChar: contentLength(lines[start - 1]),
      endLine: count - 1,
      endChar: contentLength(lines[count - 1]),
      newText: newLines.length > 0 ? '\n' + newLines.join('\n') : '',
    };
  }
  return {
    startLine: 0,
    startChar: 0,
    endLine: count - 1,
    endChar: contentLength(lines[count - 1]),
    newText: newLines.join('\n'),
  };
}

/** Apply a plan to a string, using the same position rules as VS Code. Used by tests. */
export function applyPlan(text: string, plan: LineEditPlan): string {
  const lines = splitLines(text);
  const offset = (line: number, char: number) => {
    let pos = 0;
    for (let i = 0; i < line; i++) {
      pos += lines[i].length + 1;
    }
    return pos + char;
  };
  const start = offset(plan.startLine, plan.startChar);
  const end = offset(plan.endLine, plan.endChar);
  return text.slice(0, start) + plan.newText + text.slice(end);
}
