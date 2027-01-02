// KI-Zentrale v1.10.0 – 1-Klick-On-Demand-Plugin-Schaltzentrale.
// Löscht niemals Plugins – schaltet installierte Community-Plugins bei Bedarf live AN/AUS.
import { App, Modal, Notice } from "obsidian";

export type PluginGroupId = "core" | "ai" | "smart" | "creative" | "sync" | "other";

export interface PluginEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  group: PluginGroupId;
  protected: boolean;
  warning?: string;
}

export interface PluginGroup {
  id: PluginGroupId;
  title: string;
  items: PluginEntry[];
}

export const PROTECTED_PLUGIN_IDS = new Set<string>(["ki-zentrale", "obsidian-git"]);
export const WARN_SYNC_PLUGIN_IDS = new Set<string>(["easy-sync"]);

const CORE_PLUGIN_IDS = new Set<string>([
  "ki-zentrale",
  "obsidian-git",
  "resojot",
  "dataview",
  "tasks",
  "obsidian-tasks-plugin",
  "obsidian-meta-bind-plugin",
  "meta-bind",
  "terminal",
  "templater-obsidian",
  "templater",
  "quickadd",
  "smart-connections",
  "smart-graph",
  "calendar",
  "iconic",
  "obsidian-style-settings",
  "style-settings",
  "smart-file-nav",
  "graph-startup",
]);

const GROUP_ORDER: readonly { id: PluginGroupId; title: string }[] = [
  { id: "core", title: "⚡ Kern (Standard-Start)" },
  { id: "ai", title: "🤖 KI & Chat-Zusatz (On-Demand)" },
  { id: "smart", title: "🧠 Smart-Tools (On-Demand)" },
  { id: "creative", title: "🎨 Kreativ & PDF (On-Demand)" },
  { id: "sync", title: "🔄 Sync-Reserve (Vorsicht wegen Git)" },
  { id: "other", title: "🧩 Sonstige (On-Demand)" },
];

export function classifyPluginGroup(id: string, name = ""): PluginGroupId {
  const lowId = String(id || "").toLowerCase();
  const probe = (lowId + " " + String(name || "").toLowerCase()).trim();
  if (CORE_PLUGIN_IDS.has(lowId)) return "core";
  if (WARN_SYNC_PLUGIN_IDS.has(lowId) || /(easy-sync|remotely-save|livesync|syncthing|git-sync)/.test(lowId)) {
    return "sync";
  }
  if (/(copilot|chatgpt|claude|openai|gemini|deepseek|ollama|llm|bmo-chatbot|textgenerator|smart-composer|smart-chat|ai-|mcp|agent|whisper|assistant)/.test(probe)) {
    return "ai";
  }
  if (lowId.startsWith("smart-") || /\bsmart\b/.test(probe)) {
    return "smart";
  }
  if (/(excalidraw|pdf|canvas|kanban|mermaid|diagram|slides|pandoc|mindmap|draw)/.test(probe)) {
    return "creative";
  }
  return "other";
}

export function buildPluginGroups(
  manifests: Record<string, { id?: string; name?: string; version?: string; description?: string }>,
  enabledIds: Iterable<string>,
  filterQuery = "",
): PluginGroup[] {
  const enabledSet = new Set<string>(Array.from(enabledIds, s => String(s)));
  const q = String(filterQuery || "").trim().toLowerCase();
  const buckets = new Map<PluginGroupId, PluginEntry[]>();
  for (const g of GROUP_ORDER) buckets.set(g.id, []);

  for (const [key, m] of Object.entries(manifests || {})) {
    const id = (m?.id || key || "").trim();
    if (!id) continue;
    const name = (m?.name || id).trim();
    const version = (m?.version || "").trim();
    const description = (m?.description || "").trim();
    if (q && !id.toLowerCase().includes(q) && !name.toLowerCase().includes(q) && !description.toLowerCase().includes(q)) {
      continue;
    }
    const group = classifyPluginGroup(id, name);
    const entry: PluginEntry = {
      id,
      name,
      version,
      description,
      enabled: enabledSet.has(id),
      group,
      protected: PROTECTED_PLUGIN_IDS.has(id),
      warning: WARN_SYNC_PLUGIN_IDS.has(id) ? "⚠️ Git übernimmt Sync" : undefined,
    };
    buckets.get(group)!.push(entry);
  }

  const out: PluginGroup[] = [];
  for (const g of GROUP_ORDER) {
    const items = buckets.get(g.id) || [];
    if (!items.length) continue;
    items.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name, "de");
    });
    out.push({ id: g.id, title: g.title, items });
  }
  return out;
}

export class PluginSwitcherModal extends Modal {
  private query = "";
  private listEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;

  constructor(app: App) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ki-z-plugin-modal");

    contentEl.createEl("h3", { text: "🧩 On-Demand Plugin-Schaltzentrale" });
    this.summaryEl = contentEl.createDiv({ cls: "ki-z-plugin-summary" });

    const searchInput = contentEl.createEl("input", {
      cls: "ki-z-plugin-search",
      attr: {
        type: "search",
        placeholder: "Plugin suchen (z. B. excalidraw, copilot, pdf, smart)…",
        "aria-label": "Installierte Plugins filtern",
      },
    });
    searchInput.addEventListener("input", () => {
      this.query = searchInput.value;
      this.renderList();
    });

    this.listEl = contentEl.createDiv({ cls: "ki-z-plugin-list" });
    contentEl.createDiv({
      cls: "ki-z-plugin-foot",
      text: "Kein Plugin wird entfernt — alle installierten Plugins bleiben erhalten und können jederzeit bei Bedarf zugeschaltet werden.",
    });

    this.renderList();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private getPluginManager(): {
    manifests: Record<string, { id?: string; name?: string; version?: string; description?: string }>;
    enabledPlugins: Set<string>;
    enablePluginAndSave?: (id: string) => Promise<void>;
    disablePluginAndSave?: (id: string) => Promise<void>;
  } | null {
    const pm = (this.app as any)?.plugins;
    if (!pm || !pm.manifests) return null;
    return pm;
  }

  private renderList(): void {
    const listEl = this.listEl;
    if (!listEl) return;
    listEl.empty();

    const pm = this.getPluginManager();
    if (!pm) {
      listEl.createDiv({ cls: "ki-z-dash-empty", text: "Obsidian Plugin-Manager nicht verfügbar." });
      return;
    }

    const totalInstalled = Object.keys(pm.manifests || {}).length;
    const enabledSet: Set<string> = pm.enabledPlugins instanceof Set ? pm.enabledPlugins : new Set<string>();
    if (this.summaryEl) {
      this.summaryEl.setText(enabledSet.size + " aktiv · " + totalInstalled + " installiert · 0 gelöscht");
    }

    const groups = buildPluginGroups(pm.manifests, enabledSet, this.query);
    if (!groups.length) {
      listEl.createDiv({ cls: "ki-z-dash-empty", text: "Kein Plugin passt zum Filter." });
      return;
    }

    for (const g of groups) {
      const sec = listEl.createDiv({ cls: "ki-z-plugin-group" });
      sec.createEl("h5", { cls: "ki-z-plugin-group-title", text: g.title + " (" + g.items.length + ")" });

      for (const item of g.items) {
        const row = sec.createDiv({ cls: "ki-z-plugin-row" + (item.enabled ? " is-enabled" : "") });
        const info = row.createDiv({ cls: "ki-z-plugin-info" });
        const head = info.createDiv({ cls: "ki-z-plugin-head" });
        head.createSpan({ cls: "ki-z-plugin-name", text: item.name });
        if (item.version) {
          head.createSpan({ cls: "ki-z-plugin-ver", text: "v" + item.version });
        }
        if (item.protected) {
          head.createSpan({ cls: "ki-z-plugin-badge is-protected", text: "🔒 Geschützt" });
        }
        if (item.warning) {
          head.createSpan({ cls: "ki-z-plugin-badge is-warn", text: item.warning });
        }
        info.createDiv({ cls: "ki-z-plugin-id", text: item.id });

        const toggleBtn = row.createEl("button", {
          cls: "ki-z-plugin-toggle" + (item.enabled ? " is-on" : ""),
          text: item.enabled ? "✅ Aktiv" : "⚪ Aus",
          attr: {
            type: "button",
            title: item.protected
              ? "Kern-Plugin ist vor versehentlichem Ausschalten geschützt"
              : (item.enabled ? "Plugin bei Bedarf ausschalten" : "Plugin live einschalten"),
          },
        });
        if (item.protected) {
          toggleBtn.disabled = true;
        } else {
          toggleBtn.addEventListener("click", () => {
            void this.togglePlugin(item, toggleBtn);
          });
        }
      }
    }
  }

  private async togglePlugin(item: PluginEntry, btn: HTMLButtonElement): Promise<void> {
    const pm = this.getPluginManager();
    if (!pm) return;
    btn.disabled = true;
    btn.setText("…");
    try {
      if (item.enabled) {
        if (typeof pm.disablePluginAndSave === "function") {
          await pm.disablePluginAndSave(item.id);
        }
        new Notice("Plugin ausgeschaltet (bleibt installiert): " + item.name);
      } else {
        if (typeof pm.enablePluginAndSave === "function") {
          await pm.enablePluginAndSave(item.id);
        }
        new Notice("Plugin aktiviert: " + item.name);
      }
    } catch (e) {
      new Notice("Plugin-Wechsel fehlgeschlagen: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      this.renderList();
    }
  }
}
