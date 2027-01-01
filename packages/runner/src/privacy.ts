// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
// Keep a trailing window so a sensitive value split across deltas cannot escape.
export class OutputRedactor {
  private pending = '';
  private readonly values: string[];
  constructor(values: (string | undefined)[]) {
    this.values = [
      ...new Set(values.filter((v): v is string => Boolean(v))),
    ].sort((a, b) => b.length - a.length);
  }
  redact(text: string) {
    for (const value of this.values)
      text = text.split(value).join('[redacted]');
    return text;
  }
  push(text: string, final = false) {
    this.pending = this.redact(this.pending + text);
    const keep = final
      ? 0
      : Math.max(0, ...this.values.map((value) => value.length - 1));
    const take = Math.max(0, this.pending.length - keep);
    const result = this.pending.slice(0, take);
    this.pending = this.pending.slice(take);
    return result;
  }
}
