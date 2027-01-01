// KI-Zentrale v1.4.0 – 3 lokale NPU-Smart-Aktionen (reine, unit-getestete Helfer).
// 1) 🔒 #privat-Offline-Modus   2) ✨ Notiz für Graph aufbereiten   3) 🎯 Nächste Schritte & Zusammenfassung

import { containsPrivateMarker, isPrivatePath } from "./router-client";

export type ExecutionMode = "auto" | "router" | "direct";

export const GRAPH_STATUSES = ["aktiv", "offen", "erledigt", "blockiert"] as const;
export type GraphStatus = typeof GRAPH_STATUSES[number];

export const NEXT_STEPS_HEADING = "## Nächste Schritte (KI-Zentrale)";
export const GRAPH_TITLE_LIMIT = 120;
export const MAX_NOTE_CHARS = 24000;

export const PRIVATE_OFFLINE_NOTICE =
  "🔒 #privat: Cloud-Übertragung blockiert – diese Notiz bleibt zu 100 % lokal. " +
  "Bitte den Schalter ⚡ S25 NPU (MobiInfer) im rechten KI-Zentrale-Reiter einschalten und in MobiInfer den Local API Server auf Port 8080 starten " +
  "(am PC alternativ den PC-Router mit lokalem Ollama nutzen).";

export class PrivateOfflineBlockedError extends Error {
  constructor(detail = "") {
    super(PRIVATE_OFFLINE_NOTICE + (detail ? "\nDetails: " + detail : ""));
    this.name = "PrivateOfflineBlockedError";
  }
}

// ---------------------------------------------------------------------------
// 1) 🔒 #privat-Offline-Modus
// ---------------------------------------------------------------------------

/** Erkennt private Ordner: 80_Private sowie jeden Ordner, dessen Name mit "privat" beginnt. */
export function isPrivateFolderPath(path: string): boolean {
  if (isPrivatePath(path)) return true;
  const parts = path.replace(/\\/g, "/").toLowerCase().split("/");
  parts.pop(); // Dateiname selbst zählt nicht
  return parts.some(p => /^privat(?:e|es)?(?:[-_ ].*)?$/.test(p));
}

/** Prüft Frontmatter-Tags (inline oder Liste) auf "privat". */
function frontmatterTagsPrivate(text: string): boolean {
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!fm) return false;
  const front = fm[1];
  if (/^(?:isPrivate|private)\s*:\s*["']?true["']?\s*$/im.test(front)) return true;
  if (/^(?:tags|tag)\s*:[^\r\n]*(?:\bprivat\b)/im.test(front)) return true;
  if (/^(?:tags|tag)\s*:\s*\r?\n(?:[ \t]*-[^\r\n]*\r?\n)*[ \t]*-[ \t]*["']?#?privat["']?[ \t]*(?:\r?\n|$)/im.test(front + "\n")) return true;
  return false;
}

export function isPrivateNote(path: string, content: string): boolean {
  return isPrivateFolderPath(path) || containsPrivateMarker(content) || frontmatterTagsPrivate(content);
}

export interface PrivateStateInput {
  /** Schalter 🔒 #privat (nur NPU) im rechten Reiter. */
  offlineMode: boolean;
  /** Checkbox #privat im Direkt-Chat. */
  forcePrivate?: boolean;
  prompt?: string;
  notePath?: string;
  noteContent?: string;
}

/** Ist die Anfrage privat (Offline-Modus, Checkbox, #privat im Prompt oder private Notiz)? */
export function isPrivateRequest(i: PrivateStateInput): boolean {
  if (i.offlineMode || i.forcePrivate) return true;
  if (i.prompt && containsPrivateMarker(i.prompt)) return true;
  if (i.notePath !== undefined || i.noteContent !== undefined) {
    return isPrivateNote(i.notePath ?? "", i.noteContent ?? "");
  }
  return false;
}

export type PrivateRouteTarget = "local-npu" | "router-local" | "blocked";

export interface PrivateRouteInput {
  npuEnabled: boolean;
  executionMode: ExecutionMode;
  isMobile: boolean;
}

/**
 * Strikte Route für private Anfragen:
 * - S25 NPU eingeschaltet -> immer lokale NPU
 * - Handy (oder Direkt-Modus) ohne NPU -> blockiert (niemals Cloud)
 * - PC im Router-/Auto-Modus ohne NPU -> PC-Router mit lokalem Ollama (bei Fehler blockiert, kein Cloud-Fallback)
 */
export function planPrivateRoute(i: PrivateRouteInput): PrivateRouteTarget {
  if (i.npuEnabled) return "local-npu";
  if (i.isMobile || i.executionMode === "direct") return "blocked";
  return "router-local";
}

// ---------------------------------------------------------------------------
// Gemeinsame Helfer
// ---------------------------------------------------------------------------

/** Entfernt umschließende Markdown-Codeblöcke, die Modelle gern um die ganze Antwort legen. */
export function stripOuterCodeFence(text: string): string {
  const t = text.replace(/^\uFEFF/, "").trim();
  const m = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(t);
  return m ? m[1].trim() : t;
}

export function truncateNote(content: string, max = MAX_NOTE_CHARS): string {
  if (content.length <= max) return content;
  return content.slice(0, max) + "\n\n[… Notiz für die lokale KI gekürzt …]";
}

function splitFrontmatter(text: string): { front: string | null; body: string } {
  const clean = text.replace(/^\uFEFF/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(clean);
  if (!m) return { front: null, body: clean };
  return { front: m[1], body: clean.slice(m[0].length) };
}

// ---------------------------------------------------------------------------
// 2) ✨ Notiz für Graph aufbereiten & verlinken
// ---------------------------------------------------------------------------

export interface VaultNoteInfo {
  path: string;
  basename: string;
  mtime: number;
}

const ARCHIVE_SEGMENT = /^(?:\d+[_ -])?(?:archiv|archive|spiegel[-_ ]und[-_ ]archiv)$/i;

export function isArchiveNoisePath(path: string): boolean {
  const parts = path.replace(/\\/g, "/").split("/");
  if (parts.some(p => p.startsWith("."))) return true;
  return parts.some(p => ARCHIVE_SEGMENT.test(p.trim()));
}

function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3);
}

/**
 * Wählt bis zu `limit` vorhandene Notiztitel für den Prompt:
 * zuerst Titel, die inhaltlich zur aktiven Notiz passen, dann die zuletzt bearbeiteten.
 * Archiv-/Spiegel-Ordner und die aktive Notiz selbst werden ausgeschlossen.
 */
export function selectGraphNoteTitles(
  notes: VaultNoteInfo[],
  activePath: string,
  activeContent: string,
  limit = GRAPH_TITLE_LIMIT,
): string[] {
  const haystack = " " + (activeContent + " " + activePath).toLowerCase() + " ";
  const hayTokens = new Set(tokens(activeContent + " " + activePath));
  const seen = new Set<string>();
  const scored: { title: string; score: number; mtime: number }[] = [];
  for (const n of notes) {
    if (!/\.md$/i.test(n.path)) continue;
    if (n.path === activePath) continue;
    if (isArchiveNoisePath(n.path)) continue;
    const title = n.basename.replace(/\.md$/i, "").trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let score = 0;
    if (haystack.includes(key)) score += 10;
    for (const t of tokens(title)) if (hayTokens.has(t)) score += 2;
    scored.push({ title, score, mtime: n.mtime || 0 });
  }
  scored.sort((a, b) => b.score - a.score || b.mtime - a.mtime || a.title.localeCompare(b.title, "de"));
  return scored.slice(0, Math.max(0, limit)).map(s => s.title);
}

export function buildGraphPrompt(noteTitle: string, content: string, titles: string[]): string {
  const list = titles.length ? titles.map(t => "- " + t).join("\n") : "- (keine weiteren Notizen vorhanden)";
  return [
    "Du bist ein Assistent für einen Obsidian-Vault. Bereite die folgende Notiz sauber auf und verlinke sie für die Graph-Ansicht.",
    "",
    "Regeln:",
    "1. Beginne mit YAML-Frontmatter zwischen --- Zeilen mit genau diesen Feldern:",
    "   status: einer von " + GRAPH_STATUSES.join(", ") + " (aktiv = in Arbeit, offen = noch nicht begonnen, erledigt = abgeschlossen, blockiert = wartet auf etwas)",
    "   tags: eine Liste passender Tags, z. B. [projekt, dj]",
    "   Vorhandene andere Frontmatter-Felder der Notiz unverändert übernehmen.",
    "2. Strukturiere den Inhalt als sauberes Obsidian-Markdown (Überschriften, Listen). Erfinde KEINE Fakten und lass nichts Wichtiges weg.",
    "3. Setze echte [[Wikilinks]] NUR auf Titel aus der Liste unten und NUR dort, wo sie inhaltlich wirklich passen. Erfinde keine neuen Notiztitel.",
    "4. Antworte auf Deutsch und gib NUR die fertige Notiz zurück – ohne Einleitung, ohne Erklärung, ohne umschließenden Codeblock.",
    "",
    "Vorhandene Notiztitel im Vault:",
    list,
    "",
    "Aktive Notiz: " + noteTitle,
    "-----",
    truncateNote(content),
    "-----",
  ].join("\n");
}

function normalizeStatus(value: string): GraphStatus | null {
  const v = value.trim().replace(/^["']|["']$/g, "").toLowerCase();
  if ((GRAPH_STATUSES as readonly string[]).includes(v)) return v as GraphStatus;
  const map: Record<string, GraphStatus> = {
    active: "aktiv", "in arbeit": "aktiv", in_arbeit: "aktiv", running: "aktiv", doing: "aktiv",
    open: "offen", todo: "offen", neu: "offen", new: "offen", queued: "offen",
    done: "erledigt", completed: "erledigt", fertig: "erledigt", closed: "erledigt",
    blocked: "blockiert", waiting: "blockiert", wartend: "blockiert",
  };
  return map[v] ?? null;
}

function yamlQuote(s: string): string {
  return /^[\p{L}\p{N}_\-/]+$/u.test(s) ? s : JSON.stringify(s);
}

/**
 * Sichert das Frontmatter einer Graph-Aufbereitung ab:
 * - status wird auf aktiv/offen/erledigt/blockiert normalisiert (Fallback: bisheriger Status der Notiz, sonst "offen")
 * - #privat bleibt erhalten, falls die Originalnotiz privat war
 */
export function sanitizeGraphResult(result: string, originalContent: string, originalPath = ""): string {
  const cleaned = stripOuterCodeFence(result);
  const orig = splitFrontmatter(originalContent);
  const origStatusMatch = orig.front ? /^status\s*:\s*(.+)$/im.exec(orig.front) : null;
  const fallback = (origStatusMatch && normalizeStatus(origStatusMatch[1])) || "offen";
  const wasPrivate = isPrivateNote(originalPath, originalContent);

  const parts = splitFrontmatter(cleaned);
  let lines: string[];
  let body: string;
  if (parts.front === null) {
    lines = [];
    body = cleaned;
  } else {
    lines = parts.front.split(/\r?\n/);
    body = parts.body;
  }

  const idx = lines.findIndex(l => /^status\s*:/i.test(l));
  if (idx >= 0) {
    const normalized = normalizeStatus(lines[idx].replace(/^status\s*:\s*/i, "")) ?? fallback;
    lines[idx] = "status: " + normalized;
  } else {
    lines.unshift("status: " + fallback);
  }

  if (wasPrivate) {
    const tagIdx = lines.findIndex(l => /^tags\s*:/i.test(l));
    const hasPrivateTag = tagIdx >= 0 && (
      /\bprivat\b/i.test(lines[tagIdx]) ||
      lines.slice(tagIdx + 1).some((l, i, arr) => /^[ \t]*-/.test(l) && /privat/i.test(l) && arr.slice(0, i).every(x => /^[ \t]*-/.test(x)))
    );
    if (!hasPrivateTag) {
      if (tagIdx < 0) {
        lines.push("tags: [privat]");
      } else if (/^tags\s*:\s*\[(.*)\]\s*$/i.test(lines[tagIdx])) {
        lines[tagIdx] = lines[tagIdx].replace(/\]\s*$/, (m) => {
          const inner = /^tags\s*:\s*\[(.*)\]/i.exec(lines[tagIdx])?.[1] ?? "";
          return (inner.trim() ? ", " : "") + "privat]";
        });
      } else if (/^tags\s*:\s*$/i.test(lines[tagIdx])) {
        lines.splice(tagIdx + 1, 0, "  - privat");
      } else {
        const inline = lines[tagIdx].replace(/^tags\s*:\s*/i, "").split(/[\s,]+/).filter(Boolean);
        lines[tagIdx] = "tags: [" + [...inline, "privat"].map(yamlQuote).join(", ") + "]";
      }
    }
    if (!lines.some(l => /^isPrivate\s*:/i.test(l)) && /^isPrivate\s*:\s*true/im.test(orig.front ?? "")) {
      lines.push("isPrivate: true");
    }
  }

  return "---\n" + lines.join("\n") + "\n---\n" + body.replace(/^\r?\n/, "").trimEnd() + "\n";
}

/** Entfernt [[Wikilinks]] auf Titel, die es im Vault nicht gibt (macht sie zu normalem Text). */
export function removeUnknownWikilinks(markdown: string, allowedTitles: string[], activeTitle = ""): string {
  const allowed = new Set(allowedTitles.map(t => t.toLowerCase()));
  if (activeTitle) allowed.add(activeTitle.toLowerCase());
  return markdown.replace(/\[\[([^\]|#^]+)((?:[#^][^\]|]*)?)(?:\|([^\]]*))?\]\]/g, (all, target: string, sub: string, alias?: string) => {
    const t = target.trim().replace(/\.md$/i, "");
    const base = t.split("/").pop() ?? t;
    if (allowed.has(t.toLowerCase()) || allowed.has(base.toLowerCase())) return all;
    return alias ?? (target.trim() + (sub ?? ""));
  });
}

// ---------------------------------------------------------------------------
// 3) 🎯 Nächste Schritte & Zusammenfassung
// ---------------------------------------------------------------------------

export function buildNextStepsPrompt(noteTitle: string, content: string): string {
  return [
    "Du bist ein Assistent für Projekt- und Themen-Notizen in Obsidian. Analysiere die folgende Notiz.",
    "",
    "Gib das Ergebnis auf Deutsch als Obsidian-Markdown in genau dieser Struktur zurück:",
    "",
    "### Zusammenfassung",
    "- 3 bis 5 kurze Stichpunkte",
    "",
    "### Offene Punkte",
    "- [ ] jeder offene Punkt als Obsidian-Aufgabe",
    "",
    "### Konkrete nächste Schritte",
    "1. priorisiert, konkret und umsetzbar",
    "",
    "Regeln: Erfinde keine Fakten. Nutze nur Informationen aus der Notiz. Keine Einleitung, keine Erklärung, kein umschließender Codeblock.",
    "",
    "Notiz: " + noteTitle,
    "-----",
    truncateNote(content),
    "-----",
  ].join("\n");
}

/** Hängt Text sauber unter eine Überschrift an; legt die Überschrift am Ende an, falls sie fehlt. */
export function appendUnderHeading(existing: string, addition: string, heading = NEXT_STEPS_HEADING): string {
  const add = stripOuterCodeFence(addition).trim();
  const base = existing.replace(/\s+$/, "");
  const lines = base.split("\n");
  const level = (/^(#+)\s/.exec(heading)?.[1].length) ?? 2;
  const hIdx = lines.findIndex(l => l.trim() === heading.trim());
  if (hIdx < 0) {
    return (base ? base + "\n\n" : "") + heading + "\n\n" + add + "\n";
  }
  let end = lines.length;
  for (let i = hIdx + 1; i < lines.length; i++) {
    const m = /^(#+)\s/.exec(lines[i]);
    if (m && m[1].length <= level) { end = i; break; }
  }
  const before = lines.slice(0, end).join("\n").replace(/\s+$/, "");
  const after = lines.slice(end).join("\n");
  const tail = after.replace(/^\s+|\s+$/g, "");
  return before + "\n\n" + add + "\n" + (tail ? "\n" + tail + "\n" : "");
}

/** Hängt Text einfach unten an die Notiz an (mit Leerzeile dazwischen). */
export function appendToNote(existing: string, addition: string): string {
  const add = stripOuterCodeFence(addition).trim();
  const base = existing.replace(/\s+$/, "");
  return (base ? base + "\n\n" : "") + add + "\n";
}
