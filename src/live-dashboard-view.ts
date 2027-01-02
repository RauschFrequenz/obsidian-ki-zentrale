import { ItemView, Notice, Platform, WorkspaceLeaf } from "obsidian";
import {
  ActivityEntry,
  ActivityTracker,
  formatClockTime,
  formatElapsed,
  sourceBadgeLabel,
} from "./activity-tracker";
import { LocalNpuStatus } from "./local-npu";
import { ChatTargetId, RouterHealthSnapshot, getChatTarget } from "./multi-ai-chat";

export const VIEW_TYPE_LIVE_DASHBOARD = "ki-zentrale-dashboard-view";

export interface LiveDashboardHost {
  readonly activity: ActivityTracker;
  activeChatTarget: ChatTargetId;
  lastNpuStatus: LocalNpuStatus | null;
  lastRouterHealth: RouterHealthSnapshot | null;
  readonly settings: {
    executionMode: "auto" | "router" | "direct";
    localNpuEnabled: boolean;
    localNpuUrl: string;
    localNpuModel: string;
  };
  probeAllStatuses(): Promise<{ npu: LocalNpuStatus; router: RouterHealthSnapshot; directConfiguredIds: string[] }>;
  activateMultiAiChatView(reveal?: boolean): Promise<void>;
}

export class LiveDashboardView extends ItemView {
  private cardsEl: HTMLElement | null = null;
  private runningListEl: HTMLElement | null = null;
  private historyListEl: HTMLElement | null = null;
  private unsubActivity: (() => void) | null = null;
  private tickTimer: number | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly host: LiveDashboardHost) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_LIVE_DASHBOARD;
  }

  getDisplayText(): string {
    return "Live-Dashboard (NPU & Chat)";
  }

  getIcon(): string {
    return "activity";
  }

  async onOpen(): Promise<void> {
    this.renderShell();
    this.unsubActivity = this.host.activity.subscribe(() => {
      this.refreshLiveSections();
    });
    this.refreshLiveSections();
    void this.refreshProbes(false);
  }

  async onClose(): Promise<void> {
    if (this.unsubActivity) {
      this.unsubActivity();
      this.unsubActivity = null;
    }
    this.stopTimer();
    this.contentEl.empty();
  }

  private renderShell(): void {
    const { contentEl } = this;
    contentEl.empty();
    const root = contentEl.createDiv({ cls: "ki-z-dash-root" });

    // Header
    const header = root.createDiv({ cls: "ki-z-dash-header" });
    header.createEl("h4", { cls: "ki-z-dash-title", text: "📊 Live-Dashboard (NPU & Chat)" });

    const actions = header.createDiv({ cls: "ki-z-dash-actions" });
    const chatBtn = actions.createEl("button", {
      cls: "ki-z-chat-icon-btn",
      text: "💬 Chat öffnen",
      attr: { type: "button" },
    });
    chatBtn.addEventListener("click", () => {
      void this.host.activateMultiAiChatView(true);
    });

    const refreshBtn = actions.createEl("button", {
      cls: "ki-z-chat-icon-btn",
      text: "↻ Status",
      attr: { type: "button", title: "S25-NPU & PC-Router neu prüfen" },
    });
    refreshBtn.addEventListener("click", () => {
      void this.refreshProbes(true);
    });

    // Status Cards Grid
    this.cardsEl = root.createDiv({ cls: "ki-z-dash-cards" });

    // Running Processes Section
    const runSec = root.createDiv({ cls: "ki-z-dash-section" });
    runSec.createEl("h5", { cls: "ki-z-dash-sec-title", text: "🔄 Laufende Prozesse & Aufgaben" });
    this.runningListEl = runSec.createDiv({ cls: "ki-z-dash-list" });

    // History Section
    const histSec = root.createDiv({ cls: "ki-z-dash-section" });
    const histHead = histSec.createDiv({ cls: "ki-z-dash-sec-head" });
    histHead.createEl("h5", { cls: "ki-z-dash-sec-title", text: "✅ Letzte abgeschlossene Aufgaben" });
    const clearBtn = histHead.createEl("button", {
      cls: "ki-z-chat-mini-btn",
      text: "🗑️ Verlauf leeren",
      attr: { type: "button" },
    });
    clearBtn.addEventListener("click", () => {
      this.host.activity.clearHistory();
    });
    this.historyListEl = histSec.createDiv({ cls: "ki-z-dash-list" });
  }

  private async refreshProbes(notify: boolean): Promise<void> {
    try {
      const res = await this.host.probeAllStatuses();
      this.renderCards();
      if (notify) {
        new Notice(
          "Dashboard aktualisiert: " +
          (res.npu.ok ? "S25-NPU online" : "S25-NPU offline") +
          " · " +
          (res.router.reachable ? "PC-Router online" : "Mobil/Direktmodus"),
        );
      }
    } catch {
      this.renderCards();
    }
  }

  private refreshLiveSections(): void {
    this.renderCards();
    this.renderRunning();
    this.renderHistory();
    if (this.host.activity.running().length > 0) {
      this.ensureTimer();
    } else {
      this.stopTimer();
    }
  }

  private ensureTimer(): void {
    if (this.tickTimer !== null) return;
    this.tickTimer = window.setInterval(() => {
      if (this.host.activity.running().length === 0) {
        this.stopTimer();
        return;
      }
      this.renderRunning();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private renderCards(): void {
    const el = this.cardsEl;
    if (!el) return;
    el.empty();

    const stats = this.host.activity.stats();
    const npu = this.host.lastNpuStatus;
    const router = this.host.lastRouterHealth;

    // 1. Lokale S25-NPU Card
    const npuCard = el.createDiv({ cls: "ki-z-dash-card" + (npu?.ok ? " is-ok" : "") });
    npuCard.createDiv({ cls: "ki-z-dash-card-title", text: "🧠 Lokale S25-NPU" });
    const npuState = npu
      ? (npu.ok ? "🟢 Online" : "🔴 Offline")
      : (this.host.settings.localNpuEnabled ? "⚪ Wird geprüft…" : "⚪ Ausgeschaltet");
    npuCard.createDiv({ cls: "ki-z-dash-card-main", text: npuState });
    const modelName = npu?.activeModel || npu?.models?.[0] || this.host.settings.localNpuModel || "Auto (/v1/models)";
    npuCard.createDiv({ cls: "ki-z-dash-card-sub", text: "Modell: " + modelName });
    npuCard.createDiv({
      cls: "ki-z-dash-card-sub",
      text: "Laufend: " + stats.runningNpu + " · Erledigt: " + stats.completedNpu,
    });

    // 2. Multi-KI Chatfenster Card
    const chatCard = el.createDiv({ cls: "ki-z-dash-card" + (stats.runningChat > 0 ? " is-busy" : "") });
    chatCard.createDiv({ cls: "ki-z-dash-card-title", text: "💬 Multi-KI Chatfenster" });
    chatCard.createDiv({
      cls: "ki-z-dash-card-main",
      text: stats.runningChat > 0 ? ("🔄 " + stats.runningChat + " aktiv") : "🟢 Bereit",
    });
    chatCard.createDiv({
      cls: "ki-z-dash-card-sub",
      text: "Aktive KI: " + getChatTarget(this.host.activeChatTarget).shortLabel,
    });
    chatCard.createDiv({
      cls: "ki-z-dash-card-sub",
      text: "Antworten in Sitzung: " + stats.completedChat,
    });

    // 3. PC-Router (:4310) Card
    const routerCard = el.createDiv({ cls: "ki-z-dash-card" + (router?.reachable ? " is-ok" : "") });
    routerCard.createDiv({ cls: "ki-z-dash-card-title", text: "🌐 PC-Router (:4310)" });
    if (this.host.settings.executionMode === "direct" || (Platform.isMobile && !router?.reachable)) {
      routerCard.createDiv({ cls: "ki-z-dash-card-main", text: "📱 Mobil / Direktmodus" });
      routerCard.createDiv({ cls: "ki-z-dash-card-sub", text: "Läuft eigenständig ohne PC-Router" });
    } else if (router?.reachable) {
      const readyCloud = Object.entries(router.agents)
        .filter(([k, v]) => k !== "local" && v.configured)
        .map(([k]) => k);
      routerCard.createDiv({ cls: "ki-z-dash-card-main", text: "🟢 Online" });
      routerCard.createDiv({
        cls: "ki-z-dash-card-sub",
        text: readyCloud.length ? ("Bereit: " + readyCloud.join(", ")) : "Lokal + free-auto bereit",
      });
    } else {
      routerCard.createDiv({ cls: "ki-z-dash-card-main", text: "🔴 Offline" });
      routerCard.createDiv({ cls: "ki-z-dash-card-sub", text: "Kein PC-Router erreichbar" });
    }
  }

  private renderRunning(): void {
    const el = this.runningListEl;
    if (!el) return;
    el.empty();

    const items = this.host.activity.running();
    if (!items.length) {
      el.createDiv({ cls: "ki-z-dash-empty", text: "Aktuell laufen keine NPU- oder Chat-Prozesse." });
      return;
    }

    const now = Date.now();
    for (const item of items) {
      this.renderRow(el, item, formatElapsed(now - item.startedAt), true);
    }
  }

  private renderHistory(): void {
    const el = this.historyListEl;
    if (!el) return;
    el.empty();

    const items = this.host.activity.history();
    if (!items.length) {
      el.createDiv({ cls: "ki-z-dash-empty", text: "Noch keine abgeschlossenen Aufgaben in dieser Sitzung." });
      return;
    }

    for (const item of items) {
      const dur = typeof item.durationMs === "number" ? formatElapsed(item.durationMs) : "—";
      this.renderRow(el, item, dur, false);
    }
  }

  private renderRow(parent: HTMLElement, item: ActivityEntry, durationLabel: string, isRunning: boolean): void {
    const statusCls = isRunning
      ? " is-running"
      : item.status === "error"
        ? " is-error"
        : item.status === "canceled"
          ? " is-canceled"
          : " is-done";
    const row = parent.createDiv({
      cls: "ki-z-dash-row" + statusCls,
    });
    const top = row.createDiv({ cls: "ki-z-dash-row-top" });
    top.createSpan({ cls: "ki-z-dash-badge", text: sourceBadgeLabel(item.source) });
    const aiLabel = item.model ? (item.agent + " · " + item.model) : item.agent;
    top.createSpan({ cls: "ki-z-dash-agent", text: aiLabel });
    const statusSuffix = item.status === "error"
      ? " · ❌ Fehler"
      : item.status === "canceled"
        ? " · ⏹ Abgebrochen"
        : " · ✅ OK";
    top.createSpan({
      cls: "ki-z-dash-time",
      text: isRunning
        ? ("⏳ " + durationLabel)
        : (formatClockTime(item.finishedAt ?? item.startedAt) + " · " + durationLabel + statusSuffix),
    });

    if (isRunning) {
      const stopBtn = top.createEl("button", {
        cls: "ki-z-dash-stop-btn",
        text: "⏹ Stopp",
        attr: { type: "button", title: "Diesen Prozess sofort abbrechen" },
      });
      stopBtn.addEventListener("click", () => {
        this.host.activity.cancel(item.id, "Im Live-Dashboard gestoppt");
        new Notice("Prozess abgebrochen: " + item.title);
      });
    }

    row.createDiv({ cls: "ki-z-dash-row-title", text: item.title });
    if (item.errorMessage) {
      row.createDiv({ cls: "ki-z-dash-row-err", text: item.errorMessage });
    }
  }
}
