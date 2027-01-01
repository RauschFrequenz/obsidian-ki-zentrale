import assert from "node:assert/strict";
import {
  DEFAULT_DAILY_NOTES_FOLDER,
  buildWeeklyReviewPrompt,
  extractIsoDateFromPath,
  selectWeeklyDailyNotes,
  selectWeeklyReviewRoute,
} from "../src/weekly-review";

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

test("extractIsoDateFromPath erkennt gültige ISO-Daten und lehnt ungültige ab", () => {
  assert.equal(extractIsoDateFromPath("Tagesnotizen/2027-01-01.md"), "2027-01-01");
  assert.equal(extractIsoDateFromPath("Tagesnotizen/2026-12-31-Log.md"), "2026-12-31");
  assert.equal(extractIsoDateFromPath("Tagesnotizen/2026-02-30.md"), null);
  assert.equal(extractIsoDateFromPath("Tagesnotizen/Uebersicht.md"), null);
});

test("selectWeeklyDailyNotes wählt genau die letzten 7 Tage chronologisch sortiert", () => {
  const notes = selectWeeklyDailyNotes([
    { path: "Tagesnotizen/2026-12-25.md", content: "Zu alt (Tag -7)" },
    { path: "Tagesnotizen/2026-12-26.md", content: "Start des 7-Tage-Fensters" },
    { path: "Tagesnotizen/2027-01-01.md", content: "Heute mit #privat Eintrag" },
    { path: "Tagesnotizen/2026-12-31.md", content: "Silvester-Update" },
    { path: "Tagesnotizen/2027-01-02.md", content: "Zukunft" },
    { path: "Tagesnotizen/2026-12-30.md", content: "   " },
    { path: "Andere/2027-01-01.md", content: "Anderer Ordner" },
  ], { folder: DEFAULT_DAILY_NOTES_FOLDER, todayIso: "2027-01-01", days: 7 });

  assert.equal(notes.length, 3);
  assert.deepEqual(notes.map(n => n.dateIso), ["2026-12-26", "2026-12-31", "2027-01-01"]);
  assert.equal(notes[2].isPrivate, true);
});

test("buildWeeklyReviewPrompt enthält alle 4 Pflichtabschnitte, Wikilink-Hinweis und Schreibschutz", () => {
  const entries = selectWeeklyDailyNotes([
    { path: "Tagesnotizen/2026-12-31.md", content: "Setup von [[KI-Zentrale]] abgeschlossen." },
    { path: "Tagesnotizen/2027-01-01.md", content: "Resojot und v1.8.0 umgesetzt." },
  ], { todayIso: "2027-01-01" });

  const prompt = buildWeeklyReviewPrompt(entries, { todayIso: "2027-01-01" });
  assert.match(prompt, /2026-12-31 bis 2027-01-01/);
  assert.match(prompt, /Erfolge & Ergebnisse/);
  assert.match(prompt, /Entscheidungen/);
  assert.match(prompt, /Lernfortschritt/);
  assert.match(prompt, /Offene Punkte für nächste Woche/);
  assert.match(prompt, /Rein lesend/);
  assert.match(prompt, /\[\[KI-Zentrale\]\]/);
});

test("buildWeeklyReviewPrompt kürzt sehr lange Notizen sauber für die NPU", () => {
  const longBody = "A".repeat(4000);
  const prompt = buildWeeklyReviewPrompt(
    [{ path: "Tagesnotizen/2027-01-01.md", dateIso: "2027-01-01", content: longBody, isPrivate: false }],
    { todayIso: "2027-01-01", maxCharsPerNote: 300, maxTotalChars: 500 },
  );
  assert.match(prompt, /\[… gekürzt\]/);
  assert.ok(prompt.length < 1500);
});

test("selectWeeklyReviewRoute bleibt strikt lokal", () => {
  assert.equal(selectWeeklyReviewRoute({ npuEnabled: true, executionMode: "direct", isMobile: true }), "local-npu");
  assert.equal(selectWeeklyReviewRoute({ npuEnabled: false, executionMode: "direct", isMobile: true }), "blocked");
  assert.equal(selectWeeklyReviewRoute({ npuEnabled: false, executionMode: "auto", isMobile: false }), "router-local");
});

console.log("\nweekly-review.test: " + passed + " bestanden, " + failed + " fehlgeschlagen");
if (failed > 0) process.exit(1);
