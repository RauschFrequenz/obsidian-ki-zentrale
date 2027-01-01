// KI-Zentrale v1.6.0 – Lokale NPU-Skill-Schnellaktionen (Vault-Tools + lokale NPU, #privat-sicher).

import { ExecutionMode, planPrivateRoute, PrivateRouteTarget } from "./npu-actions";

export type LocalSkillId = "daily-briefing" | "note-triage" | "topic-chat-update";

export interface LocalSkillSpec {
  id: LocalSkillId;
  label: string;
  commandId: string;
  commandName: string;
  description: string;
  readOnly: boolean;
  needsActiveNote: boolean;
}

export const LOCAL_NPU_SKILLS: readonly LocalSkillSpec[] = [
  {
    id: "daily-briefing",
    label: "📋 Tages-Briefing (Lokal)",
    commandId: "local-skill-daily-briefing",
    commandName: "Lokaler NPU-Skill: 📋 Tages-Briefing (Aufgaben & Fokus)",
    description: "Liest Start.md und offene Aufgaben (- [ ]) lokal auf der NPU – rein lesend, keine Schreibzugriffe.",
    readOnly: true,
    needsActiveNote: false,
  },
  {
    id: "note-triage",
    label: "📥 Notizen-Triage (Lokal)",
    commandId: "local-skill-note-triage",
    commandName: "Lokaler NPU-Skill: 📥 Notizen-Triage (Inbox & Frontmatter)",
    description: "Prüft Inbox- und aktuelle Notizen und schlägt Frontmatter, Tags und Wikilinks per Freigabe-Karte vor.",
    readOnly: false,
    needsActiveNote: false,
  },
  {
    id: "topic-chat-update",
    label: "💬 Themen-Chat-Update (Lokal)",
    commandId: "local-skill-topic-chat-update",
    commandName: "Lokaler NPU-Skill: 💬 Themen-Chat-Update (1 Thema = 1 Chat)",
    description: "Ordnet die aktive Notiz dem passenden Themen-Chat unter Chats/ zu und schlägt einen kurzen Anhang vor.",
    readOnly: false,
    needsActiveNote: true,
  },
] as const;

export function getLocalSkill(id: LocalSkillId): LocalSkillSpec {
  const found = LOCAL_NPU_SKILLS.find(s => s.id === id);
  if (!found) throw new Error("Unbekannter lokaler NPU-Skill: " + id);
  return found;
}

export interface LocalSkillPromptOptions {
  activeNotePath?: string;
  todayIso?: string;
}

/**
 * Erstellt den strukturierten deutschen Prompt für einen lokalen NPU-Skill.
 * Alle Skills nutzen Vault-Tools und bleiben strikt lokal (#privat-sicher).
 */
export function buildLocalSkillPrompt(id: LocalSkillId, opts: LocalSkillPromptOptions = {}): string {
  const today = (opts.todayIso || new Date().toISOString().slice(0, 10)).trim();
  if (id === "daily-briefing") {
    return [
      "Führe den lokalen Skill **Tages-Briefing** für " + today + " auf Deutsch aus.",
      "Nutze die Vault-Tools rein lesend:",
      "1. Lies `Start.md` (und falls vorhanden `Heute.md`) mit `read_note`.",
      "2. Suche mit `search_notes` nach `- [ ]` (ignoriere Archiv- und Backup-Dateien).",
      "3. Erstelle ein kompaktes, priorisiertes Tages-Briefing mit:",
      "   - **Top 3 Fokus für heute**",
      "   - **Offene Aufgaben nach Projekt** (mit `[[Notiz]]`-Links)",
      "   - **Blocker / Wartet**",
      "WICHTIG: Rein lesend – rufe KEINE Schreib-Tools (`create_note`, `update_note`, `append_note`) auf.",
    ].join("\n");
  }
  if (id === "note-triage") {
    return [
      "Führe den lokalen Skill **Notizen-Triage** für " + today + " auf Deutsch aus.",
      "Nutze die Vault-Tools:",
      "1. Liste aktuelle Notizen im Stammordner und in Inbox-Dateien (`Inbox.md`, `Handy-Inbox.md`) über `list_notes` und `read_note`.",
      "2. Identifiziere bis zu 3 unsortierte oder unvollständige Notizen (fehlendes YAML-Frontmatter, fehlende Tags oder fehlende `[[Wikilinks]]`).",
      "3. Schlage für jede gefundene Notiz eine saubere Struktur (YAML-Frontmatter mit `status`, `tags`, `updated: " + today + "`, passende `[[Wikilinks]]` und nächste Schritte) über `update_note` oder `append_note` vor.",
      "Hinweis: Schreib-Vorschläge erscheinen automatisch als Freigabe-Karte (✅ Übernehmen / ❌ Verwerfen) – fasse deine Triage zusätzlich kurz in der Antwort zusammen.",
    ].join("\n");
  }
  const active = (opts.activeNotePath || "").trim();
  return [
    "Führe den lokalen Skill **Themen-Chat-Update (1 Thema = 1 Chat)** für " + today + " auf Deutsch aus.",
    active ? "Aktive Notiz: `" + active + "` (Inhalt steht im Kontext)." : "Nutze den Inhalt der aktiven Notiz aus dem Kontext.",
    "Nutze die Vault-Tools:",
    "1. Liste mit `list_notes` den Ordner `Chats` auf, um den exakt passenden bestehenden Themen-Chat zu finden.",
    "2. Lege KEINEN neuen doppelten Themen-Chat an (Regel: 1 Thema = 1 Chat).",
    "3. Schlage mit `append_note` einen kurzen, datierten Eintrag (`- " + today + " — ...` mit `[[Wikilink]]` zur aktiven Notiz und max. 3 prägnanten Stichpunkten) für den passenden Chat unter `Chats/` vor.",
    "4. Begründe kurz in deiner Antwort, warum dieser Themen-Chat gewählt wurde.",
  ].join("\n");
}

/**
 * Lokale NPU-Skills laufen niemals über Cloud-APIs:
 * immer lokale S25-NPU (oder am PC lokal über PC-Router/Ollama), sonst blockiert.
 */
export function selectLocalSkillRoute(i: {
  npuEnabled: boolean;
  executionMode: ExecutionMode;
  isMobile: boolean;
}): PrivateRouteTarget {
  return planPrivateRoute(i);
}
