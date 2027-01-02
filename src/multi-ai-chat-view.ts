import { ItemView, Notice, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { ActivityTracker, formatElapsed } from "./activity-tracker";
import {
  QUICK_SLASH_CHIPS,
  buildSlashSkillChatPrompt,
  formatSlashSkillsList,
  parseSlashCommand,
  resolveSlashSkill,
} from "./chat-slash-commands";
import { CustomNpuSkill } from "./custom-skills";
import { LocalNpuStatus } from "./local-npu";
import {
  AttachedNoteContext,
  CHAT_TARGETS,
  ChatAvailability,
  ChatMessage,
  ChatTargetId,
  RouterHealthSnapshot,
  evaluateTargetAvailability,
  getChatTarget,
  isAbortError,
  isChatTargetId,
} from "./multi-ai-chat";

export const VIEW_TYPE_MULTI_AI_CHAT = "ki-zentrale-chat-view";

export interface MultiAiChatHost {
  readonly activity: ActivityTracker;
  chatMessages: ChatMessage[];
  activeChatTarget: ChatTargetId;
  lastNpuStatus: LocalNpuStatus | null;
  lastRouterHealth: RouterHealthSnapshot | null;
  readonly settings: {
    executionMode: "auto" | "router" | "direct";
    localNpuEnabled: boolean;
    localNpuUrl: string;
    localNpuModel: string;
    privateOfflineMode: boolean;
  };
  getDirectConfiguredIds(): string[];
  getActiveChatNote(): Promise<AttachedNoteContext | null>;
  loadCustomSkills(): Promise<CustomNpuSkill[]>;
  probeAllStatuses(): Promise<{ npu: LocalNpuStatus; router: RouterHealthSnapshot; directConfiguredIds: string[] }>;
  runMultiAiChatTurn(input: {
    targetId: ChatTargetId;
    prompt: string;
    attachActiveNote: boolean;
    signal?: AbortSignal;
    onToken?: (delta: string, accumulated: string) => void;
    onActivityId?: (id: string) => void;
    titleOverride?: string;
  }): Promise<ChatMessage>;
  saveMultiAiChatTranscript(messages: ChatMessage[]): Promise<TFile>;
  appendChatMessageToActiveOrNewNote(content: string, agentLabel: string): Promise<TFile>;
  activateLiveDashboardView(reveal?: boolean): Promise<void>;
}

export class MultiAiChatView extends ItemView {
  private selectEl: HTMLSelectElement | null = null;
  private pillBtns = new Map<ChatTargetId, HTMLButtonElement>();
  private statusBadgeEl: HTMLElement | null = null;
  private messagesEl: HTMLElement | null = null;
  private noteToggleBtn: HTMLButtonElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private sendBtnEl: HTMLButtonElement | null = null;
  private stopBtnEl: HTMLButtonElement | null = null;
  private streamingBodyEl: HTMLElement | null = null;
  private streamingText = "";
  private streamingTargetLabel = "";
  private currentAbort: AbortController | null = null;
  private currentActivityId: string | null = null;
  private attachActiveNote = true;
  private busy = false;
  private lastPromptForFallback = "";

  constructor(leaf: WorkspaceLeaf, private readonly host: MultiAiChatHost) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_MULTI_AI_CHAT;
  }

  getDisplayText(): string {
    return "Multi-KI Chat";
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    this.render();
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      void this.updateNoteToggleLabel();
    }));
    void this.updateNoteToggleLabel();
    void this.refreshStatuses(false);
  }

  async onClose(): Promise<void> {
    this.abortCurrentRequest();
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const root = contentEl.createDiv({ cls: "ki-z-chat-root" });

    // Top Header
    const header = root.createDiv({ cls: "ki-z-chat-header" });
    header.createEl("h4", { cls: "ki-z-chat-title", text: "💬 Multi-KI Chat" });

    const headerActions = header.createDiv({ cls: "ki-z-chat-header-actions" });

    const dashBtn = headerActions.createEl("button", {
      cls: "ki-z-chat-icon-btn",
      text: "📊 Dashboard",
      attr: { type: "button", title: "Live-Dashboard (NPU & Chat) öffnen" },
    });
    dashBtn.addEventListener("click", () => {
      void this.host.activateLiveDashboardView(true);
    });

    const saveBtn = headerActions.createEl("button", {
      cls: "ki-z-chat-icon-btn",
      text: "💾 Speichern",
      attr: { type: "button", title: "Gesamten Chat als Markdown-Notiz speichern" },
    });
    saveBtn.addEventListener("click", () => {
      void this.handleSaveTranscript();
    });

    const clearBtn = headerActions.createEl("button", {
      cls: "ki-z-chat-icon-btn",
      text: "🗑️ Neu",
      attr: { type: "button", title: "Neuen Chat starten (Verlauf leeren)" },
    });
    clearBtn.addEventListener("click", () => {
      if (this.busy) return;
      this.host.chatMessages = [];
      this.renderMessages();
      new Notice("Multi-KI Chat: Neuer Chat gestartet.");
    });

    const refreshBtn = headerActions.createEl("button", {
      cls: "ki-z-chat-icon-btn",
      text: "↻",
      attr: { type: "button", title: "Status von S25-NPU & PC-Router prüfen" },
    });
    refreshBtn.addEventListener("click", () => {
      void this.refreshStatuses(true);
    });

    // AI Switcher Bar
    const switcher = root.createDiv({ cls: "ki-z-chat-switcher" });
    const selectRow = switcher.createDiv({ cls: "ki-z-chat-select-row" });

    const select = selectRow.createEl("select", {
      cls: "ki-z-chat-select dropdown",
      attr: { "aria-label": "KI-Ziel auswählen" },
    });
    for (const opt of CHAT_TARGETS) {
      const o = select.createEl("option", { value: opt.id, text: opt.label });
      if (opt.id === this.host.activeChatTarget) o.selected = true;
    }
    select.addEventListener("change", () => {
      if (isChatTargetId(select.value)) {
        this.setTarget(select.value);
      }
    });
    this.selectEl = select;

    this.statusBadgeEl = selectRow.createDiv({ cls: "ki-z-chat-status-badge", text: "Prüfe Status…" });

    // Quick Pills (scrollable horizontally on S25)
    const pills = switcher.createDiv({ cls: "ki-z-chat-pills" });
    this.pillBtns.clear();
    for (const opt of CHAT_TARGETS) {
      const btn = pills.createEl("button", {
        cls: "ki-z-chat-pill",
        text: opt.shortLabel,
        attr: { type: "button", title: opt.description },
      });
      btn.addEventListener("click", () => this.setTarget(opt.id));
      this.pillBtns.set(opt.id, btn);
    }

    // Scrollable Message Stream
    this.messagesEl = root.createDiv({ cls: "ki-z-chat-messages" });

    // Footer / Composer
    const footer = root.createDiv({ cls: "ki-z-chat-footer" });

    const noteBtn = footer.createEl("button", {
      cls: "ki-z-chat-note-toggle is-on",
      text: "📄 Aktuelle Notiz als Kontext: AN",
      attr: { type: "button", "aria-pressed": "true" },
    });
    noteBtn.addEventListener("click", () => {
      this.attachActiveNote = !this.attachActiveNote;
      noteBtn.toggleClass("is-on", this.attachActiveNote);
      noteBtn.setAttr("aria-pressed", this.attachActiveNote ? "true" : "false");
      void this.updateNoteToggleLabel();
    });
    this.noteToggleBtn = noteBtn;

    const composeRow = footer.createDiv({ cls: "ki-z-chat-compose-row" });
    const textarea = composeRow.createEl("textarea", {
      cls: "ki-z-chat-input",
      attr: {
        rows: Platform.isMobile ? "2" : "3",
        placeholder: Platform.isMobile
          ? "Nachricht oder /skill (z. B. /projektplan, /skills)…"
          : "Nachricht oder /skill (z. B. /projektplan, /skills)… (Enter = Senden)",
      },
    });
    textarea.addEventListener("keydown", ev => {
      if (!Platform.isMobile && ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void this.handleSend();
      }
    });
    this.inputEl = textarea;

    const sendBtn = composeRow.createEl("button", {
      cls: "ki-z-chat-send-btn mod-cta",
      text: "Senden",
      attr: { type: "button" },
    });
    sendBtn.addEventListener("click", () => {
      void this.handleSend();
    });
    this.sendBtnEl = sendBtn;

    const stopBtn = composeRow.createEl("button", {
      cls: "ki-z-chat-stop-btn",
      text: "⏹ Abbrechen",
      attr: { type: "button", title: "Laufende KI-/NPU-Anfrage sofort abbrechen" },
    });
    stopBtn.addEventListener("click", () => {
      this.abortCurrentRequest();
    });
    stopBtn.hide();
    this.stopBtnEl = stopBtn;

    // v1.10.0: Quick /skill-Chips für 1-Tap-Nutzung auf PC & S25
    const slashBar = footer.createDiv({ cls: "ki-z-chat-slash-bar" });
    for (const chip of QUICK_SLASH_CHIPS) {
      const cbtn = slashBar.createEl("button", {
        cls: "ki-z-chat-slash-chip",
        text: chip.label,
        attr: { type: "button", title: "Kurzbefehl " + chip.cmd + " ausführen" },
      });
      cbtn.addEventListener("click", () => {
        if (this.busy) return;
        if (chip.immediate) {
          void this.sendPrompt(chip.cmd);
        } else if (this.inputEl) {
          this.inputEl.value = chip.cmd + " ";
          this.inputEl.focus();
        }
      });
    }

    this.syncTargetUi();
    this.renderMessages();
  }

  private setTarget(targetId: ChatTargetId): void {
    this.host.activeChatTarget = targetId;
    this.syncTargetUi();
  }

  private currentAvailability(targetId: ChatTargetId): ChatAvailability {
    return evaluateTargetAvailability(targetId, {
      npuOnline: Boolean(this.host.lastNpuStatus?.ok),
      npuEnabled: this.host.settings.localNpuEnabled,
      router: this.host.lastRouterHealth,
      directConfiguredIds: this.host.getDirectConfiguredIds(),
      executionMode: this.host.settings.executionMode,
      isMobile: Platform.isMobile,
      isPrivate: this.host.settings.privateOfflineMode,
    });
  }

  private syncTargetUi(): void {
    const active = this.host.activeChatTarget;
    if (this.selectEl && this.selectEl.value !== active) {
      this.selectEl.value = active;
    }
    for (const [id, btn] of this.pillBtns.entries()) {
      const avail = this.currentAvailability(id);
      btn.toggleClass("is-active", id === active);
      btn.toggleClass("is-ready", avail.ready);
      btn.toggleClass("is-unconfigured", !avail.ready);
    }
    if (this.statusBadgeEl) {
      const avail = this.currentAvailability(active);
      this.statusBadgeEl.removeClass("is-ok", "is-warn");
      if (avail.ready) {
        this.statusBadgeEl.addClass("is-ok");
        this.statusBadgeEl.setText("🟢 Bereit · " + avail.reason);
      } else {
        this.statusBadgeEl.addClass("is-warn");
        this.statusBadgeEl.setText("🟠 Nicht konfiguriert");
      }
    }
  }

  private async refreshStatuses(notify: boolean): Promise<void> {
    if (this.statusBadgeEl) this.statusBadgeEl.setText("Prüfe Status…");
    try {
      const res = await this.host.probeAllStatuses();
      this.syncTargetUi();
      if (notify) {
        const npuTxt = res.npu.ok ? ("S25-NPU online (" + (res.npu.activeModel || "geladen") + ")") : "S25-NPU offline";
        const routerTxt = res.router.reachable ? "PC-Router online" : "PC-Router nicht verbunden";
        new Notice("Multi-KI Status: " + npuTxt + " · " + routerTxt);
      }
    } catch {
      this.syncTargetUi();
    }
  }

  private async updateNoteToggleLabel(): Promise<void> {
    if (!this.noteToggleBtn) return;
    const note = await this.host.getActiveChatNote();
    if (!this.attachActiveNote) {
      this.noteToggleBtn.setText("📄 Aktuelle Notiz als Kontext: AUS");
      return;
    }
    if (note) {
      this.noteToggleBtn.setText("📄 Kontext: " + note.title);
    } else {
      this.noteToggleBtn.setText("📄 Aktuelle Notiz als Kontext: AN (keine Notiz offen)");
    }
  }

  private abortCurrentRequest(): void {
    if (this.currentActivityId) {
      this.host.activity.cancel(this.currentActivityId, "Im Chatfenster abgebrochen");
    }
    if (this.currentAbort && !this.currentAbort.signal.aborted) {
      this.currentAbort.abort();
    }
  }

  private setBusyUi(busy: boolean): void {
    this.busy = busy;
    if (this.sendBtnEl) {
      this.sendBtnEl.disabled = busy;
      if (busy) {
        this.sendBtnEl.hide();
      } else {
        this.sendBtnEl.setText("Senden");
        this.sendBtnEl.show();
      }
    }
    if (this.stopBtnEl) {
      if (busy) this.stopBtnEl.show();
      else this.stopBtnEl.hide();
    }
  }

  private renderMessages(): void {
    const hostEl = this.messagesEl;
    if (!hostEl) return;
    hostEl.empty();
    this.streamingBodyEl = null;

    if (!this.host.chatMessages.length && !this.busy) {
      const empty = hostEl.createDiv({ cls: "ki-z-chat-empty" });
      empty.createDiv({ cls: "ki-z-chat-empty-title", text: "Ein Chatfenster für alle deine KIs" });
      empty.createDiv({
        cls: "ki-z-chat-empty-sub",
        text: "Wechsle oben jederzeit zwischen S25-NPU (lokal), Auto-Routing, Groq, Gemini, OpenRouter oder deinen PC-Router-KIs — oder starte direkt einen /skill (z. B. /skills, /projektplan, /routing).",
      });
      return;
    }

    for (const msg of this.host.chatMessages) {
      if (msg.role === "user") {
        const row = hostEl.createDiv({ cls: "ki-z-chat-msg is-user" });
        const bubble = row.createDiv({ cls: "ki-z-chat-bubble" });
        if (msg.attachedNote) {
          bubble.createDiv({ cls: "ki-z-chat-meta", text: "📄 " + msg.attachedNote });
        }
        bubble.createDiv({ cls: "ki-z-chat-body", text: msg.content });
      } else if (msg.role === "notice") {
        const row = hostEl.createDiv({ cls: "ki-z-chat-msg is-notice" });
        const bubble = row.createDiv({ cls: "ki-z-chat-bubble" });
        bubble.createDiv({ cls: "ki-z-chat-body", text: msg.content });
        if (msg.fallbackTarget) {
          const fb = msg.fallbackTarget;
          const fbBtn = bubble.createEl("button", {
            cls: "ki-z-chat-fallback-btn",
            text: "Mit " + getChatTarget(fb).shortLabel + " versuchen",
            attr: { type: "button" },
          });
          fbBtn.addEventListener("click", () => {
            this.setTarget(fb);
            if (this.lastPromptForFallback && !this.busy) {
              void this.sendPrompt(this.lastPromptForFallback);
            }
          });
        }
      } else {
        const row = hostEl.createDiv({ cls: "ki-z-chat-msg is-assistant" });
        const bubble = row.createDiv({ cls: "ki-z-chat-bubble" });

        const metaRow = bubble.createDiv({ cls: "ki-z-chat-meta-row" });
        const label = msg.provider ? getChatTarget(msg.provider).shortLabel : (msg.targetId ? getChatTarget(msg.targetId).shortLabel : "🤖 KI");
        metaRow.createSpan({ cls: "ki-z-chat-ai-badge", text: label });
        const details: string[] = [];
        if (msg.model) details.push(msg.model);
        if (typeof msg.durationMs === "number") details.push(formatElapsed(msg.durationMs));
        if (msg.isPrivate) details.push("🔒 lokal");
        if (details.length) {
          metaRow.createSpan({ cls: "ki-z-chat-meta", text: details.join(" · ") });
        }

        bubble.createDiv({ cls: "ki-z-chat-body", text: msg.content });

        const actions = bubble.createDiv({ cls: "ki-z-chat-msg-actions" });
        const copyBtn = actions.createEl("button", {
          cls: "ki-z-chat-mini-btn",
          text: "📋 Kopieren",
          attr: { type: "button" },
        });
        copyBtn.addEventListener("click", () => {
          void this.copyText(msg.content);
        });

        const appendBtn = actions.createEl("button", {
          cls: "ki-z-chat-mini-btn",
          text: "💾 In Notiz anhängen",
          attr: { type: "button" },
        });
        appendBtn.addEventListener("click", () => {
          void this.host.appendChatMessageToActiveOrNewNote(msg.content, label);
        });
      }
    }

    if (this.busy) {
      const typing = hostEl.createDiv({ cls: "ki-z-chat-msg is-assistant is-pending" });
      const bubble = typing.createDiv({ cls: "ki-z-chat-bubble" });
      const metaRow = bubble.createDiv({ cls: "ki-z-chat-meta-row" });
      metaRow.createSpan({
        cls: "ki-z-chat-ai-badge",
        text: this.streamingTargetLabel || getChatTarget(this.host.activeChatTarget).shortLabel,
      });
      metaRow.createSpan({ cls: "ki-z-chat-meta", text: this.streamingText ? "⚡ Live-Stream…" : "⏳ antwortet…" });
      this.streamingBodyEl = bubble.createDiv({
        cls: "ki-z-chat-body",
        text: this.streamingText || ("⏳ " + (this.streamingTargetLabel || getChatTarget(this.host.activeChatTarget).shortLabel) + " antwortet…"),
      });
    }

    hostEl.scrollTop = hostEl.scrollHeight;
  }

  private async handleSend(): Promise<void> {
    if (!this.inputEl || this.busy) return;
    const text = this.inputEl.value.trim();
    if (!text) return;
    this.inputEl.value = "";
    await this.sendPrompt(text);
  }

  private async sendPrompt(text: string): Promise<void> {
    const activeNote = this.attachActiveNote ? await this.host.getActiveChatNote() : null;

    // v1.10.0: /skill-Kurzbefehle direkt im Chatfenster
    const parsedSlash = parseSlashCommand(text);
    let effectivePrompt = text;
    let effectiveTarget: ChatTargetId = this.host.activeChatTarget;
    let attachNoteForCall = this.attachActiveNote;
    let titleOverride: string | undefined;

    if (parsedSlash) {
      const skills = await this.host.loadCustomSkills();
      const resolved = resolveSlashSkill(parsedSlash.command, skills);

      this.host.chatMessages.push({
        id: "u-" + Date.now().toString(36),
        role: "user",
        content: text,
        createdAt: Date.now(),
        targetId: this.host.activeChatTarget,
        attachedNote: activeNote?.path,
      });

      if (resolved.kind === "list") {
        this.host.chatMessages.push({
          id: "n-" + Date.now().toString(36),
          role: "notice",
          content: formatSlashSkillsList(skills),
          createdAt: Date.now(),
        });
        this.renderMessages();
        return;
      }

      if (resolved.kind === "not-found") {
        const hint = resolved.suggestions.length
          ? "Meintest du: " + resolved.suggestions.join(", ") + " ? Tippe /skills für die komplette Liste."
          : "Tippe /skills für alle verfügbaren NPU-Skills.";
        this.host.chatMessages.push({
          id: "n-" + Date.now().toString(36),
          role: "notice",
          content: "Unbekannter Kurzbefehl " + resolved.command + ". " + hint,
          createdAt: Date.now(),
        });
        this.renderMessages();
        return;
      }

      // Gefundener Skill: Platzhalter füllen & localOnly strikt respektieren
      const { skill, alias } = resolved;
      if (skill.localOnly) {
        effectiveTarget = "local-npu";
      }
      effectivePrompt = buildSlashSkillChatPrompt(skill, parsedSlash.args, activeNote);
      // Notiz ist bereits in den Skill-Platzhaltern eingebettet -> nicht doppelt anhängen
      attachNoteForCall = false;
      titleOverride = "/" + alias + " · " + skill.title;
    } else {
      this.host.chatMessages.push({
        id: "u-" + Date.now().toString(36),
        role: "user",
        content: text,
        createdAt: Date.now(),
        targetId: this.host.activeChatTarget,
        attachedNote: activeNote?.path,
      });
    }

    this.lastPromptForFallback = text;
    this.streamingText = "";
    this.streamingTargetLabel = getChatTarget(effectiveTarget).shortLabel;
    this.currentAbort = new AbortController();
    this.currentActivityId = null;
    this.setBusyUi(true);
    this.renderMessages();

    try {
      const reply = await this.host.runMultiAiChatTurn({
        targetId: effectiveTarget,
        prompt: effectivePrompt,
        attachActiveNote: attachNoteForCall,
        signal: this.currentAbort.signal,
        titleOverride,
        onActivityId: id => {
          this.currentActivityId = id;
        },
        onToken: (_delta, full) => {
          this.streamingText = full;
          if (this.streamingBodyEl) {
            this.streamingBodyEl.setText(full);
            if (this.messagesEl) {
              this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
            }
          }
        },
      });
      this.host.chatMessages.push(reply);
    } catch (e) {
      if (isAbortError(e) || this.currentAbort?.signal.aborted) {
        if (this.streamingText.trim()) {
          this.host.chatMessages.push({
            id: "a-" + Date.now().toString(36),
            role: "assistant",
            content: this.streamingText.trim() + "\n\n_[⏹ Abgebrochen]_",
            createdAt: Date.now(),
            targetId: effectiveTarget,
            provider: effectiveTarget,
          });
        } else {
          this.host.chatMessages.push({
            id: "n-" + Date.now().toString(36),
            role: "notice",
            content: "⏹ Anfrage abgebrochen.",
            createdAt: Date.now(),
          });
        }
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        const fallback: ChatTargetId = effectiveTarget === "local-npu" ? "auto" : "local-npu";
        this.host.chatMessages.push({
          id: "n-" + Date.now().toString(36),
          role: "notice",
          content: "Hinweis: " + msg,
          createdAt: Date.now(),
          fallbackTarget: fallback,
        });
      }
    } finally {
      this.currentAbort = null;
      this.currentActivityId = null;
      this.streamingText = "";
      this.streamingTargetLabel = "";
      this.streamingBodyEl = null;
      this.setBusyUi(false);
      this.syncTargetUi();
      this.renderMessages();
    }
  }

  private async handleSaveTranscript(): Promise<void> {
    const dialogCount = this.host.chatMessages.filter(m => m.role === "user" || m.role === "assistant").length;
    if (!dialogCount) {
      new Notice("Multi-KI Chat: Noch keine Nachrichten zum Speichern vorhanden.");
      return;
    }
    try {
      await this.host.saveMultiAiChatTranscript(this.host.chatMessages);
    } catch (e) {
      new Notice("Multi-KI Chat: Speichern fehlgeschlagen – " + (e instanceof Error ? e.message : String(e)));
    }
  }

  private async copyText(text: string): Promise<void> {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        new Notice("Multi-KI Chat: Antwort in die Zwischenablage kopiert.");
      } else {
        new Notice("Zwischenablage auf diesem Gerät nicht verfügbar.");
      }
    } catch {
      new Notice("Konnte nicht in die Zwischenablage kopieren.");
    }
  }
}
