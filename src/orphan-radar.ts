// KI-Zentrale v1.8.0 – 🕸️ Graph-Waisen-Radar (Lokal/NPU, rein lesend).

import { ExecutionMode, PrivateRouteTarget, isPrivateNote, planPrivateRoute } from "./npu-actions";

export const DEFAULT_EXCLUDED_ORPHAN_FOLDERS: readonly string[] = [
  "Vorlagen",
  "Templates",
  "Archiv",
  "Archive",
  "KI-Zentrale Ergebnis",
  "30_Runs",
  ".obsidian",
  ".trash",
];

export interface VaultLinkNote {
  path: string;
  basename: string;
  content: string;
}

export interface OrphanNoteInfo {
  path: string;
  basename: string;
  excerpt: string;
  isPrivate: boolean;
}

export interface HubNoteInfo {
  path: string;
  basename: string;
  degree: number;
}

export interface OrphanAnalysis {
  totalNotes: number;
  scannedNotes: number;
  orphans: OrphanNoteInfo[];
  hubs: HubNoteInfo[];
}

const MEDIA_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|pdf|mp3|wav|m4a|ogg|flac|mp4|mov|webm|zip|csv|xlsx|docx)$/i;

function stripCodeBlocks(content: string): string {
  return content
    .replace(/\`\`\`[\s\S]*?\`\`\`/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "")
    .replace(/\`[^\`\n]+\`/g, "");
}

function stripFrontmatter(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
}

function cleanExcerpt(content: string, maxLen = 180): string {
  const plain = stripCodeBlocks(stripFrontmatter(content))
    .replace(/^#+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "(ohne Textvorschau)";
  return plain.length > maxLen ? plain.slice(0, maxLen).trimEnd() + "…" : plain;
}

/**
 * Extrahiert alle [[Wikilink]]-Ziele aus einer Markdown-Notiz (ohne Codeblöcke und Medien-Einbettungen).
 */
export function extractWikilinks(content: string): string[] {
  const cleaned = stripCodeBlocks(content);
  const re = /(!)?\[\[([^\]\r\n]+)\]\]/g;
  const targets: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const isEmbed = Boolean(m[1]);
    let raw = m[2].trim();
    const pipeIdx = raw.indexOf("|");
    if (pipeIdx >= 0) raw = raw.slice(0, pipeIdx).trim();
    const hashIdx = raw.indexOf("#");
    if (hashIdx >= 0) raw = raw.slice(0, hashIdx).trim();
    if (!raw) continue;
    if (isEmbed && MEDIA_EXT_RE.test(raw)) continue;
    if (MEDIA_EXT_RE.test(raw)) continue;
    targets.push(raw.replace(/\.md$/i, "").replace(/\\/g, "/"));
  }
  return targets;
}

/**
 * Prüft, ob ein Pfad aus dem Waisen-Radar ausgeschlossen wird (Vorlagen, Archiv, Systemordner).
 */
export function isExcludedOrphanPath(
  path: string,
  excludedFolders: readonly string[] = DEFAULT_EXCLUDED_ORPHAN_FOLDERS,
): boolean {
  const norm = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = norm.split("/");
  if (segments.some(seg => seg.startsWith("."))) return true;
  const lower = norm.toLowerCase();
  for (const folder of excludedFolders) {
    const f = folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!f) continue;
    if (lower === f || lower.startsWith(f + "/")) return true;
  }
  return false;
}

/**
 * Analysiert den Wikilink-Graphen des Vaults und findet echte Waisen-Notizen
 * (0 eingehende und 0 ausgehende Links) sowie zentrale Hub-Notizen als Link-Kandidaten.
 */
export function analyzeVaultOrphans(
  notes: readonly VaultLinkNote[],
  opts: { excludedFolders?: readonly string[]; maxOrphans?: number; maxHubs?: number; indexedLinks?: readonly { source: string; target: string }[] } = {},
): OrphanAnalysis {
  const excludedFolders = opts.excludedFolders ?? DEFAULT_EXCLUDED_ORPHAN_FOLDERS;
  const maxOrphans = opts.maxOrphans ?? 25;
  const maxHubs = opts.maxHubs ?? 20;

  const byPathNoExt = new Map<string, string>();
  const byBasename = new Map<string, string[]>();

  for (const n of notes) {
    const norm = n.path.replace(/\\/g, "/").replace(/^\/+/, "");
    const noExt = norm.replace(/\.md$/i, "").toLowerCase();
    byPathNoExt.set(noExt, norm);
    const baseKey = n.basename.toLowerCase();
    const list = byBasename.get(baseKey);
    if (list) list.push(norm);
    else byBasename.set(baseKey, [norm]);
  }

  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  for (const n of notes) {
    const norm = n.path.replace(/\\/g, "/").replace(/^\/+/, "");
    outgoing.set(norm, new Set());
    incoming.set(norm, new Set());
  }

  for (const n of notes) {
    const src = n.path.replace(/\\/g, "/").replace(/^\/+/, "");
    const links = extractWikilinks(n.content);
    const srcOut = outgoing.get(src)!;
    for (const rawTarget of links) {
      const key = rawTarget.toLowerCase();
      let resolved = byPathNoExt.get(key);
      if (!resolved) {
        const base = key.includes("/") ? key.slice(key.lastIndexOf("/") + 1) : key;
        const candidates = byBasename.get(base);
        if (candidates && candidates.length > 0) resolved = candidates[0];
      }
      if (!resolved || resolved === src) continue;
      srcOut.add(resolved);
      incoming.get(resolved)?.add(src);
    }
  }

  // Zusätzlich von Obsidian erkannte Links (z. B. Markdown-Links) berücksichtigen.
  for (const edge of opts.indexedLinks ?? []) {
    if (edge.source === edge.target || !outgoing.has(edge.source) || !incoming.has(edge.target)) continue;
    outgoing.get(edge.source)!.add(edge.target);
    incoming.get(edge.target)!.add(edge.source);
  }

  const orphans: OrphanNoteInfo[] = [];
  const hubs: HubNoteInfo[] = [];
  let scannedNotes = 0;

  for (const n of notes) {
    const norm = n.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (isExcludedOrphanPath(norm, excludedFolders)) continue;
    scannedNotes++;
    const outCount = outgoing.get(norm)?.size ?? 0;
    const inCount = incoming.get(norm)?.size ?? 0;
    if (outCount === 0 && inCount === 0) {
      orphans.push({
        path: norm,
        basename: n.basename,
        excerpt: cleanExcerpt(n.content),
        isPrivate: isPrivateNote(norm, n.content),
      });
    } else {
      hubs.push({
        path: norm,
        basename: n.basename,
        degree: outCount + inCount,
      });
    }
  }

  orphans.sort((a, b) => a.path.localeCompare(b.path, "de"));
  hubs.sort((a, b) => b.degree - a.degree || a.basename.localeCompare(b.basename, "de"));

  return {
    totalNotes: notes.length,
    scannedNotes,
    orphans: orphans.slice(0, maxOrphans),
    hubs: hubs.slice(0, maxHubs),
  };
}

/**
 * Formatiert eine rein lesende Übersicht (auch nutzbar, wenn 0 Waisen gefunden wurden).
 */
export function formatOrphanRadarSummary(analysis: OrphanAnalysis): string {
  if (analysis.orphans.length === 0) {
    return [
      "## 🕸️ Graph-Waisen-Radar",
      "",
      "Geprüfte Notizen: **" + analysis.scannedNotes + "** (gesamt im Vault: " + analysis.totalNotes + ")",
      "",
      "✅ **Keine Waisen-Notizen gefunden** – alle geprüften Notizen sind bereits mindestens einmal verlinkt.",
    ].join("\n");
  }
  const lines = [
    "## 🕸️ Graph-Waisen-Radar",
    "",
    "Geprüfte Notizen: **" + analysis.scannedNotes + "** · Gefundene Waisen (0 eingehend, 0 ausgehend): **" + analysis.orphans.length + "**",
    "",
  ];
  for (const o of analysis.orphans) {
    lines.push("- [[" + o.path.replace(/\.md$/i, "") + "]] (" + o.path + ")");
  }
  return lines.join("\n");
}

/**
 * Erstellt den lokalen NPU-Prompt für konkrete [[Wikilink]]-Verbindungsvorschläge (strikt lesend).
 */
export function buildOrphanRadarPrompt(
  analysis: OrphanAnalysis,
  opts: { maxOrphansInPrompt?: number; maxHubsInPrompt?: number } = {},
): string {
  const maxOrphans = opts.maxOrphansInPrompt ?? 12;
  const maxHubs = opts.maxHubsInPrompt ?? 20;
  const orphans = analysis.orphans.slice(0, maxOrphans);
  const hubs = analysis.hubs.slice(0, maxHubs);

  const orphanLines = orphans.map((o, i) =>
    (i + 1) + ". [[" + o.path.replace(/\.md$/i, "") + "]] (" + o.path + ") — Vorschau: " + o.excerpt
  );
  const hubLines = hubs.length > 0
    ? hubs.map(h => "- [[" + h.basename + "]] (" + h.degree + " Links)")
    : ["- (keine Hub-Notizen vorhanden)"];

  return [
    "Führe das **Graph-Waisen-Radar** auf Deutsch aus.",
    "Unten stehen isolierte Waisen-Notizen (0 eingehende und 0 ausgehende Links) sowie existierende vernetzte Notizen im Vault.",
    "Schlage für jede Waisen-Notiz 1 bis 3 konkrete [[Wikilink]]-Verbindungen vor und begründe jede Verbindung in einem kurzen Satz.",
    "Regeln:",
    "- Verwende AUSSCHLIESSLICH tatsächlich existierende Notiztitel aus den Listen unten.",
    "- Rein lesend: rufe KEINE Schreib-Tools (create_note, update_note, append_note) auf und ändere keine Dateien.",
    "",
    "### Gefundene Waisen-Notizen (" + orphans.length + " von " + analysis.orphans.length + ")",
    orphanLines.join("\n"),
    "",
    "### Existierende Hub-Notizen als Link-Ziele",
    hubLines.join("\n"),
  ].join("\n");
}

/**
 * Graph-Waisen-Radar liest den Vault-Inhalt und läuft daher immer strikt lokal.
 */
export function selectOrphanRadarRoute(input: {
  npuEnabled: boolean;
  executionMode: ExecutionMode;
  isMobile: boolean;
}): PrivateRouteTarget {
  return planPrivateRoute(input);
}
