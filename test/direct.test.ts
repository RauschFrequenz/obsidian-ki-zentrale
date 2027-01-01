import { calls, setHandler } from "./obsidian-mock";
import {
  EMPTY_DIRECT_CONFIG, PRIVATE_DIRECT_NOTICE, PrivateBlockedError, runDirect, DirectConfig, freeProviders, setActiveCatalog, currentCatalog,
} from "../src/free-direct";
import { containsPrivateMarker, isPrivatePath, sendToRouter, isAgent, agentOptions } from "../src/router-client";
import { EMBEDDED_CATALOG, parseFreepool, validateCatalog } from "../src/usefree-catalog";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}
const ok = (text: string) => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: text } }] }) });

async function main() {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const live = JSON.parse(fs.readFileSync(path.join(process.cwd(), "test", "fixtures", "freepool.json"), "utf8"));
  const routerCatalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "router", "usefree-catalog.json"), "utf8"));

  // 1. Katalog
  const k = EMBEDDED_CATALOG.counts;
  check("Eingebetteter Katalog: 47 Anbieter / 281 Modelle in freepool", k.freepoolProviders === 47 && k.freepoolModels === 281, JSON.stringify(k));
  check("45 OpenAI-kompatible Anbieter eingebettet", EMBEDDED_CATALOG.providers.length === 45 && freeProviders().length === 45, String(freeProviders().length));
  check("Top 8 zuerst", EMBEDDED_CATALOG.providers.slice(0, 8).map(p => p.id).join(",") === "groq,openrouter,google-ai-studio,mistral,nvidia-nim,sambanova,cohere,cloudflare-workers-ai");
  check("Nicht-OpenAI-Anbieter vermerkt (AI Horde, Speechify)", EMBEDDED_CATALOG.nonOpenAiProviders.map(p => p.id).sort().join(",") === "ai-horde,speechify");
  const parsed = parseFreepool(live);
  const strip = (c: any) => JSON.stringify(c.providers.map((p: any) => [p.id, p.baseUrl, p.envKey, p.defaultModel, p.models.map((m: any) => m.id), p.needsAccountId]));
  check("Live-Parser liefert dasselbe wie der eingebettete Katalog", strip(parsed) === strip(EMBEDDED_CATALOG) && JSON.stringify(parsed.counts) === JSON.stringify(k));
  check("Plugin-Katalog identisch mit router/usefree-catalog.json", strip(routerCatalog) === strip(EMBEDDED_CATALOG));
  check("Chat-Modelle + ausgeschlossene + nicht-OpenAI = 281",
    k.openAiCompatibleChatModels + k.excludedNonChatModelsAtOpenAiProviders + k.nonOpenAiModels === 281,
    [k.openAiCompatibleChatModels, k.excludedNonChatModelsAtOpenAiProviders, k.nonOpenAiModels].join("+"));
  check("validateCatalog akzeptiert eingebetteten Katalog", !!validateCatalog(EMBEDDED_CATALOG));
  let bad = false;
  try { parseFreepool({ models: [] }); } catch { bad = true; }
  check("Leeres freepool.json wird abgelehnt", bad);
  check("Keine Schlüssel im Katalog", !/gsk_|sk-or-|AIza|Bearer /.test(JSON.stringify(EMBEDDED_CATALOG)));

  const opts = agentOptions();
  check("Dropdown enthält free-auto und alle Katalog-Anbieter", "free-auto" in opts && EMBEDDED_CATALOG.providers.every(p => p.id in opts) && "claude" in opts, String(Object.keys(opts).length));
  check("isAgent akzeptiert Katalog-Anbieter, lehnt Unbekanntes ab", isAgent("pollinations-ai") && isAgent("electronhub") && !isAgent("gibt-es-nicht"));

  // 2. Privatsphäre
  check("#privat erkannt", containsPrivateMarker("Hallo #privat Welt"));
  check("Tag privat im Frontmatter erkannt", containsPrivateMarker("---\ntags:\n  - privat\n---\nText"));
  check("isPrivate: true erkannt", containsPrivateMarker("---\nisPrivate: true\n---\nText"));
  check("80_Private/ Pfad erkannt", isPrivatePath("80_Private/Inbox/x.md") && isPrivatePath("80_private/x.md"));

  const cfg: DirectConfig = { apiKeys: { groq: "test-groq", openrouter: "test-or", mistral: "test-mi", "pollinations-ai": "test-po" }, models: {}, cloudflareAccountId: "" };

  for (const target of ["free-auto", "pollinations-ai", "groq", "electronhub"]) {
    calls.length = 0;
    let err: any;
    let sent = 0;
    try { await runDirect(target, "x", "", true, cfg, async () => { sent++; return ok("nope"); }); } catch (e) { err = e; }
    check("Direkt-Modus blockiert private Notiz für " + target, err instanceof PrivateBlockedError && err.message === PRIVATE_DIRECT_NOTICE && sent === 0);
  }
  let e2: any;
  let sent2 = 0;
  try { await runDirect("openrouter", "Notiz aus 80_Private", "", isPrivatePath("80_Private/01_Inbox/a.md"), cfg, async () => { sent2++; return ok("nope"); }); } catch (e) { e2 = e; }
  check("Direkt-Modus blockiert 80_Private/ auch bei einzelnem Anbieter", e2 instanceof PrivateBlockedError && sent2 === 0);

  // 3. Anbieter + Modell aus Katalog
  const poll = freeProviders().find(p => p.id === "pollinations-ai")!;
  const chosen = poll.models[2].id;
  let seen: any[] = [];
  let res = await runDirect("pollinations-ai", "Hallo", "", false, cfg, async (url, headers, body) => { seen.push([url, JSON.parse(body).model]); return ok("P"); }, chosen);
  check("Beliebiger Katalog-Anbieter + bestimmtes Modell", res.provider === "pollinations-ai" && res.model === chosen && seen[0][0] === "https://gen.pollinations.ai/v1/chat/completions" && seen[0][1] === chosen, JSON.stringify(seen));

  const cfgModel: DirectConfig = { ...cfg, models: { "pollinations-ai": poll.models[1].id } };
  seen = [];
  res = await runDirect("pollinations-ai", "Hallo", "", false, cfgModel, async (url, h, body) => { seen.push(JSON.parse(body).model); return ok("P"); });
  check("Gespeichertes Standardmodell wird verwendet", seen[0] === poll.models[1].id, seen[0]);

  let e6: any;
  try { await runDirect("electronhub", "x", "", false, cfg, async () => ok("x")); } catch (e) { e6 = e; }
  check("Nicht konfigurierter Katalog-Anbieter meldet fehlenden Schlüssel", !!e6 && /nicht konfiguriert/.test(e6.message));

  // 4. free-auto
  const urls: string[] = [];
  res = await runDirect("free-auto", "Hallo", "", false, cfg, async (url) => { urls.push(url); return ok("Antwort A"); });
  check("free-auto nimmt ersten konfigurierten Anbieter (Groq)", res.provider === "groq" && res.result === "Antwort A" && urls[0] === "https://api.groq.com/openai/v1/chat/completions", urls.join(" "));

  const cfg2: DirectConfig = { ...cfg, apiKeys: { openrouter: "k", mistral: "m" } };
  res = await runDirect("free-auto", "Hallo", "", false, cfg2, async () => ok("B"));
  check("free-auto überspringt nicht konfigurierte Anbieter", res.provider === "openrouter", res.provider);

  res = await runDirect("free-auto", "Hallo", "", false, cfg, async (url) => {
    if (url.includes("groq")) return { status: 429, text: "{\"error\":{\"message\":\"rate limit\"}}" };
    return ok("Fallback OK");
  });
  check("free-auto weicht bei HTTP 429 auf nächsten Anbieter aus", res.provider === "openrouter" && res.tried.join(">") === "groq>openrouter", res.tried.join(">"));

  res = await runDirect("free-auto", "Hallo", "", false, cfg, async (url) => {
    if (url.includes("groq")) throw new Error("net::ERR_CONNECTION_RESET");
    if (url.includes("openrouter")) return { status: 429, text: "" };
    if (url.includes("mistral")) return { status: 500, text: "" };
    return ok("C");
  });
  check("free-auto weicht bei Netzwerkfehler, 429 und 500 bis zu einem späteren Katalog-Anbieter aus", res.provider === "pollinations-ai" && res.tried.join(">") === "groq>openrouter>mistral>pollinations-ai", res.tried.join(">"));

  const cfgCf: DirectConfig = { apiKeys: { "cloudflare-workers-ai": "cf" }, models: {}, cloudflareAccountId: "abc123" };
  urls.length = 0;
  res = await runDirect("cloudflare-workers-ai", "Hallo", "", false, cfgCf, async (url, headers, body) => { urls.push(url + " " + JSON.parse(body).model); return ok("CF"); });
  check("Cloudflare Workers AI setzt Account-ID ein", urls[0] === "https://api.cloudflare.com/client/v4/accounts/abc123/ai/v1/chat/completions @cf/meta/llama-3.3-70b-instruct-fp8-fast", urls[0]);
  let e3: any;
  try { await runDirect("cloudflare-workers-ai", "x", "", false, { ...cfgCf, cloudflareAccountId: "" }, async () => ok("x")); } catch (e) { e3 = e; }
  check("Cloudflare ohne Account-ID gilt als nicht konfiguriert", !!e3 && /nicht konfiguriert/.test(e3.message));

  let e4: any;
  try { await runDirect("claude", "x", "", false, cfg, async () => ok("x")); } catch (e) { e4 = e; }
  check("Klassischer Agent im Direkt-Modus wird abgelehnt", !!e4 && /Direkt-Modus nicht verfügbar/.test(e4.message));

  // 5. Aktualisierter Katalog wird aktiv
  const reduced = { ...parsed, providers: parsed.providers.filter(p => p.id !== "mistral") };
  setActiveCatalog(reduced);
  check("Live-Katalog ersetzt Anbieterliste", freeProviders().length === 44 && !isAgent("mistral"));
  setActiveCatalog(null);
  check("Zurück zum eingebetteten Katalog", currentCatalog().providers.length === 45 && isAgent("mistral"));

  // 6. Router-Antwort
  setHandler(() => ({ status: 200, text: JSON.stringify({ status: "review", agent: "groq", requestedAgent: "groq", provider: "pollinations-ai", model: "openai", isPrivate: false, result: "R", sources: [] }) }));
  const rr = await sendToRouter("http://127.0.0.1:4310", "", { id: "1", agent: "pollinations-ai", provider: "pollinations-ai", model: "openai", prompt: "p", context: "", isPrivate: false, sourcePath: "" });
  const sentBody = JSON.parse(calls[calls.length - 1].body);
  check("Router-Antwort eines Katalog-Anbieters akzeptiert; provider + model gesendet", rr.provider === "pollinations-ai" && sentBody.provider === "pollinations-ai" && sentBody.model === "openai");

  setHandler(() => ({ status: 200, text: JSON.stringify({ status: "review", agent: "groq", provider: "groq", model: "m", result: "R" }) }));
  let e5: any;
  try { await sendToRouter("http://127.0.0.1:4310", "", { id: "1", agent: "local", prompt: "p", context: "", isPrivate: true, sourcePath: "" }); } catch (e) { e5 = e; }
  check("Private Router-Antwort von Cloud-Anbieter wird abgelehnt", !!e5 && /Unerwarteter Anbieter/.test(e5.message));

  console.log(failures ? "\n" + failures + " FEHLER" : "\nAlle Plugin-Tests bestanden");
  if (failures) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
