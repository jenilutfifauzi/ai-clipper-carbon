// What keeps long work running in the background (work.ts), with no runtime imports so that the unit
// tests (test/local-work.test.mjs) run it with a fake native module and fake timers.
//
// Each piece of long work (a Job's stage, a render run, a transcription, a model's download, a
// Narration, a Matte) is begun as a Work and ended once done. The Works are counted: the native
// foreground service (modules/work-service) is started with the first and stopped a moment after the
// last ends, so that work following work (the Worker's next Job) keeps the one service, as Android
// refuses to start one while the app is in the background. Its notification shows the Work begun
// last that is still running and not idle, its title with the percent done ("Transcribing · 42%"), at
// most once a second.

import type { StoredJob } from "../stores/jobsModel.ts";

// What the tracker needs of modules/work-service.
export interface WorkNative {
  start(title: string, text: string | null, percent: number | null): boolean;
  update(title: string, text: string | null, percent: number | null): void;
  stop(): void;
}

export interface Timers {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface WorkState {
  title: string;
  // 0 to 1, or null when how far it is isn't known (an indeterminate bar).
  fraction: number | null;
  // A line under the title, or none.
  text: string | null;
}

export interface WorkHandle {
  // How far it is (0 to 1, or null when unknown), and the line under the title (kept when left out).
  progress(fraction: number | null, text?: string | null): void;
  // Its title and progress at once.
  update(state: Partial<WorkState>): void;
  // Between steps (Whisper's model kept loaded between transcriptions): still counted, so the service
  // keeps running, but the notification shows the Work begun before it until it reports again.
  idle(): void;
  // Done: the service stops once no Work is left. Ending it again does nothing.
  end(): void;
}

// The notification is updated at most this often.
export const UPDATE_MS = 1000;
// The service stops this long after the last Work ended, unless a Work begins meanwhile.
export const STOP_DELAY_MS = 3000;

export interface Shown {
  title: string;
  text: string | null;
  percent: number | null;
}

// What the notification shows of `state`: "Transcribing · 42%".
export function shownOf(state: WorkState): Shown {
  const fraction = state.fraction;
  const percent = fraction === null || !Number.isFinite(fraction) ? null : Math.floor(100 * Math.min(Math.max(fraction, 0), 1));
  return { title: percent === null ? state.title : `${state.title} · ${percent}%`, text: state.text, percent };
}

const same = (a: Shown | null, b: Shown) => a !== null && a.title === b.title && a.text === b.text && a.percent === b.percent;

interface Entry {
  id: string;
  state: WorkState;
  idle: boolean;
}

export class WorkTracker {
  private entries: Entry[] = [];
  // Whether the service runs, as far as the tracker knows.
  private up = false;
  // Android refused to start it: tried again with the next Work begun, not with each update.
  private refused = false;
  private sent: Shown | null = null;
  private sentAt = -Infinity;
  private pending: unknown = null;
  private stopping: unknown = null;
  private readonly native: WorkNative | null;
  private readonly timers: Timers;
  private readonly onBegin: () => void;

  // `onBegin` is called each time a Work begins (work.ts asks for the notification permission there).
  constructor(native: WorkNative | null, timers: Timers, onBegin: () => void = () => {}) {
    this.native = native;
    this.timers = timers;
    this.onBegin = onBegin;
  }

  get active(): number {
    return this.entries.length;
  }

  begin(id: string, title: string, fraction: number | null = null, text: string | null = null): WorkHandle {
    const entry: Entry = { id, state: { title, fraction, text }, idle: false };
    this.entries.push(entry);
    if (this.stopping !== null) {
      this.timers.clear(this.stopping);
      this.stopping = null;
    }
    this.refused = false;
    try {
      this.onBegin();
    } catch (error) {
      console.warn("work: onBegin failed", error);
    }
    this.show(true);
    let ended = false;
    return {
      progress: (fraction, text) => {
        if (ended) return;
        entry.state = { ...entry.state, fraction, text: text === undefined ? entry.state.text : text };
        entry.idle = false;
        if (this.top() === entry) this.show(false);
      },
      update: (state) => {
        if (ended) return;
        entry.state = { ...entry.state, ...state };
        entry.idle = false;
        if (this.top() === entry) this.show(false);
      },
      idle: () => {
        if (ended || entry.idle) return;
        const wasTop = this.top() === entry;
        entry.idle = true;
        if (wasTop) this.show(false);
      },
      end: () => {
        if (ended) return;
        ended = true;
        const wasTop = this.top() === entry;
        this.entries = this.entries.filter((each) => each !== entry);
        if (!this.entries.length) this.scheduleStop();
        else if (wasTop) this.show(false);
      },
    };
  }

  // Android stopped the service (its time limit on Android 15+): started again with the next Work.
  serviceStopped(): void {
    this.up = false;
    this.refused = true;
    this.sent = null;
  }

  // Send what is shown again, as it is (the notification permission was just granted).
  refresh(): void {
    if (!this.entries.length || !this.up) return;
    this.sent = null;
    this.show(true);
  }

  // The Work shown: the last begun that isn't idle, else the last begun.
  private top(): Entry | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) if (!this.entries[i].idle) return this.entries[i];
    return this.entries[this.entries.length - 1];
  }

  // Show the top Work: now when `now` or a second has passed since the last update, else once it has.
  private show(now: boolean): void {
    const native = this.native;
    const entry = this.top();
    if (!native || !entry) return;
    const shown = shownOf(entry.state);
    if (!this.up) {
      if (this.refused && !now) return;
      this.cancelPending();
      if (native.start(shown.title, shown.text, shown.percent)) {
        this.up = true;
        this.refused = false;
        this.sent = shown;
        this.sentAt = this.timers.now();
      } else {
        this.refused = true;
      }
      return;
    }
    if (same(this.sent, shown)) return;
    const wait = this.sentAt + UPDATE_MS - this.timers.now();
    if (wait <= 0) {
      this.cancelPending();
      this.send(shown);
    } else if (this.pending === null) {
      this.pending = this.timers.set(() => {
        this.pending = null;
        const latest = this.top();
        if (latest && this.up) {
          const now = shownOf(latest.state);
          if (!same(this.sent, now)) this.send(now);
        }
      }, wait);
    }
  }

  private send(shown: Shown): void {
    this.native!.update(shown.title, shown.text, shown.percent);
    this.sent = shown;
    this.sentAt = this.timers.now();
  }

  private cancelPending(): void {
    if (this.pending !== null) {
      this.timers.clear(this.pending);
      this.pending = null;
    }
  }

  private scheduleStop(): void {
    this.cancelPending();
    if (this.stopping !== null) this.timers.clear(this.stopping);
    this.stopping = this.timers.set(() => {
      this.stopping = null;
      if (this.entries.length) return;
      if (this.up) this.native?.stop();
      this.up = false;
      this.sent = null;
    }, STOP_DELAY_MS);
  }
}

// ---- A Job's stages ----

const JOB_TITLES: Partial<Record<StoredJob["status"], string>> = {
  downloading: "Downloading",
  transcribing: "Transcribing",
  analyzing: "Analyzing",
  rendering: "Rendering",
};

// The first sentence of a Job's message, as the line under the title (its later sentences are for
// the Job's screen).
export function firstSentence(message: string | null): string | null {
  if (!message) return null;
  const end = message.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? message : message.slice(0, end + 1);
  return sentence.length > 120 ? `${sentence.slice(0, 119)}…` : sentence;
}

// What the notification shows of a Job while one of its stages runs; null when none runs (queued,
// waiting for the LLM, in review, stopped, failed).
export function jobWork(job: Pick<StoredJob, "status" | "progress" | "message">): WorkState | null {
  const title = JOB_TITLES[job.status];
  if (title === undefined) return null;
  // A Job's progress is in percent.
  return { title, fraction: job.progress === null ? null : job.progress / 100, text: firstSentence(job.message) };
}
