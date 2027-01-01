import {
  LIST_DEFAULT_LIMIT, MAX_TOOL_ROUNDS, READ_NOTE_CHAR_LIMIT, SEARCH_MAX_MATCHES, VAULT_TOOL_DEFINITIONS,
  VaultToolContext, VaultToolHost, WriteProposal, blockedPathReason, executeVaultTool, extractToolCalls,
  isRouteAllowedForVaultTools, normalizeNotePath, parseChatCompletion, parseFencedToolCalls, parseNativeToolCalls,
  planApprovedWrite, progressText, runVaultToolLoop, stripToolCallFences,
} from "../src/vault-tools";

let failures = 0;
let passed = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (cond) passed++; else failures++;
}

class MemHost implements VaultToolHost {
  writes = 0;
  constructor(public files: Record<string, string>) {}
  listMarkdownPaths() { return Object.keys(this.files); }
  exists(path: string) { return Object.prototype.hasOwnProperty.call(this.files, path); }
  async read(path: string) {
    if (!this.exists(path)) throw new Error("missing " + path);
    return this.files[path];
  }
}

function baseFiles(): Record<string, string> {
  const f: Record<string, string> = {
    "Start.md": "# Start\n\nWillkommen im Hauptvault. DJ Setup prüfen.\n",
    "Chats/Thema-DJ-Studio.md": "# DJ Studio\n\n- [ ] Controller kalibrieren\n",
    "Chats/Thema-TradingBotFabrik.md": "# Trading\n\nBot Fabrik Ideen.\n",
    "80_Private/Finanzen.md": "# Finanzen\n\nGeheime Kontodaten DJ\n",
    "Notizen/Tagebuch.md": "---\ntags: [privat]\n---\n# Tagebuch\nprivat DJ\n",
    "Backup-Codes.md": "codes",
    "Threema-Export.md": "threema",
    ".obsidian/plugins/ki-zentrale/data.json.md": "fake",
    "Bild.png": "png",
  };
  for (let i = 0; i < 60; i++) f["Viele/N" + String(i).padStart(2, "0") + ".md"] = "Inhalt " + i;
  return f;
}

function ctx(host: MemHost, allowPrivate = false): VaultToolContext {
  return { host, allowPrivate, proposals: [], reads: [] };
}

async function main() {
  // --- Pfad-Schutz ---
  const blocked = [
    "../Start.md", "Chats/../../etc/passwd.md", "..\\Start.md", "/etc/passwd.md", "C:/x.md",
    "Backup-Codes.md", "Sicherheit/backup_codes.md", "backup codes.txt", "Threema-Export.md",
    ".env", "config/.env", "prod.env", ".git/config", "x/.git/HEAD", ".obsidian/plugins/ki-zentrale/data.json",
    ".obsidian/app.json", ".stversions/Start.md", "%2e%2e/Start.md", "a/..%2fb.md",
  ];
  for (const p of blocked) check("Pfad gesperrt: " + p, blockedPathReason(p) !== null, String(blockedPathReason(p)));
  for (const p of ["Start.md", "Chats/Thema-DJ-Studio.md", "00_KI-Zentrale/Graph-Waisen-Radar.md"]) {
    check("Pfad erlaubt: " + p, blockedPathReason(p) === null, String(blockedPathReason(p)));
  }
  check("normalizeNotePath ergänzt .md", normalizeNotePath("Chats/Thema-DJ-Studio") === "Chats/Thema-DJ-Studio.md");
  let threw = false;
  try { normalizeNotePath("daten.pdf"); } catch { threw = true; }
  check("normalizeNotePath lehnt Nicht-Markdown ab", threw);

  // --- Definitionen ---
  const names = VAULT_TOOL_DEFINITIONS.map(d => d.function.name);
  check("6 OpenAI-Tool-Definitionen", VAULT_TOOL_DEFINITIONS.length === 6 &&
    ["list_notes", "search_notes", "read_note", "create_note", "update_note", "append_note"].every(n => (names as string[]).includes(n)), names.join(","));
  check("Tool-Definitionen sind type:function", VAULT_TOOL_DEFINITIONS.every(d => d.type === "function" && d.function.parameters.type === "object"));

  // --- Lese-Tools ---
  const host = new MemHost(baseFiles());
  const c = ctx(host);
  let r = await executeVaultTool("list_notes", {}, c);
  let j = JSON.parse(r.result);
  check("list_notes Standard-Limit 40", r.ok && j.notes.length === LIST_DEFAULT_LIMIT, String(j.notes.length));
  check("list_notes blendet sensible, private und Nicht-Markdown-Dateien aus",
    !j.notes.some((p: string) => /backup|threema|\.obsidian|80_Private|\.png/i.test(p)));
  r = await executeVaultTool("list_notes", { folder: "Chats", limit: 100 }, c);
  j = JSON.parse(r.result);
  check("list_notes Ordnerfilter", j.notes.length === 2 && j.notes.every((p: string) => p.startsWith("Chats/")), JSON.stringify(j.notes));
  r = await executeVaultTool("list_notes", { folder: "../" }, c);
  check("list_notes blockiert Pfadwechsel im Ordner", !r.ok);
  r = await executeVaultTool("list_notes", {}, ctx(host, true));
  j = JSON.parse(r.result);
  const allPriv = await executeVaultTool("list_notes", { limit: 200 }, ctx(host, true));
  check("list_notes zeigt private Notizen nur bei privater Anfrage", JSON.parse(allPriv.result).notes.includes("80_Private/Finanzen.md"));

  r = await executeVaultTool("search_notes", { query: "dj", limit: 50 }, c);
  j = JSON.parse(r.result);
  check("search_notes case-insensitiv in Titel & Inhalt", r.ok && j.matches.some((m: any) => m.path === "Start.md") && j.matches.some((m: any) => m.path === "Chats/Thema-DJ-Studio.md"), JSON.stringify(j.matches.map((m: any) => m.path)));
  check("search_notes höchstens 10 Treffer", j.matches.length <= SEARCH_MAX_MATCHES);
  check("search_notes liefert Snippets", j.matches.every((m: any) => typeof m.snippet === "string"));
  check("search_notes findet keine privaten Notizen bei nicht-privater Anfrage", !j.matches.some((m: any) => /privat|80_Private/i.test(m.path)));
  r = await executeVaultTool("search_notes", { query: "geheime" }, ctx(host, true));
  check("search_notes findet private Notizen bei privater Anfrage", JSON.parse(r.result).matches.some((m: any) => m.path === "80_Private/Finanzen.md"));
  r = await executeVaultTool("search_notes", { query: "" }, c);
  check("search_notes ohne query -> Fehler", !r.ok);

  r = await executeVaultTool("read_note", { path: "Start.md" }, c);
  j = JSON.parse(r.result);
  check("read_note liest Inhalt", r.ok && j.content.includes("Willkommen") && c.reads.includes("Start.md"));
  for (const p of ["../Start.md", "Backup-Codes.md", "Threema-Export.md", ".env", ".git/config", ".obsidian/plugins/ki-zentrale/data.json"]) {
    r = await executeVaultTool("read_note", { path: p }, c);
    check("read_note blockiert " + p, !r.ok, r.result);
  }
  r = await executeVaultTool("read_note", { path: "80_Private/Finanzen.md" }, c);
  check("read_note blockiert private Notiz bei nicht-privater Anfrage", !r.ok && !r.result.includes("Kontodaten"));
  r = await executeVaultTool("read_note", { path: "Notizen/Tagebuch.md" }, c);
  check("read_note blockiert Notiz mit Frontmatter-Tag privat", !r.ok);
  r = await executeVaultTool("read_note", { path: "80_Private/Finanzen.md" }, ctx(host, true));
  check("read_note liest private Notiz bei privater Anfrage", r.ok);
  const big = new MemHost({ "Gross.md": "x".repeat(30000) });
  r = await executeVaultTool("read_note", { path: "Gross.md" }, ctx(big));
  j = JSON.parse(r.result);
  check("read_note kürzt bei ~12.000 Zeichen", j.truncated === true && j.content.length < READ_NOTE_CHAR_LIMIT + 100, String(j.content.length));
  r = await executeVaultTool("read_note", { path: "Fehlt.md" }, c);
  check("read_note fehlende Notiz -> Fehler", !r.ok);

  // --- Schreib-Tools: nur Vorschläge, keine Mutation ---
  const wh = new MemHost(baseFiles());
  const wc = ctx(wh);
  const before = JSON.stringify(wh.files);
  r = await executeVaultTool("create_note", { path: "Ideen/Neu", content: "# Neu\n" }, wc);
  check("create_note reiht Vorschlag ein", r.ok && wc.proposals.length === 1 && wc.proposals[0].action === "create_note" && wc.proposals[0].path === "Ideen/Neu.md");
  r = await executeVaultTool("update_note", { path: "Start.md", content: "# Start neu" }, wc);
  check("update_note reiht Vorschlag ein (mit Vorher-Stand)", r.ok && wc.proposals[1].previous === baseFiles()["Start.md"]);
  r = await executeVaultTool("append_note", { path: "Chats/Thema-DJ-Studio.md", content: "- [ ] Neu" }, wc);
  check("append_note reiht Vorschlag ein", r.ok && wc.proposals[2].action === "append_note");
  check("Schreib-Tools verändern den Vault NICHT", JSON.stringify(wh.files) === before && wh.writes === 0);
  check("Tool-Ergebnis meldet 'nicht geschrieben'", /NICHT geschrieben/.test(r.result));
  check("alle Vorschläge sind pending", wc.proposals.every(p => p.status === "pending"));
  r = await executeVaultTool("create_note", { path: "Start.md", content: "x" }, wc);
  check("create_note auf bestehende Notiz -> Fehler", !r.ok);
  r = await executeVaultTool("update_note", { path: "Fehlt.md", content: "x" }, wc);
  check("update_note auf fehlende Notiz -> Fehler", !r.ok);
  for (const p of ["../evil.md", ".obsidian/plugins/x/data.json", "Backup-Codes.md", "threema.md", ".git/x.md"]) {
    r = await executeVaultTool("create_note", { path: p, content: "x" }, wc);
    check("create_note blockiert " + p, !r.ok);
  }
  r = await executeVaultTool("append_note", { path: "80_Private/Finanzen.md", content: "x" }, wc);
  check("append_note auf private Notiz bei nicht-privater Anfrage blockiert", !r.ok);
  r = await executeVaultTool("create_note", { path: "Neu2.md", content: "Text #privat" }, wc);
  check("create_note mit #privat-Inhalt bei nicht-privater Anfrage blockiert", !r.ok);
  check("weiterhin keine Mutation", JSON.stringify(wh.files) === before);

  // --- Übernehmen nur explizit ---
  const cp = wc.proposals[0];
  let plan = planApprovedWrite(cp, { exists: false, current: null });
  check("Übernehmen create_note plant create", plan.kind === "create" && plan.path === "Ideen/Neu.md");
  threw = false;
  try { planApprovedWrite(cp, { exists: true, current: "x" }); } catch { threw = true; }
  check("Übernehmen create_note bricht ab, wenn Datei inzwischen existiert", threw);
  plan = planApprovedWrite(wc.proposals[1], { exists: true, current: baseFiles()["Start.md"] });
  check("Übernehmen update_note ersetzt Inhalt", plan.kind === "modify" && plan.content === "# Start neu\n");
  threw = false;
  try { planApprovedWrite(wc.proposals[1], { exists: true, current: "zwischenzeitlich geändert" }); } catch { threw = true; }
  check("Übernehmen update_note erkennt zwischenzeitliche Änderung", threw);
  plan = planApprovedWrite(wc.proposals[2], { exists: true, current: baseFiles()["Chats/Thema-DJ-Studio.md"] });
  check("Übernehmen append_note hängt unten an", plan.content === "# DJ Studio\n\n- [ ] Controller kalibrieren\n\n- [ ] Neu\n", JSON.stringify(plan.content));
  const discarded: WriteProposal = { ...cp, status: "discarded" };
  threw = false;
  try { planApprovedWrite(discarded, { exists: false, current: null }); } catch { threw = true; }
  check("Verworfener Vorschlag kann nicht übernommen werden", threw);

  // --- Parser ---
  const native = parseNativeToolCalls({ role: "assistant", content: null, tool_calls: [
    { id: "abc", type: "function", function: { name: "read_note", arguments: "{\"path\":\"Start.md\"}" } },
  ] });
  check("native tool_calls werden geparst", native.length === 1 && native[0].name === "read_note" && native[0].arguments.path === "Start.md" && native[0].id === "abc" && native[0].source === "native");
  const legacy = parseNativeToolCalls({ function_call: { name: "list_notes", arguments: "{}" } });
  check("legacy function_call wird geparst", legacy.length === 1 && legacy[0].name === "list_notes");
  const fenceText = "Ich schaue nach.\n@@@tool_call\n{\"name\":\"search_notes\",\"arguments\":{\"query\":\"DJ\"}}\n@@@\n".replace(/@@@/g, "@@@");
  const F = "@@@".replace(/@/g, String.fromCharCode(96));
  const ft = fenceText.split("@@@").join(F);
  const fenced = parseFencedToolCalls(ft);
  check("Fallback @@@tool_call Block wird geparst".split("@@@").join(F), fenced.length === 1 && fenced[0].name === "search_notes" && fenced[0].arguments.query === "DJ" && fenced[0].source === "fence");
  check("stripToolCallFences entfernt Block", stripToolCallFences(ft) === "Ich schaue nach.");
  const flat = F + "tool_call\n{\"name\": \"read_note\", \"path\": \"Start.md\"}\n" + F;
  check("Fallback mit flachen Argumenten", parseFencedToolCalls(flat)[0]?.arguments.path === "Start.md");
  const arr = F + "tool_calls\n[{\"name\":\"list_notes\",\"arguments\":{}},{\"name\":\"read_note\",\"arguments\":{\"path\":\"Start.md\"}}]\n" + F;
  check("Fallback mit Array mehrerer Aufrufe", parseFencedToolCalls(arr).length === 2);
  check("normale Codeblöcke sind keine Tool-Aufrufe", parseFencedToolCalls(F + "json\n{\"name\":\"read_note\"}\n" + F).length === 0);
  const pc = parseChatCompletion(JSON.stringify({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "1", function: { name: "list_notes", arguments: "{}" } }] } }] }));
  check("parseChatCompletion liest native Antwort", extractToolCalls(pc).length === 1 && extractToolCalls(pc)[0].source === "native");
  const pc2 = parseChatCompletion(JSON.stringify({ choices: [{ message: { role: "assistant", content: ft } }] }));
  check("parseChatCompletion fällt auf Block-Parser zurück", extractToolCalls(pc2)[0]?.source === "fence");

  // --- Agent-Schleife ---
  const lh = new MemHost(baseFiles());
  const seen: any[] = [];
  let step = 0;
  const progress: string[] = [];
  const loop = await runVaultToolLoop({
    host: lh,
    systemPrompt: "SYS",
    prompt: "Was steht im DJ Studio?",
    allowPrivate: false,
    nativeTools: true,
    onProgress: t => progress.push(t),
    chat: async req => {
      seen.push(JSON.parse(JSON.stringify(req)));
      step++;
      if (step === 1) return { message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "search_notes", arguments: "{\"query\":\"DJ\"}" } }] }, content: "" };
      if (step === 2) return { message: { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "read_note", arguments: "{\"path\":\"Chats/Thema-DJ-Studio.md\"}" } }] }, content: "" };
      if (step === 3) return { message: { role: "assistant", content: null, tool_calls: [{ id: "c3", type: "function", function: { name: "append_note", arguments: "{\"path\":\"Chats/Thema-DJ-Studio.md\",\"content\":\"- [ ] Kabel prüfen\"}" } }] }, content: "" };
      return { message: { role: "assistant", content: "Im DJ Studio steht: Controller kalibrieren. Ich habe eine Ergänzung vorgeschlagen." }, content: "Im DJ Studio steht: Controller kalibrieren. Ich habe eine Ergänzung vorgeschlagen." };
    },
  });
  check("Schleife: 3 Tool-Runden, dann Antwort", loop.rounds === 3 && step === 4, "rounds=" + loop.rounds + " calls=" + step);
  check("Schleife: erste Anfrage sendet tools-Definitionen", Array.isArray(seen[0].tools) && seen[0].tools.length === 6);
  check("Schleife: Tool-Ergebnis geht als role:tool zurück", seen[1].messages.some((m: any) => m.role === "tool" && m.tool_call_id === "c1" && m.content.includes("Thema-DJ-Studio")));
  check("Schleife: gelesene Notizen werden protokolliert", loop.reads.includes("Chats/Thema-DJ-Studio.md"), loop.reads.join(","));
  check("Schleife: Schreibvorschlag eingereiht, Vault unverändert", loop.proposals.length === 1 && loop.proposals[0].action === "append_note" && lh.files["Chats/Thema-DJ-Studio.md"] === baseFiles()["Chats/Thema-DJ-Studio.md"]);
  check("Schleife: finale Antwort", loop.result.startsWith("Im DJ Studio steht"));
  check("Fortschritt zeigt gelesene Notizen", progress.some(p => p.includes("🔍 Gelesen:") && p.includes("Chats/Thema-DJ-Studio.md")), progress.join(" | "));
  check("progressText zeigt Vorschläge", progressText({ reads: ["Start.md"], proposals: loop.proposals }).includes("Schreib-Vorschlag"));

  // Fence-Fallback-Schleife (Modell ohne native tool_calls)
  let fstep = 0;
  const fseen: any[] = [];
  const fh = new MemHost(baseFiles());
  const floop = await runVaultToolLoop({
    host: fh, systemPrompt: "SYS", prompt: "Lies Start", allowPrivate: false, nativeTools: false,
    chat: async req => {
      fseen.push(JSON.parse(JSON.stringify(req)));
      fstep++;
      if (fstep === 1) return { message: { content: F + "tool_call\n{\"name\":\"read_note\",\"arguments\":{\"path\":\"Start.md\"}}\n" + F }, content: F + "tool_call\n{\"name\":\"read_note\",\"arguments\":{\"path\":\"Start.md\"}}\n" + F };
      return { message: { content: "Start begrüßt im Hauptvault." }, content: "Start begrüßt im Hauptvault." };
    },
  });
  check("Fence-Schleife: Block wird ausgeführt", floop.rounds === 1 && floop.reads.includes("Start.md"));
  check("Fence-Schleife: ohne tools-Feld", fseen[0].tools === null);
  check("Fence-Schleife: Ergebnis als user-Nachricht zurück", fseen[1].messages.some((m: any) => m.role === "user" && m.content.includes("Werkzeug-Ergebnis read_note") && m.content.includes("Willkommen")));
  check("Fence-Schleife: System-Prompt erklärt Block-Format", fseen[0].messages[0].content.includes("tool_call"));
  check("Fence-Schleife: finale Antwort ohne Block", floop.result === "Start begrüßt im Hauptvault.");

  // Anbieter lehnt tools ab -> automatischer Fallback ohne tools
  let rstep = 0;
  const rloop = await runVaultToolLoop({
    host: new MemHost(baseFiles()), systemPrompt: "SYS", prompt: "x", allowPrivate: false, nativeTools: true,
    chat: async req => {
      rstep++;
      if (req.tools) throw new Error("HTTP 400: tools not supported");
      return { message: { content: "Ohne Tools ok" }, content: "Ohne Tools ok" };
    },
  });
  check("Abgelehnte tools -> Wiederholung ohne tools", rloop.result === "Ohne Tools ok" && rstep === 2 && rloop.usedNative === false);

  // Max. 4 Tool-Runden
  let istep = 0;
  const iloop = await runVaultToolLoop({
    host: new MemHost(baseFiles()), systemPrompt: "SYS", prompt: "loop", allowPrivate: false, nativeTools: true,
    chat: async req => {
      istep++;
      if (!req.tools && req.messages.some((m: any) => m.role === "user" && /Maximale Anzahl/.test(m.content))) {
        return { message: { content: "Ende nach Limit" }, content: "Ende nach Limit" };
      }
      return { message: { content: null, tool_calls: [{ id: "i" + istep, type: "function", function: { name: "list_notes", arguments: "{}" } }] }, content: "" };
    },
  });
  check("Schleife stoppt nach max. 4 Tool-Runden", iloop.rounds === MAX_TOOL_ROUNDS && istep === 5 && iloop.result === "Ende nach Limit", "rounds=" + iloop.rounds + " calls=" + istep);

  // Nur Tool-Aufruf ohne Text am Ende -> Hinweis auf Vorschläge
  let pstep = 0;
  const ploop = await runVaultToolLoop({
    host: new MemHost(baseFiles()), systemPrompt: "SYS", prompt: "neu", allowPrivate: false, nativeTools: true,
    chat: async () => {
      pstep++;
      if (pstep === 1) return { message: { content: null, tool_calls: [{ id: "p1", type: "function", function: { name: "create_note", arguments: "{\"path\":\"Ideen.md\",\"content\":\"# Idee\"}" } }] }, content: "" };
      return { message: { content: "" }, content: "" };
    },
  });
  check("Leere Endantwort mit Vorschlag -> Hinweis auf Bestätigung", ploop.proposals.length === 1 && /Übernehmen/.test(ploop.result), ploop.result);

  // --- #privat ---
  check("#privat: lokale S25-NPU erlaubt", isRouteAllowedForVaultTools("local-npu", true));
  check("#privat: PC-Router lokal (Ollama) erlaubt", isRouteAllowedForVaultTools("router-local", true));
  check("#privat: Cloud-Router verboten", !isRouteAllowedForVaultTools("router", true));
  check("#privat: Direkt-Cloud verboten", !isRouteAllowedForVaultTools("direct", true));
  check("nicht privat: alle Routen erlaubt", isRouteAllowedForVaultTools("direct", false) && isRouteAllowedForVaultTools("router", false));

  console.log("\nVault-Tools: " + passed + " bestanden, " + failures + " fehlgeschlagen");
  if (failures) { console.log(failures + " FEHLER"); process.exit(1); }
  console.log("Alle Vault-Tools-Tests bestanden");
}

main().catch(e => { console.error(e); process.exit(1); });
