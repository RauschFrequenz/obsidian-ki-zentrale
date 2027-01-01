import assert from "node:assert/strict";
import {
  DEFAULT_CUSTOM_SKILLS_FOLDER,
  collectCustomSkills,
  parseCustomSkillMarkdown,
  renderCustomSkillPrompt,
  selectCustomSkillRoute,
} from "../src/custom-skills";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log("PASS", name);
  } catch (e) {
    failed++;
    console.error("FAIL", name, e);
  }
}

test("parseCustomSkillMarkdown liest YAML-Frontmatter und Defaults", () => {
  const md = [
    "---",
    'title: "Meeting-Protokoll"',
    "icon: 📝",
    'description: "Fasst Notizen strukturiert zusammen"',
    "localOnly: true",
    "mode: readonly",
    "---",
    "Fasse {{active_title}} vom {{date}} zusammen:",
    "{{active_note}}",
  ].join("\n");
  const sk = parseCustomSkillMarkdown("Vorlagen/NPU-Skills/meeting.md", md);
  assert.ok(sk);
  assert.equal(sk.id, "meeting");
  assert.equal(sk.title, "Meeting-Protokoll");
  assert.equal(sk.icon, "📝");
  assert.equal(sk.localOnly, true);
  assert.equal(sk.mode, "readonly");
  assert.equal(sk.needsActiveNote, true);
});

test("parseCustomSkillMarkdown funktioniert ohne Frontmatter mit sicheren Defaults", () => {
  const sk = parseCustomSkillMarkdown("Vorlagen/NPU-Skills/Kurzcheck.md", "Prüfe offene Punkte für {{date}}.");
  assert.ok(sk);
  assert.equal(sk.title, "Kurzcheck");
  assert.equal(sk.icon, "🧩");
  assert.equal(sk.localOnly, true);
  assert.equal(sk.mode, "readonly");
  assert.equal(sk.needsActiveNote, false);
});

test("parseCustomSkillMarkdown akzeptiert name-Alias, localOnly:false und mode:proposal", () => {
  const md = "---\nname: Ideen-Skizze\nlocalOnly: false\nmode: proposal\n---\nSchlage Struktur vor.";
  const sk = parseCustomSkillMarkdown("Vorlagen/NPU-Skills/ideen.md", md);
  assert.ok(sk);
  assert.equal(sk.title, "Ideen-Skizze");
  assert.equal(sk.localOnly, false);
  assert.equal(sk.mode, "proposal");
});

test("parseCustomSkillMarkdown ignoriert leeren Body", () => {
  assert.equal(parseCustomSkillMarkdown("Vorlagen/NPU-Skills/leer.md", "---\ntitle: Leer\n---\n   "), null);
});

test("collectCustomSkills filtert Ordner, .md und versteckte Dateien und sortiert", () => {
  const skills = collectCustomSkills([
    { path: "Vorlagen/NPU-Skills/Zeta.md", content: "Prompt Z" },
    { path: "Vorlagen/NPU-Skills/Alpha.md", content: "Prompt A" },
    { path: "Vorlagen/NPU-Skills/.hidden.md", content: "Ignorieren" },
    { path: "Vorlagen/NPU-Skills/readme.txt", content: "Kein Markdown" },
    { path: "Andere/Notiz.md", content: "Anderer Ordner" },
  ], DEFAULT_CUSTOM_SKILLS_FOLDER);
  assert.equal(skills.length, 2);
  assert.equal(skills[0].title, "Alpha");
  assert.equal(skills[1].title, "Zeta");
});

test("renderCustomSkillPrompt ersetzt Platzhalter und fügt readonly-Guard hinzu", () => {
  const sk = parseCustomSkillMarkdown(
    "Vorlagen/NPU-Skills/test.md",
    "Notiz {{active_title}} ({{active_path}}) am {{date}}:\n{{active_note}}",
  )!;
  const prompt = renderCustomSkillPrompt(sk, {
    activeTitle: "Projektplan",
    activePath: "Projekte/Projektplan.md",
    activeNote: "Inhalt 123",
    dateIso: "2027-01-01",
  });
  assert.match(prompt, /Notiz Projektplan \(Projekte\/Projektplan\.md\) am 2027-01-01:/);
  assert.match(prompt, /Inhalt 123/);
  assert.match(prompt, /Modus: readonly/);
});

test("renderCustomSkillPrompt fügt proposal-Hinweis bei mode:proposal hinzu", () => {
  const sk = parseCustomSkillMarkdown("Vorlagen/NPU-Skills/p.md", "---\nmode: proposal\n---\nErgänze Links.")!;
  const prompt = renderCustomSkillPrompt(sk, { dateIso: "2027-01-01" });
  assert.match(prompt, /Modus: proposal/);
  assert.match(prompt, /Freigabe-Karte/);
});

test("selectCustomSkillRoute erzwingt lokal bei localOnly oder #privat oder Offline-Modus", () => {
  assert.equal(selectCustomSkillRoute({
    skillLocalOnly: true, notePrivate: false, privateOfflineMode: false,
    npuEnabled: true, executionMode: "direct", isMobile: true,
  }), "local");
  assert.equal(selectCustomSkillRoute({
    skillLocalOnly: true, notePrivate: false, privateOfflineMode: false,
    npuEnabled: false, executionMode: "direct", isMobile: true,
  }), "blocked");
  assert.equal(selectCustomSkillRoute({
    skillLocalOnly: false, notePrivate: true, privateOfflineMode: false,
    npuEnabled: false, executionMode: "direct", isMobile: true,
  }), "blocked");
  assert.equal(selectCustomSkillRoute({
    skillLocalOnly: false, notePrivate: false, privateOfflineMode: false,
    npuEnabled: false, executionMode: "direct", isMobile: true,
  }), "selected");
});

console.log("\ncustom-skills.test: " + passed + " bestanden, " + failed + " fehlgeschlagen");
if (failed > 0) process.exit(1);
