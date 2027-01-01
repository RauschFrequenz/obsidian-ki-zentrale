import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, rmSync } from "node:fs";

process.env.ROUTER_HOST = "127.0.0.1";
process.env.ROUTER_PORT = "4310";
process.env.ROUTER_TOKEN = "";
process.env.GROQ_API_KEY = "test-groq-key";
process.env.OPENROUTER_API_KEY = "test-openrouter-key";
process.env.MISTRAL_API_KEY = "";
process.env.NVIDIA_API_KEY = "";
process.env.SAMBANOVA_API_KEY = "";
process.env.COHERE_API_KEY = "";
process.env.CLOUDFLARE_API_TOKEN = "";
process.env.CLOUDFLARE_ACCOUNT_ID = "";
process.env.GEMINI_API_KEY = "";
process.env.POLLINATIONS_AI_API_KEY = "test-pollinations-key";
process.env.ELECTRONHUB_API_KEY = "";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.OLLAMA_URL = "http://127.0.0.1:11434";
process.env.OLLAMA_MODEL = "llama3.2";

const cachePath = new URL("./usefree-catalog.cache.json", import.meta.url);
if (existsSync(cachePath)) rmSync(cachePath);

const { loadFreeProviders, server } = await import("./server.ts");
const { parseFreepool } = await import("./usefree-catalog.ts");

const catalogFile = JSON.parse(readFileSync(new URL("./usefree-catalog.json", import.meta.url), "utf8"));

test("usefree catalog loads every OpenAI-compatible provider", () => {
  const providers = loadFreeProviders();
  assert.equal(catalogFile.counts.freepoolProviders, 47);
  assert.equal(catalogFile.counts.freepoolModels, 281);
  assert.equal(providers.length, catalogFile.counts.openAiCompatibleProviders);
  assert.ok(providers.length >= 45);
  assert.deepEqual(providers.slice(0, 8).map(p => p.id),
    ["groq", "openrouter", "google-ai-studio", "mistral", "nvidia-nim", "sambanova", "cohere", "cloudflare-workers-ai"]);
  for (const p of providers) {
    assert.match(p.baseUrl, /^https:\/\//);
    assert.ok(p.defaultModel);
    assert.ok(p.models.some(m => m.id === p.defaultModel), p.id);
    assert.ok(p.envKey);
  }
  assert.equal(providers.find(p => p.id === "cloudflare-workers-ai")?.needsAccountId, true);
  assert.deepEqual(catalogFile.nonOpenAiProviders.map((p: any) => p.id).sort(), ["ai-horde", "speechify"]);
  assert.equal(/gsk_|sk-or-|AIza|Bearer /.test(JSON.stringify(catalogFile)), false);
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
if (!address || typeof address === "string") throw new Error("no port");
const base = "http://127.0.0.1:" + address.port;

const realFetch = globalThis.fetch;
type Call = { url: string; body?: any };
let calls: Call[] = [];
let handler: (url: string, init?: RequestInit) => Promise<Response> | Response;

globalThis.fetch = (async (input: any, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith(base)) return realFetch(input, init);
  calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  return handler(url, init);
}) as typeof fetch;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const chat = (text: string) => jsonResponse(200, { choices: [{ message: { content: text } }] });

async function run(body: unknown) {
  const res = await realFetch(base + "/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() as any };
}

test("free-auto routes to the first configured free provider and falls back on 429/error", async () => {
  calls = [];
  handler = (url) => {
    if (url.startsWith("https://api.groq.com/")) return jsonResponse(429, { error: "rate" });
    if (url.startsWith("https://openrouter.ai/")) return chat("Antwort von OpenRouter");
    return jsonResponse(500, { error: "unexpected " + url });
  };
  const ok = await run({ provider: "free-auto", prompt: "Hallo" });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.provider, "openrouter");
  assert.deepEqual(ok.data.triedFreeProviders, ["groq", "openrouter"]);

  calls = [];
  handler = (url) => url.startsWith("https://api.groq.com/") ? chat("Antwort von Groq") : jsonResponse(500, {});
  const first = await run({ agent: "free-auto", prompt: "Hallo" });
  assert.equal(first.data.provider, "groq");

  calls = [];
  handler = (url) => {
    if (url.startsWith("https://api.groq.com/")) throw new Error("network");
    if (url.startsWith("https://openrouter.ai/")) return chat("Nach Netzwerkfehler");
    return jsonResponse(500, {});
  };
  const afterError = await run({ provider: "free-auto", prompt: "Hallo" });
  assert.equal(afterError.data.provider, "openrouter");
});

test("every catalog provider id is accepted directly, with optional model override", async () => {
  const poll = loadFreeProviders().find(p => p.id === "pollinations-ai")!;
  assert.ok(poll.models.length > 1);
  const other = poll.models[1].id;
  calls = [];
  handler = (url) => url.startsWith("https://gen.pollinations.ai/") ? chat("Pollinations") : jsonResponse(500, {});
  const res = await run({ provider: "pollinations-ai", prompt: "Hallo", model: other });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.provider, "pollinations-ai");
  assert.equal(res.data.model, other);
  assert.equal(calls[0].url, "https://gen.pollinations.ai/v1/chat/completions");
  assert.equal(calls[0].body.model, other);

  // Nicht konfigurierter Katalog-Anbieter: klare Fehlermeldung, kein Cloud-Aufruf.
  calls = [];
  const missing = await run({ provider: "electronhub", prompt: "Hallo" });
  assert.equal(missing.status, 503);
  assert.match(missing.data.error, /ELECTRONHUB_API_KEY/);
  assert.equal(calls.length, 0);

  const unknown = await run({ provider: "gibt-es-nicht", prompt: "Hallo" });
  assert.equal(unknown.status, 400);
});

test("specific catalog provider falls back to free chain on 429", async () => {
  calls = [];
  handler = (url) => {
    if (url.startsWith("https://gen.pollinations.ai/")) return jsonResponse(429, {});
    if (url.startsWith("https://api.groq.com/")) return chat("Groq nach 429");
    return jsonResponse(500, {});
  };
  const res = await run({ provider: "pollinations-ai", prompt: "Hallo" });
  assert.equal(res.status, 200);
  assert.equal(res.data.provider, "groq");
  assert.equal(res.data.fallbackFrom, "pollinations-ai");
});

test("primary provider falls back to free providers on 429", async () => {
  calls = [];
  handler = (url) => {
    if (url.startsWith("https://api.openai.com/")) return jsonResponse(429, { error: "rate" });
    if (url.startsWith("https://api.groq.com/")) return chat("Fallback Groq");
    return jsonResponse(500, {});
  };
  const res = await run({ agent: "chatgpt", prompt: "Hallo" });
  assert.equal(res.status, 200);
  assert.equal(res.data.provider, "groq");
  assert.equal(res.data.fallbackFrom, "chatgpt");
});

test("#privat requests refuse all free cloud APIs and stay local", async () => {
  for (const body of [
    { provider: "free-auto", prompt: "Bitte prüfen #privat" },
    { agent: "free-auto", prompt: "Hallo", tags: ["privat"] },
    { provider: "free-auto", prompt: "Hallo", isPrivate: true },
    { agent: "groq", prompt: "Hallo", sourcePath: "80_Private/notiz.md" },
    { agent: "chatgpt", prompt: "---\ntags:\n  - privat\n---\nInhalt" },
    { provider: "pollinations-ai", prompt: "Geheim #privat", model: "openai" },
    { provider: "openrouter", prompt: "Hallo", sourcePath: "80_Private/01_Inbox/a.md" },
    { provider: "electronhub", prompt: "---\nisPrivate: true\n---\nInhalt" },
    { provider: "pollinations-ai", prompt: "---\ntags: [privat]\n---\nInhalt" },
  ]) {
    calls = [];
    handler = (url) => {
      if (url.startsWith("http://127.0.0.1:11434/api/show")) return jsonResponse(200, {});
      if (url.startsWith("http://127.0.0.1:11434/api/chat")) return jsonResponse(200, { message: { content: "Lokale Antwort" } });
      return chat("Cloud darf das nicht sehen");
    };
    const res = await run(body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.agent, "local");
    assert.equal(res.data.isPrivate, true);
    assert.equal(res.data.result, "Lokale Antwort");
    assert.equal(calls.some(c => !c.url.startsWith("http://127.0.0.1:11434")), false, JSON.stringify(calls));
  }
});

test("GET /api/free-catalog and POST /api/free-catalog/refresh", async () => {
  const got = await realFetch(base + "/api/free-catalog");
  assert.equal(got.status, 200);
  const cat = await got.json() as any;
  assert.equal(cat.providers.length, catalogFile.providers.length);
  assert.equal(cat.providers.find((p: any) => p.id === "groq").configured, true);
  assert.equal(cat.providers.find((p: any) => p.id === "pollinations-ai").envKeySet, true);
  assert.equal(cat.providers.find((p: any) => p.id === "electronhub").configured, false);
  assert.equal(JSON.stringify(cat).includes("test-groq-key"), false);
  assert.equal(JSON.stringify(cat).includes("test-pollinations-key"), false);

  const live = JSON.parse(readFileSync(new URL("../test/fixtures/freepool.json", import.meta.url), "utf8"));
  const expected = parseFreepool(live);
  calls = [];
  handler = (url) => url === "https://usefree.space/freepool.json" ? jsonResponse(200, live) : jsonResponse(500, {});
  const refreshed = await realFetch(base + "/api/free-catalog/refresh", { method: "POST" });
  assert.equal(refreshed.status, 200);
  const rc = await refreshed.json() as any;
  assert.equal(rc.counts.freepoolProviders, 47);
  assert.equal(rc.counts.freepoolModels, 281);
  assert.equal(rc.providers.length, expected.providers.length);
  assert.ok(rc.refreshedAt);
  assert.ok(calls.some(c => c.url === "https://usefree.space/freepool.json"));

  handler = () => jsonResponse(503, {});
  const failed = await realFetch(base + "/api/free-catalog/refresh", { method: "POST" });
  assert.equal(failed.status, 502);
  const still = await (await realFetch(base + "/api/free-catalog")).json() as any;
  assert.equal(still.providers.length, expected.providers.length);
});

test.after(() => {
  globalThis.fetch = realFetch;
  server.close();
  if (existsSync(cachePath)) rmSync(cachePath);
});
