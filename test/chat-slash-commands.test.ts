import {
  QUICK_SLASH_CHIPS,
  buildSlashSkillChatPrompt,
  deriveSkillSlashAlias,
  formatSlashSkillsList,
  parseSlashCommand,
  resolveSlashSkill,
} from "../src/chat-slash-commands";
import { CustomNpuSkill } from "../src/custom-skills";

let failures = 0;
let passed = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (cond) passed++; else failures++;
}

const sampleSkills: CustomNpuSkill[] = [
  {
    id: "graph-zu-projektplan",
    path: "Vorlagen/NPU-Skills/Graph-zu-Projektplan.md",
    title: "Graph → Projektplan",
    icon: "🗺️",
    description: "Erstellt einen Projektplan",
    localOnly: true,
    mode: "readonly",
    template: "Projektplan für {{active_title}} ({{date}}):\n{{active_note}}",
    needsActiveNote: true,
  },
  {
    id: "vault-dubletten-und-aufraeum-check",
    path: "Vorlagen/NPU-Skills/Vault-Dubletten-und-Aufraeum-Check.md",
    title: "Vault → Dubletten & Aufräumen",
    icon: "🧹",
    description: "Prüft Dubletten",
    localOnly: true,
    mode: "readonly",
    template: "Prüfe Dubletten in {{active_path}}",
    needsActiveNote: true,
  },
  {
    id: "ki-routing-und-uebergabe",
    path: "Vorlagen/NPU-Skills/KI-Routing-und-Uebergabe.md",
    title: "KI-Routing → Beste KI",
    icon: "🔀",
    description: "Routing-Empfehlung",
    localOnly: false,
    mode: "readonly",
    template: "Empfiehl die beste KI für: {{active_note}}",
    needsActiveNote: true,
  },
];

check("parseSlashCommand erkennt /projektplan ohne Args",
  parseSlashCommand("/projektplan")?.command === "projektplan" && parseSlashCommand("/projektplan")?.args === "");
check("parseSlashCommand erkennt /routing mit Zusatztext",
  parseSlashCommand("/routing prüfe diese Notiz")?.command === "routing" &&
  parseSlashCommand("/routing prüfe diese Notiz")?.args === "prüfe diese Notiz");
check("parseSlashCommand ignoriert normalen Text", parseSlashCommand("Hallo Welt") === null);

check("deriveSkillSlashAlias liefert kurze Aliase",
  deriveSkillSlashAlias(sampleSkills[0]) === "projektplan" &&
  deriveSkillSlashAlias(sampleSkills[1]) === "aufräumen" &&
  deriveSkillSlashAlias(sampleSkills[2]) === "routing");

check("/skills und /hilfe liefern list",
  resolveSlashSkill("skills", sampleSkills).kind === "list" &&
  resolveSlashSkill("hilfe", sampleSkills).kind === "list");

const r1 = resolveSlashSkill("projektplan", sampleSkills);
check("/projektplan findet Graph-zu-Projektplan", r1.kind === "skill" && r1.skill.id === "graph-zu-projektplan");

const r2 = resolveSlashSkill("aufraeumen", sampleSkills);
check("/aufraeumen (ohne Umlaut) findet Aufräum-Skill", r2.kind === "skill" && r2.skill.id === "vault-dubletten-und-aufraeum-check");

const r3 = resolveSlashSkill("aufräumen", sampleSkills);
check("/aufräumen (mit Umlaut) findet Aufräum-Skill", r3.kind === "skill" && r3.skill.id === "vault-dubletten-und-aufraeum-check");

const r4 = resolveSlashSkill("unbekanntxyz", sampleSkills);
check("unbekannter Befehl liefert not-found mit Vorschlägen", r4.kind === "not-found" && r4.suggestions.length > 0);

const listTxt = formatSlashSkillsList(sampleSkills);
check("formatSlashSkillsList zeigt alle Aliase und local-Badge",
  listTxt.includes("/projektplan") && listTxt.includes("/aufräumen") && listTxt.includes("/routing") && listTxt.includes("S25-NPU lokal"));

const built = buildSlashSkillChatPrompt(
  sampleSkills[0],
  "Fokus auf Meilensteine",
  { title: "DJ-Studio", path: "Projekte/Projekt-DJ-Studio.md", content: "Audio-Engine" },
  "2027-01-02",
);
check("buildSlashSkillChatPrompt füllt Platzhalter und Zusatzhinweis",
  built.includes("DJ-Studio") && built.includes("2027-01-02") && built.includes("Audio-Engine") && built.includes("Fokus auf Meilensteine"));

check("QUICK_SLASH_CHIPS enthält /skills und /projektplan",
  QUICK_SLASH_CHIPS.some(c => c.cmd === "/skills") && QUICK_SLASH_CHIPS.some(c => c.cmd === "/projektplan"));

console.log("\n" + passed + " passed, " + failures + " failed");
if (failures) process.exit(1);
