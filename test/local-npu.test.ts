import {
  DEFAULT_LOCAL_NPU_CONFIG,
  DEFAULT_LOCAL_NPU_URL,
  LocalNpuConfig,
  callLocalNpu,
  fetchLocalNpuModels,
  isLoopbackHost,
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
    !isLoopbackHost("10.0.0.10") && !isLoopbackHost("example.com") && !isLoopbackHost("127.0.0.2"));

  check("normalizeLocalNpuUrl erlaubt http://127.0.0.1:8080/v1/",
    normalizeLocalNpuUrl("http://127.0.0.1:8080/v1/") === "http://127.0.0.1:8080/v1");
  check("normalizeLocalNpuUrl erlaubt http://localhost:8080/v1",
    normalizeLocalNpuUrl("http://localhost:8080/v1") === "http://localhost:8080/v1");
  check("validateDirectUrl erlaubt https:// für externe Hosts",
    validateDirectUrl("https://api.groq.com/openai/v1/") === "https://api.groq.com/openai/v1");

  for (const bad of [
    "http://example.com/v1",
    "http://10.0.0.25:8080/v1",
    "http://10.0.0.5:8080/v1",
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

  console.log(failures ? "\n" + failures + " FEHLER" : "\nAlle S25-NPU-Tests bestanden");
  if (failures) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
