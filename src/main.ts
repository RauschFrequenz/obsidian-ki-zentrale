import {
  App, Editor, ItemView, MarkdownView, Modal, Notice, Plugin, PluginSettingTab,
  Platform, Setting, TFile, TFolder, WorkspaceLeaf, normalizePath, parseYaml, requestUrl
} from "obsidian";
import {
  GRAPH_TITLE_LIMIT, NEXT_STEPS_HEADING, PrivateOfflineBlockedError, VaultNoteInfo,
  appendToNote, appendUnderHeading, buildGraphPrompt, buildNextStepsPrompt, isPrivateNote, isPrivateRequest,
  planPrivateRoute, removeUnknownWikilinks, sanitizeGraphResult, selectGraphNoteTitles, stripOuterCodeFence,
} from "./npu-actions";
import {
  AGENTS, AgentId, RouterUnreachableError, RunRequest, RunResponse, containsPrivateMarker, isAgent, isPrivatePath,
  normalizeRouterUrl, sendToRouter
} from "./router-client";
import {
  DirectConfig, PRIVATE_DIRECT_NOTICE, PrivateBlockedError, configuredFreeProviders, currentCatalog,
  freeModel, freeProvider, freeProviders, isFreeProviderId, runDirect, setActiveCatalog
} from "./free-direct";
import { agentOptions } from "./router-client";
import {
  EMBEDDED_CATALOG, FREEPOOL_URL, UsefreeCatalog, catalogSummary, parseFreepool, validateCatalog
} from "./usefree-catalog";
import {
  DEFAULT_LOCAL_NPU_URL, LocalNpuConfig, LocalNpuStatus,
  callLocalNpu, formatLocalNpuStatusBadge, formatNpuOfflineHint, normalizeLocalNpuUrl, shouldRouteToLocalNpu, testLocalNpu
} from "./local-npu";
import {
  LOCAL_NPU_SKILLS, LocalSkillId, buildLocalSkillPrompt, getLocalSkill, selectLocalSkillRoute
} from "./local-skills";
import {
  CustomNpuSkill, DEFAULT_CUSTOM_SKILLS_FOLDER, collectCustomSkills, renderCustomSkillPrompt, selectCustomSkillRoute
} from "./custom-skills";
import {
  DEFAULT_DAILY_NOTES_FOLDER, buildWeeklyReviewPrompt, selectWeeklyDailyNotes, selectWeeklyReviewRoute
} from "./weekly-review";
import {
  DEFAULT_EXCLUDED_ORPHAN_FOLDERS, analyzeVaultOrphans, buildOrphanRadarPrompt, formatOrphanRadarSummary, selectOrphanRadarRoute
} from "./orphan-radar";
import {
  RESOJOT_SKILL_ACTIONS, ResojotActionId, buildResojotPolishPrompt, classifyTranscriptNote,
  describeResojotStatus, findTranscriptNotes, formatResojotStatusReport, getResojotAction,
  resojotActionsVisible, selectResojotPolishRoute, suggestTerminology,
  RESOJOT_MANIFEST_PATH, RESOJOT_COMMUNITY_PLUGINS_PATH,
} from "./resojot-skill";
import {
  ToolChatMessage, ToolChatRequest, VaultToolHost, WriteProposal, WRITE_ACTION_BADGE,
  isRouteAllowedForVaultTools, normalizeNotePath, parseChatCompletion, planApprovedWrite, progressText,
  runVaultToolLoop,
} from "./vault-tools";
import { SYSTEM_PROMPT, ProviderError, freeChatUrl, isProviderConfigured } from "./free-direct";
import { ActivitySource, ActivityTracker } from "./activity-tracker";
import {
  AttachedNoteContext, ChatMessage, ChatTargetId, RouterHealthSnapshot,
  buildChatMessages, buildRouterPromptFromHistory, callDirectMessages, callLocalNpuMessages, isAbortError,
  formatChatTranscriptMarkdown, parseRouterHealth, planMultiAiRoute,
} from "./multi-ai-chat";
import { MultiAiChatView, VIEW_TYPE_MULTI_AI_CHAT } from "./multi-ai-chat-view";
import { LiveDashboardView, VIEW_TYPE_LIVE_DASHBOARD } from "./live-dashboard-view";
import { PluginSwitcherModal } from "./plugin-switcher";

export const VIEW_TYPE_KI_ZENTRALE = "ki-zentrale-sidebar";
export { VIEW_TYPE_MULTI_AI_CHAT, VIEW_TYPE_LIVE_DASHBOARD };

export type ExecutionMode = "auto" | "router" | "direct";
const EXECUTION_MODES: Record<ExecutionMode, string> = {
  auto: "Automatisch: PC-Router zuerst, sonst direkt (Standard)",
  router: "Nur PC-Router",
  direct: "Direkt: Gratis-APIs ohne PC (ideal fürs S25)",
};

interface KISettings {
  routerUrl: string;
  defaultAgent: AgentId;
  inboxFolder: string;
  runsFolder: string;
  routerToken: string;
  executionMode: ExecutionMode;
  /** Nur lokal in data.json auf diesem Gerät. Standardmäßig leer. */
  apiKeys: Record<string, string>;
  models: Record<string, string>;
  cloudflareAccountId: string;
  /** Per Live-Sync aktualisierter usefree-Katalog (nur öffentliche URLs/Modellnamen). */
  catalogCache: UsefreeCatalog | null;
  /** Lokale S25-NPU (MobiInfer) Einstellungen. */
  localNpuEnabled: boolean;
  localNpuUrl: string;
  localNpuModel: string;
  localNpuApiKey: string;
  routePrivateToLocalNpu: boolean;
  /** 🔒 #privat-Offline-Modus: alle Anfragen aus dem rechten Reiter nur lokal (S25-NPU / PC-Ollama). */
  privateOfflineMode: boolean;
  /** 🧰 Vault-Tools (Lesen & Schreiben): KI darf Notizen suchen/lesen und Änderungen zur Bestätigung vorschlagen. */
  vaultToolsEnabled: boolean;
  /** v1.7.0: Resojot-Skill-Schnellaktionen im rechten Reiter und in der Befehlspalette. */
  resojotIntegrationEnabled: boolean;
  /** v1.7.0: Resojot-Transkripte bevorzugt lokal aufbereiten (#privat-sicher). */
  resojotPreferLocalNpu: boolean;
  /** v1.8.0: Ordner für eigene dynamische NPU-Skills (.md-Dateien mit optionalem YAML-Frontmatter). */
  customSkillsFolder: string;
  /** v1.8.0: Tagesnotizen-Ordner für den lokalen Wochenrückblick (letzte 7 Tage). */
  dailyNotesFolder: string;
}

const DEFAULTS: KISettings = {
  routerUrl: "http://127.0.0.1:4310",
  defaultAgent: "groq",
  inboxFolder: "01_Inbox",
  runsFolder: "30_Runs",
  routerToken: "",
  executionMode: "auto",
  apiKeys: {},
  models: {},
  cloudflareAccountId: "",
  catalogCache: null,
  localNpuEnabled: false,
  localNpuUrl: DEFAULT_LOCAL_NPU_URL,
  localNpuModel: "",
  localNpuApiKey: "",
  routePrivateToLocalNpu: true,
  privateOfflineMode: false,
  vaultToolsEnabled: true,
  resojotIntegrationEnabled: true,
  resojotPreferLocalNpu: true,
  customSkillsFolder: DEFAULT_CUSTOM_SKILLS_FOLDER,
  dailyNotesFolder: DEFAULT_DAILY_NOTES_FOLDER,
};

function isExecutionMode(v: unknown): v is ExecutionMode {
  return v === "auto" || v === "router" || v === "direct";
}

function cleanStringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (/^[a-z0-9][a-z0-9-]{0,80}$/.test(k) && typeof val === "string") out[k] = val;
    }
  }
  return out;
}

interface Source {
  file: TFile | null;
  selection: string;
  content: string;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function cleanFolder(input: string): string {
  const value = input.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!value) throw new Error("Bitte einen Ordner angeben.");
  const parts = value.split("/");
  if (parts.some(p => !p || p === "." || p === ".." || p.startsWith(".") || /[\[\]#^:*?"<>|]/.test(p))) {
    throw new Error("Ungültiger Ordner. Verwende einen relativen, sichtbaren Vault-Ordner.");
  }
  return normalizePath(value);
}

function splitNote(text: string): { meta: Record<string, any>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.replace(/^\uFEFF/, ""));
  if (!m) return { meta: {}, body: text };
  const parsed = parseYaml(m[1]);
  return {
    meta: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {},
    body: text.replace(/^\uFEFF/, "").slice(m[0].length).trim(),
  };
}

function note(meta: Record<string, unknown>, body: string): string {
  const lines = Object.entries(meta).map(([k, v]) => k + ": " + JSON.stringify(v));
  return "---\n" + lines.join("\n") + "\n---\n" + body.trim() + "\n";
}

function link(file: TFile): string {
  return "[[" + file.path.replace(/\.md$/, "") + "]]";
}

function localDate(): string {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

function slug(text: string): string {
  const s = text.toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42).replace(/-$/g, "");
  return s || "auftrag";
}

function newId(text: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return localDate() + "-" + slug(text) + "-" + Date.now().toString(36) + rand;
}

function inFolder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + "/");
}

export default class KIZentralePlugin extends Plugin {
  settings: KISettings = { ...DEFAULTS };
  private active = new Set<string>();
  /** Zuletzt aktive Markdown-Notiz (der rechte Reiter selbst ist beim Klick aktiv). */
  lastMarkdownFile: TFile | null = null;
  /** v1.5.0: von der KI vorgeschlagene Schreibaktionen (werden erst nach ✅ Übernehmen geschrieben). */
  vaultProposals: WriteProposal[] = [];
  /** v1.5.0: Statuszeile der letzten Werkzeug-Nutzung (z. B. "🔍 Gelesen: Start.md"). */
  vaultToolStatus = "";
  vaultToolProgress: ((text: string) => void) | null = null;
  readonly activity = new ActivityTracker();
  chatMessages: ChatMessage[] = [];
  activeChatTarget: ChatTargetId = "auto";
  lastNpuStatus: LocalNpuStatus | null = null;
  lastRouterHealth: RouterHealthSnapshot | null = null;

  async onload(): Promise<void> {
    const saved = (await this.loadData()) ?? {};
    let safeNpuUrl = DEFAULT_LOCAL_NPU_URL;
    if (typeof saved.localNpuUrl === "string" && saved.localNpuUrl.trim()) {
      try { safeNpuUrl = normalizeLocalNpuUrl(saved.localNpuUrl); } catch { safeNpuUrl = DEFAULT_LOCAL_NPU_URL; }
    }
    this.settings = Object.assign({}, DEFAULTS, saved, {
      apiKeys: cleanStringMap(saved.apiKeys),
      models: cleanStringMap(saved.models),
      cloudflareAccountId: typeof saved.cloudflareAccountId === "string" ? saved.cloudflareAccountId : "",
      catalogCache: validateCatalog(saved.catalogCache),
      localNpuEnabled: typeof saved.localNpuEnabled === "boolean" ? saved.localNpuEnabled : DEFAULTS.localNpuEnabled,
      localNpuUrl: safeNpuUrl,
      localNpuModel: typeof saved.localNpuModel === "string" ? saved.localNpuModel.trim() : "",
      localNpuApiKey: typeof saved.localNpuApiKey === "string" ? saved.localNpuApiKey.trim() : "",
      routePrivateToLocalNpu: typeof saved.routePrivateToLocalNpu === "boolean" ? saved.routePrivateToLocalNpu : DEFAULTS.routePrivateToLocalNpu,
      privateOfflineMode: typeof saved.privateOfflineMode === "boolean" ? saved.privateOfflineMode : DEFAULTS.privateOfflineMode,
      vaultToolsEnabled: typeof saved.vaultToolsEnabled === "boolean" ? saved.vaultToolsEnabled : DEFAULTS.vaultToolsEnabled,
      resojotIntegrationEnabled: typeof saved.resojotIntegrationEnabled === "boolean" ? saved.resojotIntegrationEnabled : DEFAULTS.resojotIntegrationEnabled,
      resojotPreferLocalNpu: typeof saved.resojotPreferLocalNpu === "boolean" ? saved.resojotPreferLocalNpu : DEFAULTS.resojotPreferLocalNpu,
      customSkillsFolder: typeof saved.customSkillsFolder === "string" && saved.customSkillsFolder.trim()
        ? saved.customSkillsFolder.trim()
        : DEFAULTS.customSkillsFolder,
      dailyNotesFolder: typeof saved.dailyNotesFolder === "string" && saved.dailyNotesFolder.trim()
        ? saved.dailyNotesFolder.trim()
        : DEFAULTS.dailyNotesFolder,
    });
    setActiveCatalog(this.settings.catalogCache);
    if (!isAgent(this.settings.defaultAgent)) this.settings.defaultAgent = DEFAULTS.defaultAgent;
    if (!isExecutionMode(this.settings.executionMode)) this.settings.executionMode = DEFAULTS.executionMode;

    this.registerView(VIEW_TYPE_KI_ZENTRALE, leaf => new KIZentraleSidebarView(leaf, this));
    this.registerView(VIEW_TYPE_MULTI_AI_CHAT, leaf => new MultiAiChatView(leaf, this));
    this.registerView(VIEW_TYPE_LIVE_DASHBOARD, leaf => new LiveDashboardView(leaf, this));

    this.addRibbonIcon("cpu", "KI-Zentrale: Rechter Reiter (S25 NPU)", () => {
      void this.activateSidebarView(true);
    });

    this.addRibbonIcon("message-square", "KI-Zentrale: Multi-KI Chatfenster öffnen", () => {
      void this.activateMultiAiChatView(true);
    });

    this.addRibbonIcon("activity", "KI-Zentrale: Live-Dashboard (NPU & Chat)", () => {
      void this.activateLiveDashboardView(true);
    });

    this.addRibbonIcon("send", "KI-Zentrale: Auftrag senden", () => {
      void this.openComposer();
    });

    this.addCommand({
      id: "open-ki-zentrale-sidebar",
      name: "KI-Zentrale (Rechter Reiter) öffnen",
      callback: () => { void this.activateSidebarView(true); },
    });

    this.addCommand({
      id: "open-multi-ai-chat",
      name: "Multi-KI Chatfenster öffnen",
      callback: () => { void this.activateMultiAiChatView(true); },
    });

    this.addCommand({
      id: "open-live-dashboard",
      name: "📊 Live-Dashboard (NPU & Chat) öffnen",
      callback: () => { void this.activateLiveDashboardView(true); },
    });
    this.addCommand({
      id: "open-plugin-switcher",
      name: "🧩 On-Demand Plugin-Schaltzentrale öffnen",
      callback: () => { this.openPluginSwitcherModal(); },
    });

    this.addCommand({
      id: "toggle-local-npu",
      name: "S25 NPU (MobiInfer) umschalten",
      callback: () => { void this.toggleLocalNpu(); },
    });

    this.addCommand({
      id: "test-local-npu",
      name: "S25 NPU-Verbindung testen",
      callback: () => { void this.checkLocalNpuStatus(true); },
    });

    this.addCommand({
      id: "toggle-private-offline-mode",
      name: "🔒 #privat-Offline-Modus (nur NPU) umschalten",
      callback: () => { void this.togglePrivateOfflineMode(); },
    });

    this.addCommand({
      id: "toggle-vault-tools",
      name: "Vault-Tools (Lesen & Schreiben) umschalten",
      callback: () => { void this.toggleVaultTools(); },
    });

    this.addCommand({
      id: "note-for-graph",
      name: "Aktive Notiz für Graph aufbereiten & verlinken",
      callback: () => { void this.runSidebarActionFromCommand("graph"); },
    });

    this.addCommand({
      id: "next-steps-summary",
      name: "Nächste Schritte & Zusammenfassung aus Notiz",
      callback: () => { void this.runSidebarActionFromCommand("next"); },
    });

    for (const skill of LOCAL_NPU_SKILLS) {
      this.addCommand({
        id: skill.commandId,
        name: skill.commandName,
        callback: () => { void this.runLocalSkillFromCommand(skill.id); },
      });
    }

    for (const action of RESOJOT_SKILL_ACTIONS) {
      this.addCommand({
        id: action.commandId,
        name: action.commandName,
        callback: () => { void this.runResojotActionFromCommand(action.id); },
      });
    }

    this.addCommand({
      id: "weekly-review-local",
      name: "Lokaler NPU-Skill: 🗓️ Wochenrückblick (letzte 7 Tage)",
      callback: () => { void this.runWeeklyReviewFromCommand(); },
    });

    this.addCommand({
      id: "orphan-radar-local",
      name: "Lokaler NPU-Skill: 🕸️ Graph-Waisen-Radar (Link-Vorschläge)",
      callback: () => { void this.runOrphanRadarFromCommand(); },
    });

    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (file instanceof TFile && file.extension === "md") this.lastMarkdownFile = file;
    }));
    this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
      const view = leaf?.view;
      if (view instanceof MarkdownView && view.file) this.lastMarkdownFile = view.file;
    }));

    this.app.workspace.onLayoutReady(() => {
      void this.activateSidebarView(false);
      const active = this.app.workspace.getActiveFile();
      if (active && active.extension === "md") this.lastMarkdownFile = active;
    });

    this.addCommand({
      id: "auftrag-senden",
      name: "Auftrag aus Notiz oder Markierung senden",
      callback: () => { void this.openComposer(); },
    });

    this.addCommand({
      id: "free-auto-ausfuehren",
      name: "Mit Gratis-KI (free-auto) ausführen",
      callback: () => { void this.openComposer("free-auto"); },
    });

    this.addCommand({
      id: "usefree-katalog-aktualisieren",
      name: "usefree.space AI-Models Katalog aktualisieren",
      callback: () => { void this.refreshCatalog(true); },
    });

    this.addCommand({
      id: "gespeicherten-auftrag-senden",
      name: "Gespeicherten Auftrag senden",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        const enabled = !!file && file.extension === "md" && this.isTaskFile(file);
        if (enabled && !checking && file) void this.resend(file);
        return enabled;
      },
    });

    this.addCommand({
      id: "ergebnis-freigeben",
      name: "Geprüftes Ergebnis als erledigt markieren",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        const fm = file ? this.app.metadataCache.getFileCache(file)?.frontmatter : undefined;
        const enabled = !!file && fm?.type === "run" && fm?.status === "review";
        if (enabled && !checking && file) void this.approve(file);
        return enabled;
      },
    });

    this.addSettingTab(new KISettingTab(this.app, this));
  }

  private isTaskFile(file: TFile): boolean {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    if (fm?.type !== "task" || !["queued", "running", "error"].includes(String(fm.status))) return false;
    return inFolder(file.path, this.settings.inboxFolder) ||
      inFolder(file.path, "80_Private/" + this.settings.inboxFolder);
  }

  private async ensureFolder(folder: string): Promise<void> {
    let current = "";
    for (const part of cleanFolder(folder).split("/")) {
      current = current ? current + "/" + part : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing) {
        if (!(existing instanceof TFolder)) throw new Error(current + " ist kein Ordner.");
        continue;
      }
      try {
        await this.app.vault.createFolder(current);
      } catch (e) {
        if (!(this.app.vault.getAbstractFileByPath(current) instanceof TFolder)) throw e;
      }
    }
  }

  private async createNote(folder: string, id: string, content: string): Promise<TFile> {
    await this.ensureFolder(folder);
    for (let i = 0; i < 100; i++) {
      const path = normalizePath(folder + "/" + id + (i ? "-" + i : "") + ".md");
      if (!this.app.vault.getAbstractFileByPath(path) && !(await this.app.vault.adapter.exists(path))) {
        return await this.app.vault.create(path, content);
      }
    }
    throw new Error("Kein freier Dateiname gefunden.");
  }

  private async captureSource(): Promise<Source> {
    const active = this.app.workspace.activeEditor;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = active?.file ?? view?.file ?? this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") return { file: null, selection: "", content: "" };
    const editor: Editor | undefined = active?.file?.path === file.path
      ? active.editor
      : (view?.file?.path === file.path ? view.editor : undefined);
    const selection = editor ? editor.getSelection() : "";
    const content = await this.app.vault.read(file);
    return { file, selection, content: editor ? editor.getValue() || content : content };
  }

  private async openComposer(preset?: AgentId): Promise<void> {
    try {
      new TaskModal(this.app, this, await this.captureSource(), preset).open();
    } catch (e) {
      new Notice("KI-Zentrale: " + message(e));
    }
  }

  private allTextPrivate(text: string, path = ""): boolean {
    if (isPrivatePath(path) || isPrivateNote(path, "") || containsPrivateMarker(text)) return true;
    try {
      const { meta } = splitNote(text);
      if (meta.isPrivate === true || meta.private === true) return true;
      const tags = meta.tags ?? meta.tag ?? [];
      const arr = Array.isArray(tags) ? tags : String(tags).split(/[\s,]+/);
      return arr.some((t: unknown) => /^#?privat(?:\/.*)?$/i.test(String(t)));
    } catch {
      return true; // Unlesbare Metadaten vorsichtshalber als privat behandeln.
    }
  }

  async createTask(source: Source, agent: AgentId, prompt: string, useContext: boolean, privateFlag: boolean, model = ""): Promise<void> {
    let context = "";
    if (source.file && useContext) {
      const latest = await this.app.vault.read(source.file);
      context = source.selection || (latest || source.content);
    }
    // Das Einfügen des ursprünglichen editorseitigen Inhalts bleibt möglich.
    if (source.file && useContext && !source.selection && source.content) context = source.content;

    const inbox = cleanFolder(this.settings.inboxFolder);
    const runs = cleanFolder(this.settings.runsFolder);
    const selectedPrivate = privateFlag || containsPrivateMarker(prompt) ||
      isPrivatePath(inbox) || isPrivatePath(runs) ||
      (source.file ? this.allTextPrivate(source.content, source.file.path) : false) ||
      containsPrivateMarker(context);
    let isPrivate = selectedPrivate;
    if (!isPrivate && source.file) {
      isPrivate = this.allTextPrivate(await this.app.vault.read(source.file), source.file.path);
    }

    const id = newId(prompt);
    const taskFolder = isPrivate ? "80_Private/" + (isPrivatePath(inbox) ? "01_Inbox" : inbox) : inbox;
    const effectiveAgent: AgentId = isPrivate ? "local" : agent;
    const body = "# " + prompt.split(/\r?\n/)[0].replace(/^#+\s*/, "").slice(0, 100) +
      "\n\n## Auftrag\n" + prompt;
    // Prompt und Kontext werden getrennt gespeichert, damit ein erneuter Versand identisch bleibt.
    const meta: Record<string, unknown> = {
      type: "task",
      id,
      status: "queued",
      agent: effectiveAgent,
      provider: isPrivate ? "local" : agent,
      requested_agent: agent,
      isPrivate,
      created: new Date().toISOString(),
      project: "[[20_Projects/Obsidian-KI-Zentrale]]",
      source: source.file ? link(source.file) : "",
      tags: isPrivate ? ["auftrag", "privat"] : ["auftrag"],
    };
    if (!isPrivate && model.trim()) meta.model = model.trim();
    const fullBody = body + (context ? "\n\n## Kontext\n" + context : "");
    const file = await this.createNote(taskFolder, id, note(meta, fullBody));
    await this.dispatch(file, {
      id, agent, prompt, context, isPrivate, sourcePath: source.file?.path ?? "",
      ...(model.trim() && !isPrivate ? { model: model.trim() } : {}),
    }, runs);
  }

  private async resend(file: TFile): Promise<void> {
    try {
      if (this.active.has(file.path)) {
        new Notice("Dieser Auftrag wird bereits gesendet.");
        return;
      }
      const text = await this.app.vault.read(file);
      const { meta, body } = splitNote(text);
      if (meta.type !== "task" || !["queued", "running", "error"].includes(String(meta.status))) {
        new Notice("Diese Notiz ist kein wartender Auftrag.");
        return;
      }
      const requested = meta.provider ?? meta.requested_agent ?? meta.agent;
      if (!isAgent(requested) && requested !== "local") throw new Error("Unbekannter oder nicht direkt angebundener Agent: " + String(requested));
      const sourceTarget = typeof meta.source === "string" ? /^\[\[([^\]|#]+)/.exec(meta.source)?.[1] : undefined;
      let sourcePrivate = false;
      let sourcePath = "";
      if (sourceTarget) {
        sourcePath = sourceTarget.endsWith(".md") ? sourceTarget : sourceTarget + ".md";
        const src = this.app.vault.getAbstractFileByPath(sourcePath);
        if (src instanceof TFile) sourcePrivate = this.allTextPrivate(await this.app.vault.read(src), src.path);
      }
      const isPrivate = this.allTextPrivate(text, file.path) || sourcePrivate ||
        isPrivatePath(this.settings.runsFolder);
      await this.dispatch(file, {
        id: typeof meta.id === "string" && meta.id ? meta.id : newId(file.basename),
        agent: requested,
        provider: typeof meta.provider === "string" ? meta.provider : requested,
        prompt: body,
        context: "",
        isPrivate,
        sourcePath,
        ...(typeof meta.model === "string" && meta.model.trim() && !isPrivate ? { model: meta.model.trim() } : {}),
      }, cleanFolder(this.settings.runsFolder));
    } catch (e) {
      new Notice("KI-Zentrale: " + message(e));
    }
  }

  private async dispatch(file: TFile, task: RunRequest, runs: string): Promise<void> {
    if (this.active.has(file.path)) return;
    this.active.add(file.path);
    try {
      let resultCreated = false;
      try {
        if (task.isPrivate && !isPrivatePath(file.path)) {
          await this.ensureFolder("80_Private/01_Inbox");
          const target = normalizePath("80_Private/01_Inbox/" + newId("privater-auftrag") + ".md");
          await this.app.fileManager.renameFile(file, target);
        }
        await this.app.fileManager.processFrontMatter(file, fm => {
          fm.status = "running";
          if (task.isPrivate) {
            fm.isPrivate = true;
            fm.agent = "local";
          }
          delete fm.last_error;
        });
      } catch (e) {
        new Notice("KI-Zentrale: Auftrag gespeichert, Status konnte nicht geändert werden: " + message(e));
        return;
      }

      try {
        const response = await this.execute(task, file);
        const isPrivate = task.isPrivate || response.isPrivate;
        let resultFolder = isPrivate ? "80_Private/" + (isPrivatePath(runs) ? "30_Runs" : runs) : runs;
        let resultFile = file;
        // Wird ein vorhandener Auftrag erst beim erneuten Senden als privat erkannt,
        // darf sein Ergebnis nicht im öffentlichen Ergebnisordner landen.
        const sourceLinks = task.sourcePath ? "[["+task.sourcePath.replace(/\.md$/, "")+"]]" : "";
        const meta: Record<string, unknown> = {
          type: "run",
          id: task.id,
          status: "review",
          agent: response.agent,
          provider: response.provider,
          via: response.via,
          requested_agent: task.agent,
          model: response.model,
          isPrivate,
          created: new Date().toISOString(),
          project: "[[20_Projects/Obsidian-KI-Zentrale]]",
          task: link(file),
          tags: isPrivate ? ["ergebnis", "privat"] : ["ergebnis"],
        };

        const body = "# Ergebnis\n\n" + response.result +
          (response.sources.length ? "\n\n## Quellen\n" + response.sources.map(s => "- " + s).join("\n") : "") +
          "\n\n---\nAuftrag: " + link(resultFile) + (sourceLinks ? " · Quelle: " + sourceLinks : "");
        const result = await this.createNote(resultFolder, newId("ergebnis-" + response.agent), note(meta, body));
        resultCreated = true;
        await this.app.fileManager.processFrontMatter(file, fm => {
          fm.status = "review";
          fm.result = link(result);
          delete fm.last_error;
        });
        new Notice("KI-Zentrale: Ergebnis gespeichert und bereit zur Prüfung.");
        await this.app.workspace.getLeaf(false).openFile(result);
      } catch (e) {
        if (resultCreated) {
          new Notice("KI-Zentrale: Das Ergebnis wurde gespeichert, aber die Aktualisierung ist unvollständig: " + message(e), 10000);
          return;
        }
        try {
          await this.app.fileManager.processFrontMatter(file, fm => {
            fm.status = "queued";
            fm.last_error = message(e);
          });
        } catch { /* Die ursprüngliche Auftragsnotiz bleibt erhalten. */ }
        if (e instanceof PrivateBlockedError) {
          new Notice(PRIVATE_DIRECT_NOTICE, 12000);
        } else {
          new Notice("KI-Zentrale: Auftrag bleibt gespeichert unter " + file.path +
            ". Er kann mit „Gespeicherten Auftrag senden“ erneut gesendet werden.\n" + message(e), 10000);
        }
      }
    } finally {
      this.active.delete(file.path);
    }
  }

  private directConfig(): DirectConfig {
    return {
      apiKeys: this.settings.apiKeys,
      models: this.settings.models,
      cloudflareAccountId: this.settings.cloudflareAccountId,
    };
  }

  /** Prüft Privatsphäre erneut unmittelbar vor jedem Cloud-Aufruf (Notiz, Quelle, Pfade). */
  private async recheckPrivate(file: TFile, task: RunRequest): Promise<boolean> {
    if (task.isPrivate) return true;
    if (isPrivatePath(file.path) || isPrivatePath(task.sourcePath) || isPrivatePath(this.settings.runsFolder)) return true;
    if (containsPrivateMarker(task.prompt) || containsPrivateMarker(task.context)) return true;
    if (this.allTextPrivate(await this.app.vault.read(file), file.path)) return true;
    if (task.sourcePath) {
      const src = this.app.vault.getAbstractFileByPath(task.sourcePath);
      if (src instanceof TFile && this.allTextPrivate(await this.app.vault.read(src), src.path)) return true;
    }
    return false;
  }

  localNpuConfig(): LocalNpuConfig {
    return {
      enabled: this.settings.localNpuEnabled,
      url: this.settings.localNpuUrl || DEFAULT_LOCAL_NPU_URL,
      model: this.settings.localNpuModel || "",
      apiKey: this.settings.localNpuApiKey || "",
      routePrivate: this.settings.routePrivateToLocalNpu,
    };
  }

  private httpPost = async (url: string, headers: Record<string, string>, body: string) => {
    const res = await requestUrl({ url, method: "POST", headers, body, contentType: "application/json", throw: false });
    return { status: res.status, text: res.text };
  };

  private httpGet = async (url: string, headers: Record<string, string>) => {
    const res = await requestUrl({ url, method: "GET", headers, throw: false });
    return { status: res.status, text: res.text };
  };

  async activateSidebarView(reveal = true): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE_KI_ZENTRALE, active: reveal });
    }
    if (reveal) workspace.revealLeaf(leaf);
  }

  refreshSidebarViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)) {
      const view = leaf.view;
      if (view instanceof KIZentraleSidebarView) view.syncState();
    }
  }

  async toggleLocalNpu(next?: boolean): Promise<boolean> {
    const value = typeof next === "boolean" ? next : !this.settings.localNpuEnabled;
    this.settings.localNpuEnabled = value;
    await this.saveSettings();
    this.refreshSidebarViews();
    new Notice(
      value
        ? "⚡ S25 NPU (MobiInfer): AKTIV (" + this.settings.localNpuUrl + ")"
        : "S25 NPU (MobiInfer): AUS – Standard-Routing aktiv.",
    );
    return value;
  }

  async checkLocalNpuStatus(notify = false): Promise<LocalNpuStatus> {
    const st = await testLocalNpu(this.localNpuConfig(), this.httpGet);
    this.lastNpuStatus = st;
    if (notify) {
      new Notice(formatLocalNpuStatusBadge(st), st.ok ? 6000 : 10000);
    }
    return st;
  }

  async activateMultiAiChatView(reveal = true): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI_CHAT)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE_MULTI_AI_CHAT, active: reveal });
    }
    if (reveal) workspace.revealLeaf(leaf);
  }

  async activateLiveDashboardView(reveal = true): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_LIVE_DASHBOARD)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE_LIVE_DASHBOARD, active: reveal });
    }
    if (reveal) workspace.revealLeaf(leaf);
  }

  openPluginSwitcherModal(): void {
    new PluginSwitcherModal(this.app).open();
  }

  getDirectConfiguredIds(): string[] {
    return configuredFreeProviders(this.directConfig()).map(p => p.id);
  }

  async getActiveChatNote(): Promise<AttachedNoteContext | null> {
    const note = await this.getSidebarNote();
    if (!note) return null;
    return {
      title: note.file.basename,
      path: note.file.path,
      content: note.content,
    };
  }

  async probeRouterHealth(): Promise<RouterHealthSnapshot> {
    const checkedAt = Date.now();
    if (this.settings.executionMode === "direct") {
      const snap: RouterHealthSnapshot = {
        reachable: false, agents: {}, freeAutoConfigured: [], error: "Direktmodus aktiv", checkedAt,
      };
      this.lastRouterHealth = snap;
      return snap;
    }
    try {
      const url = normalizeRouterUrl(this.settings.routerUrl) + "/health";
      const headers: Record<string, string> = {};
      if (this.settings.routerToken.trim()) headers.Authorization = "Bearer " + this.settings.routerToken.trim();
      let timer: number | undefined;
      try {
        const req = this.httpGet(url, headers);
        const timeout = new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error("Timeout")), 2500);
        });
        const res = await Promise.race([req, timeout]);
        if (res.status < 200 || res.status >= 300) {
          const snap: RouterHealthSnapshot = {
            reachable: false, agents: {}, freeAutoConfigured: [], error: "HTTP " + res.status, checkedAt,
          };
          this.lastRouterHealth = snap;
          return snap;
        }
        const snap = parseRouterHealth(res.text, checkedAt);
        this.lastRouterHealth = snap;
        return snap;
      } finally {
        if (timer !== undefined) window.clearTimeout(timer);
      }
    } catch (e) {
      const snap: RouterHealthSnapshot = {
        reachable: false, agents: {}, freeAutoConfigured: [], error: message(e), checkedAt,
      };
      this.lastRouterHealth = snap;
      return snap;
    }
  }

  async probeAllStatuses(): Promise<{ npu: LocalNpuStatus; router: RouterHealthSnapshot; directConfiguredIds: string[] }> {
    const [npu, router] = await Promise.all([
      this.checkLocalNpuStatus(false),
      this.probeRouterHealth(),
    ]);
    return { npu, router, directConfiguredIds: this.getDirectConfiguredIds() };
  }

  private async trackedLocalNpu(
    prompt: string,
    context: string,
    source: ActivitySource,
    title: string,
    modelOverride?: string,
  ): Promise<{ result: string; model: string; url: string }> {
    const actId = this.activity.start({
      source,
      agent: "local-npu",
      model: modelOverride || this.settings.localNpuModel || undefined,
      via: "local-npu",
      title,
    });
    try {
      const got = await callLocalNpu(prompt, context, this.localNpuConfig(), this.httpPost, this.httpGet, modelOverride);
      this.activity.finish(actId, { agent: "local-npu", model: got.model, via: "local-npu" });
      return got;
    } catch (e) {
      this.activity.fail(actId, message(e));
      throw e;
    }
  }

  private async trackedRouter(
    req: RunRequest,
    source: ActivitySource,
    title: string,
  ): Promise<RunResponse> {
    const actId = this.activity.start({
      source,
      agent: req.provider ?? req.agent,
      model: req.model,
      via: "router",
      title,
    });
    try {
      const res = await sendToRouter(this.settings.routerUrl, this.settings.routerToken, req);
      this.activity.finish(actId, { agent: res.provider || res.agent, model: res.model, via: "router" });
      return res;
    } catch (e) {
      this.activity.fail(actId, message(e));
      throw e;
    }
  }

  async runMultiAiChatTurn(input: {
    targetId: ChatTargetId;
    prompt: string;
    attachActiveNote: boolean;
    signal?: AbortSignal;
    onToken?: (delta: string, accumulated: string) => void;
    onActivityId?: (id: string) => void;
    titleOverride?: string;
  }): Promise<ChatMessage> {
    const started = Date.now();
    const activeNote = input.attachActiveNote ? await this.getActiveChatNote() : null;
    const isPrivate =
      this.settings.privateOfflineMode ||
      containsPrivateMarker(input.prompt) ||
      (activeNote ? this.allTextPrivate(activeNote.content, activeNote.path) : false);

    // Sicherstellen, dass wir aktuellen Status haben (Cache max. 30 s)
    const now = Date.now();
    const stale = !this.lastNpuStatus || !this.lastRouterHealth || (now - this.lastRouterHealth.checkedAt > 30000);
    if (stale) {
      await this.probeAllStatuses();
    }

    const plan = planMultiAiRoute(input.targetId, {
      npuOnline: Boolean(this.lastNpuStatus?.ok),
      npuEnabled: this.settings.localNpuEnabled,
      router: this.lastRouterHealth,
      directConfiguredIds: this.getDirectConfiguredIds(),
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
      isPrivate,
    });

    if (plan.route === "unavailable") {
      return {
        id: "n-" + Date.now().toString(36),
        role: "notice",
        content: plan.notice || "Diese KI ist aktuell nicht konfiguriert.",
        createdAt: Date.now(),
        fallbackTarget: plan.fallbackTarget,
      };
    }

    // Verlauf ohne die gerade angefügte letzte User-Nachricht (weil prompt separat übergeben wird)
    const priorHistory = this.chatMessages.length > 0 && this.chatMessages[this.chatMessages.length - 1].role === "user"
      ? this.chatMessages.slice(0, -1)
      : this.chatMessages.slice();

    // Interner AbortController, verknüpft mit dem äußeren Signal und dem Live-Dashboard-Stopp-Button
    const ctrl = new AbortController();
    const onExternalAbort = () => ctrl.abort();
    if (input.signal) {
      if (input.signal.aborted) ctrl.abort();
      else input.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const actId = this.activity.start({
      source: "multi-ai-chat",
      agent: plan.route === "local-npu" ? "local-npu" : (plan.routerAgent || plan.directProvider || input.targetId),
      via: plan.route,
      title: input.titleOverride || input.prompt,
      onCancel: () => ctrl.abort(),
    });
    input.onActivityId?.(actId);

    try {
      if (plan.route === "local-npu") {
        const msgs = buildChatMessages(priorHistory, input.prompt, activeNote);
        const got = await callLocalNpuMessages(
          msgs,
          this.localNpuConfig(),
          this.httpPost,
          this.httpGet,
          undefined,
          { signal: ctrl.signal, onToken: input.onToken },
        );
        this.activity.finish(actId, { agent: "local-npu", model: got.model, via: "local-npu" });
        return {
          id: "a-" + Date.now().toString(36),
          role: "assistant",
          content: got.result,
          createdAt: Date.now(),
          targetId: input.targetId,
          provider: "local-npu",
          model: got.model,
          via: "local-npu",
          durationMs: Date.now() - started,
          isPrivate,
        };
      }

      if (plan.route === "direct") {
        const msgs = buildChatMessages(priorHistory, input.prompt, activeNote);
        const got = await callDirectMessages(
          plan.directProvider || "free-auto",
          msgs,
          this.directConfig(),
          this.httpPost,
          undefined,
          { signal: ctrl.signal, onToken: input.onToken },
        );
        this.activity.finish(actId, { agent: got.provider, model: got.model, via: "direct" });
        return {
          id: "a-" + Date.now().toString(36),
          role: "assistant",
          content: got.result,
          createdAt: Date.now(),
          targetId: input.targetId,
          provider: got.provider,
          model: got.model,
          via: "direct",
          durationMs: Date.now() - started,
          isPrivate: false,
        };
      }

      // Router-Pfad (:4310)
      if (ctrl.signal.aborted) throw new Error("Anfrage abgebrochen.");
      const routerAgent = plan.routerAgent || "free-auto";
      const routerPrompt = buildRouterPromptFromHistory(priorHistory, input.prompt);
      const req: RunRequest = {
        id: newId("chat-" + routerAgent),
        agent: routerAgent,
        provider: routerAgent,
        prompt: routerPrompt,
        context: activeNote ? activeNote.content.slice(0, 8000) : "",
        isPrivate,
        sourcePath: activeNote?.path ?? "",
      };
      const got = await sendToRouter(this.settings.routerUrl, this.settings.routerToken, req);
      if (ctrl.signal.aborted) throw new Error("Anfrage abgebrochen.");
      this.activity.finish(actId, { agent: got.provider || got.agent, model: got.model, via: "router" });
      return {
        id: "a-" + Date.now().toString(36),
        role: "assistant",
        content: got.result,
        createdAt: Date.now(),
        targetId: input.targetId,
        provider: got.provider || got.agent,
        model: got.model,
        via: "router",
        durationMs: Date.now() - started,
        isPrivate: got.isPrivate,
      };
    } catch (e) {
      if (ctrl.signal.aborted || isAbortError(e)) {
        this.activity.cancel(actId, "Abgebrochen");
      } else {
        this.activity.fail(actId, message(e));
      }
      throw e;
    } finally {
      if (input.signal) {
        input.signal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  async saveMultiAiChatTranscript(messages: ChatMessage[]): Promise<TFile> {
    const firstUser = messages.find(m => m.role === "user")?.content || "Multi-KI Chat";
    const shortTitle = firstUser.replace(/\s+/g, " ").trim().slice(0, 60);
    const attached = messages.map(m => m.attachedNote).filter((x): x is string => Boolean(x));
    const md = formatChatTranscriptMarkdown(messages, {
      title: shortTitle,
      createdAt: new Date(),
      attachedNotes: attached,
    });
    const hasChatsFolder = this.app.vault.getAbstractFileByPath("Chats") instanceof TFolder;
    const folder = hasChatsFolder ? "Chats" : cleanFolder(this.settings.runsFolder);
    const created = await this.createNote(folder, newId("multi-ki-chat"), md);
    await this.app.workspace.getLeaf(false).openFile(created);
    new Notice("Multi-KI Chat gespeichert unter " + created.path);
    return created;
  }

  async appendChatMessageToActiveOrNewNote(content: string, agentLabel: string): Promise<TFile> {
    const active = await this.getSidebarNote();
    const block = "\n\n## " + agentLabel + " (" + new Date().toISOString().slice(0, 16).replace("T", " ") + ")\n\n" + content.trim();
    if (active) {
      await this.app.vault.process(active.file, data => appendToNote(data, block));
      new Notice("Antwort an " + active.file.path + " angehängt.");
      return active.file;
    }
    const folder = cleanFolder(this.settings.runsFolder);
    const created = await this.createNote(folder, newId("chat-antwort"), "# KI-Antwort (" + agentLabel + ")\n" + block + "\n");
    await this.app.workspace.getLeaf(false).openFile(created);
    new Notice("Neue Notiz erstellt: " + created.path);
    return created;
  }

  async openPluginSettings(): Promise<void> {
    const settingApi = (this.app as any).setting;
    if (settingApi?.open) {
      settingApi.open();
      if (settingApi.openTabById) settingApi.openTabById(this.manifest.id);
    }
  }

  private async executeLocalNpu(task: RunRequest, isPrivate: boolean): Promise<RunResponse> {
    const got = await this.trackedLocalNpu(task.prompt, task.context, "local-npu", task.prompt, task.model);
    return {
      status: "review",
      agent: "local-npu",
      requestedAgent: task.agent,
      provider: "local-npu",
      model: got.model,
      isPrivate,
      result: got.result,
      sources: [],
      via: "local-npu",
    };
  }

  async runSidebarChat(prompt: string, useContext: boolean, forcePrivate: boolean, noteHint?: { path: string; content: string }, withoutTools = false): Promise<{
    result: string;
    provider: string;
    model: string;
    via: "router" | "direct" | "local-npu";
    isPrivate: boolean;
    durationMs: number;
    sourcePath: string;
    proposals?: WriteProposal[];
    reads?: string[];
    toolStatus?: string;
  }> {
    if (this.settings.vaultToolsEnabled && !withoutTools) {
      return await this.runSidebarChatWithVaultTools(prompt, useContext, forcePrivate, noteHint);
    }
    const started = Date.now();
    const source = useContext ? await this.captureSource() : { file: null, selection: "", content: "" };
    const context = source.file ? (source.selection || source.content) : "";
    let isPrivate = forcePrivate ||
      containsPrivateMarker(prompt) ||
      containsPrivateMarker(context) ||
      (source.file ? this.allTextPrivate(source.content, source.file.path) : false) ||
      isPrivateRequest({
        offlineMode: this.settings.privateOfflineMode,
        forcePrivate,
        prompt,
        notePath: source.file?.path,
        noteContent: source.file ? source.content : undefined,
      });
    if (!isPrivate && noteHint && this.allTextPrivate(noteHint.content, noteHint.path)) isPrivate = true;
    if (!isPrivate && useContext) {
      const note = await this.getSidebarNote();
      if (note && this.allTextPrivate(note.content, note.file.path)) isPrivate = true;
    }
    const npuCfg = this.localNpuConfig();
    const target = this.settings.defaultAgent;
    const mode = this.settings.executionMode;

    if (isPrivate) {
      return await this.runPrivateOnly(prompt, context, source.file?.path ?? "", started);
    }

    if (shouldRouteToLocalNpu(npuCfg, isPrivate, target, mode, false)) {
      const got = await this.trackedLocalNpu(prompt, context, "local-npu", prompt);
      return {
        result: got.result,
        provider: "local-npu",
        model: got.model,
        via: "local-npu",
        isPrivate,
        durationMs: Date.now() - started,
        sourcePath: source.file?.path ?? "",
      };
    }

    if (mode === "direct") {
      if (isPrivate) throw new PrivateBlockedError();
      const directTarget = target === "free-auto" || isFreeProviderId(target) ? target : "free-auto";
      const direct = await runDirect(directTarget, prompt, context, false, this.directConfig(), this.httpPost);
      return {
        result: direct.result,
        provider: direct.provider,
        model: direct.model,
        via: "direct",
        isPrivate: false,
        durationMs: Date.now() - started,
        sourcePath: source.file?.path ?? "",
      };
    }

    const req: RunRequest = {
      id: newId(prompt),
      agent: isPrivate ? "local" : target,
      provider: isPrivate ? "local" : target,
      prompt,
      context,
      isPrivate,
      sourcePath: source.file?.path ?? "",
    };
    try {
      const r = await this.trackedRouter(req, "router", prompt);
      return {
        result: r.result,
        provider: r.provider,
        model: r.model,
        via: "router",
        isPrivate: r.isPrivate,
        durationMs: Date.now() - started,
        sourcePath: source.file?.path ?? "",
      };
    } catch (e) {
      if (mode !== "auto" || !(e instanceof RouterUnreachableError)) throw e;
      if (shouldRouteToLocalNpu(npuCfg, isPrivate, target, mode, true)) {
        const got = await this.trackedLocalNpu(prompt, context, "local-npu", prompt);
        return {
          result: got.result,
          provider: "local-npu",
          model: got.model,
          via: "local-npu",
          isPrivate,
          durationMs: Date.now() - started,
          sourcePath: source.file?.path ?? "",
        };
      }
      if (isPrivate) throw new PrivateBlockedError();
      const directTarget = target === "free-auto" || isFreeProviderId(target) ? target : "free-auto";
      const direct = await runDirect(directTarget, prompt, context, false, this.directConfig(), this.httpPost);
      return {
        result: direct.result,
        provider: direct.provider,
        model: direct.model,
        via: "direct",
        isPrivate: false,
        durationMs: Date.now() - started,
        sourcePath: source.file?.path ?? "",
      };
    }
  }

  /**
   * Strikte lokale Ausführung für #privat: nur S25-NPU oder PC-Router (lokales Ollama).
   * Niemals Fallback auf Cloud-APIs.
   */
  private async runPrivateOnly(prompt: string, context: string, sourcePath: string, started: number): Promise<{
    result: string; provider: string; model: string; via: "router" | "direct" | "local-npu";
    isPrivate: boolean; durationMs: number; sourcePath: string;
  }> {
    const plan = planPrivateRoute({
      npuEnabled: this.settings.localNpuEnabled,
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
    });
    if (plan === "local-npu") {
      let got;
      try {
        got = await this.trackedLocalNpu(prompt, context, "local-npu", "🔒 " + prompt);
      } catch (e) {
        throw new PrivateOfflineBlockedError(message(e));
      }
      return {
        result: got.result, provider: "local-npu", model: got.model, via: "local-npu",
        isPrivate: true, durationMs: Date.now() - started, sourcePath,
      };
    }
    if (plan === "router-local") {
      try {
        const r = await this.trackedRouter({
          id: newId(prompt), agent: "local", provider: "local", prompt, context, isPrivate: true, sourcePath,
        }, "router", "🔒 " + prompt);
        return {
          result: r.result, provider: r.provider, model: r.model, via: "router",
          isPrivate: true, durationMs: Date.now() - started, sourcePath,
        };
      } catch (e) {
        throw new PrivateOfflineBlockedError(message(e));
      }
    }
    throw new PrivateOfflineBlockedError();
  }

  // -------------------------------------------------------------------------
  // v1.5.0: 🧰 Vault-Tools (Lesen & Schreiben)
  // -------------------------------------------------------------------------

  async toggleVaultTools(next?: boolean): Promise<boolean> {
    const value = typeof next === "boolean" ? next : !this.settings.vaultToolsEnabled;
    this.settings.vaultToolsEnabled = value;
    await this.saveSettings();
    this.refreshSidebarViews();
    new Notice(value
      ? "🧰 Vault-Tools AN: Die KI darf Notizen auflisten, suchen und lesen. Änderungen werden nur als Vorschlag angezeigt und erst nach ✅ Übernehmen geschrieben."
      : "🧰 Vault-Tools AUS.");
    return value;
  }

  private vaultToolHost(): VaultToolHost {
    const vault = this.app.vault;
    return {
      listMarkdownPaths: () => vault.getMarkdownFiles().map(f => f.path),
      exists: (path: string) => vault.getAbstractFileByPath(path) instanceof TFile,
      read: async (path: string) => {
        const f = vault.getAbstractFileByPath(path);
        if (!(f instanceof TFile)) throw new Error("Notiz nicht gefunden: " + path);
        return await vault.read(f);
      },
    };
  }

  private httpErrorDetail(text: string): string {
    try {
      const data = JSON.parse(text);
      const err = data?.error;
      return typeof err === "string" ? err : typeof err?.message === "string" ? err.message : "";
    } catch {
      return "";
    }
  }

  /** Lokale S25-NPU (MobiInfer) als Chat-Funktion für die Werkzeug-Schleife. */
  private async npuToolChat(req: ToolChatRequest, modelRef: { model: string }): Promise<{ message: unknown; content: string }> {
    const cfg = this.localNpuConfig();
    const base = normalizeLocalNpuUrl(cfg.url || DEFAULT_LOCAL_NPU_URL);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.apiKey.trim()) headers.Authorization = "Bearer " + cfg.apiKey.trim();
    if (!modelRef.model) {
      modelRef.model = (cfg.model || "").trim();
      if (!modelRef.model) {
        const st = await testLocalNpu(cfg, this.httpGet);
        if (!st.ok || !st.activeModel) throw new Error(st.message);
        modelRef.model = st.activeModel;
      }
    }
    const body: Record<string, unknown> = { model: modelRef.model, messages: req.messages, stream: false };
    if (req.tools) { body.tools = req.tools; body.tool_choice = "auto"; }
    let res;
    try {
      res = await this.httpPost(base + "/chat/completions", headers, JSON.stringify(body));
    } catch (e) {
      throw new Error(formatNpuOfflineHint(base, e));
    }
    if (res.status < 200 || res.status >= 300) {
      const detail = this.httpErrorDetail(res.text);
      throw new ProviderError("S25 NPU (MobiInfer): HTTP " + res.status + (detail ? " – " + detail.slice(0, 200) : ""), res.status);
    }
    const reply = parseChatCompletion(res.text);
    try {
      const out = JSON.parse(res.text);
      if (typeof out?.model === "string" && out.model.trim()) modelRef.model = out.model.trim();
    } catch { /* Modellname optional */ }
    return reply;
  }

  /** Gratis-Anbieter (Direkt-Modus) als Chat-Funktion. Nur für NICHT private Anfragen. */
  private async directToolChat(target: string, req: ToolChatRequest, ref: { provider: string; model: string }): Promise<{ message: unknown; content: string }> {
    const cfg = this.directConfig();
    const chain = ref.provider
      ? [freeProvider(ref.provider)]
      : target !== "free-auto"
        ? [freeProvider(target)]
        : configuredFreeProviders(cfg);
    if (!chain.length) throw new Error("Kein Gratis-Anbieter konfiguriert. Bitte mindestens einen API-Schlüssel (z. B. Groq) in den KI-Zentrale-Einstellungen eintragen.");
    const errors: string[] = [];
    for (const p of chain) {
      if (!isProviderConfigured(p, cfg)) {
        errors.push(p.name + " ist nicht konfiguriert.");
        continue;
      }
      const model = freeModel(p, cfg);
      const body: Record<string, unknown> = { model, messages: req.messages, stream: false };
      if (req.tools) { body.tools = req.tools; body.tool_choice = "auto"; }
      try {
        const res = await this.httpPost(freeChatUrl(p, cfg), {
          Authorization: "Bearer " + (cfg.apiKeys[p.id] || "").trim(),
          "Content-Type": "application/json",
        }, JSON.stringify(body));
        if (res.status < 200 || res.status >= 300) {
          const detail = this.httpErrorDetail(res.text);
          throw new ProviderError(p.name + ": HTTP " + res.status + (detail ? " – " + detail.slice(0, 200) : ""), res.status);
        }
        const reply = parseChatCompletion(res.text);
        ref.provider = p.id;
        try {
          const out = JSON.parse(res.text);
          ref.model = typeof out?.model === "string" && out.model.trim() ? out.model.trim() : model;
        } catch { ref.model = model; }
        return reply;
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
        // Hat ein Anbieter den Verlauf bereits begonnen, nicht mitten im Verlauf wechseln.
        if (ref.provider) throw e;
      }
    }
    throw new Error("Alle konfigurierten Gratis-Anbieter sind fehlgeschlagen: " + errors.join(" | "));
  }

  /** PC-Router als Chat-Funktion (Text-Protokoll mit ```tool_call```-Blöcken, da der Router nur Text zurückgibt). */
  private async routerToolChat(req: ToolChatRequest, agent: AgentId, isPrivate: boolean, ref: { provider: string; model: string }): Promise<{ message: unknown; content: string }> {
    const sys = req.messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
    const rest = req.messages.filter(m => m.role !== "system");
    const transcript = rest.map(m => {
      const who = m.role === "assistant" ? "ASSISTENT" : m.role === "tool" ? "WERKZEUG " + (m.name ?? "") : "NUTZER";
      const calls = m.tool_calls ? "\n" + JSON.stringify(m.tool_calls) : "";
      return "[" + who + "]\n" + (m.content || "") + calls;
    }).join("\n\n");
    const r = await sendToRouter(this.settings.routerUrl, this.settings.routerToken, {
      id: newId("vault-tools"),
      agent: isPrivate ? "local" : agent,
      provider: isPrivate ? "local" : agent,
      prompt: sys + "\n\nBisheriger Verlauf (inklusive Werkzeug-Ergebnisse):\n\n" + transcript +
        "\n\nAntworte jetzt als ASSISTENT auf die letzte Nachricht.",
      context: "",
      isPrivate,
      sourcePath: "",
    });
    if (isPrivate && r.agent !== "local") throw new PrivateOfflineBlockedError("Unerwarteter Anbieter in der Router-Antwort.");
    ref.provider = r.provider;
    ref.model = r.model;
    return { message: { role: "assistant", content: r.result }, content: r.result };
  }

  private async runSidebarChatWithVaultTools(prompt: string, useContext: boolean, forcePrivate: boolean, noteHint?: { path: string; content: string }): Promise<{
    result: string; provider: string; model: string; via: "router" | "direct" | "local-npu";
    isPrivate: boolean; durationMs: number; sourcePath: string;
    proposals?: WriteProposal[]; reads?: string[]; toolStatus?: string;
  }> {
    const started = Date.now();
    const source = useContext ? await this.captureSource() : { file: null, selection: "", content: "" };
    let note = source.file ? { path: source.file.path, content: source.selection || source.content } : null;
    if (useContext && !note) {
      const n = await this.getSidebarNote();
      if (n) note = { path: n.file.path, content: n.content };
    }
    let isPrivate = forcePrivate ||
      containsPrivateMarker(prompt) ||
      (note ? containsPrivateMarker(note.content) || this.allTextPrivate(note.content, note.path) : false) ||
      isPrivateRequest({
        offlineMode: this.settings.privateOfflineMode,
        forcePrivate,
        prompt,
        notePath: note?.path,
        noteContent: note?.content,
      });
    if (!isPrivate && noteHint && this.allTextPrivate(noteHint.content, noteHint.path)) isPrivate = true;
    const context = note ? note.content : "";
    const sourcePath = note?.path ?? "";
    const npuCfg = this.localNpuConfig();
    const target = this.settings.defaultAgent;
    const mode = this.settings.executionMode;

    type Route = "local-npu" | "router-local" | "router" | "direct";
    const routes: Route[] = [];
    if (isPrivate) {
      const plan = planPrivateRoute({ npuEnabled: this.settings.localNpuEnabled, executionMode: mode, isMobile: Platform.isMobile });
      if (plan === "blocked") throw new PrivateOfflineBlockedError();
      routes.push(plan);
    } else if (shouldRouteToLocalNpu(npuCfg, false, target, mode, false)) {
      routes.push("local-npu");
    } else if (mode === "direct") {
      routes.push("direct");
    } else {
      routes.push("router");
      if (mode === "auto") {
        if (shouldRouteToLocalNpu(npuCfg, false, target, mode, true)) routes.push("local-npu");
        routes.push("direct");
      }
    }

    let lastError: unknown = null;
    for (const route of routes) {
      // Strikte #privat-Regel: private Anfragen laufen nur über lokale Wege, niemals über Cloud-APIs.
      if (!isRouteAllowedForVaultTools(route, isPrivate)) continue;
      const npuRef = { model: "" };
      const directRef = { provider: "", model: "" };
      const routerRef = { provider: "", model: "" };
      const directTarget = target === "free-auto" || isFreeProviderId(target) ? target : "free-auto";
      try {
        const loop = await runVaultToolLoop({
          host: this.vaultToolHost(),
          systemPrompt: SYSTEM_PROMPT,
          prompt,
          context,
          allowPrivate: isPrivate,
          nativeTools: route === "local-npu" || route === "direct",
          onProgress: text => { this.vaultToolStatus = text; this.vaultToolProgress?.(text); },
          chat: async req => {
            if (route === "local-npu") return await this.npuToolChat(req, npuRef);
            if (route === "direct") {
              if (isPrivate) throw new PrivateBlockedError();
              return await this.directToolChat(directTarget, req, directRef);
            }
            return await this.routerToolChat(req, target, isPrivate || route === "router-local", routerRef);
          },
        });
        const via = route === "local-npu" ? "local-npu" : route === "direct" ? "direct" : "router";
        const provider = route === "local-npu" ? "local-npu" : route === "direct" ? directRef.provider : (routerRef.provider || (isPrivate ? "local" : target));
        const model = route === "local-npu" ? npuRef.model : route === "direct" ? directRef.model : routerRef.model;
        for (const p of loop.proposals) this.vaultProposals.push(p);
        const status = progressText({ reads: loop.reads, proposals: loop.proposals });
        this.vaultToolStatus = status;
        return {
          result: loop.result, provider, model, via, isPrivate: isPrivate || route === "router-local",
          durationMs: Date.now() - started, sourcePath,
          proposals: loop.proposals, reads: loop.reads, toolStatus: status,
        };
      } catch (e) {
        lastError = e;
        if (isPrivate) throw e instanceof PrivateOfflineBlockedError ? e : new PrivateOfflineBlockedError(message(e));
        if (routes.indexOf(route) === routes.length - 1) throw e;
        // Nicht privat: nächste Route nur, wenn der PC-Router nicht erreichbar war.
        if (!(e instanceof RouterUnreachableError)) throw e;
      }
    }
    if (isPrivate) throw new PrivateOfflineBlockedError(lastError ? message(lastError) : "");
    throw lastError instanceof Error ? lastError : new Error("Keine Route für Vault-Tools verfügbar.");
  }

  /** Schreibt einen Vorschlag NUR nach ausdrücklicher Bestätigung (✅ Übernehmen). */
  async applyVaultProposal(id: string): Promise<void> {
    const p = this.vaultProposals.find(x => x.id === id);
    if (!p) throw new Error("Vorschlag nicht gefunden.");
    const path = normalizeNotePath(p.path);
    const existing = this.app.vault.getAbstractFileByPath(path);
    const exists = existing instanceof TFile;
    const current = exists ? await this.app.vault.read(existing as TFile) : null;
    const plan = planApprovedWrite(p, { exists, current });
    if (plan.kind === "create") {
      const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (folder) await this.ensureVaultFolders(folder);
      if (this.app.vault.getAbstractFileByPath(path) || (await this.app.vault.adapter.exists(path))) {
        throw new Error("Die Notiz " + path + " existiert inzwischen bereits. Nichts geschrieben.");
      }
      await this.app.vault.create(path, plan.content);
    } else {
      await this.app.vault.modify(existing as TFile, plan.content);
    }
    p.status = "applied";
    new Notice("KI-Zentrale: " + WRITE_ACTION_BADGE[p.action] + " übernommen – " + path);
  }

  discardVaultProposal(id: string): void {
    const p = this.vaultProposals.find(x => x.id === id);
    if (p && p.status === "pending") p.status = "discarded";
  }

  private async ensureVaultFolders(folder: string): Promise<void> {
    let current = "";
    for (const part of folder.split("/").filter(Boolean)) {
      if (part === "." || part === "..") throw new Error("Ungültiger Ordner.");
      current = current ? current + "/" + part : part;
      if (this.app.vault.getAbstractFileByPath(current)) continue;
      try { await this.app.vault.createFolder(current); } catch (e) {
        if (!this.app.vault.getAbstractFileByPath(current)) throw e;
      }
    }
  }

  async togglePrivateOfflineMode(next?: boolean): Promise<boolean> {
    const value = typeof next === "boolean" ? next : !this.settings.privateOfflineMode;
    this.settings.privateOfflineMode = value;
    await this.saveSettings();
    this.refreshSidebarViews();
    new Notice(value
      ? "🔒 #privat-Offline-Modus AKTIV: Alles aus dem rechten Reiter bleibt lokal (S25-NPU / PC-Ollama), nie Cloud."
      : "🔓 #privat-Offline-Modus aus: Standard-Routing aktiv.");
    return value;
  }

  /** Liefert die zuletzt aktive Markdown-Notiz samt aktuellem Inhalt (auch ungespeicherte Editor-Änderungen). */
  async getSidebarNote(): Promise<{ file: TFile; content: string } | null> {
    const active = this.app.workspace.getActiveFile();
    let file: TFile | null = active && active.extension === "md" ? active : null;
    if (!file) {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (view?.file) file = view.file;
    }
    if (!file && this.lastMarkdownFile && this.app.vault.getAbstractFileByPath(this.lastMarkdownFile.path) instanceof TFile) {
      file = this.lastMarkdownFile;
    }
    if (!file) return null;
    let content = await this.app.vault.read(file);
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const v = leaf.view;
      if (v instanceof MarkdownView && v.file?.path === file.path) {
        const val = v.editor?.getValue();
        if (typeof val === "string" && val.length) content = val;
        break;
      }
    }
    return { file, content };
  }

  private collectVaultNotes(): VaultNoteInfo[] {
    return this.app.vault.getMarkdownFiles().map(f => ({ path: f.path, basename: f.basename, mtime: f.stat?.mtime ?? 0 }));
  }


  private async readAdapterText(path: string): Promise<string | null> {
    try {
      if (!(await this.app.vault.adapter.exists(path))) return null;
      return await this.app.vault.adapter.read(path);
    } catch {
      return null;
    }
  }

  async runResojotActionFromCommand(actionId: ResojotActionId): Promise<void> {
    await this.activateSidebarView(true);
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)[0];
    if (leaf?.view instanceof KIZentraleSidebarView) {
      await leaf.view.runResojotAction(actionId);
    }
  }

  async runResojotAction(actionId: ResojotActionId): Promise<{
    result: string;
    provider: string;
    model: string;
    via: "router" | "direct" | "local-npu" | "vault";
    isPrivate: boolean;
    durationMs: number;
    sourcePath: string;
    proposals?: WriteProposal[];
    toolStatus?: string;
  }> {
    if (!resojotActionsVisible(this.settings.resojotIntegrationEnabled)) {
      throw new Error("Resojot-Skill-Aktionen sind in den KI-Zentrale-Einstellungen ausgeschaltet.");
    }
    const action = getResojotAction(actionId);
    const started = Date.now();
    if (action.id === "status-terms") {
      const manifestRaw = await this.readAdapterText(RESOJOT_MANIFEST_PATH);
      const communityRaw = await this.readAdapterText(RESOJOT_COMMUNITY_PLUGINS_PATH);
      const status = describeResojotStatus({ manifestRaw, communityRaw, isMobile: Platform.isMobile });
      const files = this.app.vault.getMarkdownFiles();
      const notes: { path: string; content: string }[] = [];
      for (const file of files) {
        if (notes.length > 400) break;
        const content = await this.app.vault.cachedRead(file);
        notes.push({ path: file.path, content });
      }
      const transcripts = findTranscriptNotes(notes);
      const active = await this.getSidebarNote();
      const terms = active ? suggestTerminology(active.content) : [];
      return {
        result: formatResojotStatusReport({
          status,
          transcripts,
          terms,
          activeNotePath: active?.file.path,
        }),
        provider: "vault",
        model: "",
        via: "vault",
        isPrivate: true,
        durationMs: Date.now() - started,
        sourcePath: active?.file.path ?? "",
      };
    }

    const note = await this.getSidebarNote();
    if (!note) throw new Error("Bitte zuerst eine Transkript-Notiz öffnen, bevor „" + action.label + "“ gestartet wird.");
    if (!note.content.trim()) throw new Error("Die Notiz " + note.file.path + " ist leer.");
    const notePrivate = isPrivateNote(note.file.path, note.content) || this.settings.privateOfflineMode;
    const route = selectResojotPolishRoute({
      preferLocal: this.settings.resojotPreferLocalNpu,
      notePrivate,
      npuEnabled: this.settings.localNpuEnabled,
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
    });
    if (route === "blocked") {
      throw new PrivateOfflineBlockedError("Resojot-Aufbereitung bleibt lokal und braucht die aktive S25-NPU (MobiInfer) oder am PC den lokalen Router.");
    }
    const prompt = buildResojotPolishPrompt({
      notePath: note.file.path,
      content: note.content,
      looksLikeTranscript: !!classifyTranscriptNote(note.file.path, note.content),
    });
    const forceLocal = route === "local";
    const res = await this.runSidebarChat(prompt, false, forceLocal, { path: note.file.path, content: note.content });
    return { ...res, result: stripOuterCodeFence(res.result) };
  }

  async runLocalSkillFromCommand(skillId: LocalSkillId): Promise<void> {
    await this.activateSidebarView(true);
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)[0];
    if (leaf?.view instanceof KIZentraleSidebarView) {
      await leaf.view.runLocalSkill(skillId);
    }
  }

  async runLocalSkill(skillId: LocalSkillId) {
    const skill = getLocalSkill(skillId);
    const route = selectLocalSkillRoute({
      npuEnabled: this.settings.localNpuEnabled,
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
    });
    if (route === "blocked") {
      throw new PrivateOfflineBlockedError("Lokale NPU-Skills benötigen die aktive lokale S25-NPU (MobiInfer).");
    }
    let activeNote: { path: string; content: string } | undefined;
    if (skill.needsActiveNote) {
      const n = await this.getSidebarNote();
      if (!n) throw new Error("Bitte zuerst eine Notiz öffnen, bevor „" + skill.label + "“ gestartet wird.");
      activeNote = { path: n.file.path, content: n.content };
    }
    const prompt = buildLocalSkillPrompt(skillId, { activeNotePath: activeNote?.path });
    return await this.runSidebarChatWithVaultTools(prompt, skill.needsActiveNote, true, activeNote);
  }

  /** v1.8.0: Lädt alle eigenen NPU-Skills (.md) aus dem konfigurierten Ordner (Standard: Vorlagen/NPU-Skills). */
  async loadCustomSkills(): Promise<CustomNpuSkill[]> {
    const folder = (this.settings.customSkillsFolder || DEFAULT_CUSTOM_SKILLS_FOLDER)
      .trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!folder) return [];
    const prefix = folder.toLowerCase() + "/";
    const candidates = this.app.vault.getMarkdownFiles().filter(f => f.path.toLowerCase().startsWith(prefix));
    const files: { path: string; content: string }[] = [];
    for (const f of candidates) {
      const content = await this.app.vault.cachedRead(f);
      files.push({ path: f.path, content });
    }
    return collectCustomSkills(files, folder);
  }

  /** v1.8.0: Führt einen eigenen dynamischen NPU-Skill aus Vorlagen/NPU-Skills/ aus. */
  async runCustomSkill(selected: CustomNpuSkill) {
    const skill = (await this.loadCustomSkills()).find(s => s.path === selected.path);
    if (!skill) throw new Error("Dieser eigene NPU-Skill existiert nicht mehr. Bitte die Skill-Liste aktualisieren.");
    const active = await this.getSidebarNote();
    if (skill.needsActiveNote && !active) {
      throw new Error("Bitte zuerst eine Notiz öffnen, bevor „" + skill.icon + " " + skill.title + "“ gestartet wird.");
    }
    const notePrivate = (active ? isPrivateNote(active.file.path, active.content) : false) || isPrivateNote(skill.path, skill.template);
    const route = selectCustomSkillRoute({
      skillLocalOnly: skill.localOnly,
      notePrivate,
      privateOfflineMode: this.settings.privateOfflineMode,
      npuEnabled: this.settings.localNpuEnabled,
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
    });
    if (route === "blocked") {
      throw new PrivateOfflineBlockedError("Dieser eigene NPU-Skill bleibt lokal und benötigt die aktive S25-NPU (MobiInfer) oder am PC den lokalen Router.");
    }
    const prompt = renderCustomSkillPrompt(skill, {
      activeNote: active?.content,
      activeTitle: active?.file.basename,
      activePath: active?.file.path,
      dateIso: localDate(),
    });
    const forceLocal = route === "local";
    const noteHint = active ? { path: active.file.path, content: active.content } : undefined;
    if (skill.mode === "proposal") {
      return await this.runSidebarChatWithVaultTools(prompt, false, forceLocal, noteHint);
    }
    return await this.runSidebarChat(prompt, false, forceLocal, noteHint, true);
  }

  async runWeeklyReviewFromCommand(): Promise<void> {
    await this.activateSidebarView(true);
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)[0];
    if (leaf?.view instanceof KIZentraleSidebarView) {
      await leaf.view.runWeeklyReview();
    }
  }

  /** v1.8.0: 🗓️ Wochenrückblick über die letzten 7 Tage aus Tagesnotizen/ (strikt lokal, rein lesend). */
  async runWeeklyReview() {
    const route = selectWeeklyReviewRoute({
      npuEnabled: this.settings.localNpuEnabled,
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
    });
    if (route === "blocked") {
      throw new PrivateOfflineBlockedError("Der Wochenrückblick bleibt strikt lokal und benötigt die aktive S25-NPU (MobiInfer) oder am PC den lokalen Router.");
    }
    const folder = (this.settings.dailyNotesFolder || DEFAULT_DAILY_NOTES_FOLDER)
      .trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const prefix = folder ? folder.toLowerCase() + "/" : "";
    const today = localDate();
    const mdFiles = this.app.vault.getMarkdownFiles().filter(f => !prefix || f.path.toLowerCase().startsWith(prefix));
    const rawFiles: { path: string; content: string }[] = [];
    for (const f of mdFiles) {
      // Nur die letzten 7 Tage einlesen, unabhängig von der Größe des Tagesnotiz-Ordners.
      const candidate = selectWeeklyDailyNotes([{ path: f.path, content: "x" }], { folder, todayIso: today, days: 7 });
      if (candidate.length === 0) continue;
      const content = await this.app.vault.cachedRead(f);
      rawFiles.push({ path: f.path, content });
    }
    const dailyNotes = selectWeeklyDailyNotes(rawFiles, { folder, todayIso: today, days: 7 });
    if (dailyNotes.length === 0) {
      throw new Error("Keine Tagesnotizen der letzten 7 Tage im Ordner „" + (folder || "Vault") + "“ gefunden (Format YYYY-MM-DD.md).");
    }
    const prompt = buildWeeklyReviewPrompt(dailyNotes, { todayIso: today });
    const res = await this.runSidebarChat(prompt, false, true, undefined, true);
    return { ...res, result: stripOuterCodeFence(res.result), noteCount: dailyNotes.length };
  }

  async runOrphanRadarFromCommand(): Promise<void> {
    await this.activateSidebarView(true);
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)[0];
    if (leaf?.view instanceof KIZentraleSidebarView) {
      await leaf.view.runOrphanRadar();
    }
  }

  /** v1.8.0: 🕸️ Graph-Waisen-Radar (findet 0-Link-Notizen und erzeugt lokale [[Wikilink]]-Vorschläge, rein lesend). */
  async runOrphanRadar(): Promise<{
    result: string;
    provider: string;
    model: string;
    via: "router" | "direct" | "local-npu" | "vault";
    isPrivate: boolean;
    durationMs: number;
    sourcePath: string;
    orphanCount: number;
  }> {
    const started = Date.now();
    const route = selectOrphanRadarRoute({
      npuEnabled: this.settings.localNpuEnabled,
      executionMode: this.settings.executionMode,
      isMobile: Platform.isMobile,
    });
    if (route === "blocked") {
      throw new PrivateOfflineBlockedError("Das Graph-Waisen-Radar bleibt strikt lokal und benötigt die aktive S25-NPU (MobiInfer) oder am PC den lokalen Router.");
    }
    const mdFiles = this.app.vault.getMarkdownFiles();
    const notes: { path: string; basename: string; content: string }[] = [];
    for (const f of mdFiles) {
      const content = await this.app.vault.cachedRead(f);
      notes.push({ path: f.path, basename: f.basename, content });
    }
    const excluded = [...DEFAULT_EXCLUDED_ORPHAN_FOLDERS, this.settings.customSkillsFolder, this.settings.runsFolder, this.app.vault.configDir];
    const resolved = this.app.metadataCache.resolvedLinks ?? {};
    const known = new Set(notes.map(n => n.path));
    const indexedLinks = Object.entries(resolved).flatMap(([source, targets]) =>
      Object.entries(targets ?? {}).filter(([target, count]) => count > 0 && known.has(source) && known.has(target))
        .map(([target]) => ({ source, target })));
    const analysis = analyzeVaultOrphans(notes, { excludedFolders: excluded, indexedLinks });
    if (analysis.orphans.length === 0) {
      return {
        result: formatOrphanRadarSummary(analysis),
        provider: "vault",
        model: "",
        via: "vault",
        isPrivate: true,
        durationMs: Date.now() - started,
        sourcePath: "",
        orphanCount: 0,
      };
    }
    const prompt = buildOrphanRadarPrompt(analysis);
    const res = await this.runSidebarChat(prompt, false, true, undefined, true);
    return {
      ...res,
      result: stripOuterCodeFence(res.result),
      orphanCount: analysis.orphans.length,
    };
  }

  async runSidebarActionFromCommand(kind: "graph" | "next"): Promise<void> {
    await this.activateSidebarView(true);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_KI_ZENTRALE)) {
      const view = leaf.view;
      if (view instanceof KIZentraleSidebarView) {
        await view.runAction(kind);
        return;
      }
    }
  }

  /** Führt ✨ Graph-Aufbereitung oder 🎯 Nächste Schritte für die aktive Notiz aus. */
  async runNoteAction(kind: "graph" | "next"): Promise<{
    kind: "graph" | "next";
    result: string;
    provider: string;
    model: string;
    via: "router" | "direct" | "local-npu";
    isPrivate: boolean;
    durationMs: number;
    sourcePath: string;
    originalContent: string;
    noteTitle: string;
    proposals?: WriteProposal[];
    toolStatus?: string;
  }> {
    const noteInfo = await this.getSidebarNote();
    if (!noteInfo) throw new Error("Keine aktive Markdown-Notiz gefunden. Bitte zuerst eine Notiz öffnen.");
    const { file, content } = noteInfo;
    if (!content.trim()) throw new Error("Die Notiz " + file.path + " ist leer.");
    let prompt: string;
    let titles: string[] = [];
    if (kind === "graph") {
      titles = selectGraphNoteTitles(this.collectVaultNotes(), file.path, content, GRAPH_TITLE_LIMIT);
      prompt = buildGraphPrompt(file.basename, content, titles);
    } else {
      prompt = buildNextStepsPrompt(file.basename, content);
    }
    // Kontext ist bereits im Prompt enthalten -> kein zusätzlicher Notiz-Kontext.
    const res = await this.runSidebarChat(prompt, false, false, { path: file.path, content });
    let result = stripOuterCodeFence(res.result);
    if (kind === "graph") {
      result = removeUnknownWikilinks(result, titles, file.basename);
      result = sanitizeGraphResult(result, content, file.path);
    }
    return { kind, ...res, result, sourcePath: file.path, originalContent: content, noteTitle: file.basename };
  }

  /** Schreibt nur, wenn die Notiz seit dem KI-Lauf nicht verändert wurde. */
  private async guardUnchanged(file: TFile, original: string): Promise<string> {
    const current = await this.app.vault.read(file);
    if (current !== original) {
      const latest = await this.getSidebarNote();
      if (!(latest && latest.file.path === file.path && latest.content === original)) {
        throw new Error("Die Notiz " + file.path + " wurde seit dem KI-Lauf geändert. Bitte die Aktion erneut ausführen.");
      }
    }
    return current;
  }

  async replaceNoteWithResult(path: string, original: string, result: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) throw new Error("Notiz nicht gefunden: " + path);
    await this.guardUnchanged(f, original);
    await this.app.vault.modify(f, result.endsWith("\n") ? result : result + "\n");
    new Notice("KI-Zentrale: Aufbereitete Fassung in " + path + " übernommen.");
  }

  async appendResultToNote(path: string, result: string, underNextSteps: boolean): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) throw new Error("Notiz nicht gefunden: " + path);
    await this.app.vault.process(f, data => underNextSteps ? appendUnderHeading(data, result, NEXT_STEPS_HEADING) : appendToNote(data, result));
    new Notice("KI-Zentrale: Ergebnis unten an " + path + " angehängt.");
  }

  async saveSidebarResultAsNote(
    prompt: string,
    res: { result: string; provider: string; model: string; via: string; isPrivate: boolean; sourcePath: string },
  ): Promise<TFile> {
    const runs = cleanFolder(this.settings.runsFolder);
    const folder = res.isPrivate ? "80_Private/" + (isPrivatePath(runs) ? "30_Runs" : runs) : runs;
    const sourceLinks = res.sourcePath ? "[[" + res.sourcePath.replace(/\.md$/, "") + "]]" : "";
    const meta: Record<string, unknown> = {
      type: "run",
      id: newId(prompt),
      status: "review",
      agent: res.provider,
      provider: res.provider,
      via: res.via,
      model: res.model,
      isPrivate: res.isPrivate,
      created: new Date().toISOString(),
      project: "[[20_Projects/Obsidian-KI-Zentrale]]",
      tags: res.isPrivate ? ["ergebnis", "privat"] : ["ergebnis"],
    };
    const body = "# " + prompt.split(/\r?\n/)[0].replace(/^#+\s*/, "").slice(0, 100) +
      "\n\n## Auftrag\n" + prompt +
      "\n\n## Ergebnis\n" + res.result +
      (sourceLinks ? "\n\n---\nQuelle: " + sourceLinks : "");
    const created = await this.createNote(folder, newId("ergebnis-" + res.provider), note(meta, body));
    await this.app.workspace.getLeaf(false).openFile(created);
    new Notice("KI-Zentrale: Antwort gespeichert unter " + created.path);
    return created;
  }

  private async executeDirect(file: TFile, task: RunRequest): Promise<RunResponse> {
    const isPrivate = await this.recheckPrivate(file, task);
    const target = task.provider ?? task.agent;
    if (shouldRouteToLocalNpu(this.localNpuConfig(), isPrivate, target, "direct", false)) {
      return await this.executeLocalNpu(task, isPrivate);
    }
    if (isPrivate || task.agent === "local") {
      if (task.agent === "local" && !isPrivate) {
        throw new Error("Der lokale Agent (Ollama) läuft nur über den PC-Router. Auf dem Handy bitte die S25-NPU (MobiInfer) einschalten.");
      }
      throw new PrivateBlockedError();
    }
    const direct = await runDirect(target, task.prompt, task.context, isPrivate, this.directConfig(), this.httpPost, task.model);
    return {
      status: "review",
      agent: direct.provider,
      requestedAgent: task.agent,
      provider: direct.provider,
      model: direct.model,
      isPrivate: false,
      result: direct.result,
      sources: [],
      via: "direct",
    };
  }

  private async execute(task: RunRequest, file?: TFile): Promise<RunResponse> {
    const mode = this.settings.executionMode;
    const taskFile = file;
    const target = task.provider ?? task.agent;
    const isPrivate = taskFile ? await this.recheckPrivate(taskFile, task) : task.isPrivate;

    if (shouldRouteToLocalNpu(this.localNpuConfig(), isPrivate, target, mode, false)) {
      return await this.executeLocalNpu(task, isPrivate);
    }
    if (mode === "direct") {
      if (!taskFile) throw new Error("Auftragsnotiz nicht gefunden.");
      return await this.executeDirect(taskFile, task);
    }
    try {
      return await this.trackedRouter(task, "router", task.prompt);
    } catch (e) {
      if (mode !== "auto" || !(e instanceof RouterUnreachableError)) throw e;
      if (shouldRouteToLocalNpu(this.localNpuConfig(), isPrivate, target, mode, true)) {
        new Notice("KI-Zentrale: PC-Router nicht erreichbar – nutze lokale S25-NPU (MobiInfer).");
        return await this.executeLocalNpu(task, isPrivate);
      }
      if (!taskFile) throw e;
      if (target === "local" || isPrivate) {
        if (isPrivate) throw new PrivateBlockedError();
        throw new Error("Der PC-Router ist nicht erreichbar. Der lokale Agent (Ollama) läuft nur über den PC; auf dem Handy bitte die S25-NPU (MobiInfer) aktivieren.");
      }
      new Notice("KI-Zentrale: PC-Router nicht erreichbar – weiche auf Direkt-Modus (Gratis-APIs) aus.");
      // Klassische Cloud-Agenten (Claude, ChatGPT …) haben im Direkt-Modus keinen Schlüssel:
      // dann die Gratis-Kette free-auto verwenden.
      const directTarget = target === "free-auto" || isFreeProviderId(target) ? target : "free-auto";
      return await this.executeDirect(taskFile, { ...task, provider: directTarget });
    }
  }

  private async approve(file: TFile): Promise<void> {
    try {
      await this.app.fileManager.processFrontMatter(file, fm => { fm.status = "done"; });
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      const parsed = splitNote(await this.app.vault.read(file)).meta;
      const taskLink = parsed.task ?? fm?.task;
      const target = typeof taskLink === "string" ? /^\[\[([^\]|#]+)/.exec(taskLink)?.[1] : undefined;
      if (target) {
        const task = this.app.vault.getAbstractFileByPath(target.endsWith(".md") ? target : target + ".md");
        if (task instanceof TFile) {
          const taskMeta = splitNote(await this.app.vault.read(task)).meta;
          if (taskMeta.type === "task") {
            await this.app.fileManager.processFrontMatter(task, f => { f.status = "done"; });
          }
        }
      }
      new Notice("KI-Zentrale: Als erledigt markiert.");
    } catch (e) {
      new Notice("KI-Zentrale: " + message(e));
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Lädt freepool.json live und speichert den Katalog lokal in den Plugin-Daten. */
  async refreshCatalog(notify: boolean): Promise<UsefreeCatalog | null> {
    try {
      const res = await requestUrl({ url: FREEPOOL_URL, method: "GET", throw: false });
      if (res.status < 200 || res.status >= 300) throw new Error("HTTP " + res.status);
      let data: unknown;
      try { data = JSON.parse(res.text); } catch { throw new Error("Antwort ist kein gültiges JSON."); }
      const catalog = parseFreepool(data, new Date().toISOString());
      this.settings.catalogCache = catalog;
      setActiveCatalog(catalog);
      await this.saveSettings();
      if (notify) {
        const k = catalog.counts;
        new Notice("KI-Zentrale: usefree.space-Katalog aktualisiert – " + k.openAiCompatibleProviders + " OpenAI-kompatible Anbieter, " +
          k.openAiCompatibleChatModels + " Chat-Modelle (gesamt " + k.freepoolProviders + " Anbieter / " + k.freepoolModels + " Modelle, davon " +
          k.nonOpenAiProviders + " nicht OpenAI-kompatibel).", 10000);
      }
      return catalog;
    } catch (e) {
      if (notify) new Notice("KI-Zentrale: Katalog konnte nicht aktualisiert werden: " + message(e) + " – bisheriger Katalog bleibt aktiv.", 10000);
      return null;
    }
  }

  async resetCatalog(): Promise<void> {
    this.settings.catalogCache = null;
    setActiveCatalog(EMBEDDED_CATALOG);
    await this.saveSettings();
  }
}


class KIZentraleSidebarView extends ItemView {
  private npuCardEl: HTMLElement | null = null;
  private switchBtnEl: HTMLButtonElement | null = null;
  private pillEl: HTMLElement | null = null;
  private subEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private resultHostEl: HTMLElement | null = null;
  private sendBtnEl: HTMLButtonElement | null = null;
  private promptEl: HTMLTextAreaElement | null = null;
  private useContext = true;
  private forcePrivate = false;
  private busy = false;
  private privateBtnEl: HTMLButtonElement | null = null;
  private privateHintEl: HTMLElement | null = null;
  private actionBtnEls: HTMLButtonElement[] = [];
  private customSkillsHostEl: HTMLElement | null = null;
  private loadedCustomSkillsFolder = "";
  private customSkillsLoadId = 0;
  private customSkillBtnEls: HTMLButtonElement[] = [];
  private noteLabelEl: HTMLElement | null = null;
  private fileWatchRegistered = false;
  private vaultBtnEl: HTMLButtonElement | null = null;
  private vaultHintEl: HTMLElement | null = null;
  private toolStatusEl: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: KIZentralePlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_KI_ZENTRALE;
  }

  getDisplayText(): string {
    return "KI-Zentrale";
  }

  getIcon(): string {
    return "cpu";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  syncState(): void {
    if (this.customSkillsHostEl && this.loadedCustomSkillsFolder !== this.plugin.settings.customSkillsFolder) {
      void this.reloadCustomSkills(false);
    }
    const on = this.plugin.settings.localNpuEnabled;
    if (this.npuCardEl) this.npuCardEl.toggleClass("is-active", on);
    if (this.switchBtnEl) {
      this.switchBtnEl.toggleClass("is-on", on);
      this.switchBtnEl.setAttr("aria-checked", on ? "true" : "false");
    }
    if (this.subEl) {
      const m = this.plugin.settings.localNpuModel.trim();
      this.subEl.setText(this.plugin.settings.localNpuUrl + (m ? " · " + m : " · Auto (/v1/models)"));
    }
    const priv = this.plugin.settings.privateOfflineMode;
    if (this.privateBtnEl) {
      this.privateBtnEl.toggleClass("is-on", priv);
      this.privateBtnEl.setAttr("aria-pressed", priv ? "true" : "false");
      this.privateBtnEl.setText(priv ? "🔒 #privat (nur NPU): AN" : "🔒 #privat (nur NPU)");
    }
    const vt = this.plugin.settings.vaultToolsEnabled;
    if (this.vaultBtnEl) {
      this.vaultBtnEl.toggleClass("is-on", vt);
      this.vaultBtnEl.setAttr("aria-pressed", vt ? "true" : "false");
      this.vaultBtnEl.setText(vt ? "🧰 Vault-Tools (Lesen & Schreiben): AN" : "🧰 Vault-Tools (Lesen & Schreiben): AUS");
    }
    if (this.vaultHintEl) {
      this.vaultHintEl.setText(vt
        ? "Die KI darf Notizen auflisten, suchen und lesen (max. 4 Werkzeug-Runden). Änderungen erscheinen als Vorschau und werden erst nach ✅ Übernehmen geschrieben."
        : "Vault-Tools aus: Die KI arbeitet nur mit dem mitgegebenen Notiz-Kontext.");
    }
    if (this.privateHintEl) {
      this.privateHintEl.setText(priv
        ? "Offline-Modus aktiv: Alle Anfragen bleiben lokal (S25-NPU bzw. PC-Ollama) – niemals Cloud."
        : "Private Notizen (#privat / 80_Private) bleiben immer lokal – niemals Cloud.");
    }
    void this.updateNoteLabel();
    if (this.pillEl) {
      this.pillEl.toggleClass("is-active", on);
      this.pillEl.setText(
        on
          ? "⚡ Ziel: Lokale S25-NPU (100% offline)"
          : "🌐 Ziel: " + this.plugin.settings.defaultAgent + " (" + this.plugin.settings.executionMode + ")",
      );
    }
  }

  private setStatus(text: string, state: "idle" | "ok" | "err"): void {
    if (!this.statusEl) return;
    this.statusEl.style.display = text ? "block" : "none";
    this.statusEl.setText(text);
    this.statusEl.removeClass("is-ok", "is-err");
    if (state === "ok") this.statusEl.addClass("is-ok");
    if (state === "err") this.statusEl.addClass("is-err");
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const root = contentEl.createDiv({ cls: "ki-zentrale-sidebar" });

    // Header
    const header = root.createDiv({ cls: "ki-zentrale-header" });
    header.createEl("h4", { cls: "ki-zentrale-title", text: "⚡ KI-Zentrale" });

    // v1.9.0: 1-Klick Schnellstart für Multi-KI Chatfenster & Live-Dashboard
    const quickBar = root.createDiv({ cls: "ki-z-quick-launch" });
    const openChatBtn = quickBar.createEl("button", {
      cls: "mod-cta ki-z-quick-btn",
      text: "💬 Multi-KI Chat",
      attr: { type: "button", title: "Einheitliches Multi-KI Chatfenster öffnen" },
    });
    openChatBtn.addEventListener("click", () => {
      void this.plugin.activateMultiAiChatView(true);
    });
    const openDashBtn = quickBar.createEl("button", {
      cls: "ki-z-quick-btn",
      text: "📊 Live-Dashboard",
      attr: { type: "button", title: "Laufende NPU- & Chat-Prozesse anzeigen" },
    });
    openDashBtn.addEventListener("click", () => {
      void this.plugin.activateLiveDashboardView(true);
    });
    const openPluginsBtn = quickBar.createEl("button", {
      cls: "ki-z-quick-btn",
      text: "🧩 Plugins",
      attr: { type: "button", title: "On-Demand Plugin-Schaltzentrale öffnen" },
    });
    openPluginsBtn.addEventListener("click", () => {
      this.plugin.openPluginSwitcherModal();
    });

    // S25 NPU (MobiInfer) Switch Card
    const card = root.createDiv({ cls: "ki-zentrale-npu-card" });
    this.npuCardEl = card;

    const row = card.createDiv({ cls: "ki-zentrale-npu-row" });
    const labelBox = row.createDiv({ cls: "ki-zentrale-npu-label" });
    labelBox.createDiv({ cls: "ki-zentrale-npu-name", text: "⚡ S25 NPU (MobiInfer)" });
    this.subEl = labelBox.createDiv({ cls: "ki-zentrale-npu-sub" });

    const sw = row.createEl("button", {
      cls: "ki-zentrale-switch",
      attr: { type: "button", role: "switch", "aria-label": "S25 NPU (MobiInfer) ein- oder ausschalten" },
    });
    sw.createSpan({ cls: "ki-zentrale-switch-knob" });
    sw.addEventListener("click", () => {
      void this.plugin.toggleLocalNpu();
    });
    this.switchBtnEl = sw;

    this.pillEl = card.createDiv({ cls: "ki-zentrale-pill" });

    const actions = card.createDiv({ cls: "ki-zentrale-npu-actions" });
    const testBtn = actions.createEl("button", { text: "⚡ NPU testen", attr: { type: "button" } });
    testBtn.addEventListener("click", async () => {
      testBtn.disabled = true;
      this.setStatus("Prüfe " + this.plugin.settings.localNpuUrl + "/models …", "idle");
      try {
        const st = await this.plugin.checkLocalNpuStatus(false);
        this.setStatus(formatLocalNpuStatusBadge(st), st.ok ? "ok" : "err");
      } finally {
        testBtn.disabled = false;
      }
    });

    const settingsBtn = actions.createEl("button", { text: "Einstellungen", attr: { type: "button" } });
    settingsBtn.addEventListener("click", () => {
      void this.plugin.openPluginSettings();
    });

    this.statusEl = card.createDiv({ cls: "ki-zentrale-status" });
    this.statusEl.style.display = "none";

    // Direkt-Chat / Auftrag Box
    const chatBox = root.createDiv({ cls: "ki-zentrale-chat-box" });
    const toggles = chatBox.createDiv({ cls: "ki-zentrale-toggles" });

    const ctxLabel = toggles.createEl("label");
    const ctxCb = ctxLabel.createEl("input", { attr: { type: "checkbox" } });
    ctxCb.checked = this.useContext;
    ctxCb.addEventListener("change", () => { this.useContext = ctxCb.checked; });
    ctxLabel.createSpan({ text: "Notiz als Kontext" });

    const privLabel = toggles.createEl("label");
    const privCb = privLabel.createEl("input", { attr: { type: "checkbox" } });
    privCb.checked = this.forcePrivate;
    privCb.addEventListener("change", () => { this.forcePrivate = privCb.checked; });
    privLabel.createSpan({ text: "#privat" });

    const area = chatBox.createEl("textarea", {
      cls: "ki-zentrale-textarea",
      attr: { placeholder: "Frage oder Auftrag eingeben … (Strg+Enter zum Senden)" },
    });
    area.addEventListener("keydown", ev => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
        ev.preventDefault();
        void this.handleSend();
      }
    });
    this.promptEl = area;

    const sendRow = chatBox.createDiv({ cls: "ki-zentrale-send-row" });
    const sendBtn = sendRow.createEl("button", {
      cls: "mod-cta ki-zentrale-send-primary",
      text: "Senden",
      attr: { type: "button" },
    });
    sendBtn.addEventListener("click", () => { void this.handleSend(); });
    this.sendBtnEl = sendBtn;

    const modalBtn = sendRow.createEl("button", {
      text: "Auftrag-Dialog",
      attr: { type: "button" },
    });
    modalBtn.addEventListener("click", () => {
      void (this.plugin as any).openComposer();
    });

    // v1.4.0: 3 lokale NPU-Smart-Aktionen
    const smart = root.createDiv({ cls: "ki-zentrale-smart-card" });
    smart.createDiv({ cls: "ki-zentrale-smart-title", text: "Lokale Smart-Aktionen" });
    this.noteLabelEl = smart.createDiv({ cls: "ki-zentrale-smart-note" });

    const privBtn = smart.createEl("button", {
      cls: "ki-zentrale-private-btn",
      attr: { type: "button", "aria-pressed": "false" },
    });
    privBtn.addEventListener("click", () => { void this.plugin.togglePrivateOfflineMode(); });
    this.privateBtnEl = privBtn;
    this.privateHintEl = smart.createDiv({ cls: "ki-zentrale-smart-hint" });

    // v1.5.0: 🧰 Vault-Tools (Lesen & Schreiben)
    const vaultBtn = smart.createEl("button", {
      cls: "ki-zentrale-vault-btn",
      attr: { type: "button", "aria-pressed": "true" },
    });
    vaultBtn.addEventListener("click", () => { void this.plugin.toggleVaultTools(); });
    this.vaultBtnEl = vaultBtn;
    this.vaultHintEl = smart.createDiv({ cls: "ki-zentrale-smart-hint" });

    const smartRow = smart.createDiv({ cls: "ki-zentrale-smart-actions" });
    const graphBtn = smartRow.createEl("button", { text: "✨ Für Graph aufbereiten", attr: { type: "button" } });
    graphBtn.addEventListener("click", () => { void this.runAction("graph"); });
    const nextBtn = smartRow.createEl("button", { text: "🎯 Nächste Schritte", attr: { type: "button" } });
    nextBtn.addEventListener("click", () => { void this.runAction("next"); });

    // v1.6.0: ⚡ Lokale NPU-Skills (Vault-Tools + lokale NPU, #privat-sicher)
    smart.createDiv({ cls: "ki-zentrale-skills-title", text: "⚡ Lokale NPU-Skills" });
    const skillsRow = smart.createDiv({ cls: "ki-zentrale-skills-actions" });
    const skillBtns: HTMLButtonElement[] = [];
    for (const sk of LOCAL_NPU_SKILLS) {
      const b = skillsRow.createEl("button", {
        text: sk.label,
        attr: { type: "button", title: sk.description },
      });
      b.addEventListener("click", () => { void this.runLocalSkill(sk.id); });
      skillBtns.push(b);
    }

    const weeklyBtn = skillsRow.createEl("button", {
      text: "🗓️ Wochenrückblick (Lokal)",
      attr: { type: "button", title: "Fasst die letzten 7 Tage aus Tagesnotizen/ lokal auf der NPU zusammen (rein lesend)." },
    });
    weeklyBtn.addEventListener("click", () => { void this.runWeeklyReview(); });
    skillBtns.push(weeklyBtn);

    const orphanBtn = skillsRow.createEl("button", {
      text: "🕸️ Waisen-Radar (Lokal)",
      attr: { type: "button", title: "Findet isolierte Notizen ohne Links und schlägt passende [[Wikilinks]] vor (rein lesend)." },
    });
    orphanBtn.addEventListener("click", () => { void this.runOrphanRadar(); });
    skillBtns.push(orphanBtn);

    // v1.8.0: 🧩 Eigene dynamische NPU-Skills aus Vorlagen/NPU-Skills/
    const customHead = smart.createDiv({ cls: "ki-zentrale-custom-skills-head" });
    customHead.createSpan({ cls: "ki-zentrale-skills-title", text: "🧩 Eigene NPU-Skills" });
    const reloadSkillsBtn = customHead.createEl("button", {
      text: "↻",
      cls: "ki-zentrale-mini-btn",
      attr: { type: "button", title: "Eigene Skills aus " + this.plugin.settings.customSkillsFolder + " neu laden" },
    });
    reloadSkillsBtn.addEventListener("click", () => { void this.reloadCustomSkills(true); });
    this.customSkillsHostEl = smart.createDiv({ cls: "ki-zentrale-skills-actions" });
    void this.reloadCustomSkills(false);

    // v1.7.0: Resojot-Skill (Vault-Aktionen, auch mobil ohne Obsidian-CLI)
    if (resojotActionsVisible(this.plugin.settings.resojotIntegrationEnabled)) {
      smart.createDiv({ cls: "ki-zentrale-skills-title", text: "🎙️ Resojot-Skill" });
      const resojotRow = smart.createDiv({ cls: "ki-zentrale-skills-actions" });
      for (const action of RESOJOT_SKILL_ACTIONS) {
        const b = resojotRow.createEl("button", {
          text: action.label,
          attr: { type: "button", title: action.description },
        });
        b.addEventListener("click", () => { void this.runResojotAction(action.id); });
        skillBtns.push(b);
      }
    }

    this.actionBtnEls = [graphBtn, nextBtn, ...skillBtns];

    this.toolStatusEl = root.createDiv({ cls: "ki-zentrale-tool-status" });
    this.toolStatusEl.style.display = "none";

    this.resultHostEl = root.createDiv();

    if (!this.fileWatchRegistered) {
      this.fileWatchRegistered = true;
      this.registerEvent(this.app.workspace.on("file-open", () => { void this.updateNoteLabel(); }));
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => { void this.updateNoteLabel(); }));
    }
    this.syncState();
  }

  private async updateNoteLabel(): Promise<void> {
    if (!this.noteLabelEl) return;
    try {
      const n = await this.plugin.getSidebarNote();
      if (!n) {
        this.noteLabelEl.setText("Aktive Notiz: –");
        return;
      }
      const priv = isPrivateNote(n.file.path, n.content);
      this.noteLabelEl.setText("Aktive Notiz: " + n.file.basename + (priv ? " · 🔒 #privat" : ""));
    } catch {
      this.noteLabelEl.setText("Aktive Notiz: –");
    }
  }

  private setActionsDisabled(disabled: boolean): void {
    for (const b of this.actionBtnEls) b.disabled = disabled;
    for (const b of this.customSkillBtnEls) b.disabled = disabled;
    if (this.sendBtnEl) this.sendBtnEl.disabled = disabled;
  }

  async runAction(kind: "graph" | "next"): Promise<void> {
    if (this.busy || !this.resultHostEl) return;
    this.busy = true;
    this.setActionsDisabled(true);
    const label = kind === "graph" ? "✨ Für Graph aufbereiten" : "🎯 Nächste Schritte";
    this.resultHostEl.empty();
    this.setStatus(label + ": KI arbeitet …", "idle");
    try {
      const res = await this.plugin.runNoteAction(kind);
      this.setStatus("", "idle");
      this.renderActionResult(res);
      this.renderVaultToolOutcome(res.proposals ?? [], res.toolStatus ?? "");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 12000);
    } finally {
      this.busy = false;
      this.setActionsDisabled(false);
      void this.updateNoteLabel();
    }
  }

  private renderActionResult(res: Awaited<ReturnType<KIZentralePlugin["runNoteAction"]>>): void {
    if (!this.resultHostEl) return;
    this.resultHostEl.empty();
    const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
    const sec = (res.durationMs / 1000).toFixed(1);
    box.createDiv({
      cls: "ki-zentrale-result-meta",
      text: (res.kind === "graph" ? "✨ Für Graph aufbereiten" : "🎯 Nächste Schritte") + " · " + res.noteTitle + " · " +
        (res.via === "local-npu" ? "⚡ S25 NPU" : res.provider) + (res.model ? " · " + res.model : "") +
        " · " + sec + " s" + (res.isPrivate ? " · 🔒 #privat (nur lokal)" : ""),
    });
    box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });
    if (res.kind === "graph") {
      box.createDiv({
        cls: "ki-zentrale-result-hint",
        text: "Bitte prüfen: „In aktive Notiz übernehmen“ ersetzt den Inhalt von „" + res.noteTitle + "“.",
      });
    }
    const act = box.createDiv({ cls: "ki-zentrale-result-actions" });

    if (res.kind === "graph") {
      const applyBtn = act.createEl("button", { cls: "mod-cta", text: "In aktive Notiz übernehmen", attr: { type: "button" } });
      applyBtn.addEventListener("click", () => {
        new ConfirmReplaceModal(this.app, res.sourcePath, async () => {
          applyBtn.disabled = true;
          try {
            await this.plugin.replaceNoteWithResult(res.sourcePath, res.originalContent, res.result);
          } catch (e) {
            new Notice("KI-Zentrale: " + message(e), 10000);
          } finally {
            applyBtn.disabled = false;
          }
        }).open();
      });
    }

    const appendBtn = act.createEl("button", { text: "Unten anhängen", attr: { type: "button" } });
    appendBtn.addEventListener("click", async () => {
      appendBtn.disabled = true;
      try {
        await this.plugin.appendResultToNote(res.sourcePath, res.result, res.kind === "next");
      } catch (e) {
        new Notice("KI-Zentrale: " + message(e), 10000);
      } finally {
        appendBtn.disabled = false;
      }
    });

    if (res.kind === "next") {
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote("Nächste Schritte & Zusammenfassung: " + res.noteTitle, res);
        } catch (e) {
          new Notice("KI-Zentrale: " + message(e), 10000);
        } finally {
          saveBtn.disabled = false;
        }
      });
    }

    const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(res.result);
        new Notice("Ergebnis in Zwischenablage kopiert.");
      } catch {
        new Notice("Kopieren fehlgeschlagen.");
      }
    });
  }


  async reloadCustomSkills(showNotice: boolean): Promise<void> {
    const host = this.customSkillsHostEl;
    if (!host) return;
    const loadId = ++this.customSkillsLoadId;
    this.loadedCustomSkillsFolder = this.plugin.settings.customSkillsFolder;
    try {
      const skills = await this.plugin.loadCustomSkills();
      if (loadId !== this.customSkillsLoadId || host !== this.customSkillsHostEl) return;
      host.empty();
      this.customSkillBtnEls = [];
      if (skills.length === 0) {
        host.createDiv({
          cls: "ki-zentrale-custom-skills-empty",
          text: "Lege .md-Vorlagen in „" + this.plugin.settings.customSkillsFolder + "“ an.",
        });
      }
      for (const sk of skills) {
        const btn = host.createEl("button", {
          text: sk.icon + " " + sk.title + (sk.localOnly ? " 🔒" : ""),
          attr: {
            type: "button",
            title: sk.description + " (" + sk.mode + (sk.localOnly ? ", nur lokal" : "") + ")",
          },
        });
        btn.disabled = this.busy;
        btn.addEventListener("click", () => { void this.runCustomSkill(sk); });
        this.customSkillBtnEls.push(btn);
      }
      if (showNotice) new Notice("Eigene NPU-Skills geladen: " + skills.length);
    } catch (e) {
      if (loadId !== this.customSkillsLoadId || host !== this.customSkillsHostEl) return;
      host.empty();
      this.customSkillBtnEls = [];
      host.createDiv({
        cls: "ki-zentrale-custom-skills-empty",
        text: "Fehler beim Laden eigener Skills: " + message(e),
      });
    }
  }

  async runCustomSkill(skill: CustomNpuSkill): Promise<void> {
    if (this.busy || !this.resultHostEl) return;
    this.busy = true;
    this.setActionsDisabled(true);
    this.resultHostEl.empty();
    const label = skill.icon + " " + skill.title;
    this.setStatus(label + " läuft …", "idle");
    if (skill.mode === "proposal") {
      this.setToolStatus("🧰 Vault-Tools aktiv …");
      this.plugin.vaultToolProgress = text => this.setToolStatus(text || "🧰 Vault-Tools arbeiten …");
    }
    try {
      const res = await this.plugin.runCustomSkill(skill);
      const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
      const sec = (res.durationMs / 1000).toFixed(1);
      const via = res.via === "local-npu" ? "⚡ S25 NPU" : res.provider;
      box.createDiv({
        cls: "ki-zentrale-result-meta",
        text: label + " · " + via + (res.model ? " · " + res.model : "") + " · " + sec + " s" + (res.isPrivate ? " · 🔒 lokal" : ""),
      });
      box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });
      const act = box.createDiv({ cls: "ki-zentrale-result-actions" });
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote(label, res);
        } finally {
          saveBtn.disabled = false;
        }
      });
      const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(res.result);
          new Notice("Antwort in Zwischenablage kopiert.");
        } catch {
          new Notice("Kopieren fehlgeschlagen.");
        }
      });
      if ("proposals" in res && Array.isArray(res.proposals)) {
        this.renderVaultToolOutcome(res.proposals, res.toolStatus ?? "");
      }
      this.setStatus("✓ " + label + " fertig (" + sec + " s)", "ok");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 10000);
    } finally {
      this.plugin.vaultToolProgress = null;
      this.busy = false;
      this.setActionsDisabled(false);
    }
  }

  async runWeeklyReview(): Promise<void> {
    if (this.busy || !this.resultHostEl) return;
    this.busy = true;
    this.setActionsDisabled(true);
    this.resultHostEl.empty();
    const label = "🗓️ Wochenrückblick";
    this.setStatus(label + " läuft lokal …", "idle");
    try {
      const res = await this.plugin.runWeeklyReview();
      const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
      const sec = (res.durationMs / 1000).toFixed(1);
      const via = res.via === "local-npu" ? "⚡ S25 NPU" : res.provider;
      box.createDiv({
        cls: "ki-zentrale-result-meta",
        text: label + " (" + res.noteCount + " Tagesnotizen) · " + via + (res.model ? " · " + res.model : "") + " · " + sec + " s · 🔒 lokal",
      });
      box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });
      const act = box.createDiv({ cls: "ki-zentrale-result-actions" });
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote(label, res);
        } finally {
          saveBtn.disabled = false;
        }
      });
      const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(res.result);
          new Notice("Antwort in Zwischenablage kopiert.");
        } catch {
          new Notice("Kopieren fehlgeschlagen.");
        }
      });
      this.setStatus("✓ " + label + " fertig (" + sec + " s)", "ok");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 10000);
    } finally {
      this.busy = false;
      this.setActionsDisabled(false);
    }
  }

  async runOrphanRadar(): Promise<void> {
    if (this.busy || !this.resultHostEl) return;
    this.busy = true;
    this.setActionsDisabled(true);
    this.resultHostEl.empty();
    const label = "🕸️ Graph-Waisen-Radar";
    this.setStatus(label + " prüft Vault lokal …", "idle");
    try {
      const res = await this.plugin.runOrphanRadar();
      const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
      const sec = (res.durationMs / 1000).toFixed(1);
      const via = res.via === "local-npu" ? "⚡ S25 NPU" : res.via === "vault" ? "📚 Vault" : res.provider;
      box.createDiv({
        cls: "ki-zentrale-result-meta",
        text: label + " (" + res.orphanCount + " Waisen) · " + via + (res.model ? " · " + res.model : "") + " · " + sec + " s · 🔒 lokal",
      });
      box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });
      const act = box.createDiv({ cls: "ki-zentrale-result-actions" });
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote(label, res);
        } finally {
          saveBtn.disabled = false;
        }
      });
      const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(res.result);
          new Notice("Antwort in Zwischenablage kopiert.");
        } catch {
          new Notice("Kopieren fehlgeschlagen.");
        }
      });
      this.setStatus("✓ " + label + " fertig (" + sec + " s)", "ok");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 10000);
    } finally {
      this.busy = false;
      this.setActionsDisabled(false);
    }
  }

  async runResojotAction(actionId: ResojotActionId): Promise<void> {
    if (this.busy || !this.resultHostEl) return;
    const action = getResojotAction(actionId);
    this.busy = true;
    this.setActionsDisabled(true);
    this.resultHostEl.empty();
    this.setStatus(action.label + " läuft …", "idle");
    try {
      const res = await this.plugin.runResojotAction(actionId);
      const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
      const sec = (res.durationMs / 1000).toFixed(1);
      const via = res.via === "local-npu" ? "⚡ S25 NPU" : res.via === "vault" ? "📚 Vault" : res.provider;
      box.createDiv({
        cls: "ki-zentrale-result-meta",
        text: action.label + " · " + via + (res.model ? " · " + res.model : "") + " · " + sec + " s" + (res.isPrivate ? " · 🔒 lokal" : ""),
      });
      box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });
      const act = box.createDiv({ cls: "ki-zentrale-result-actions" });
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote(action.label, res);
        } finally {
          saveBtn.disabled = false;
        }
      });
      const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(res.result);
          new Notice("Antwort in Zwischenablage kopiert.");
        } catch {
          new Notice("Kopieren fehlgeschlagen.");
        }
      });
      this.setStatus("✓ " + action.label + " fertig (" + sec + " s)", "ok");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 10000);
    } finally {
      this.busy = false;
      this.setActionsDisabled(false);
    }
  }

  async runLocalSkill(skillId: LocalSkillId): Promise<void> {
    if (this.busy || !this.resultHostEl) return;
    const skill = getLocalSkill(skillId);
    this.busy = true;
    this.setActionsDisabled(true);
    this.resultHostEl.empty();
    this.setStatus(skill.label + " läuft lokal …", "idle");
    this.setToolStatus("🧰 Vault-Tools aktiv …");
    this.plugin.vaultToolProgress = text => this.setToolStatus(text || "🧰 Vault-Tools arbeiten …");
    try {
      const res = await this.plugin.runLocalSkill(skillId);
      const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
      const sec = (res.durationMs / 1000).toFixed(1);
      box.createDiv({
        cls: "ki-zentrale-result-meta",
        text: skill.label + " · " + (res.via === "local-npu" ? "⚡ S25 NPU" : res.provider) +
          (res.model ? " · " + res.model : "") +
          " · " + sec + " s · 🔒 lokal",
      });
      box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });

      const act = box.createDiv({ cls: "ki-zentrale-result-actions" });
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote(skill.label, res);
        } finally {
          saveBtn.disabled = false;
        }
      });
      const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(res.result);
          new Notice("Antwort in Zwischenablage kopiert.");
        } catch {
          new Notice("Kopieren fehlgeschlagen.");
        }
      });
      this.renderVaultToolOutcome(res.proposals ?? [], res.toolStatus ?? "");
      this.setStatus("✓ " + skill.label + " fertig (" + sec + " s)", "ok");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 10000);
    } finally {
      this.plugin.vaultToolProgress = null;
      this.busy = false;
      this.setActionsDisabled(false);
    }
  }

  private async handleSend(): Promise<void> {
    if (this.busy || !this.promptEl || !this.resultHostEl) return;
    const prompt = this.promptEl.value.trim();
    if (!prompt) {
      new Notice("Bitte eine Frage oder einen Auftrag eingeben.");
      this.promptEl.focus();
      return;
    }
    this.busy = true;
    if (this.sendBtnEl) {
      this.sendBtnEl.disabled = true;
      this.sendBtnEl.setText(this.plugin.settings.localNpuEnabled ? "⚡ NPU denkt …" : "Sende …");
    }
    this.resultHostEl.empty();
    this.setToolStatus(this.plugin.settings.vaultToolsEnabled ? "🧰 Vault-Tools aktiv …" : "");
    this.plugin.vaultToolProgress = text => this.setToolStatus(text || "🧰 Vault-Tools arbeiten …");
    try {
      const res = await this.plugin.runSidebarChat(prompt, this.useContext, this.forcePrivate);
      const box = this.resultHostEl.createDiv({ cls: "ki-zentrale-result" });
      const sec = (res.durationMs / 1000).toFixed(1);
      box.createDiv({
        cls: "ki-zentrale-result-meta",
        text: (res.via === "local-npu" ? "⚡ S25 NPU" : res.provider) +
          (res.model ? " · " + res.model : "") +
          " · " + sec + " s" +
          (res.isPrivate ? " · #privat" : ""),
      });
      box.createDiv({ cls: "ki-zentrale-result-body", text: res.result });

      const act = box.createDiv({ cls: "ki-zentrale-result-actions" });
      const saveBtn = act.createEl("button", { text: "Als Notiz speichern", attr: { type: "button" } });
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          await this.plugin.saveSidebarResultAsNote(prompt, res);
        } finally {
          saveBtn.disabled = false;
        }
      });
      const copyBtn = act.createEl("button", { text: "Kopieren", attr: { type: "button" } });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(res.result);
          new Notice("Antwort in Zwischenablage kopiert.");
        } catch {
          new Notice("Kopieren fehlgeschlagen.");
        }
      });
      this.renderVaultToolOutcome(res.proposals ?? [], res.toolStatus ?? "");
    } catch (e) {
      const errText = message(e);
      this.setStatus("✗ " + errText, "err");
      new Notice("KI-Zentrale: " + errText, 10000);
    } finally {
      this.plugin.vaultToolProgress = null;
      this.busy = false;
      if (this.sendBtnEl) {
        this.sendBtnEl.disabled = false;
        this.sendBtnEl.setText("Senden");
      }
    }
  }

  private setToolStatus(text: string): void {
    if (!this.toolStatusEl) return;
    this.toolStatusEl.style.display = text ? "block" : "none";
    this.toolStatusEl.setText(text);
  }

  /** v1.5.0: Statuszeile gelesener Notizen + Vorschaukarten für Schreib-Vorschläge. */
  private renderVaultToolOutcome(proposals: WriteProposal[], status: string): void {
    this.setToolStatus(status);
    if (!this.resultHostEl) return;
    for (const p of proposals) this.renderProposalCard(this.resultHostEl, p);
  }

  private renderProposalCard(host: HTMLElement, p: WriteProposal): void {
    const card = host.createDiv({ cls: "ki-zentrale-proposal" });
    const head = card.createDiv({ cls: "ki-zentrale-proposal-head" });
    head.createSpan({ cls: "ki-zentrale-proposal-badge is-" + p.action.replace("_note", ""), text: WRITE_ACTION_BADGE[p.action] });
    head.createSpan({ cls: "ki-zentrale-proposal-path", text: p.path });
    if (p.isPrivate) head.createSpan({ cls: "ki-zentrale-proposal-private", text: "🔒 #privat" });
    const preview = p.content.length > 4000 ? p.content.slice(0, 4000) + "\n[… gekürzt, " + p.content.length + " Zeichen insgesamt]" : p.content;
    card.createEl("pre", { cls: "ki-zentrale-proposal-content", text: preview });
    const state = card.createDiv({ cls: "ki-zentrale-proposal-state" });
    const row = card.createDiv({ cls: "ki-zentrale-proposal-actions" });
    const applyBtn = row.createEl("button", { cls: "mod-cta", text: "✅ Übernehmen", attr: { type: "button" } });
    const discardBtn = row.createEl("button", { text: "❌ Verwerfen", attr: { type: "button" } });
    const finish = (text: string, cls: string) => {
      applyBtn.disabled = true;
      discardBtn.disabled = true;
      state.setText(text);
      card.addClass(cls);
    };
    if (p.status === "applied") finish("✓ Übernommen", "is-applied");
    if (p.status === "discarded") finish("Verworfen", "is-discarded");
    applyBtn.addEventListener("click", async () => {
      applyBtn.disabled = true;
      discardBtn.disabled = true;
      try {
        await this.plugin.applyVaultProposal(p.id);
        finish("✓ Übernommen", "is-applied");
      } catch (e) {
        applyBtn.disabled = false;
        discardBtn.disabled = false;
        state.setText("✗ " + message(e));
        new Notice("KI-Zentrale: " + message(e), 10000);
      }
    });
    discardBtn.addEventListener("click", () => {
      this.plugin.discardVaultProposal(p.id);
      finish("Verworfen – nichts geschrieben", "is-discarded");
    });
  }
}

class ConfirmReplaceModal extends Modal {
  constructor(app: App, private path: string, private onConfirm: () => Promise<void>) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("In aktive Notiz übernehmen?");
    this.contentEl.createEl("p", {
      text: "Der gesamte Inhalt von „" + this.path + "“ wird durch die aufbereitete Fassung ersetzt. Du kannst das danach mit Strg+Z im Editor rückgängig machen.",
    });
    new Setting(this.contentEl)
      .addButton(b => b.setButtonText("Abbrechen").onClick(() => this.close()))
      .addButton(b => b.setButtonText("Übernehmen").setWarning().onClick(async () => {
        this.close();
        await this.onConfirm();
      }));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class TaskModal extends Modal {
  private agent: AgentId;
  private model = "";
  private privateFlag: boolean;
  private prompt: string;
  private useContext: boolean;
  private submitted = false;

  constructor(app: App, private plugin: KIZentralePlugin, private source: Source, preset?: AgentId) {
    super(app);
    this.agent = preset ?? plugin.settings.defaultAgent;
    this.privateFlag = !!source.file &&
      (isPrivatePath(source.file.path) || containsPrivateMarker(source.content));
    this.prompt = "";
    this.useContext = !!source.file;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.setTitle("Auftrag an KI senden");
    const lockedPrivate = this.privateFlag;

    if (this.source.file) {
      contentEl.createEl("p", {
        cls: "setting-item-description",
        text: (this.source.selection ? "Markierter Text aus: " : "Aktuelle Notiz: ") + this.source.file.path,
      });
    }

    const modelHost = contentEl.createDiv();
    const renderModels = () => {
      modelHost.empty();
      const options: Record<string, string> = { "": "Standardmodell (aus Einstellungen)" };
      if (isFreeProviderId(this.agent)) {
        const p = freeProvider(this.agent);
        options[""] = "Standardmodell: " + freeModel(p, {
          apiKeys: this.plugin.settings.apiKeys, models: this.plugin.settings.models,
          cloudflareAccountId: this.plugin.settings.cloudflareAccountId,
        });
        for (const m of p.models) options[m.id] = m.label === m.id ? m.id : m.label + " (" + m.id + ")";
      } else if (this.agent === "free-auto") {
        for (const p of freeProviders()) {
          for (const m of p.models) if (!(m.id in options)) options[m.id] = p.name + ": " + (m.label === m.id ? m.id : m.label);
        }
      }
      if (this.model && !(this.model in options)) this.model = "";
      new Setting(modelHost)
        .setName("Modell (optional)")
        .setDesc(isFreeProviderId(this.agent) || this.agent === "free-auto"
          ? "Überschreibt das Standardmodell dieses Anbieters (Frontmatter model:)."
          : "Für diesen Agenten gilt das im Router konfigurierte Modell.")
        .addDropdown(d => d.addOptions(options).setValue(this.model).onChange(v => { this.model = v; }));
    };

    new Setting(contentEl)
      .setName("Agent / Anbieter")
      .setDesc("free-auto oder jeder Anbieter aus dem usefree.space-Katalog.")
      .addDropdown(d => d.addOptions(agentOptions()).setValue(this.agent)
        .onChange(v => { if (isAgent(v)) { this.agent = v; this.model = ""; renderModels(); } }));
    renderModels();

    new Setting(contentEl)
      .setName("#privat")
      .setDesc("Nur lokal mit Ollama verarbeiten. Bei privaten Quellnotizen ist dies verpflichtend.")
      .addToggle(t => t.setValue(this.privateFlag).setDisabled(lockedPrivate)
        .onChange(v => { this.privateFlag = v; }));

    if (this.source.file) {
      new Setting(contentEl)
        .setName(this.source.selection ? "Markierung als Kontext mitsenden" : "Notiz als Kontext mitsenden")
        .addToggle(t => t.setValue(this.useContext).onChange(v => { this.useContext = v; }));
    }

    const promptSetting = new Setting(contentEl)
      .setName("Auftrag")
      .setDesc(this.source.selection ? "Wenn leer, wird die Markierung als Auftrag gesendet." : "Was soll die KI erledigen?");
    promptSetting.settingEl.addClass("ki-zentrale-prompt");
    let area: HTMLTextAreaElement | undefined;
    promptSetting.addTextArea(t => {
      area = t.inputEl;
      t.setPlaceholder("Beschreibe deinen Auftrag …").onChange(v => { this.prompt = v; });
      t.inputEl.rows = 6;
      t.inputEl.style.width = "100%";
    });

    new Setting(contentEl)
      .addButton(b => b.setButtonText("Abbrechen").onClick(() => this.close()))
      .addButton(b => b.setButtonText("Senden").setCta().onClick(async () => {
        if (this.submitted) return;
        const prompt = this.prompt.trim() || this.source.selection.trim();
        if (!prompt) {
          new Notice("Bitte gib einen Auftrag ein.");
          area?.focus();
          return;
        }
        this.submitted = true;
        this.close();
        try {
          await this.plugin.createTask(this.source, this.agent,
            prompt, this.useContext, this.privateFlag, this.model);
        } catch (e) {
          new Notice("KI-Zentrale: " + message(e), 10000);
        }
      }));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class KISettingTab extends PluginSettingTab {
  /** Im Dropdown „Weiteren Anbieter konfigurieren“ gewählter Anbieter. */
  private picked = "";

  constructor(app: App, private plugin: KIZentralePlugin) { super(app, plugin); }

  private cfg(): DirectConfig {
    return {
      apiKeys: this.plugin.settings.apiKeys,
      models: this.plugin.settings.models,
      cloudflareAccountId: this.plugin.settings.cloudflareAccountId,
    };
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    this.renderLocalNpuSection(containerEl);

    new Setting(containerEl)
      .setName("🧰 Vault-Tools (Lesen & Schreiben)")
      .setDesc("Die KI darf im rechten Reiter Notizen auflisten, suchen und lesen (max. 4 Werkzeug-Runden). Neue, bearbeitete oder angehängte Notizen werden nur als Vorschau vorgeschlagen und erst nach ✅ Übernehmen geschrieben. Bei #privat laufen die Werkzeuge ausschließlich lokal (S25-NPU / PC-Ollama).")
      .addToggle(t => t.setValue(this.plugin.settings.vaultToolsEnabled).onChange(async v => {
        this.plugin.settings.vaultToolsEnabled = v;
        await this.plugin.saveSettings();
        this.plugin.refreshSidebarViews();
      }));


    new Setting(containerEl)
      .setName("🎙️ Resojot-Skill")
      .setHeading()
      .setDesc("Bindet die sicheren Vault-Aktionen des offiziellen Resojot-Skills (0.9.38) ein. Auf dem S25 ohne Obsidian-CLI bleiben Aufbereiten und Status nutzbar. Kein Mikrofonstart und kein Löschen.");

    new Setting(containerEl)
      .setName("Resojot-Schnellaktionen anzeigen")
      .setDesc("Zeigt „🎙️ Resojot-Transkript aufbereiten“ und „📚 Resojot-Begriffe & Status prüfen“ im rechten Reiter und in der Befehlspalette.")
      .addToggle(t => t.setValue(this.plugin.settings.resojotIntegrationEnabled).onChange(async v => {
        this.plugin.settings.resojotIntegrationEnabled = v;
        await this.plugin.saveSettings();
        this.plugin.refreshSidebarViews();
      }));

    new Setting(containerEl)
      .setName("Resojot-Transkripte lokal aufbereiten")
      .setDesc("Wenn aktiv, läuft die Aufbereitung nur über die lokale S25-NPU oder am PC über den lokalen Router. Ausgeschaltet darf der gewählte Anbieter genutzt werden, außer die Notiz ist #privat.")
      .addToggle(t => t.setValue(this.plugin.settings.resojotPreferLocalNpu).onChange(async v => {
        this.plugin.settings.resojotPreferLocalNpu = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("🧩 Eigene NPU-Skills & Wochenrückblick (v1.8.0)")
      .setHeading()
      .setDesc("Konfiguriert den Ordner für eigene Markdown-NPU-Skills sowie den Tagesnotizen-Ordner für den lokalen Wochenrückblick.");

    new Setting(containerEl)
      .setName("Ordner für eigene NPU-Skills")
      .setDesc("Standard: Vorlagen/NPU-Skills. Jede .md-Datei (mit optionalem YAML-Frontmatter: title, icon, description, localOnly, mode) erscheint als Button im rechten Reiter.")
      .addText(t => t.setPlaceholder(DEFAULTS.customSkillsFolder).setValue(this.plugin.settings.customSkillsFolder)
        .onChange(async v => {
          try {
            this.plugin.settings.customSkillsFolder = cleanFolder(v);
            t.inputEl.removeClass("is-invalid");
            await this.plugin.saveSettings();
            this.plugin.refreshSidebarViews();
          } catch {
            t.inputEl.addClass("is-invalid");
          }
        }));

    new Setting(containerEl)
      .setName("Tagesnotizen-Ordner (Wochenrückblick)")
      .setDesc("Standard: Tagesnotizen. Der lokale Wochenrückblick liest die letzten 7 Tage (YYYY-MM-DD.md) rein lesend aus diesem Ordner.")
      .addText(t => t.setPlaceholder(DEFAULTS.dailyNotesFolder).setValue(this.plugin.settings.dailyNotesFolder)
        .onChange(async v => {
          try {
            this.plugin.settings.dailyNotesFolder = cleanFolder(v);
            t.inputEl.removeClass("is-invalid");
            await this.plugin.saveSettings();
          } catch {
            t.inputEl.addClass("is-invalid");
          }
        }));

    new Setting(containerEl).setName("PC-Router & Allgemein").setHeading();

    new Setting(containerEl)
      .setName("Router-URL")
      .setDesc("Standard: http://127.0.0.1:4310. Auf dem Handy die Tailscale-Adresse des PCs eintragen.")
      .addText(t => t.setPlaceholder(DEFAULTS.routerUrl).setValue(this.plugin.settings.routerUrl)
        .onChange(async v => {
          try {
            this.plugin.settings.routerUrl = normalizeRouterUrl(v);
            t.inputEl.removeClass("is-invalid");
            await this.plugin.saveSettings();
          } catch {
            t.inputEl.addClass("is-invalid");
          }
        }));

    new Setting(containerEl)
      .setName("Ausführungsmodus")
      .setDesc("Automatisch versucht zuerst den PC-Router und nutzt, wenn er nicht erreichbar ist, die Gratis-APIs direkt aus Obsidian. „Direkt“ funktioniert auf dem S25 auch ohne PC. #privat-Notizen gehen niemals an Cloud-APIs.")
      .addDropdown(d => d.addOptions({ ...EXECUTION_MODES }).setValue(this.plugin.settings.executionMode)
        .onChange(async v => {
          if (isExecutionMode(v)) {
            this.plugin.settings.executionMode = v;
            await this.plugin.saveSettings();
          }
        }));

    new Setting(containerEl)
      .setName("Standard-Agent")
      .addDropdown(d => d.addOptions(agentOptions()).setValue(this.plugin.settings.defaultAgent)
        .onChange(async v => {
          if (isAgent(v)) {
            this.plugin.settings.defaultAgent = v;
            await this.plugin.saveSettings();
          }
        }));

    this.folderSetting("Eingangsordner", "inboxFolder");
    this.folderSetting("Ergebnisordner", "runsFolder");

    new Setting(containerEl)
      .setName("Router-Token")
      .setDesc("Für den Zugriff vom Handy. Entspricht ROUTER_TOKEN in router/.env. Wird lokal in den Plugin-Daten gespeichert.")
      .addText(t => {
        t.inputEl.type = "password";
        t.setValue(this.plugin.settings.routerToken).onChange(async v => {
          this.plugin.settings.routerToken = v.trim();
          await this.plugin.saveSettings();
        });
      });

    this.renderFreeSection(containerEl);
  }

  private renderLocalNpuSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("⚡ Lokale S25-NPU (MobiInfer)")
      .setHeading()
      .setDesc("Bindet den lokalen MobiInfer OpenAI-Server (Hexagon-NPU) direkt über Loopback (127.0.0.1 / localhost) ein – komplett offline ohne Cloud.");

    new Setting(containerEl)
      .setName("Lokale S25-NPU (MobiInfer) aktivieren")
      .setDesc("Schaltet alle Anfragen im rechten Reiter und in Aufträgen direkt auf die lokale S25-NPU um (auch per Schalter im rechten Reiter oder Befehlspalette umschaltbar).")
      .addToggle(t => t.setValue(this.plugin.settings.localNpuEnabled).onChange(async v => {
        this.plugin.settings.localNpuEnabled = v;
        await this.plugin.saveSettings();
        this.plugin.refreshSidebarViews();
      }));

    new Setting(containerEl)
      .setName("Lokaler NPU-Server URL")
      .setDesc("Standard auf dem Handy: http://127.0.0.1:8080/v1 · am PC über Tailscale: http://<handy-tailscale-ip>:8080/v1. HTTP ist für Loopback, Tailscale (100.64.0.0/10, *.ts.net) und privates LAN erlaubt; öffentliche Server erfordern HTTPS.")
      .addText(t => t.setPlaceholder(DEFAULT_LOCAL_NPU_URL).setValue(this.plugin.settings.localNpuUrl)
        .onChange(async v => {
          try {
            this.plugin.settings.localNpuUrl = normalizeLocalNpuUrl(v);
            t.inputEl.removeClass("is-invalid");
            await this.plugin.saveSettings();
            this.plugin.refreshSidebarViews();
          } catch {
            t.inputEl.addClass("is-invalid");
          }
        }));

    new Setting(containerEl)
      .setName("Lokales NPU-Modell")
      .setDesc("Leer lassen, um automatisch das erste geladene Modell aus /v1/models zu verwenden.")
      .addText(t => t.setPlaceholder("Automatisch (/v1/models)").setValue(this.plugin.settings.localNpuModel)
        .onChange(async v => {
          this.plugin.settings.localNpuModel = v.trim();
          await this.plugin.saveSettings();
          this.plugin.refreshSidebarViews();
        }));

    new Setting(containerEl)
      .setName("Lokaler NPU API-Key (optional)")
      .setDesc("Nur erforderlich, falls im MobiInfer Local API Server ein Bearer-Token gesetzt wurde.")
      .addText(t => {
        t.inputEl.type = "password";
        t.setPlaceholder("Optional").setValue(this.plugin.settings.localNpuApiKey).onChange(async v => {
          this.plugin.settings.localNpuApiKey = v.trim();
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("#privat-Notizen auf dem Handy über lokale S25-NPU routen")
      .setDesc("Leitet #privat-Notizen im Direkt-Modus oder bei nicht erreichbarem PC-Router automatisch an die lokale S25-NPU statt sie zu blockieren.")
      .addToggle(t => t.setValue(this.plugin.settings.routePrivateToLocalNpu).onChange(async v => {
        this.plugin.settings.routePrivateToLocalNpu = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("S25-NPU Verbindung prüfen")
      .setDesc("Ruft GET /v1/models auf und zeigt das geladene Modell an.")
      .addButton(b => b.setButtonText("NPU testen").onClick(async () => {
        b.setDisabled(true);
        try {
          await this.plugin.checkLocalNpuStatus(true);
        } finally {
          b.setDisabled(false);
        }
      }));
  }

  private renderFreeSection(containerEl: HTMLElement): void {
    const catalog = currentCatalog();
    const all = freeProviders();
    const cfg = this.cfg();
    const active = configuredFreeProviders(cfg);

    new Setting(containerEl).setName("Gratis-APIs aus usefree.space (AI-Models)").setHeading();
    const cache = this.plugin.settings.catalogCache;
    new Setting(containerEl)
      .setName("usefree.space AI-Models Katalog")
      .setDesc(catalogSummary(catalog) + ". " + (cache?.refreshedAt
        ? "Zuletzt live aktualisiert: " + new Date(cache.refreshedAt).toLocaleString("de-DE") + "."
        : "Eingebetteter Katalog (Stand " + (catalog.freepoolGenerated ?? "unbekannt") + ").") +
        (catalog.nonOpenAiProviders.length
          ? " Nicht OpenAI-kompatibel und daher nicht direkt nutzbar: " + catalog.nonOpenAiProviders.map(p => p.name + " (" + p.models.length + " Modelle, " + p.reason + ")").join("; ") + "."
          : ""))
      .addButton(b => b.setButtonText("Katalog von usefree.space aktualisieren").setCta().onClick(async () => {
        b.setDisabled(true);
        await this.plugin.refreshCatalog(true);
        this.display();
      }))
      .addButton(b => b.setButtonText("Eingebetteten Katalog wiederherstellen").onClick(async () => {
        await this.plugin.resetCatalog();
        new Notice("KI-Zentrale: Eingebetteter usefree-Katalog wieder aktiv.");
        this.display();
      }));

    new Setting(containerEl).setName("Aktivierte Gratis-Anbieter").setHeading()
      .setDesc(active.length
        ? "free-auto probiert diese Anbieter in dieser Reihenfolge; bei HTTP 429 oder Fehlern geht es zum nächsten. Schlüssel liegen nur lokal in den Plugin-Daten dieses Geräts."
        : "Noch kein Anbieter aktiviert. Unten einen Anbieter auswählen und seinen API-Schlüssel eintragen.");

    active.forEach((p, i) => {
      new Setting(containerEl)
        .setName((i + 1) + ". " + p.name)
        .setDesc("Modell: " + freeModel(p, cfg) + " · Schlüssel gespeichert · " + p.id);
      this.providerEditor(containerEl, p.id);
    });

    const activeIds = new Set(active.map(p => p.id));
    for (const [id, key] of Object.entries(this.plugin.settings.apiKeys)) {
      if (!key || activeIds.has(id)) continue;
      const known = all.find(p => p.id === id);
      new Setting(containerEl)
        .setName(known ? known.name + " (unvollständig)" : id + " (nicht im aktuellen Katalog)")
        .setDesc(known ? "Account-ID fehlt noch." : "Schlüssel gespeichert, Anbieter derzeit nicht im Katalog.");
      if (known) this.providerEditor(containerEl, id);
    }

    new Setting(containerEl).setName("Weiteren Anbieter konfigurieren").setHeading();
    const choices: Record<string, string> = { "": "– Anbieter aus usefree.space wählen –" };
    for (const p of all) {
      choices[p.id] = p.name + " (" + p.models.length + " Modelle)" + (activeIds.has(p.id) ? " ✓" : "");
    }
    if (this.picked && !(this.picked in choices)) this.picked = "";
    new Setting(containerEl)
      .setName("Weiteren Anbieter aus usefree.space konfigurieren")
      .setDesc(all.length + " OpenAI-kompatible Anbieter im Katalog.")
      .addDropdown(d => d.addOptions(choices).setValue(this.picked).onChange(v => {
        this.picked = v;
        this.display();
      }));
    if (this.picked) this.providerEditor(containerEl, this.picked);
  }

  private providerEditor(containerEl: HTMLElement, id: string): void {
    const p = freeProvider(id);
    const box = containerEl.createDiv({ cls: "ki-zentrale-provider" });
    box.createEl("p", { cls: "setting-item-description", text: p.name + " · " + p.baseUrl + (p.freeLimitNote ? " · Gratis-Limit: " + p.freeLimitNote : "") });
    new Setting(box)
      .setName(p.name + " – API-Schlüssel")
      .setDesc("Leer lassen entfernt den Anbieter. Variable im PC-Router: " + p.envKey)
      .addText(t => {
        t.inputEl.type = "password";
        t.setPlaceholder("leer = nicht verwendet").setValue(this.plugin.settings.apiKeys[p.id] ?? "").onChange(async v => {
          const value = v.trim();
          if (value) this.plugin.settings.apiKeys[p.id] = value;
          else delete this.plugin.settings.apiKeys[p.id];
          await this.plugin.saveSettings();
        });
      });
    if (p.needsAccountId) {
      new Setting(box)
        .setName(p.name + " – Account-ID")
        .setDesc("Wird in die Basis-URL eingesetzt (" + p.baseUrl + ").")
        .addText(t => {
          t.inputEl.type = "password";
          t.setPlaceholder("leer").setValue(this.plugin.settings.cloudflareAccountId).onChange(async v => {
            this.plugin.settings.cloudflareAccountId = v.trim();
            await this.plugin.saveSettings();
          });
        });
    }
    const options: Record<string, string> = {};
    for (const m of p.models) options[m.id] = m.label === m.id ? m.id : m.label + " (" + m.id + ")";
    const current = (this.plugin.settings.models[p.id] || "").trim() || p.defaultModel;
    if (!(current in options)) options[current] = current;
    new Setting(box)
      .setName(p.name + " – Standardmodell")
      .setDesc(p.models.length + " Gratis-Modelle laut usefree.space.")
      .addDropdown(d => d.addOptions(options).setValue(current).onChange(async v => {
        if (v === p.defaultModel) delete this.plugin.settings.models[p.id];
        else this.plugin.settings.models[p.id] = v;
        await this.plugin.saveSettings();
      }));
    const buttons = new Setting(box);
    if ((this.plugin.settings.apiKeys[p.id] || "").trim()) {
      buttons.addButton(b => b.setButtonText("Schlüssel entfernen").setWarning().onClick(async () => {
        delete this.plugin.settings.apiKeys[p.id];
        await this.plugin.saveSettings();
        this.display();
      }));
    }
    buttons.addButton(b => b.setButtonText("Ansicht aktualisieren").onClick(() => this.display()));
  }

  private folderSetting(name: string, key: "inboxFolder" | "runsFolder"): void {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc("Relativer Ordner im Vault.")
      .addText(t => t.setPlaceholder(DEFAULTS[key]).setValue(this.plugin.settings[key])
        .onChange(async v => {
          try {
            const value = cleanFolder(v);
            const other = key === "inboxFolder" ? this.plugin.settings.runsFolder : this.plugin.settings.inboxFolder;
            if (inFolder(value, other) || inFolder(other, value)) throw new Error("Ordner überlappen sich.");
            this.plugin.settings[key] = value;
            t.inputEl.removeClass("is-invalid");
            await this.plugin.saveSettings();
          } catch {
            t.inputEl.addClass("is-invalid");
          }
        }));
  }
}
