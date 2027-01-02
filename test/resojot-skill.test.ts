import {
  RESOJOT_SKILL_ACTIONS,
  buildResojotPolishPrompt,
  classifyTranscriptNote,
  describeResojotStatus,
  findTranscriptNotes,
  formatResojotStatusReport,
  getResojotAction,
  parseCommunityPluginEnabled,
  parseResojotManifest,
  resojotActionsVisible,
  selectResojotPolishRoute,
  suggestTerminology,
} from "../src/resojot-skill";

let failures = 0;
let passed = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (cond) passed++; else failures++;
}

check("zwei Resojot-Aktionen", RESOJOT_SKILL_ACTIONS.length === 2);
check("Aufbereiten ist lesend und braucht aktive Notiz",
  getResojotAction("polish-transcript").readOnly && getResojotAction("polish-transcript").needsActiveNote);
check("Status ist lesend und braucht keine aktive Notiz",
  getResojotAction("status-terms").readOnly && !getResojotAction("status-terms").needsActiveNote);
check("Labels entsprechen der Vorgabe",
  getResojotAction("polish-transcript").label.includes("Resojot-Transkript aufbereiten") &&
  getResojotAction("status-terms").label.includes("Resojot-Begriffe & Status prüfen"));

let unknown = false;
try { getResojotAction("record-start" as any); } catch { unknown = true; }
check("unbekannte Aktion wirft", unknown);

const manifest = parseResojotManifest(JSON.stringify({ id: "resojot", version: "0.9.38" }));
check("Manifest 0.9.38 erkannt", manifest.installed && manifest.version === "0.9.38");
check("kaputtes Manifest ist nicht installiert", parseResojotManifest("{").installed === false);
check("community-plugins erkennt resojot", parseCommunityPluginEnabled('["ki-zentrale","resojot"]') === true);
check("community-plugins ohne resojot", parseCommunityPluginEnabled('["ki-zentrale"]') === false);

const desktop = describeResojotStatus({
  manifestRaw: JSON.stringify({ id: "resojot", version: "0.9.38" }),
  communityRaw: JSON.stringify(["resojot"]),
  isMobile: false,
});
check("Desktop-Status nennt Version und kein Mikrofon",
  desktop.installed && desktop.enabled === true && desktop.summary.includes("0.9.38") && desktop.summary.includes("Mikrofon"));

const mobile = describeResojotStatus({
  manifestRaw: JSON.stringify({ id: "resojot", version: "0.9.38" }),
  communityRaw: JSON.stringify(["resojot"]),
  isMobile: true,
});
check("Mobil-Status erklärt fehlende CLI und lokale NPU",
  mobile.isMobile && mobile.cliExpected === false && /S25-NPU/.test(mobile.summary) && /CLI/.test(mobile.summary));

const missing = describeResojotStatus({ manifestRaw: null, communityRaw: null, isMobile: false });
check("fehlendes Plugin wird gemeldet", !missing.installed && missing.summary.includes("nicht gefunden"));

check("Transkript per Dateiname", !!classifyTranscriptNote("Aufnahmen/Resojot-Transkript.md", "Hallo"));
check("Transkript per Audio-Einbettung", !!classifyTranscriptNote("Notiz.md", "Text\n![[clip.m4a]]"));
check("normale Notiz ist kein Transkript", classifyTranscriptNote("Start.md", "# Start\nAufgaben") === null);

const found = findTranscriptNotes([
  { path: "Start.md", content: "Hallo" },
  { path: "Inbox/Transkript-heute.md", content: "Sprecher" },
  { path: "Voice.md", content: "![[aufnahme.wav]]" },
]);
check("findet Transkript-Kandidaten", found.length === 2, String(found.length));

const terms = suggestTerminology("**Sprecher 1**: Wir nutzen MobiInfer und Resojot.\n**Benjamin Ehrenberg** spricht.");
check("Begriffsvorschläge enthalten Sprecher und Eigennamen",
  terms.some(t => t.term === "Sprecher 1") && terms.some(t => /MobiInfer|Resojot|Benjamin/.test(t.term)),
  terms.map(t => t.term).join(", "));

const prompt = buildResojotPolishPrompt({
  notePath: "Aufnahmen/Transkript.md",
  content: "äh also MobiInfer bleibt lokal",
  looksLikeTranscript: true,
});
check("Polish-Prompt bewahrt Fakten und verbietet Schreiben",
  prompt.includes("MobiInfer") &&
  prompt.includes("Erfinde keine Fakten") &&
  prompt.includes("Schreib-Werkzeuge") &&
  prompt.includes("Aufnahmen/Transkript.md"));

const report = formatResojotStatusReport({
  status: desktop,
  transcripts: found,
  terms,
  activeNotePath: "Aufnahmen/Transkript.md",
});
check("Statusbericht ist lesend und nennt UI-Grenzen",
  report.includes("Resojot-Status") && report.includes("löscht nichts") && report.includes("Sprechererkennung"));

check("lokale Route wenn bevorzugt und NPU an",
  selectResojotPolishRoute({ preferLocal: true, notePrivate: false, npuEnabled: true, executionMode: "auto", isMobile: true }) === "local");
check("privat bleibt lokal auch wenn bevorzugt aus",
  selectResojotPolishRoute({ preferLocal: false, notePrivate: true, npuEnabled: true, executionMode: "direct", isMobile: true }) === "local");
check("mobil ohne NPU und lokal bevorzugt blockiert",
  selectResojotPolishRoute({ preferLocal: true, notePrivate: false, npuEnabled: false, executionMode: "direct", isMobile: true }) === "blocked");
check("gewählter Anbieter wenn lokal nicht bevorzugt und nicht privat",
  selectResojotPolishRoute({ preferLocal: false, notePrivate: false, npuEnabled: false, executionMode: "direct", isMobile: true }) === "selected");
check("Aktionen sichtbar außer explizit aus", resojotActionsVisible(true) && !resojotActionsVisible(false));


// v1.10.0: Geschärfter Resojot-Transkript-Filter (keine Fehlalarme bei Doku-Notizen)
check("Hilfe-Notiz mit Wort Resojot ist KEIN Transkript",
  classifyTranscriptNote("00_KI-Zentrale/Hilfe-Befehle-und-Skills.md", "# Hilfe\nNutze Resojot für Diktate.") === null);
check("Tagesnotiz mit Wort Resojot ist KEIN Transkript",
  classifyTranscriptNote("Tagesnotizen/2027-01-02.md", "# 2027-01-02\nResojot Status geprüft.") === null);
check("Repo-Notiz mit Wort Resojot ist KEIN Transkript",
  classifyTranscriptNote("Repos/Repo-obsidian-ki-zentrale.md", "# Repo\nEnthält Resojot-Skill.") === null);
check("Projekt-Notiz mit Wort Resojot ist KEIN Transkript",
  classifyTranscriptNote("Projekte/Projekt-Skills-und-KI-Tools.md", "Resojot v0.9.38 installiert.") === null);
check("Vorlagen-Skill mit Wort Resojot ist KEIN Transkript",
  classifyTranscriptNote("Vorlagen/NPU-Skills/Hilfe-Welcher-Skill-und-Befehl.md", "Resojot Beispiel") === null);
check("Chats-Notiz mit Wort Resojot ist KEIN Transkript",
  classifyTranscriptNote("Chats/Thema-Skills-und-KI-Tools.md", "Wir haben über Resojot gesprochen.") === null);
check("Transkript mit explizitem Frontmatter wird auch in anderem Ordner erkannt",
  !!classifyTranscriptNote("Inbox/Meeting.md", "---\nsource: resojot\ntyp: transkript\n---\nHallo"));
check("Audio-Einbettung wird immer erkannt",
  !!classifyTranscriptNote("Projekte/Projektstand.md", "Hier die Aufnahme:\n![[memo-01.m4a]]"));
check("Drive-Import Transkript-Dateiname wird erkannt",
  !!classifyTranscriptNote("04_Drive-Import/RauschFrequenz-Transkript-Original.md", "Inhalt"));

console.log("\n" + passed + " passed, " + failures + " failed");
if (failures) process.exit(1);
