// KI-Zentrale v1.10.0 – /skill-Kurzbefehle direkt im Multi-KI-Chatfenster.
import { CustomNpuSkill, renderCustomSkillPrompt } from "./custom-skills";
import { AttachedNoteContext } from "./multi-ai-chat";

export interface ParsedSlashCommand {
  command: string;
  args: string;
}

export type SlashResolution =
  | { kind: "list" }
  | { kind: "skill"; skill: CustomNpuSkill; alias: string }
  | { kind: "not-found"; command: string; suggestions: string[] };

const KNOWN_ALIAS_RULES: readonly { pattern: RegExp; alias: string }[] = [
  { pattern: /projektplan/i, alias: "projektplan" },
  { pattern: /pdf[-_ ]?dossier.*notebooklm|notebooklm/i, alias: "notebooklm" },
  { pattern: /graph[-_ ]?zu[-_ ]?pdf|pdf[-_ ]?dossier/i, alias: "pdf" },
  { pattern: /notiz[-_ ]?zu[-_ ]?npu[-_ ]?skill/i, alias: "npu-skill" },
  { pattern: /waisen/i, alias: "waisen" },
  { pattern: /app[-_ ]?idee|konzept/i, alias: "konzept" },
  { pattern: /musik[-_ ]?dj|dj[-_ ]?projekt/i, alias: "dj" },
  { pattern: /thema[-_ ]?zu[-_ ]?wissensnotiz|wissensnotiz/i, alias: "wissen" },
  { pattern: /cluster[-_ ]?status|status[-_ ]?briefing/i, alias: "status" },
  { pattern: /readme[-_ ]?und[-_ ]?release|release[-_ ]?check/i, alias: "readme" },
  { pattern: /issue[-_ ]?und[-_ ]?taskplan|taskplan/i, alias: "issues" },
  { pattern: /portfolio[-_ ]?audit/i, alias: "repos" },
  { pattern: /dubletten|aufr[äa]um/i, alias: "aufräumen" },
  { pattern: /welcher[-_ ]?skill|hilfe[-_ ]?welcher/i, alias: "skill-hilfe" },
  { pattern: /ki[-_ ]?routing|routing[-_ ]?und[-_ ]?uebergabe/i, alias: "routing" },
  { pattern: /antwort[-_ ]?in[-_ ]?vault|integrieren/i, alias: "integrieren" },
];

export const QUICK_SLASH_CHIPS: readonly { cmd: string; label: string; immediate: boolean }[] = [
  { cmd: "/skills", label: "/skills", immediate: true },
  { cmd: "/hilfe", label: "/hilfe", immediate: true },
  { cmd: "/projektplan", label: "/projektplan", immediate: false },
  { cmd: "/pdf", label: "/pdf", immediate: false },
  { cmd: "/routing", label: "/routing", immediate: false },
  { cmd: "/status", label: "/status", immediate: false },
  { cmd: "/aufräumen", label: "/aufräumen", immediate: false },
];

export function normalizeSlashKey(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function basenameWithoutExt(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() || "";
  return base.replace(/\.md$/i, "");
}

export function deriveSkillSlashAlias(skill: Pick<CustomNpuSkill, "id" | "title" | "path">): string {
  const probe = basenameWithoutExt(skill.path) + " " + skill.title;
  for (const rule of KNOWN_ALIAS_RULES) {
    if (rule.pattern.test(probe)) return rule.alias;
  }
  const baseSlug = normalizeSlashKey(basenameWithoutExt(skill.path));
  if (baseSlug) return baseSlug;
  return normalizeSlashKey(skill.title) || normalizeSlashKey(skill.id) || "skill";
}

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = String(input || "").trim();
  if (!trimmed.startsWith("/")) return null;
  const m = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!m) return null;
  const command = m[1].trim();
  if (!command) return null;
  return { command, args: (m[2] || "").trim() };
}

export function resolveSlashSkill(
  command: string,
  skills: readonly CustomNpuSkill[],
): SlashResolution {
  const norm = normalizeSlashKey(command);
  if (!norm || norm === "skills" || norm === "skill" || norm === "hilfe" || norm === "help" || norm === "befehle") {
    return { kind: "list" };
  }

  const catalog = skills.map(skill => {
    const alias = deriveSkillSlashAlias(skill);
    return {
      skill,
      alias,
      normAlias: normalizeSlashKey(alias),
      normBase: normalizeSlashKey(basenameWithoutExt(skill.path)),
      normTitle: normalizeSlashKey(skill.title),
      normId: normalizeSlashKey(skill.id),
    };
  });

  // 1) Exakter Treffer auf Alias, Dateiname, ID oder Titel
  const exact = catalog.find(c =>
    c.normAlias === norm || c.normBase === norm || c.normId === norm || c.normTitle === norm,
  );
  if (exact) return { kind: "skill", skill: exact.skill, alias: exact.alias };

  // 2) Präfix-Treffer auf Alias oder Dateiname
  const prefixMatches = catalog.filter(c => c.normAlias.startsWith(norm) || c.normBase.startsWith(norm));
  if (prefixMatches.length === 1) {
    return { kind: "skill", skill: prefixMatches[0].skill, alias: prefixMatches[0].alias };
  }

  // 3) Teilstring-Treffer auf Alias, Dateiname oder Titel
  const subMatches = catalog.filter(c =>
    c.normAlias.includes(norm) || c.normBase.includes(norm) || c.normTitle.includes(norm),
  );
  if (subMatches.length === 1) {
    return { kind: "skill", skill: subMatches[0].skill, alias: subMatches[0].alias };
  }

  const suggestions = (prefixMatches.length ? prefixMatches : subMatches.length ? subMatches : catalog)
    .slice(0, 6)
    .map(c => "/" + c.alias);

  return { kind: "not-found", command: "/" + command, suggestions };
}

export function formatSlashSkillsList(skills: readonly CustomNpuSkill[]): string {
  if (!skills.length) {
    return "Keine eigenen NPU-Skills in Vorlagen/NPU-Skills/ gefunden.";
  }
  const lines: string[] = [
    "Verfügbare /skill-Kurzbefehle (aus Vorlagen/NPU-Skills/):",
    "",
  ];
  for (const s of skills) {
    const alias = deriveSkillSlashAlias(s);
    const scope = s.localOnly ? "🔒 S25-NPU lokal" : "🌐 flexibel";
    lines.push("- /" + alias + " — " + s.icon + " " + s.title + " (" + scope + ")");
  }
  lines.push("");
  lines.push("Tipp: Tippe z. B. /projektplan oder /routing prüfe diese Notiz — die aktuell offene Notiz wird automatisch als Kontext übergeben.");
  return lines.join("\n");
}

export function buildSlashSkillChatPrompt(
  skill: CustomNpuSkill,
  args: string,
  note: AttachedNoteContext | null,
  dateIso?: string,
): string {
  const base = renderCustomSkillPrompt(skill, {
    activeNote: note?.content,
    activeTitle: note?.title,
    activePath: note?.path,
    dateIso,
  });
  const extra = (args || "").trim();
  if (!extra) return base;
  return base + "\n\nZusatzhinweis des Benutzers:\n" + extra;
}
