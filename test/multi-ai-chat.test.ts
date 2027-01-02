import assert from "node:assert/strict";
import {
  CHAT_TARGETS,
  ChatMessage,
  buildChatMessages,
  buildRouterPromptFromHistory,
  callLocalNpuMessages,
  parseSseDataLine,
  streamOpenAiChat,
  isAbortError,
  evaluateTargetAvailability,
  formatChatTranscriptMarkdown,
  parseRouterHealth,
  planMultiAiRoute,
  trimChatHistory,
} from "../src/multi-ai-chat";

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log("PASS " + name);
    passed += 1;
  } catch (e) {
    console.error("FAIL " + name + ":", e);
    failed += 1;
  }
}

async function main() {
  await test("CHAT_TARGETS enthält alle 10 erwarteten KI-Ziele", () => {
    const ids = CHAT_TARGETS.map(t => t.id);
    for (const req of ["auto", "local-npu", "groq", "gemini", "openrouter", "claude", "chatgpt", "deepseek", "grok", "perplexity"]) {
      assert.ok(ids.includes(req as any), "Fehlt: " + req);
    }
  });

  await test("trimChatHistory schneidet auf maxTurns und ignoriert notice-Einträge", () => {
    const msgs: ChatMessage[] = [];
    for (let i = 0; i < 16; i++) {
      msgs.push({ id: "u" + i, role: "user", content: "Frage " + i, createdAt: i });
      msgs.push({ id: "n" + i, role: "notice", content: "Hinweis", createdAt: i });
      msgs.push({ id: "a" + i, role: "assistant", content: "Antwort " + i, createdAt: i });
    }
    const trimmed = trimChatHistory(msgs, 12);
    assert.equal(trimmed.length, 24);
    assert.equal(trimmed[0].content, "Frage 4");
    assert.equal(trimmed[trimmed.length - 1].content, "Antwort 15");
    assert.ok(trimmed.every(m => m.role !== "notice"));
  });

  await test("buildChatMessages injiziert aktiven Notiz-Kontext sauber und kürzt sehr lange Notizen", () => {
    const history: ChatMessage[] = [
      { id: "1", role: "user", content: "Hallo", createdAt: 1 },
      { id: "2", role: "assistant", content: "Hi!", createdAt: 2 },
    ];
    const msgs = buildChatMessages(
      history,
      "Fasse zusammen",
      { title: "Projekt-KI-Zentrale", path: "Projekte/Projekt-KI-Zentrale.md", content: "X".repeat(200) },
      12,
      80,
    );
    assert.equal(msgs.length, 4);
    assert.equal(msgs[0].role, "system");
    assert.equal(msgs[3].role, "user");
    assert.ok(msgs[3].content.includes("Fasse zusammen"));
    assert.ok(msgs[3].content.includes("Aktive Obsidian-Notiz (Projekt-KI-Zentrale"));
    assert.ok(msgs[3].content.includes("gekürzt"));
  });

  await test("buildRouterPromptFromHistory serialisiert Mehrrunden-Verlauf für den PC-Router", () => {
    const history: ChatMessage[] = [
      { id: "1", role: "user", content: "Erste Frage", createdAt: 1 },
      { id: "2", role: "assistant", content: "Erste Antwort", provider: "groq", createdAt: 2 },
    ];
    const prompt = buildRouterPromptFromHistory(history, "Folgefrage");
    assert.ok(prompt.includes("Bisheriger Gesprächsverlauf:"));
    assert.ok(prompt.includes("Benutzer: Erste Frage"));
    assert.ok(prompt.includes("KI (groq): Erste Antwort"));
    assert.ok(prompt.includes("Folgefrage"));
  });

  await test("parseRouterHealth liest /health-Antwort korrekt ein", () => {
    const health = parseRouterHealth(JSON.stringify({
      ok: true,
      agents: {
        claude: { configured: false, model: "claude-sonnet" },
        groq: { configured: true, model: "llama-3.3" },
        local: { configured: true, model: "qwen" },
      },
      freeAuto: { order: ["groq", "openrouter"], configured: ["groq"] },
    }), 12345);
    assert.equal(health.reachable, true);
    assert.equal(health.agents.groq.configured, true);
    assert.equal(health.agents.claude.configured, false);
    assert.deepEqual(health.freeAutoConfigured, ["groq"]);
    assert.equal(health.checkedAt, 12345);
  });

  await test("planMultiAiRoute routet Auto auf S25-NPU mobil, Cloud über Router, und bietet Fallback bei fehlendem Key", () => {
    const router = parseRouterHealth(JSON.stringify({
      ok: true,
      agents: { claude: { configured: false }, groq: { configured: true }, local: { configured: true } },
      freeAuto: { configured: ["groq"] },
    }));

    // Mobil + Auto -> lokale S25-NPU
    const pMobile = planMultiAiRoute("auto", {
      npuOnline: true, npuEnabled: true, router: null, directConfiguredIds: [],
      executionMode: "direct", isMobile: true, isPrivate: false,
    });
    assert.equal(pMobile.route, "local-npu");

    // PC + Auto + Router online -> free-auto über Router
    const pDesktop = planMultiAiRoute("auto", {
      npuOnline: false, npuEnabled: false, router, directConfiguredIds: [],
      executionMode: "auto", isMobile: false, isPrivate: false,
    });
    assert.equal(pDesktop.route, "router");
    assert.equal(pDesktop.routerAgent, "free-auto");

    // Unkonfigurierte Cloud-KI -> freundlicher Hinweis + Fallback auf local-npu
    const avail = evaluateTargetAvailability("claude", {
      npuOnline: true, npuEnabled: true, router, directConfiguredIds: [],
      executionMode: "auto", isMobile: false, isPrivate: false,
    });
    assert.equal(avail.ready, false);
    assert.equal(avail.fallbackTarget, "local-npu");
    assert.ok(avail.reason.includes("Claude"));

    // #privat erzwingt strikt lokal, auch wenn groq gewählt ist
    const pPriv = planMultiAiRoute("groq", {
      npuOnline: true, npuEnabled: true, router, directConfiguredIds: ["groq"],
      executionMode: "auto", isMobile: false, isPrivate: true,
    });
    assert.equal(pPriv.route, "local-npu");
  });

  await test("callLocalNpuMessages sendet enable_thinking: false an /v1/chat/completions", async () => {
    let capturedBody: any = null;
    const res = await callLocalNpuMessages(
      [{ role: "system", content: "Sys" }, { role: "user", content: "Hallo" }],
      { enabled: true, url: "http://127.0.0.1:8080/v1", model: "qwen4-les-hexagon.gguf", apiKey: "", routePrivate: true },
      async (_url, _headers, body) => {
        capturedBody = JSON.parse(body);
        return { status: 200, text: JSON.stringify({ model: "qwen4-les-hexagon.gguf", choices: [{ message: { content: "Hi zurück!" } }] }) };
      },
      async () => ({ status: 200, text: JSON.stringify({ data: [{ id: "qwen4-les-hexagon.gguf" }] }) }),
    );
    assert.equal(res.result, "Hi zurück!");
    assert.equal(capturedBody.enable_thinking, false);
    assert.equal(capturedBody.stream, false);
    assert.equal(capturedBody.messages.length, 2);
  });

  await test("formatChatTranscriptMarkdown erzeugt sauberes Markdown mit Frontmatter und KI-Badges", () => {
    const md = formatChatTranscriptMarkdown(
      [
        { id: "u1", role: "user", content: "Was ist neu?", createdAt: 1, attachedNote: "Start.md" },
        { id: "a1", role: "assistant", content: "Das Multi-KI Chatfenster!", provider: "local-npu", model: "qwen4", durationMs: 1800, createdAt: 2 },
      ],
      { title: "Test-Chat", createdAt: new Date("2027-01-02T10:30:00Z"), attachedNotes: ["Start.md"] },
    );
    assert.ok(md.includes("type: multi-ki-chat"));
    assert.ok(md.includes("created: 2027-01-02"));
    assert.ok(md.includes("agents: [local-npu]"));
    assert.ok(md.includes("[[Start]]"));
    assert.ok(md.includes("## 👤 Du"));
    assert.ok(md.includes("🧠 S25-NPU (Lokal, Privat) (qwen4 · 1.8 s)"));
  });

  console.log("\nmulti-ai-chat.test: " + passed + " bestanden, " + failed + " fehlgeschlagen");
  if (failed > 0) process.exit(1);
}

void main();
