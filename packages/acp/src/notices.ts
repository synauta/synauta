// SPDX-License-Identifier: AGPL-3.0-only
// Keeps agent-internal notices out of a room reply (P3). Some harnesses stream blocks meant for the
// agent itself, such as background-task notifications or system reminders, as ordinary reply text.

/** Tags of agent-internal blocks. A block counts only when its opening tag starts a line and it is closed. */
export const INTERNAL_TAGS = ['task-notification', 'system-reminder', 'local-command-stdout', 'local-command-stderr', 'local-command-caveat', 'command-name', 'command-message', 'command-args', 'bash-notification', 'user-prompt-submit-hook'] as const;
/** A block longer than this is not a notice; it is passed on as text. */
const MAX_BLOCK = 256 * 1024;

/**
 * A streaming filter: text goes in as the agent streams it, and comes out without internal blocks.
 * Text is held back only while it may be the start of such a block, so ordinary replies stream as before.
 */
export class NoticeFilter {
  private held = '';
  private inside: string | null = null;
  /** Whether the next character starts a line. */
  private lineStart = true;
  /** Drop one newline right after a removed block, so it leaves no blank line. */
  private trimNewline = false;
  hidden = 0;

  push(chunk: string): string {
    this.held += chunk;
    let out = '';
    for (;;) {
      if (this.trimNewline && this.held) { if (this.held.startsWith('\n')) this.held = this.held.slice(1); this.trimNewline = false; }
      if (this.inside) {
        const close = `</${this.inside}>`, end = this.held.indexOf(close);
        if (end < 0) {
          // Not closed yet: keep holding, unless it is too long to be a notice.
          if (this.held.length <= MAX_BLOCK) return out;
          out += this.emit(this.held); this.held = ''; this.inside = null; return out;
        }
        this.held = this.held.slice(end + close.length); this.inside = null; this.hidden++; this.lineStart = true; this.trimNewline = true;
        continue;
      }
      const found = this.opening();
      if (found.kind === 'none') { out += this.emit(this.held); this.held = ''; return out; }
      out += this.emit(this.held.slice(0, found.at));
      this.held = this.held.slice(found.at);
      if (found.kind === 'partial') return out;
      this.inside = found.tag;
    }
  }
  /** Passes on whatever is still held at the end of a prompt: an unclosed block was not a notice. */
  end(): string {
    const rest = this.emit(this.held); this.held = ''; this.inside = null; this.trimNewline = false;
    // The next prompt's reply starts a new part, separated by a blank line: its first line is a line start.
    this.lineStart = true;
    return rest;
  }
  private emit(text: string) {
    if (text) this.lineStart = text.endsWith('\n');
    return text;
  }
  /** The first place in the held text where a notice opens, or may open once more text arrives. */
  private opening(): {kind: 'none'} | {kind: 'partial'; at: number} | {kind: 'tag'; at: number; tag: string} {
    const text = this.held;
    for (let i = text.indexOf('<'); i >= 0; i = text.indexOf('<', i + 1)) {
      // The tag must start a line, after optional spaces or tabs.
      let j = i - 1; while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j--;
      if (!(j < 0 ? this.lineStart : text[j] === '\n')) continue;
      const rest = text.slice(i + 1);
      for (const tag of INTERNAL_TAGS) {
        if (rest.length <= tag.length) { if (tag.startsWith(rest)) return {kind: 'partial', at: lineStartOf(text, i)}; continue; }
        if (rest.startsWith(tag) && /[\s>]/.test(rest[tag.length]!)) return {kind: 'tag', at: lineStartOf(text, i), tag};
      }
    }
    // A trailing run of spaces at a line start may precede a tag; hold it until the next chunk.
    const tail = /(^|\n)[ \t]+$/.exec(text);
    if (tail && (tail.index > 0 || this.lineStart)) return {kind: 'partial', at: tail.index + tail[1]!.length};
    return {kind: 'none'};
  }
}
/** Where the indentation before a tag starts, so it goes with the block. */
function lineStartOf(text: string, i: number) {
  let j = i; while (j > 0 && (text[j - 1] === ' ' || text[j - 1] === '\t')) j--;
  return j;
}

/** Removes internal notices from a whole text at once. */
export function withoutNotices(text: string): {text: string; hidden: number} {
  const filter = new NoticeFilter();
  const out = filter.push(text) + filter.end();
  return {text: out, hidden: filter.hidden};
}
