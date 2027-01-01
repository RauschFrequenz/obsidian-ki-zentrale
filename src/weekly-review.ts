// KI-Zentrale v1.8.0 – 🗓️ Wochenrückblick (Lokal/NPU, #privat-sicher).

import { ExecutionMode, PrivateRouteTarget, isPrivateNote, planPrivateRoute } from "./npu-actions";

export const DEFAULT_DAILY_NOTES_FOLDER = "Tagesnotizen";

export interface DailyNoteEntry {
  path: string;
  dateIso: string;
  content: string;
  isPrivate: boolean;
}

function normalizeFolder(folder: string): string {
  return folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/**
 * Extrahiert ein ISO-Datum (YYYY-MM-DD) aus dem Dateinamen einer Tagesnotiz.
 */
export function extractIsoDateFromPath(path: string): string | null {
  const norm = path.replace(/\\/g, "/");
  const base = norm.slice(norm.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const m = /(^|\D)(\d{4}-\d{2}-\d{2})(\D|$)/.exec(base);
  if (!m) return null;
  const iso = m[2];
  const [y, mo, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return iso;
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, mo, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + deltaDays));
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return yy + "-" + mm + "-" + dd;
}

/**
 * Wählt alle Tagesnotizen der letzten N Tage (Standard: 7 Tage inklusive todayIso)
 * aus dem konfigurierten Tagesnotizen-Ordner aus, chronologisch aufsteigend sortiert.
 */
export function selectWeeklyDailyNotes(
  files: readonly { path: string; content: string }[],
  opts: { folder?: string; todayIso?: string; days?: number } = {},
): DailyNoteEntry[] {
  const folder = normalizeFolder(opts.folder ?? DEFAULT_DAILY_NOTES_FOLDER);
  const todayIso = (opts.todayIso || new Date().toISOString().slice(0, 10)).trim();
  const days = Math.max(1, Math.min(31, opts.days ?? 7));
  const startIso = shiftIsoDate(todayIso, -(days - 1));
  const folderPrefix = folder ? folder.toLowerCase() + "/" : "";

  const matches: DailyNoteEntry[] = [];
  for (const f of files) {
    const p = f.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!p.toLowerCase().endsWith(".md")) continue;
    if (folderPrefix && !p.toLowerCase().startsWith(folderPrefix)) continue;
    if (p.split("/").some(seg => seg.startsWith("."))) continue;
    const dateIso = extractIsoDateFromPath(p);
    if (!dateIso) continue;
    if (dateIso < startIso || dateIso > todayIso) continue;
    if (!f.content.trim()) continue;
    matches.push({
      path: p,
      dateIso,
      content: f.content.trim(),
      isPrivate: isPrivateNote(p, f.content),
    });
  }
  matches.sort((a, b) => a.dateIso.localeCompare(b.dateIso) || a.path.localeCompare(b.path));
  return matches;
}

/**
 * Baut den strukturierten deutschen Prompt für den Wochenrückblick (rein lesend, NPU-optimiert).
 */
export function buildWeeklyReviewPrompt(
  notes: readonly DailyNoteEntry[],
  opts: { todayIso?: string; maxCharsPerNote?: number; maxTotalChars?: number } = {},
): string {
  const todayIso = (opts.todayIso || new Date().toISOString().slice(0, 10)).trim();
  const maxPerNote = opts.maxCharsPerNote ?? 1800;
  const maxTotal = opts.maxTotalChars ?? 9000;

  let remaining = maxTotal;
  const sections: string[] = [];
  for (const n of notes) {
    if (remaining <= 120) break;
    const limit = Math.min(maxPerNote, remaining);
    const body = n.content.length > limit ? n.content.slice(0, limit).trimEnd() + "\n[… gekürzt]" : n.content;
    remaining -= body.length;
    sections.push("### " + n.dateIso + " (" + n.path + ")\n" + body);
  }

  const rangeLabel = notes.length > 0
    ? notes[0].dateIso + " bis " + notes[notes.length - 1].dateIso
    : todayIso;

  return [
    "Erstelle auf Deutsch einen kompakten, sachlichen **Wochenrückblick** für den Zeitraum **" + rangeLabel + "** (Stand: " + todayIso + ").",
    "Halte dich strikt an die Fakten aus den folgenden Tagesnotizen – erfinde nichts hinzu und bewahre vorhandene [[Wikilinks]].",
    "Gliedere die Antwort exakt in diese 4 Abschnitte:",
    "## 1. Erfolge & Ergebnisse",
    "## 2. Entscheidungen",
    "## 3. Lernfortschritt",
    "## 4. Offene Punkte für nächste Woche",
    "WICHTIG: Rein lesend – überschreibe keine bestehenden Notizen und rufe keine Schreib-Tools auf.",
    "",
    "--- TAGESNOTIZEN (" + notes.length + ") ---",
    sections.join("\n\n"),
  ].join("\n");
}

/**
 * Wochenrückblick verarbeitet persönliche Tagesnotizen und bleibt daher immer strikt lokal.
 */
export function selectWeeklyReviewRoute(input: {
  npuEnabled: boolean;
  executionMode: ExecutionMode;
  isMobile: boolean;
}): PrivateRouteTarget {
  return planPrivateRoute(input);
}
