export type ActivitySource = "local-npu" | "multi-ai-chat" | "skill" | "router";
export type ActivityStatus = "running" | "done" | "error" | "canceled";
export type ActivityVia = "router" | "direct" | "local-npu";

export interface ActivityEntry {
  id: string;
  source: ActivitySource;
  agent: string;
  model?: string;
  via?: ActivityVia;
  title: string;
  status: ActivityStatus;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  errorMessage?: string;
  cancelable?: boolean;
}

export interface ActivityStartInput {
  source: ActivitySource;
  agent: string;
  title: string;
  model?: string;
  via?: ActivityVia;
  startedAt?: number;
  onCancel?: () => void;
}

export interface ActivityStats {
  runningTotal: number;
  runningNpu: number;
  runningChat: number;
  completedTotal: number;
  completedNpu: number;
  completedChat: number;
  errorTotal: number;
  canceledTotal: number;
}

export const MAX_ACTIVITY_HISTORY = 60;

export function summarizeTaskTitle(raw: string, maxLen = 80): string {
  const cleaned = String(raw || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Unbenannte Aufgabe";
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

export function sourceBadgeLabel(source: ActivitySource): string {
  switch (source) {
    case "local-npu": return "🧠 NPU";
    case "multi-ai-chat": return "💬 Chat";
    case "skill": return "⚙️ Skill";
    case "router": return "🌐 Router";
  }
}

export function formatElapsed(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (safe < 60000) {
    return (safe / 1000).toFixed(1) + " s";
  }
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins + "m " + String(secs).padStart(2, "0") + "s";
}

export function formatClockTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return hh + ":" + mm + ":" + ss;
}

export class ActivityTracker {
  private active = new Map<string, ActivityEntry>();
  private cancelers = new Map<string, () => void>();
  private completed: ActivityEntry[] = [];
  private listeners = new Set<() => void>();
  private seq = 0;

  constructor(private readonly maxHistory = MAX_ACTIVITY_HISTORY) {}

  start(input: ActivityStartInput): string {
    this.seq += 1;
    const now = typeof input.startedAt === "number" ? input.startedAt : Date.now();
    const id = "act-" + now.toString(36) + "-" + this.seq;
    const entry: ActivityEntry = {
      id,
      source: input.source,
      agent: (input.agent || "auto").trim(),
      model: input.model?.trim() || undefined,
      via: input.via,
      title: summarizeTaskTitle(input.title),
      status: "running",
      startedAt: now,
      cancelable: typeof input.onCancel === "function",
    };
    this.active.set(id, entry);
    if (typeof input.onCancel === "function") {
      this.cancelers.set(id, input.onCancel);
    }
    this.emit();
    return id;
  }

  setCanceler(id: string, onCancel: () => void): void {
    const entry = this.active.get(id);
    if (!entry) return;
    this.cancelers.set(id, onCancel);
    if (!entry.cancelable) {
      entry.cancelable = true;
      this.emit();
    }
  }

  cancel(id: string, reason?: string, finishedAt?: number): ActivityEntry | null {
    const entry = this.active.get(id);
    if (!entry) return null;
    this.active.delete(id);
    const cancelFn = this.cancelers.get(id);
    this.cancelers.delete(id);
    if (cancelFn) {
      try { cancelFn(); } catch { /* Abbruch-Handler isolieren */ }
    }
    const end = typeof finishedAt === "number" ? finishedAt : Date.now();
    const canceled: ActivityEntry = {
      ...entry,
      status: "canceled",
      cancelable: false,
      finishedAt: end,
      durationMs: Math.max(0, end - entry.startedAt),
      errorMessage: reason ? summarizeTaskTitle(reason, 180) : undefined,
    };
    this.pushCompleted(canceled);
    this.emit();
    return canceled;
  }

  cancelAll(reason?: string): number {
    const ids = Array.from(this.active.keys());
    let count = 0;
    for (const id of ids) {
      if (this.cancel(id, reason)) count += 1;
    }
    return count;
  }

  finish(
    id: string,
    details?: { agent?: string; model?: string; via?: ActivityVia; finishedAt?: number },
  ): ActivityEntry | null {
    const entry = this.active.get(id);
    if (!entry) return null;
    this.active.delete(id);
    this.cancelers.delete(id);
    const finishedAt = typeof details?.finishedAt === "number" ? details.finishedAt : Date.now();
    const done: ActivityEntry = {
      ...entry,
      agent: details?.agent?.trim() || entry.agent,
      model: details?.model?.trim() || entry.model,
      via: details?.via ?? entry.via,
      status: "done",
      cancelable: false,
      finishedAt,
      durationMs: Math.max(0, finishedAt - entry.startedAt),
    };
    this.pushCompleted(done);
    this.emit();
    return done;
  }

  fail(id: string, errorMessage: string, finishedAt?: number): ActivityEntry | null {
    const entry = this.active.get(id);
    if (!entry) return null;
    this.active.delete(id);
    this.cancelers.delete(id);
    const end = typeof finishedAt === "number" ? finishedAt : Date.now();
    const failed: ActivityEntry = {
      ...entry,
      status: "error",
      cancelable: false,
      finishedAt: end,
      durationMs: Math.max(0, end - entry.startedAt),
      errorMessage: summarizeTaskTitle(errorMessage || "Unbekannter Fehler", 180),
    };
    this.pushCompleted(failed);
    this.emit();
    return failed;
  }

  running(): ActivityEntry[] {
    return Array.from(this.active.values()).sort((a, b) => b.startedAt - a.startedAt);
  }

  history(): ActivityEntry[] {
    return this.completed.slice();
  }

  stats(): ActivityStats {
    let runningNpu = 0;
    let runningChat = 0;
    for (const e of this.active.values()) {
      if (e.source === "local-npu" || e.via === "local-npu" || e.agent === "local-npu") runningNpu += 1;
      if (e.source === "multi-ai-chat") runningChat += 1;
    }
    let completedNpu = 0;
    let completedChat = 0;
    let errorTotal = 0;
    let canceledTotal = 0;
    for (const e of this.completed) {
      if (e.status === "error") errorTotal += 1;
      if (e.status === "canceled") canceledTotal += 1;
      if (e.source === "local-npu" || e.via === "local-npu" || e.agent === "local-npu") completedNpu += 1;
      if (e.source === "multi-ai-chat") completedChat += 1;
    }
    return {
      runningTotal: this.active.size,
      runningNpu,
      runningChat,
      completedTotal: this.completed.length,
      completedNpu,
      completedChat,
      errorTotal,
      canceledTotal,
    };
  }

  clearHistory(): void {
    if (!this.completed.length) return;
    this.completed = [];
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private pushCompleted(entry: ActivityEntry): void {
    this.completed.unshift(entry);
    if (this.completed.length > this.maxHistory) {
      this.completed.length = this.maxHistory;
    }
  }

  private emit(): void {
    for (const fn of Array.from(this.listeners)) {
      try { fn(); } catch { /* Listener-Fehler isolieren */ }
    }
  }
}
