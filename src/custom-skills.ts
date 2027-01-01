// KI-Zentrale v1.8.0 – Eigene dynamische NPU-Skills aus Vorlagen/NPU-Skills/.

import { ExecutionMode, planPrivateRoute } from "./npu-actions";

export const DEFAULT_CUSTOM_SKILLS_FOLDER = "Vorlagen/NPU-Skills";

export type CustomSkillMode = "readonly" | "proposal";

export interface CustomNpuSkill {
  id: string;
  path: string;
  title: string;
  icon: string;
  description: string;
  localOnly: boolean;
  mode: CustomSkillMode;
  template: string;
  needsActiveNote: boolean;
}

export interface CustomSkillPromptContext {
  activeNote?: string;
  activeTitle?: string;
  activePath?: string;
  dateIso?: string;
}

function normalizeVaultFolder(folder: string): string {
  return folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function basenameWithoutExt(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const last = norm.slice(norm.lastIndexOf("/") + 1);
  return last.replace(/\.md$/i, "");
}

function slugId(path: string): string {
  return basenameWithoutExt(path)
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "custom-skill";
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseSimpleFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const clean = text.replace(/^\uFEFF/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(clean);
  if (!m) return { meta: {}, body: clean.trim() };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!kv) continue;
    meta[kv[1].toLowerCase()] = unquoteYamlValue(kv[2]);
  }
  return { meta, body: clean.slice(m[0].length).trim() };
}

function parseBooleanDefaultTrue(raw: string | undefined): boolean {
  if (raw === undefined || raw === "") return true;
  const v = raw.trim().toLowerCase();
  if (v === "false" || v === "0" || v === "no" || v === "nein") return false;
  return true;
}

function parseSkillMode(raw: string | undefined): CustomSkillMode {
  const v = (raw || "").trim().toLowerCase();
  if (v === "proposal" || v === "write" || v === "vorschlag") return "proposal";
  return "readonly";
}

/**
 * Parst eine Markdown-Datei aus Vorlagen/NPU-Skills/ zu einem dynamischen NPU-Skill.
 * Gibt null zurück, wenn der Prompt-Body leer ist.
 */
export function parseCustomSkillMarkdown(path: string, content: string): CustomNpuSkill | null {
  const { meta, body } = parseSimpleFrontmatter(content);
  if (!body) return null;
  const fallbackTitle = basenameWithoutExt(path) || "Eigener Skill";
  const title = (meta.title || meta.name || fallbackTitle).trim() || fallbackTitle;
  const icon = (meta.icon || "🧩").trim() || "🧩";
  const description = (meta.description || meta.beschreibung || ("Eigener Skill aus " + path)).trim();
  const localOnly = parseBooleanDefaultTrue(meta.localonly ?? meta.local_only ?? meta.lokal);
  const mode = parseSkillMode(meta.mode ?? meta.modus);
  const needsActiveNote = /\{\{\s*(active_note|active_title|active_path)\s*\}\}/i.test(body);
  return {
    id: slugId(path),
    path: path.replace(/\\/g, "/"),
    title,
    icon,
    description,
    localOnly,
    mode,
    template: body,
    needsActiveNote,
  };
}

/**
 * Filtert und parst alle gültigen .md-Skills im konfigurierten Ordner (standardmäßig Vorlagen/NPU-Skills).
 */
export function collectCustomSkills(
  files: readonly { path: string; content: string }[],
  folder = DEFAULT_CUSTOM_SKILLS_FOLDER,
): CustomNpuSkill[] {
  const normFolder = normalizeVaultFolder(folder || DEFAULT_CUSTOM_SKILLS_FOLDER);
  if (!normFolder) return [];
  const prefix = normFolder.toLowerCase() + "/";
  const skills: CustomNpuSkill[] = [];
  for (const f of files) {
    const p = f.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!p.toLowerCase().startsWith(prefix)) continue;
    if (!p.toLowerCase().endsWith(".md")) continue;
    if (p.split("/").some(seg => seg.startsWith("."))) continue;
    const parsed = parseCustomSkillMarkdown(p, f.content);
    if (parsed) skills.push(parsed);
  }
  skills.sort((a, b) => a.title.localeCompare(b.title, "de"));
  return skills;
}

/**
 * Ersetzt Platzhalter ({{active_note}}, {{active_title}}, {{active_path}}, {{date}})
 * und ergänzt klare Sicherheits-Hinweise je nach Skill-Modus (readonly vs. proposal).
 */
export function renderCustomSkillPrompt(skill: CustomNpuSkill, ctx: CustomSkillPromptContext = {}): string {
  const today = (ctx.dateIso || new Date().toISOString().slice(0, 10)).trim();
  const activeNote = (ctx.activeNote || "").trim();
  const activeTitle = (ctx.activeTitle || "").trim();
  const activePath = (ctx.activePath || "").trim();

  const rendered = skill.template
    .replace(/\{\{\s*date\s*\}\}/gi, today)
    .replace(/\{\{\s*active_title\s*\}\}/gi, activeTitle || "(keine aktive Notiz)")
    .replace(/\{\{\s*active_path\s*\}\}/gi, activePath || "(kein Pfad)")
    .replace(/\{\{\s*active_note\s*\}\}/gi, activeNote || "(kein Notizinhalt)");

  const guard = skill.mode === "proposal"
    ? "Hinweis (Modus: proposal): Schreib-Vorschläge über Vault-Tools erscheinen immer zuerst als Freigabe-Karte (✅ Übernehmen / ❌ Verwerfen). Überschreibe niemals ungefragt bestehende Dateien."
    : "WICHTIG (Modus: readonly): Antworte rein lesend – rufe KEINE Schreib-Tools (create_note, update_note, append_note) auf.";

  return rendered + "\n\n" + guard;
}

/**
 * Bestimmt die erlaubte Route für einen eigenen Skill.
 * localOnly=true, #privat-Notizen oder aktiver Offline-Modus laufen niemals über Cloud-APIs.
 */
export function selectCustomSkillRoute(input: {
  skillLocalOnly: boolean;
  notePrivate: boolean;
  privateOfflineMode: boolean;
  npuEnabled: boolean;
  executionMode: ExecutionMode;
  isMobile: boolean;
}): "local" | "selected" | "blocked" {
  if (input.skillLocalOnly || input.notePrivate || input.privateOfflineMode) {
    const target = planPrivateRoute({
      npuEnabled: input.npuEnabled,
      executionMode: input.executionMode,
      isMobile: input.isMobile,
    });
    return target === "blocked" ? "blocked" : "local";
  }
  return "selected";
}
