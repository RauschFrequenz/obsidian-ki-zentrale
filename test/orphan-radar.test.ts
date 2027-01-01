import assert from "node:assert/strict";
import {
  analyzeVaultOrphans,
  buildOrphanRadarPrompt,
  extractWikilinks,
  formatOrphanRadarSummary,
  isExcludedOrphanPath,
  selectOrphanRadarRoute,
} from "../src/orphan-radar";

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

test("extractWikilinks parst normale Links, Aliase, Headings und ignoriert Codeblöcke & Medien", () => {
  const md = [
    "Siehe [[Start]] und [[Projekte/KI-Zentrale|KI]] sowie [[Audio#Setup]].",
    "Bild: ![[diagram.png]] und PDF [[rechnung.pdf]].",
    "```md",
    "[[FakeInCodeBlock]]",
    "```",
    "Inline `[[AuchIgnoriert]]`.",
  ].join("\n");
  const links = extractWikilinks(md);
  assert.deepEqual(links, ["Start", "Projekte/KI-Zentrale", "Audio"]);
});

test("isExcludedOrphanPath schließt Vorlagen, Archiv und versteckte Ordner aus", () => {
  assert.equal(isExcludedOrphanPath("Vorlagen/NPU-Skills/MeinSkill.md"), true);
  assert.equal(isExcludedOrphanPath("Archiv/Alt.md"), true);
  assert.equal(isExcludedOrphanPath(".obsidian/readme.md"), true);
  assert.equal(isExcludedOrphanPath("Projekte/Aktiv.md"), false);
});

test("analyzeVaultOrphans findet echte 0-Link-Waisen und sortiert Hubs nach Grad", () => {
  const analysis = analyzeVaultOrphans([
    { path: "Start.md", basename: "Start", content: "Verweist auf [[Projekt A]] und [[Projekt B]]." },
    { path: "Projekte/Projekt A.md", basename: "Projekt A", content: "Siehe [[Start]]." },
    { path: "Projekte/Projekt B.md", basename: "Projekt B", content: "Nur eingehend verlinkt." },
    { path: "Notizen/Waise 1.md", basename: "Waise 1", content: "Völlig isolierte Idee über Synthesizer." },
    { path: "Notizen/Waise 2.md", basename: "Waise 2", content: "Verweist nur auf sich selbst [[Waise 2]]." },
    { path: "Vorlagen/Template.md", basename: "Template", content: "Vorlage ohne Links." },
  ]);

  assert.equal(analysis.totalNotes, 6);
  assert.equal(analysis.scannedNotes, 5);
  assert.deepEqual(analysis.orphans.map(o => o.basename), ["Waise 1", "Waise 2"]);
  assert.equal(analysis.hubs[0].basename, "Start");
  assert.equal(analysis.hubs[0].degree, 3);
});

test("formatOrphanRadarSummary meldet sauberen Status bei 0 Waisen", () => {
  const analysis = analyzeVaultOrphans([
    { path: "A.md", basename: "A", content: "[[B]]" },
    { path: "B.md", basename: "B", content: "[[A]]" },
  ]);
  const summary = formatOrphanRadarSummary(analysis);
  assert.match(summary, /Keine Waisen-Notizen gefunden/);
});

test("buildOrphanRadarPrompt nennt Waisen, Hubs und erzwingt rein lesenden Modus", () => {
  const analysis = analyzeVaultOrphans([
    { path: "Start.md", basename: "Start", content: "[[Musik]]" },
    { path: "Musik.md", basename: "Musik", content: "Beats und Mixing" },
    { path: "Idee.md", basename: "Idee", content: "Neuer Synth-Patch für Live-Set" },
  ]);
  const prompt = buildOrphanRadarPrompt(analysis);
  assert.match(prompt, /\[\[Idee\]\]/);
  assert.match(prompt, /\[\[Start\]\]/);
  assert.match(prompt, /Rein lesend/);
  assert.match(prompt, /KEINE Schreib-Tools/);
});

test("selectOrphanRadarRoute bleibt strikt lokal", () => {
  assert.equal(selectOrphanRadarRoute({ npuEnabled: true, executionMode: "direct", isMobile: true }), "local-npu");
  assert.equal(selectOrphanRadarRoute({ npuEnabled: false, executionMode: "direct", isMobile: true }), "blocked");
  assert.equal(selectOrphanRadarRoute({ npuEnabled: false, executionMode: "auto", isMobile: false }), "router-local");
});

console.log("\norphan-radar.test: " + passed + " bestanden, " + failed + " fehlgeschlagen");
if (failed > 0) process.exit(1);
