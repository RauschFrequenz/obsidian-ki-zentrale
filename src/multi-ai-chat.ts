import {
  DirectConfig, HttpPost, HttpResult, ProviderError, SYSTEM_PROMPT,
  configuredFreeProviders, freeChatUrl, freeModel, freeProvider, isFreeProviderId, isProviderConfigured
} from "./free-direct";
import {
  DEFAULT_LOCAL_NPU_URL, HttpGet, LocalNpuConfig, fetchLocalNpuModels,
  formatNpuOfflineHint, normalizeLocalNpuUrl
} from "./local-npu";

export type ChatTargetId =
  | "auto"
  | "local-npu"
  | "groq"
  | "gemini"
  | "openrouter"
  | "claude"
  | "chatgpt"
  | "deepseek"
  | "grok"
  | "perplexity";

export interface ChatTargetOption {
  id: ChatTargetId;
  label: string;
  shortLabel: string;
  kind: "auto" | "local" | "free-cloud" | "router-cloud";
  description: string;
}

export const CHAT_TARGETS: readonly ChatTargetOption[] = [
  { id: "auto", label: "⚡ Auto-Routing", shortLabel: "⚡ Auto", kind: "auto", description: "PC-Router (free-auto) oder lokale S25-NPU im Mobil-/Direktmodus" },
  { id: "local-npu", label: "🧠 S25-NPU (Lokal, Privat)", shortLabel: "🧠 S25-NPU", kind: "local", description: "Lokale MobiInfer Hexagon-NPU (100 % privat & offline)" },
  { id: "groq", label: "🚀 Groq", shortLabel: "🚀 Groq", kind: "free-cloud", description: "Ultraschnelle Cloud-Inferenz (Router oder Direkt-API-Key)" },
  { id: "gemini", label: "✨ Gemini", shortLabel: "✨ Gemini", kind: "free-cloud", description: "Google Gemini (Router oder Direkt-API-Key)" },
  { id: "openrouter", label: "🌐 OpenRouter (Free Auto)", shortLabel: "🌐 OpenRouter", kind: "free-cloud", description: "OpenRouter Free-Modelle (Router oder Direkt-API-Key)" },
  { id: "claude", label: "🟠 Claude", shortLabel: "🟠 Claude", kind: "router-cloud", description: "Anthropic Claude über PC-Router (:4310)" },
  { id: "chatgpt", label: "🟢 ChatGPT", shortLabel: "🟢 ChatGPT", kind: "router-cloud", description: "OpenAI ChatGPT über PC-Router (:4310)" },
  { id: "deepseek", label: "🔵 DeepSeek", shortLabel: "🔵 DeepSeek", kind: "router-cloud", description: "DeepSeek über PC-Router (:4310)" },
  { id: "grok", label: "⚫ Grok", shortLabel: "⚫ Grok", kind: "router-cloud", description: "xAI Grok über PC-Router (:4310)" },
  { id: "perplexity", label: "🔎 Perplexity", shortLabel: "🔎 Perplexity", kind: "router-cloud", description: "Perplexity Web-Suche über PC-Router (:4310)" },
];

export function getChatTarget(id: string): ChatTargetOption {
  return CHAT_TARGETS.find(t => t.id === id) ?? CHAT_TARGETS[0];
}

export function isChatTargetId(value: unknown): value is ChatTargetId {
  return typeof value === "string" && CHAT_TARGETS.some(t => t.id === value);
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "notice";
  content: string;
  createdAt: number;
  targetId?: ChatTargetId;
  provider?: string;
  model?: string;
  via?: "router" | "direct" | "local-npu";
  durationMs?: number;
  isPrivate?: boolean;
  attachedNote?: string;
  fallbackTarget?: ChatTargetId;
}

export interface AttachedNoteContext {
  title: string;
  path: string;
  content: string;
}

export interface RouterHealthSnapshot {
  reachable: boolean;
  agents: Record<string, { configured: boolean; model?: string }>;
  freeAutoConfigured: string[];
  error?: string;
  checkedAt: number;
}

export interface ChatRouteEnv {
  npuOnline: boolean;
  npuEnabled: boolean;
  router: RouterHealthSnapshot | null;
  directConfiguredIds: readonly string[];
  executionMode: "auto" | "router" | "direct";
  isMobile: boolean;
  isPrivate: boolean;
}

export interface ChatAvailability {
  targetId: ChatTargetId;
  ready: boolean;
  route: "local-npu" | "router" | "direct" | "unavailable";
  reason: string;
  fallbackTarget?: ChatTargetId;
}

export interface MultiAiRoutePlan {
  route: "local-npu" | "router" | "direct" | "unavailable";
  routerAgent?: string;
  directProvider?: string;
  notice?: string;
  fallbackTarget?: ChatTargetId;
}

export const DEFAULT_CHAT_MAX_TURNS = 12;
export const DEFAULT_CHAT_MAX_NOTE_CHARS = 8000;

export function parseRouterHealth(text: string, checkedAt = Date.now()): RouterHealthSnapshot {
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    return { reachable: false, agents: {}, freeAutoConfigured: [], error: "Ungültige Router-Antwort", checkedAt };
  }
  if (!data || data.ok !== true) {
    return { reachable: false, agents: {}, freeAutoConfigured: [], error: "Router meldet nicht ok", checkedAt };
  }
  const agents: Record<string, { configured: boolean; model?: string }> = {};
  if (data.agents && typeof data.agents === "object") {
    for (const [k, v] of Object.entries(data.agents)) {
      if (v && typeof v === "object") {
        agents[k] = {
          configured: Boolean((v as any).configured),
          model: typeof (v as any).model === "string" ? (v as any).model : undefined,
        };
      }
    }
  }
  const freeAutoConfigured = Array.isArray(data.freeAuto?.configured)
    ? data.freeAuto.configured.filter((x: unknown): x is string => typeof x === "string")
    : [];
  return { reachable: true, agents, freeAutoConfigured, checkedAt };
}

export function trimChatHistory(messages: readonly ChatMessage[], maxTurns = DEFAULT_CHAT_MAX_TURNS): ChatMessage[] {
  const limit = Math.max(1, maxTurns) * 2;
  const dialog = messages.filter(m => m.role === "user" || m.role === "assistant");
  if (dialog.length <= limit) return dialog;
  return dialog.slice(dialog.length - limit);
}

export function buildChatMessages(
  history: readonly ChatMessage[],
  userPrompt: string,
  noteContext?: AttachedNoteContext | null,
  maxTurns = DEFAULT_CHAT_MAX_TURNS,
  maxNoteChars = DEFAULT_CHAT_MAX_NOTE_CHARS,
): { role: "system" | "user" | "assistant"; content: string }[] {
  const out: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: SYSTEM_PROMPT },
  ];
  for (const m of trimChatHistory(history, maxTurns)) {
    const content = (m.content || "").trim();
    if (!content) continue;
    out.push({ role: m.role === "user" ? "user" : "assistant", content });
  }
  let userContent = userPrompt.trim();
  if (noteContext && noteContext.content.trim()) {
    const raw = noteContext.content.trim();
    const clipped = raw.length > maxNoteChars
      ? raw.slice(0, maxNoteChars) + "\n… [Notiz für schnellen Kontext gekürzt]"
      : raw;
    userContent += "\n\nAktive Obsidian-Notiz (" + noteContext.title + ", Pfad: " + noteContext.path + "):\n" + clipped;
  }
  out.push({ role: "user", content: userContent });
  return out;
}

export function buildRouterPromptFromHistory(
  history: readonly ChatMessage[],
  userPrompt: string,
  maxTurns = DEFAULT_CHAT_MAX_TURNS,
): string {
  const prior = trimChatHistory(history, maxTurns);
  if (!prior.length) return userPrompt.trim();
  const lines: string[] = ["Bisheriger Gesprächsverlauf:"];
  for (const m of prior) {
    const who = m.role === "user" ? "Benutzer" : ("KI" + (m.provider ? " (" + m.provider + ")" : ""));
    lines.push(who + ": " + m.content.trim());
  }
  lines.push("");
  lines.push("Aktuelle Nachricht des Benutzers:");
  lines.push(userPrompt.trim());
  return lines.join("\n");
}

function routerHasTarget(router: RouterHealthSnapshot | null, targetId: ChatTargetId): boolean {
  if (!router?.reachable) return false;
  if (targetId === "auto") {
    return router.freeAutoConfigured.length > 0 || Object.values(router.agents).some(a => a.configured);
  }
  if (router.agents[targetId]?.configured) return true;
  if (router.freeAutoConfigured.includes(targetId)) return true;
  return false;
}

export function planMultiAiRoute(targetId: ChatTargetId, env: ChatRouteEnv): MultiAiRoutePlan {
  const routerUp = Boolean(env.router?.reachable);
  const canUseRouter = env.executionMode !== "direct" && routerUp;
  const directSet = new Set(env.directConfiguredIds);
  const hasDirect = (id: string) => directSet.has(id);

  // Strikter Privatsphäre-Schutz (#privat / Offline-Modus): niemals Cloud!
  if (env.isPrivate) {
    if (env.npuOnline || env.npuEnabled) {
      return { route: "local-npu" };
    }
    if (canUseRouter && env.router?.agents?.local?.configured) {
      return { route: "router", routerAgent: "local" };
    }
    return {
      route: "unavailable",
      notice: "🔒 #privat-Schutz aktiv: Cloud-KIs sind gesperrt. Bitte lokale S25-NPU (MobiInfer) starten.",
      fallbackTarget: "local-npu",
    };
  }

  if (targetId === "local-npu") {
    if (env.npuOnline || env.npuEnabled) return { route: "local-npu" };
    return {
      route: "unavailable",
      notice: "Lokale S25-NPU (MobiInfer) ist aktuell nicht aktiv oder offline. Starte MobiInfer oder wechsle auf Auto-Routing.",
      fallbackTarget: "auto",
    };
  }

  if (targetId === "auto") {
    // Auf dem Handy oder im Direktmodus: lokale S25-NPU zuerst, wenn erreichbar/aktiv
    if ((env.isMobile || env.executionMode === "direct") && (env.npuOnline || env.npuEnabled)) {
      return { route: "local-npu" };
    }
    if (canUseRouter && routerHasTarget(env.router, "auto")) {
      const routerAgent = env.router!.freeAutoConfigured.length > 0 ? "free-auto" : "local";
      return { route: "router", routerAgent };
    }
    if (env.npuOnline || env.npuEnabled) {
      return { route: "local-npu" };
    }
    if (env.directConfiguredIds.length > 0) {
      return { route: "direct", directProvider: "free-auto" };
    }
    return {
      route: "unavailable",
      notice: "Keine KI sofort bereit: Weder PC-Router noch lokale S25-NPU noch Direkt-API-Keys sind erreichbar.",
      fallbackTarget: "local-npu",
    };
  }

  // Konkrete Cloud-KI gewählt (groq, gemini, openrouter, claude, chatgpt, deepseek, grok, perplexity)
  if (canUseRouter && routerHasTarget(env.router, targetId)) {
    return { route: "router", routerAgent: targetId };
  }

  // Direkt-Modus für OpenAI-kompatible Free-Anbieter (z. B. groq, openrouter, gemini)
  if (env.executionMode !== "router" && hasDirect(targetId)) {
    return { route: "direct", directProvider: targetId };
  }

  const opt = getChatTarget(targetId);
  const fallback: ChatTargetId = (env.npuOnline || env.npuEnabled) ? "local-npu" : "auto";
  const reason = !routerUp
    ? opt.label + " benötigt den PC-Router (:4310) oder einen eigenen API-Key in den KI-Zentrale-Einstellungen."
    : opt.label + " hat im PC-Router aktuell keinen API-Key konfiguriert.";
  return {
    route: "unavailable",
    notice: reason + " Du kannst direkt mit einem Klick auf " + getChatTarget(fallback).shortLabel + " ausweichen.",
    fallbackTarget: fallback,
  };
}

export function evaluateTargetAvailability(targetId: ChatTargetId, env: ChatRouteEnv): ChatAvailability {
  const plan = planMultiAiRoute(targetId, env);
  if (plan.route !== "unavailable") {
    const label = plan.route === "local-npu"
      ? "Lokal (S25-NPU)"
      : plan.route === "router"
        ? "Über PC-Router (:4310)"
        : "Direkt-API";
    return { targetId, ready: true, route: plan.route, reason: label };
  }
  return {
    targetId,
    ready: false,
    route: "unavailable",
    reason: plan.notice || "Nicht konfiguriert",
    fallbackTarget: plan.fallbackTarget,
  };
}

function extractChatText(data: any): string {
  const choice = data?.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? data?.message?.content ?? data?.output_text;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}


export interface ChatStreamOptions {
  signal?: AbortSignal;
  onToken?: (delta: string, accumulated: string) => void;
  fetchFn?: typeof fetch;
}

export class ChatAbortedError extends Error {
  constructor(message = "Anfrage abgebrochen.") {
    super(message);
    this.name = "AbortError";
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ChatAbortedError) return true;
  if (typeof err === "object" && "name" in err && String((err as any).name) === "AbortError") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /abort|abgebrochen/i.test(msg);
}

export function parseSseDataLine(line: string): { done: boolean; delta: string; model?: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload) return null;
  if (payload === "[DONE]") return { done: true, delta: "" };
  try {
    const parsed = JSON.parse(payload);
    const choice = parsed?.choices?.[0];
    const rawDelta = choice?.delta?.content ?? choice?.text ?? choice?.message?.content ?? "";
    const delta = typeof rawDelta === "string"
      ? rawDelta
      : Array.isArray(rawDelta)
        ? rawDelta.map((p: any) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : "")).join("")
        : "";
    const model = typeof parsed?.model === "string" && parsed.model.trim() ? parsed.model.trim() : undefined;
    return { done: false, delta, model };
  } catch {
    return null;
  }
}

export async function streamOpenAiChat(input: {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal?: AbortSignal;
  onToken?: (delta: string, accumulated: string) => void;
  fetchFn?: typeof fetch;
}): Promise<{ result: string; model?: string; emittedTokens: boolean }> {
  const f = input.fetchFn ?? (typeof fetch === "function" ? fetch : undefined);
  if (!f) throw new Error("fetch nicht verfügbar");
  if (input.signal?.aborted) throw new ChatAbortedError();

  const res = await f(input.url, {
    method: "POST",
    headers: input.headers,
    body: JSON.stringify({ ...input.body, stream: true }),
    signal: input.signal,
  });

  if (!res.ok) {
    let detail = "";
    try {
      const txt = await res.text();
      const data = JSON.parse(txt);
      const err = data?.error;
      detail = typeof err === "string" ? err : typeof err?.message === "string" ? err.message : txt.slice(0, 180);
    } catch { /* ignore */ }
    throw new ProviderError("HTTP " + res.status + (detail ? " – " + detail : ""), res.status);
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    throw new Error("Stream-Body nicht verfügbar");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let full = "";
  let detectedModel: string | undefined;
  let emittedTokens = false;

  try {
    while (true) {
      if (input.signal?.aborted) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new ChatAbortedError();
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const parsed = parseSseDataLine(line);
        if (!parsed) continue;
        if (parsed.model) detectedModel = parsed.model;
        if (parsed.done) break;
        if (parsed.delta) {
          full += parsed.delta;
          emittedTokens = true;
          input.onToken?.(parsed.delta, full);
        }
      }
    }
    if (buffer.trim()) {
      const parsed = parseSseDataLine(buffer);
      if (parsed && !parsed.done && parsed.delta) {
        full += parsed.delta;
        emittedTokens = true;
        input.onToken?.(parsed.delta, full);
      }
    }
  } catch (e) {
    if (input.signal?.aborted || isAbortError(e)) {
      throw new ChatAbortedError();
    }
    throw e;
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  return { result: full.trim(), model: detectedModel, emittedTokens };
}

/**
 * Multi-Turn Aufruf gegen die lokale S25-NPU (MobiInfer /v1/chat/completions)
 * mit enable_thinking: false und optionalem Live-Streaming (stream: true) + Fallback auf requestUrl.
 */
export async function callLocalNpuMessages(
  messages: { role: string; content: string }[],
  cfg: LocalNpuConfig,
  post: HttpPost,
  get: HttpGet,
  modelOverride?: string,
  streamOpts?: ChatStreamOptions,
): Promise<{ result: string; model: string; url: string }> {
  if (streamOpts?.signal?.aborted) throw new ChatAbortedError();
  const base = normalizeLocalNpuUrl(cfg.url || DEFAULT_LOCAL_NPU_URL);
  let model = (modelOverride || "").trim() || (cfg.model || "").trim();
  if (!model) {
    const models = await fetchLocalNpuModels(cfg, get);
    if (!models.length) {
      throw new ProviderError(
        "Kein Modell im MobiInfer Local API Server gefunden (" + base + "/models). Bitte in MobiInfer ein Modell laden.",
        0,
      );
    }
    model = models[0];
  }
  if (streamOpts?.signal?.aborted) throw new ChatAbortedError();

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if ((cfg.apiKey || "").trim()) headers.Authorization = "Bearer " + cfg.apiKey.trim();

  const payload = {
    model,
    messages,
    stream: false,
    enable_thinking: false,
    chat_template_kwargs: { enable_thinking: false },
  };

  // Live-Streaming versuchen, falls onToken übergeben wurde; bei CORS/Fetch-Fehler sauber auf post() zurückfallen
  if (streamOpts?.onToken) {
    let anyToken = false;
    try {
      const streamed = await streamOpenAiChat({
        url: base + "/chat/completions",
        headers,
        body: payload,
        signal: streamOpts.signal,
        fetchFn: streamOpts.fetchFn,
        onToken: (delta, full) => {
          anyToken = true;
          streamOpts.onToken?.(delta, full);
        },
      });
      if (streamed.result) {
        return {
          result: streamed.result,
          model: streamed.model || model,
          url: base,
        };
      }
    } catch (e) {
      if (streamOpts.signal?.aborted || isAbortError(e)) throw new ChatAbortedError();
      if (anyToken) throw e;
      // Fallback auf nicht-streamendes requestUrl/post unten
    }
  }

  let res: HttpResult;
  try {
    res = await post(
      base + "/chat/completions",
      headers,
      JSON.stringify(payload),
    );
  } catch (e) {
    if (streamOpts?.signal?.aborted) throw new ChatAbortedError();
    throw new ProviderError(formatNpuOfflineHint(base, e), 0, true);
  }
  if (streamOpts?.signal?.aborted) throw new ChatAbortedError();
  if (res.status < 200 || res.status >= 300) {
    let detail = "";
    try {
      const data = JSON.parse(res.text);
      const err = data?.error;
      detail = typeof err === "string" ? err : typeof err?.message === "string" ? err.message : "";
    } catch { /* ohne Details */ }
    throw new ProviderError(
      "S25 NPU (MobiInfer): HTTP " + res.status + (detail ? " – " + detail.slice(0, 200) : ""),
      res.status,
    );
  }
  let out: any = null;
  try { out = JSON.parse(res.text); } catch { /* unten behandelt */ }
  const result = extractChatText(out);
  if (!result.trim()) {
    throw new ProviderError("S25 NPU (MobiInfer): keine Textantwort geliefert.", res.status);
  }
  return {
    result: result.trim(),
    model: typeof out?.model === "string" && out.model.trim() ? out.model.trim() : model,
    url: base,
  };
}

/**
 * Multi-Turn Direkt-Aufruf gegen konfigurierte OpenAI-kompatible Gratis-APIs (Groq, OpenRouter, Gemini, free-auto)
 * mit optionalem Live-Streaming (stream: true) und sauberem Fallback auf requestUrl.
 */
export async function callDirectMessages(
  providerId: string,
  messages: { role: string; content: string }[],
  cfg: DirectConfig,
  post: HttpPost,
  modelOverride?: string,
  streamOpts?: ChatStreamOptions,
): Promise<{ result: string; provider: string; model: string }> {
  if (streamOpts?.signal?.aborted) throw new ChatAbortedError();
  const candidates = providerId === "free-auto"
    ? configuredFreeProviders(cfg)
    : isFreeProviderId(providerId) && isProviderConfigured(freeProvider(providerId), cfg)
      ? [freeProvider(providerId)]
      : [];

  if (!candidates.length) {
    throw new ProviderError("Kein konfigurierter Direkt-API-Schlüssel für " + providerId + " vorhanden.", 0);
  }

  let lastErr: unknown = null;
  for (const p of candidates) {
    if (streamOpts?.signal?.aborted) throw new ChatAbortedError();
    const url = freeChatUrl(p, cfg);
    const model = freeModel(p, cfg, providerId === p.id ? modelOverride : undefined);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (cfg.apiKeys[p.id] || "").trim(),
    };

    if (streamOpts?.onToken) {
      let anyToken = false;
      try {
        const streamed = await streamOpenAiChat({
          url,
          headers,
          body: { model, messages },
          signal: streamOpts.signal,
          fetchFn: streamOpts.fetchFn,
          onToken: (delta, full) => {
            anyToken = true;
            streamOpts.onToken?.(delta, full);
          },
        });
        if (streamed.result) {
          return {
            result: streamed.result,
            provider: p.id,
            model: streamed.model || model,
          };
        }
      } catch (e) {
        if (streamOpts.signal?.aborted || isAbortError(e)) throw new ChatAbortedError();
        if (anyToken) {
          lastErr = e;
          continue;
        }
        // CORS/Fetch-Fehler -> Fallback auf post()
      }
    }

    try {
      const res = await post(url, headers, JSON.stringify({ model, messages, stream: false }));
      if (streamOpts?.signal?.aborted) throw new ChatAbortedError();
      if (res.status < 200 || res.status >= 300) {
        let detail = "";
        try {
          const data = JSON.parse(res.text);
          const err = data?.error;
          detail = typeof err === "string" ? err : typeof err?.message === "string" ? err.message : "";
        } catch { /* ignore */ }
        throw new ProviderError(p.name + ": HTTP " + res.status + (detail ? " – " + detail.slice(0, 180) : ""), res.status);
      }
      let out: any = null;
      try { out = JSON.parse(res.text); } catch { /* ignore */ }
      const text = extractChatText(out);
      if (!text.trim()) throw new ProviderError(p.name + ": leere Antwort erhalten.", res.status);
      return {
        result: text.trim(),
        provider: p.id,
        model: typeof out?.model === "string" && out.model.trim() ? out.model.trim() : model,
      };
    } catch (e) {
      if (streamOpts?.signal?.aborted || isAbortError(e)) throw new ChatAbortedError();
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Direkt-Anfrage fehlgeschlagen.");
}

export function formatChatTranscriptMarkdown(
  messages: readonly ChatMessage[],
  meta?: { title?: string; createdAt?: Date; attachedNotes?: string[] },
): string {
  const now = meta?.createdAt ?? new Date();
  const isoDate = now.toISOString().slice(0, 10);
  const isoStamp = now.toISOString().slice(0, 16).replace("T", " ");
  const dialog = messages.filter(m => m.role === "user" || m.role === "assistant");
  const agents = Array.from(new Set(
    dialog
      .filter(m => m.role === "assistant")
      .map(m => m.provider || m.targetId || "ki")
      .filter(Boolean),
  ));
  const title = (meta?.title || "").trim() || ("Multi-KI Chat " + isoDate);
  const attached = Array.from(new Set((meta?.attachedNotes || []).filter(Boolean)));

  const lines: string[] = [
    "---",
    "type: multi-ki-chat",
    "created: " + isoDate,
    "agents: [" + agents.join(", ") + "]",
    "tags: [ki-zentrale, multi-ki-chat]",
    "---",
    "",
    "# " + title,
    "",
    "- **Gespeichert:** " + isoStamp,
    "- **Nachrichten:** " + dialog.length,
    "- **Beteiligte KIs:** " + (agents.length ? agents.join(", ") : "keine"),
  ];
  if (attached.length) {
    lines.push("- **Kontext-Notizen:** " + attached.map(n => "[[" + n.replace(/\.md$/i, "") + "]]").join(", "));
  }
  lines.push("", "---", "");

  for (const m of dialog) {
    if (m.role === "user") {
      lines.push("## 👤 Du");
      if (m.attachedNote) {
        lines.push("_Kontext:_ [[" + m.attachedNote.replace(/\.md$/i, "") + "]]", "");
      }
      lines.push(m.content.trim(), "");
    } else {
      const badge = m.provider ? getChatTarget(m.provider).label : (m.targetId ? getChatTarget(m.targetId).label : "🤖 KI");
      const metaBits: string[] = [];
      if (m.model) metaBits.push(m.model);
      if (typeof m.durationMs === "number") metaBits.push((m.durationMs / 1000).toFixed(1) + " s");
      lines.push("## " + badge + (metaBits.length ? " (" + metaBits.join(" · ") + ")" : ""));
      lines.push(m.content.trim(), "");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}
