/**
 * Fix 927: settings that save themselves. One engine for every settings page (no React here, so it can be tested alone).
 *
 * - A switch, a list or another choice is saved at once. A text or number is saved when its box is left (or Enter is pressed).
 * - Only what was changed is sent. Changes made while a save is running wait and are saved right after it; nothing is lost.
 * - A refused text stays on the screen with the reason; a refused choice goes back to the value that is really in use.
 * - The last saved change can be undone (that is a normal save of the old value).
 */
import { sameSettingValue } from "@/lib/settings-save";

export type Values = Record<string, unknown>;

export type ChangeOptions = {
  /** true = a box somebody is still typing in: saved when it is left. */
  typing?: boolean;
  /** Keep the value on the screen when it is refused (a typed text always stays). */
  keep?: boolean;
  /** Where "Saved" or the reason is shown; the name of the setting when left out. */
  at?: string;
};

export type AutoSaveSpec = {
  /** Saves `keys`. `values` = the screen, but with the saved value for every other change that is not part of this save. Answers what is now saved (optional); throws = refused. */
  send: (keys: string[], values: Values, base: Values) => Promise<Values | void | null>;
  /** Settings that must be saved together; every setting on its own when left out. */
  batches?: (keys: string[]) => string[][];
  /** true = this value is nothing to save; the box goes back to the saved value (for example a number box that was emptied). */
  drop?: (key: string, value: unknown) => boolean;
  /** How long "Saved" and Undo stay on the screen. */
  keepMs?: number;
};

type Mark = { undo: Values };

export class AutoSaver {
  kept: Values = {};
  values: Values = {};
  busy = false;
  /** Goes up with every finished save. */
  version = 0;
  /** Goes up with every Undo and Discard: editors with their own copy of a value start again from the saved one. */
  resets = 0;
  /** Until the saved values were read, nothing can be changed: a save would put empty values over the good ones. */
  private loaded = false;
  private spec: AutoSaveSpec;
  private base = new Map<string, unknown>();
  private held = new Set<string>();
  private typed = new Set<string>();
  private spots = new Map<string, string>();
  private pairs: string[][] = [];
  private refused = new Map<string, string>();
  private errors = new Map<string, string>();
  private marks = new Map<string, Mark>();
  private sending = new Set<string>();
  private running: Promise<void> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  constructor(spec: AutoSaveSpec) {
    this.spec = spec;
  }

  setSpec(spec: AutoSaveSpec) {
    this.spec = spec;
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private tell() {
    for (const fn of [...this.listeners]) fn();
  }

  /** The saved values were read again. Changes that are not saved yet stay on the screen. */
  load(kept: Values) {
    this.loaded = true;
    this.kept = { ...kept };
    const next: Values = { ...kept };
    for (const key of this.base.keys()) next[key] = this.values[key];
    this.values = next;
    this.tell();
  }

  /** Something else already saved these values (for example a card of its own). */
  accept(patch: Values) {
    this.kept = { ...this.kept, ...patch };
    this.values = { ...this.values, ...patch };
    for (const key of Object.keys(patch)) this.forget(key);
    this.tell();
  }

  dirtyKeys() {
    return [...this.base.keys()];
  }

  get dirty() {
    return this.base.size > 0;
  }

  /** Refused texts that are still on the screen: [setting, reason]. */
  problems(): Array<[string, string]> {
    return [...this.errors.entries()].filter(([key]) => this.base.has(key));
  }

  /** The values this window compares with are the ones read just now (after "changed in another window"). */
  rebase(keys: string[]) {
    for (const key of keys) if (this.base.has(key)) this.base.set(key, this.kept[key] ?? null);
  }

  /** Every reason that is shown now, also of a choice that went back. */
  reasons(): string[] {
    return [...this.errors.values()];
  }

  errorAt(at: string) {
    for (const [key, reason] of this.errors) if ((this.spots.get(key) ?? key) === at) return reason;
    return "";
  }

  savingAt(at: string) {
    return [...this.sending].some((key) => (this.spots.get(key) ?? key) === at);
  }

  /** "Saved · Undo" is shown here. */
  markAt(at: string) {
    return this.marks.has(at);
  }

  /** The place of the last saved change, or null. */
  lastMark(): string | null {
    return [...this.marks.keys()].pop() ?? null;
  }

  change(patch: Values, options: ChangeOptions = {}) {
    const keys = Object.keys(patch);
    if (!keys.length || !this.loaded) return;
    this.unmark(keys);
    const at = options.at ?? keys[0];
    this.values = { ...this.values, ...patch };
    for (const key of keys) {
      this.errors.delete(key);
      if (!this.base.has(key)) this.base.set(key, this.kept[key] ?? null);
      if (sameSettingValue(this.values[key], this.kept[key]) && !this.sending.has(key)) {
        this.forget(key);
        continue;
      }
      this.spots.set(key, at);
      if (options.typing || options.keep) this.typed.add(key);
      else this.typed.delete(key);
      if (options.typing) this.held.add(key);
      else this.held.delete(key);
    }
    if (keys.length > 1) this.pairs.push(keys);
    this.tell();
    if (!options.typing) this.later();
  }

  /** The box was left, or Enter was pressed. */
  release() {
    this.held.clear();
    if (this.base.size) this.later();
  }

  /** Saves everything that waits; true = nothing is left unsaved. */
  async settle(): Promise<boolean> {
    this.held.clear();
    if (this.soon) clearTimeout(this.soon);
    this.soon = null;
    do await this.run();
    while (this.next());
    return !this.base.size;
  }

  /** Try the refused values again (for example after the main PC did not answer). */
  retry() {
    this.refused.clear();
    return this.settle();
  }

  discard() {
    for (const key of [...this.base.keys()]) {
      this.values = { ...this.values, [key]: this.kept[key] };
      this.forget(key);
    }
    this.errors.clear();
    this.marks.clear();
    this.resets += 1;
    this.tell();
  }

  undo(at: string) {
    const mark = this.marks.get(at);
    if (!mark) return;
    this.resets += 1;
    this.change(mark.undo, { at });
  }

  private forget(key: string) {
    this.base.delete(key);
    this.held.delete(key);
    this.typed.delete(key);
    this.errors.delete(key);
    this.refused.delete(key);
    this.pairs = this.pairs.filter((pair) => pair.some((k) => this.base.has(k)));
  }

  private later() {
    if (this.soon) return;
    // a moment later: several changes of one click go together, and a click that leaves a box is counted too
    this.soon = setTimeout(() => {
      this.soon = null;
      void this.run();
    }, 0);
  }

  private run(): Promise<void> {
    if (!this.running) {
      this.running = this.loop().finally(() => {
        this.running = null;
        this.busy = false;
        this.tell();
      });
    }
    return this.running;
  }

  /** The next group of settings to save, or null. */
  private next(): string[] | null {
    const ready = [...this.base.keys()].filter((key) => !this.held.has(key));
    if (!ready.length) return null;
    const groups = this.spec.batches ? this.spec.batches(ready) : ready.map((key) => [key]);
    for (const pair of this.pairs) {
      const together = groups.filter((group) => group.some((key) => pair.includes(key)));
      if (together.length < 2) continue;
      for (const group of together) groups.splice(groups.indexOf(group), 1);
      groups.push([...new Set(together.flat())]);
    }
    return groups.find((group) => group.length && !group.every((key) => this.refused.get(key) === this.print(group))) ?? null;
  }

  private print(keys: string[]) {
    return JSON.stringify([...keys].sort().map((key) => [key, this.values[key] ?? null]));
  }

  private async loop() {
    for (let keys = this.next(); keys; keys = this.next()) {
      const dropped = keys.filter((key) => this.spec.drop?.(key, this.values[key]));
      if (dropped.length) {
        for (const key of dropped) {
          this.values = { ...this.values, [key]: this.kept[key] };
          this.forget(key);
        }
        this.tell();
        continue;
      }
      const group = keys;
      const sent: Values = {};
      const before: Values = {};
      const base: Values = {};
      for (const key of group) {
        sent[key] = this.values[key];
        before[key] = this.kept[key] ?? null;
        base[key] = this.base.get(key) ?? null;
      }
      const values: Values = { ...this.values };
      for (const key of this.base.keys()) if (!group.includes(key)) values[key] = this.kept[key];
      const print = this.print(group);
      this.sending = new Set(group);
      this.busy = true;
      this.tell();
      try {
        const fresh = await this.spec.send(group, values, base);
        this.kept = { ...this.kept, ...sent, ...(fresh ?? {}) };
        for (const key of group) {
          this.refused.delete(key);
          this.errors.delete(key);
          if (sameSettingValue(this.values[key], sent[key]) || sameSettingValue(this.values[key], this.kept[key])) this.forget(key);
          else this.base.set(key, this.kept[key] ?? null); // changed again meanwhile: saved in the next round
        }
        const next: Values = { ...this.values, ...(fresh ?? {}) };
        for (const key of this.base.keys()) next[key] = this.values[key];
        for (const key of group) if (!this.base.has(key)) next[key] = this.kept[key];
        this.values = next;
        this.version += 1;
        this.unmark(group);
        for (const spot of new Set(group.map((key) => this.spots.get(key) ?? key))) this.mark(spot, before);
      } catch (error) {
        const reason = error instanceof Error && error.message ? error.message : "Could not save.";
        for (const key of group) {
          if (!this.base.has(key)) continue;
          if (!sameSettingValue(this.values[key], sent[key])) continue; // corrected meanwhile
          this.errors.set(key, reason);
          if (this.typed.has(key)) this.refused.set(key, print);
          else {
            this.values = { ...this.values, [key]: this.kept[key] };
            const spot = this.spots.get(key);
            this.forget(key);
            this.errors.set(key, reason);
            if (spot) this.spots.set(key, spot);
          }
        }
      } finally {
        this.sending = new Set();
      }
      this.tell();
    }
  }

  private mark(at: string, undo: Values) {
    const mark: Mark = { undo };
    this.marks.delete(at);
    this.marks.set(at, mark);
    setTimeout(() => {
      if (this.marks.get(at) !== mark) return;
      this.marks.delete(at);
      this.tell();
    }, this.spec.keepMs ?? 10_000);
  }

  /** An older "Undo" of the same settings would take the newer change away too. */
  private unmark(keys: string[]) {
    for (const [at, mark] of [...this.marks]) if (keys.some((key) => key in mark.undo)) this.marks.delete(at);
  }
}

/** True for a box where text or a number is typed (a list, a tick box and a button are choices). */
export function isTypingBox(element: { tagName?: string; type?: string; readOnly?: boolean } | null | undefined): boolean {
  const tag = String(element?.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT" || element?.readOnly) return false;
  return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "image"].includes(String(element?.type || "text").toLowerCase());
}
