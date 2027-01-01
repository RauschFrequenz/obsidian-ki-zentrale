import {
  GRAPH_STATUSES, NEXT_STEPS_HEADING, PRIVATE_OFFLINE_NOTICE, PrivateOfflineBlockedError,
  appendToNote, appendUnderHeading, buildGraphPrompt, buildNextStepsPrompt, isArchiveNoisePath,
  isPrivateFolderPath, isPrivateNote, isPrivateRequest, planPrivateRoute, removeUnknownWikilinks,
  sanitizeGraphResult, selectGraphNoteTitles, stripOuterCodeFence,
} from "../src/npu-actions";

let failures = 0;
let passed = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (cond) passed++; else failures++;
}

const notes = [
  { path: "Thema-DJ-Studio.md", basename: "Thema-DJ-Studio", mtime: 50 },
  { path: "20_Projects/TradingBotFabrik.md", basename: "TradingBotFabrik", mtime: 90 },
  { path: "Archiv/Alt.md", basename: "Alt", mtime: 999 },
  { path: "90_Archiv/Alt2.md", basename: "Alt2", mtime: 999 },
  { path: "Spiegel-und-Archiv/Kopie.md", basename: "Kopie", mtime: 999 },
  { path: "x/Spiegel_und_Archiv/Kopie2.md", basename: "Kopie2", mtime: 999 },
  { path: ".trash/Weg.md", basename: "Weg", mtime: 999 },
  { path: "01_Inbox/Roh.md", basename: "Roh", mtime: 100 },
  { path: "40_Knowledge/DJ-Technik.md", basename: "DJ-Technik", mtime: 10 },
  { path: "dup/Roh.md", basename: "Roh", mtime: 1 },
  { path: "bild.png", basename: "bild", mtime: 1 },
  { path: "Aktiv.md", basename: "Aktiv", mtime: 1 },
];
check("isArchiveNoisePath erkennt Archiv, 90_Archiv, Spiegel-und-Archiv, .trash",
  isArchiveNoisePath("Archiv/Alt.md") && isArchiveNoisePath("90_Archiv/Alt2.md") &&
  isArchiveNoisePath("Spiegel-und-Archiv/Kopie.md") && isArchiveNoisePath("x/Spiegel_und_Archiv/Kopie2.md") &&
  isArchiveNoisePath(".trash/Weg.md") && !isArchiveNoisePath("20_Projects/Archivierung-Plan.md") &&
  !isArchiveNoisePath("01_Inbox/Roh.md"));
const titles = selectGraphNoteTitles(notes, "Aktiv.md", "Heute im DJ Studio neue Technik ausprobiert.");
check("selectGraphNoteTitles filtert Archiv-Rauschen, Duplikate, Nicht-Markdown und aktive Notiz",
  !titles.some(t => ["Alt", "Alt2", "Kopie", "Kopie2", "Weg", "bild", "Aktiv"].includes(t)) &&
  titles.filter(t => t === "Roh").length === 1, titles.join(","));
check("selectGraphNoteTitles priorisiert inhaltlich passende Titel",
  titles.indexOf("Thema-DJ-Studio") < titles.indexOf("TradingBotFabrik") &&
  titles.indexOf("DJ-Technik") < titles.indexOf("TradingBotFabrik"), titles.join(","));
const many = Array.from({ length: 300 }, (_, i) => ({ path: "n/N" + i + ".md", basename: "N" + i, mtime: i }));
const limited = selectGraphNoteTitles(many, "Aktiv.md", "");
check("selectGraphNoteTitles begrenzt auf 120 Titel", limited.length === 120);
check("selectGraphNoteTitles nimmt ohne Treffer die zuletzt bearbeiteten zuerst", limited[0] === "N299");

const gp = buildGraphPrompt("Aktiv", "Rohe Stichpunkte zum DJ Studio", ["Thema-DJ-Studio", "DJ-Technik"]);
check("buildGraphPrompt enthält alle erlaubten status-Werte", GRAPH_STATUSES.every(s => gp.includes(s)));
check("buildGraphPrompt enthält vorhandene Notiztitel und Wikilink-Regel",
  gp.includes("- Thema-DJ-Studio") && gp.includes("- DJ-Technik") && gp.includes("[[Wikilinks]]") && gp.includes("NUR auf Titel aus der Liste"));
check("buildGraphPrompt enthält Notizinhalt, Frontmatter- und Keine-Fakten-Regel",
  gp.includes("Rohe Stichpunkte zum DJ Studio") && gp.includes("tags:") && gp.includes("Erfinde KEINE Fakten"));

const s1 = sanitizeGraphResult("```markdown\n---\nstatus: Active\ntags: [dj]\n---\n# DJ\nText\n```", "alt", "Aktiv.md");
check("sanitizeGraphResult entfernt Codeblock und normalisiert status Active -> aktiv",
  s1.startsWith("---\nstatus: aktiv\ntags: [dj]\n---\n# DJ") && !s1.includes("```"), JSON.stringify(s1));
const s2 = sanitizeGraphResult("# Ohne Frontmatter\nText", "alt", "Aktiv.md");
check("sanitizeGraphResult ergänzt fehlendes Frontmatter mit status: offen",
  s2.startsWith("---\nstatus: offen\n---\n# Ohne Frontmatter"), JSON.stringify(s2));
const s3 = sanitizeGraphResult("---\nstatus: irgendwas\n---\nText", "---\nstatus: erledigt\n---\nalt", "Aktiv.md");
check("sanitizeGraphResult nutzt bei ungültigem status den bisherigen Status der Notiz",
  s3.startsWith("---\nstatus: erledigt\n---"), JSON.stringify(s3));
const s4 = sanitizeGraphResult("---\nstatus: offen\ntags: [finanzen]\n---\nText", "Konto #privat", "Aktiv.md");
check("sanitizeGraphResult erhält #privat aus privater Originalnotiz (inline tags)",
  /tags: \[finanzen, privat\]/.test(s4), JSON.stringify(s4));
const s5 = sanitizeGraphResult("---\nstatus: offen\n---\nText", "x", "80_Private/Geheim.md");
check("sanitizeGraphResult ergänzt privat für Notizen aus 80_Private", /tags: \[privat\]/.test(s5), JSON.stringify(s5));
const s6 = sanitizeGraphResult("---\nstatus: offen\ntags:\n  - privat\n---\nText", "#privat", "a.md");
check("sanitizeGraphResult dupliziert privat nicht (Listen-Tags)", (s6.match(/privat/g) || []).length === 1, JSON.stringify(s6));
const s7 = sanitizeGraphResult("---\nstatus: blockiert\n---\nText", "alt", "a.md");
check("sanitizeGraphResult lässt gültigen status blockiert unverändert", s7.startsWith("---\nstatus: blockiert\n---"));

const wl = removeUnknownWikilinks("Siehe [[Thema-DJ-Studio]] und [[Erfunden]] sowie [[DJ-Technik|Technik]] und [[Erfunden|Alias]].",
  ["Thema-DJ-Studio", "DJ-Technik"]);
check("removeUnknownWikilinks entfernt nur Links auf nicht vorhandene Notizen",
  wl === "Siehe [[Thema-DJ-Studio]] und Erfunden sowie [[DJ-Technik|Technik]] und Alias.", wl);

check("stripOuterCodeFence lässt inneren Code unangetastet",
  stripOuterCodeFence("Text\n```js\nx\n```\nMehr") === "Text\n```js\nx\n```\nMehr");

const np = buildNextStepsPrompt("Thema-TradingBotFabrik", "- [ ] Backtest\nIdee");
check("buildNextStepsPrompt fordert Zusammenfassung, offene Punkte als Checkboxen und priorisierte Schritte",
  np.includes("### Zusammenfassung") && np.includes("3 bis 5") && np.includes("### Offene Punkte") &&
  np.includes("- [ ]") && np.includes("### Konkrete nächste Schritte") && np.includes("priorisiert"));
check("buildNextStepsPrompt enthält Notiztitel und Inhalt", np.includes("Thema-TradingBotFabrik") && np.includes("- [ ] Backtest"));

const a1 = appendUnderHeading("# Thema\n\nText\n", "### Zusammenfassung\n- a");
check("appendUnderHeading legt fehlende Überschrift am Ende an",
  a1 === "# Thema\n\nText\n\n" + NEXT_STEPS_HEADING + "\n\n### Zusammenfassung\n- a\n", JSON.stringify(a1));
const a2 = appendUnderHeading("# T\n\n" + NEXT_STEPS_HEADING + "\n\n- alt\n\n## Anderes\n\nx\n", "- neu");
check("appendUnderHeading hängt innerhalb des bestehenden Abschnitts an",
  a2 === "# T\n\n" + NEXT_STEPS_HEADING + "\n\n- alt\n\n- neu\n\n## Anderes\n\nx\n", JSON.stringify(a2));
const a3 = appendUnderHeading("A\n\n" + NEXT_STEPS_HEADING + "\n", "- neu");
check("appendUnderHeading funktioniert bei Abschnitt am Dateiende",
  a3 === "A\n\n" + NEXT_STEPS_HEADING + "\n\n- neu\n", JSON.stringify(a3));
check("appendToNote hängt mit Leerzeile unten an", appendToNote("# N\nText\n\n", "Neu") === "# N\nText\n\nNeu\n");
check("appendToNote funktioniert bei leerer Notiz", appendToNote("", "Neu") === "Neu\n");

check("isPrivateFolderPath erkennt 80_Private und Privat-Ordner",
  isPrivateFolderPath("80_Private/a.md") && isPrivateFolderPath("Privat/a.md") && isPrivateFolderPath("x/Private Notizen/a.md") &&
  !isPrivateFolderPath("01_Inbox/privat.md") && !isPrivateFolderPath("20_Projects/a.md"));
check("isPrivateNote erkennt #privat, Frontmatter-Tag privat und privaten Ordner",
  isPrivateNote("a.md", "Text #privat") && isPrivateNote("a.md", "---\ntags:\n  - privat\n---\nx") &&
  isPrivateNote("a.md", "---\ntags: [privat]\n---\nx") && isPrivateNote("80_Private/a.md", "x") &&
  !isPrivateNote("a.md", "privatwirtschaft ohne raute") && !isPrivateNote("a.md", "#privates"));
check("isPrivateRequest: Offline-Modus macht jede Anfrage privat", isPrivateRequest({ offlineMode: true }));
check("isPrivateRequest: Checkbox, Prompt-Marker und private Notiz",
  isPrivateRequest({ offlineMode: false, forcePrivate: true }) &&
  isPrivateRequest({ offlineMode: false, prompt: "Bitte #privat prüfen" }) &&
  isPrivateRequest({ offlineMode: false, notePath: "Thema.md", noteContent: "x #privat" }));
check("isPrivateRequest: normale Anfrage bleibt nicht privat",
  !isPrivateRequest({ offlineMode: false, prompt: "Hallo", notePath: "Thema.md", noteContent: "normal" }));

check("planPrivateRoute: NPU AN -> lokale S25-NPU (Handy & PC)",
  planPrivateRoute({ npuEnabled: true, executionMode: "direct", isMobile: true }) === "local-npu" &&
  planPrivateRoute({ npuEnabled: true, executionMode: "router", isMobile: false }) === "local-npu");
check("planPrivateRoute: Handy + NPU AUS -> blockiert (nie Cloud)",
  planPrivateRoute({ npuEnabled: false, executionMode: "auto", isMobile: true }) === "blocked" &&
  planPrivateRoute({ npuEnabled: false, executionMode: "direct", isMobile: true }) === "blocked" &&
  planPrivateRoute({ npuEnabled: false, executionMode: "router", isMobile: true }) === "blocked");
check("planPrivateRoute: PC Direkt-Modus + NPU AUS -> blockiert",
  planPrivateRoute({ npuEnabled: false, executionMode: "direct", isMobile: false }) === "blocked");
check("planPrivateRoute: PC Router/Auto + NPU AUS -> PC-Router (lokales Ollama)",
  planPrivateRoute({ npuEnabled: false, executionMode: "router", isMobile: false }) === "router-local" &&
  planPrivateRoute({ npuEnabled: false, executionMode: "auto", isMobile: false }) === "router-local");
const err = new PrivateOfflineBlockedError("Server nicht erreichbar");
check("PrivateOfflineBlockedError erklärt Cloud-Blockade und ⚡ S25 NPU / Port 8080",
  err.message.includes("Cloud-Übertragung blockiert") && err.message.includes("⚡ S25 NPU") &&
  err.message.includes("8080") && err.message.includes("Server nicht erreichbar") && PRIVATE_OFFLINE_NOTICE.includes("#privat"));

console.log("\nNPU-Aktionen: " + passed + " bestanden, " + failures + " fehlgeschlagen");
if (failures) process.exit(1);
console.log("Alle NPU-Aktions-Tests bestanden");
