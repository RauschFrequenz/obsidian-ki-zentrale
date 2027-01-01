import {
  DEFAULT_LOCAL_NPU_CONFIG,
  DEFAULT_LOCAL_NPU_URL,
  LocalNpuConfig,
  callLocalNpu,
  fetchLocalNpuModels,
  formatLocalNpuStatusBadge,
  formatNpuOfflineHint,
  isLoopbackHost,
  isPrivateOrTailscaleHost,
  normalizeLocalNpuUrl,
  parseModelsResponse,
  shouldRouteToLocalNpu,
  testLocalNpu,
  validateDirectUrl,
} from "../src/local-npu";
import { freeChatUrl, EMPTY_DIRECT_CONFIG, FreeProvider } from "../src/free-direct";
import { isAgent, agentOptions } from "../src/router-client";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}

async function main() {
  // 1. Loopback URL validation
  check("isLoopbackHost erkennt 127.0.0.1, localhost und ::1",
    isLoopbackHost("127.0.0.1") && isLoopbackHost("localhost") && isLoopbackHost("::1") && isLoopbackHost("[::1]") &&
    !isLoopbackHost("192.168.1.10") && !isLoopbackHost("example.com") && !isLoopbackHost("127.0.0.2"));

  check("normalizeLocalNpuUrl erlaubt http://127.0.0.1:8080/v1/",
    normalizeLocalNpuUrl("http://127.0.0.1:8080/v1/") === "http://127.0.0.1:8080/v1");
  check("normalizeLocalNpuUrl erlaubt http://localhost:8080/v1",
    normalizeLocalNpuUrl("http://localhost:8080/v1") === "http://localhost:8080/v1");
  check("validateDirectUrl erlaubt https:// für externe Hosts",
    validateDirectUrl("https://api.groq.com/openai/v1/") === "https://api.groq.com/openai/v1");

  for (const bad of [
    "http://example.com/v1",
    "http://8.8.8.8:8080/v1",
    "http://100.63.0.1:8080/v1",
    "http://100.128.0.1:8080/v1",
    "http://127.0.0.1:8080/v1?foo=bar",
    "http://user:pass@127.0.0.1:8080/v1",
    "ftp://127.0.0.1:8080/v1",
    "",
  ]) {
    let threw = false;
    try { normalizeLocalNpuUrl(bad); } catch { threw = true; }
    check("normalizeLocalNpuUrl lehnt unsichere/ungültige URL ab: " + (bad || "<leer>"), threw);
  }

  // 2. freeChatUrl erlaubt Loopback-HTTP, erzwingt aber HTTPS für externe Hosts
  const loopProvider: FreeProvider = {
    id: "local-test", name: "Local Test", baseUrl: "http://127.0.0.1:8080/v1",
    defaultModel: "m", needsAccountId: false, models: [], freeLimitNote: "", envKey: "",
  };
  check("freeChatUrl erlaubt http://127.0.0.1:8080/v1",
    freeChatUrl(loopProvider, EMPTY_DIRECT_CONFIG) === "http://127.0.0.1:8080/v1/chat/completions");

  const extHttpProvider: FreeProvider = { ...loopProvider, name: "Ext HTTP", baseUrl: "http://evil.example.com/v1" };
  let extThrew = false;
  try { freeChatUrl(extHttpProvider, EMPTY_DIRECT_CONFIG); } catch { extThrew = true; }
  check("freeChatUrl lehnt externes http:// weiterhin ab", extThrew);

  // 3. Agent-Optionen enthalten local-npu
  check("isAgent akzeptiert local-npu und agentOptions listet S25 NPU",
    isAgent("local-npu") && "local-npu" in agentOptions());

  // 4. /v1/models Parsing & Auto-Detection
  check("parseModelsResponse liest OpenAI data[].id",
    parseModelsResponse(JSON.stringify({ object: "list", data: [{ id: "Qwen3-30B-A3B-Q4_0" }, { id: "Qwen3-4B" }] })).join(",") === "Qwen3-30B-A3B-Q4_0,Qwen3-4B");

  const baseCfg: LocalNpuConfig = { ...DEFAULT_LOCAL_NPU_CONFIG, enabled: true };
  let seenGetUrl = "";
  let seenGetAuth = "";
  const models = await fetchLocalNpuModels({ ...baseCfg, apiKey: "secret-local" }, async (url, headers) => {
    seenGetUrl = url;
    seenGetAuth = headers.Authorization || "";
    return { status: 200, text: JSON.stringify({ data: [{ id: "Qwen3-30B-A3B-Q4_0" }] }) };
  });
  check("fetchLocalNpuModels ruft /v1/models auf und sendet optionalen API-Key",
    models[0] === "Qwen3-30B-A3B-Q4_0" && seenGetUrl === DEFAULT_LOCAL_NPU_URL + "/models" && seenGetAuth === "Bearer secret-local");

  // testLocalNpu: online & offline
  const stOk = await testLocalNpu(baseCfg, async () => ({
    status: 200, text: JSON.stringify({ data: [{ id: "Qwen3-30B-A3B-Q4_0" }] }),
  }));
  check("testLocalNpu meldet verbundenes Modell", stOk.ok && stOk.activeModel === "Qwen3-30B-A3B-Q4_0" && stOk.message.includes("Qwen3-30B-A3B-Q4_0"));

  const stOff = await testLocalNpu(baseCfg, async () => { throw new Error("ECONNREFUSED"); });
  check("testLocalNpu meldet klare Offline-Meldung", !stOff.ok && /noch nicht gestartet|nicht erreichbar/i.test(stOff.message), stOff.message);

  // 5. callLocalNpu mit Auto-Modell-Erkennung
  let postUrl = "";
  let postBody: any = null;
  let getCalls = 0;
  const chatRes = await callLocalNpu(
    "Fasse kurz zusammen",
    "Notiz-Inhalt",
    baseCfg,
    async (url, _headers, body) => {
      postUrl = url;
      postBody = JSON.parse(body);
      return { status: 200, text: JSON.stringify({ model: "Qwen3-30B-A3B-Q4_0", choices: [{ message: { content: "Antwort von S25 NPU" } }] }) };
    },
    async () => {
      getCalls++;
      return { status: 200, text: JSON.stringify({ data: [{ id: "Qwen3-30B-A3B-Q4_0" }] }) };
    },
  );
  check("callLocalNpu erkennt Modell automatisch aus /v1/models und sendet an /v1/chat/completions",
    getCalls === 1 && postUrl === "http://127.0.0.1:8080/v1/chat/completions" &&
    postBody?.model === "Qwen3-30B-A3B-Q4_0" && chatRes.result === "Antwort von S25 NPU");

  // callLocalNpu mit konfiguriertem Modell überspringt /v1/models
  let getCalls2 = 0;
  const chatRes2 = await callLocalNpu(
    "Hallo",
    "",
    { ...baseCfg, model: "custom-moe-35b" },
    async (_url, _headers, body) => {
      const b = JSON.parse(body);
      return { status: 200, text: JSON.stringify({ choices: [{ message: { content: "OK:" + b.model } }] }) };
    },
    async () => { getCalls2++; return { status: 200, text: "{}" }; },
  );
  check("callLocalNpu nutzt konfiguriertes Modell ohne unnötiges /v1/models",
    getCalls2 === 0 && chatRes2.model === "custom-moe-35b" && chatRes2.result === "OK:custom-moe-35b");

  // 6. Routing-Logik (shouldRouteToLocalNpu)
  const npuOn: LocalNpuConfig = { ...DEFAULT_LOCAL_NPU_CONFIG, enabled: true, routePrivate: true };
  const npuOff: LocalNpuConfig = { ...DEFAULT_LOCAL_NPU_CONFIG, enabled: false, routePrivate: true };
  const npuOnNoPriv: LocalNpuConfig = { ...DEFAULT_LOCAL_NPU_CONFIG, enabled: true, routePrivate: false };
  const npuOffNoPriv: LocalNpuConfig = { ...DEFAULT_LOCAL_NPU_CONFIG, enabled: false, routePrivate: false };

  check("NPU AN -> normale Anfrage geht an S25 NPU", shouldRouteToLocalNpu(npuOn, false, "groq", "auto") === true);
  check("NPU AN + routePrivate AN -> #privat geht an S25 NPU", shouldRouteToLocalNpu(npuOn, true, "groq", "auto") === true);
  check("NPU AN + routePrivate AUS -> #privat geht NICHT an S25 NPU", shouldRouteToLocalNpu(npuOnNoPriv, true, "groq", "auto") === false);
  check("NPU AUS -> normale Anfrage geht NICHT an S25 NPU", shouldRouteToLocalNpu(npuOff, false, "groq", "direct") === false);
  check("NPU AUS + routePrivate AN + Direkt-Modus -> #privat nutzt lokale S25 NPU", shouldRouteToLocalNpu(npuOff, true, "groq", "direct") === true);
  check("NPU AUS + routePrivate AN + Router nicht erreichbar -> #privat nutzt lokale S25 NPU", shouldRouteToLocalNpu(npuOff, true, "groq", "auto", true) === true);
  check("NPU AUS + routePrivate AUS + Direkt-Modus -> #privat nutzt NICHT S25 NPU", shouldRouteToLocalNpu(npuOffNoPriv, true, "groq", "direct") === false);
  check("Expliziter Agent local-npu -> immer S25 NPU", shouldRouteToLocalNpu(npuOffNoPriv, false, "local-npu", "auto") === true);


  // v1.6.0: Tailscale CGNAT, MagicDNS, private LAN, timeout & status badges
  check("isPrivateOrTailscaleHost erkennt Loopback, Tailscale CGNAT, *.ts.net und RFC1918",
    isPrivateOrTailscaleHost("127.0.0.1") &&
    isPrivateOrTailscaleHost("100.64.0.1") &&
    isPrivateOrTailscaleHost("100.100.10.20") &&
    isPrivateOrTailscaleHost("100.127.255.254") &&
    isPrivateOrTailscaleHost("my-phone.example.ts.net") &&
    isPrivateOrTailscaleHost("192.168.1.25") &&
    isPrivateOrTailscaleHost("10.0.0.5") &&
    isPrivateOrTailscaleHost("172.16.5.4") &&
    !isPrivateOrTailscaleHost("8.8.8.8") &&
    !isPrivateOrTailscaleHost("100.63.255.255") &&
    !isPrivateOrTailscaleHost("100.128.0.1") &&
    !isPrivateOrTailscaleHost("172.32.0.1") &&
    !isPrivateOrTailscaleHost("example.com"));

  check("normalizeLocalNpuUrl erlaubt Tailscale CGNAT, *.ts.net und privates LAN über HTTP",
    normalizeLocalNpuUrl("http://100.100.10.20:8080/v1/") === "http://100.100.10.20:8080/v1" &&
    normalizeLocalNpuUrl("http://my-phone.example.ts.net:8080/v1") === "http://my-phone.example.ts.net:8080/v1" &&
    normalizeLocalNpuUrl("http://192.168.1.25:8080/v1") === "http://192.168.1.25:8080/v1");

  const badgeOk = formatLocalNpuStatusBadge({
    ok: true, url: "http://127.0.0.1:8080/v1", models: ["qwen4-35b", "llama-8b"], activeModel: "qwen4-35b", message: "ok",
  });
  check("formatLocalNpuStatusBadge zeigt grünen Status mit Modell & Zusatzanzahl",
    badgeOk.startsWith("🟢 NPU bereit: qwen4-35b") && badgeOk.includes("+1 weitere"), badgeOk);

  const badgeOff = formatLocalNpuStatusBadge({
    ok: false, url: "http://127.0.0.1:8080/v1", models: [], activeModel: "",
    message: formatNpuOfflineHint("http://127.0.0.1:8080/v1", new Error("Failed to fetch")),
  });
  check("formatLocalNpuStatusBadge zeigt roten Status mit freundlichem MobiInfer/Tailscale-Hinweis",
    badgeOff.startsWith("🔴 NPU nicht erreichbar") && /MobiInfer/i.test(badgeOff) && /Tailscale/i.test(badgeOff), badgeOff);

  const stTimeout = await testLocalNpu(baseCfg, () => new Promise(() => { /* hängt absichtlich */ }), 30);
  check("testLocalNpu bricht bei kurzem Timeout sauber mit rotem Hinweis ab",
    !stTimeout.ok && /Zeitüberschreitung/i.test(stTimeout.message) && /MobiInfer/i.test(stTimeout.message), stTimeout.message);

  console.log(failures ? "\n" + failures + " FEHLER" : "\nAlle S25-NPU-Tests bestanden");
  if (failures) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
