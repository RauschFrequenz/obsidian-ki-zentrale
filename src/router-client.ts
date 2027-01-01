import { requestUrl } from "obsidian";

import { freeProviders, isFreeProviderId } from "./free-direct";

export const BASE_AGENTS = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  deepseek: "DeepSeek",
  gemini: "Google Gemini",
  grok: "Grok",
  perplexity: "Perplexity",
  groq: "Groq",
  local: "Lokal (Ollama)",
  "local-npu": "⚡ S25 NPU (MobiInfer, lokal)",
  "free-auto": "Gratis-KI automatisch (free-auto)",
} as const;

export type AgentId = string;

/** Klassische Agenten + free-auto + JEDER Anbieter aus dem aktuellen usefree-Katalog. */
export function agentOptions(): Record<string, string> {
  const out: Record<string, string> = { ...BASE_AGENTS };
  for (const p of freeProviders()) {
    if (!(p.id in out)) out[p.id] = p.name + " (gratis, usefree)";
    else if (p.id === "groq") out[p.id] = "Groq";
  }
  return out;
}

/** Abwärtskompatibel: Momentaufnahme beim Laden. Für Dropdowns agentOptions() verwenden. */
export const AGENTS: Record<string, string> = agentOptions();

export function isAgent(value: unknown): value is AgentId {
  if (typeof value !== "string") return false;
  return Object.prototype.hasOwnProperty.call(BASE_AGENTS, value) || isFreeProviderId(value);
}

export interface RunRequest {
  id: string;
  agent: AgentId;
  /** Anbieter/Ziel aus dem Frontmatter (provider:), z. B. free-auto. */
  provider?: string;
  /** Optionales Modell aus dem Frontmatter (model:). */
  model?: string;
  prompt: string;
  context: string;
  isPrivate: boolean;
  sourcePath: string;
}

export interface RunResponse {
  status: "review";
  agent: AgentId;
  requestedAgent: AgentId;
  /** Tatsächlich genutzter Anbieter (vom Router ab v1.1 oder aus dem Direkt-Modus). */
  provider: string;
  model: string;
  isPrivate: boolean;
  result: string;
  sources: string[];
  via: "router" | "direct" | "local-npu";
}

export class RouterResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouterResponseError";
  }
}

export class RouterUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouterUnreachableError";
  }
}

export function containsPrivateMarker(text: string): boolean {
  const value = text.replace(/^\uFEFF/, "");
  if (/(^|[^\p{L}\p{N}_])#privat(?![\p{L}\p{N}_-])/iu.test(value)) return true;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(value);
  if (!fm) return false;
  const front = fm[1];
  if (/^(?:isPrivate|private)\s*:\s*["']?true["']?\s*$/im.test(front)) return true;
  if (/^(?:tags|tag)\s*:[^\r\n]*(?:\bprivat\b)/im.test(front)) return true;
  if (/^(?:tags|tag)\s*:\s*\r?\n(?:[ \t]*-[^\r\n]*\r?\n)*[ \t]*-[ \t]*["']?#?privat["']?[ \t]*(?:\r?\n|$)/im.test(front + "\n")) return true;
  return false;
}

export function isPrivatePath(path: string): boolean {
  const p = path.replace(/\\/g, "/").toLowerCase();
  return p === "80_private" || p.startsWith("80_private/");
}

export function normalizeRouterUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Die Router-URL muss mit http:// oder https:// beginnen.");
  if (url.username || url.password || url.search || url.hash) throw new Error("Die Router-URL darf keine Zugangsdaten, Parameter oder Fragmente enthalten.");
  return url.toString().replace(/\/+$/, "");
}

export async function sendToRouter(routerUrl: string, token: string, task: RunRequest): Promise<RunResponse> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token.trim()) headers.Authorization = "Bearer " + token.trim();

  let timer: number | undefined;
  try {
    const request = requestUrl({
      url: normalizeRouterUrl(routerUrl) + "/run",
      method: "POST",
      contentType: "application/json",
      headers,
      body: JSON.stringify({ ...task, provider: task.provider ?? task.agent, ...(task.model ? { model: task.model } : {}) }),
      throw: false,
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("Zeitüberschreitung beim Warten auf den Router.")), 190000);
    });
    const response = await Promise.race([Promise.resolve(request), timeout]);

    let data: any = null;
    try { data = JSON.parse(response.text); } catch { /* weiter unten behandeln */ }
    if (response.status < 200 || response.status >= 300) {
      const detail = data && typeof data.error === "string" ? data.error : "HTTP " + response.status;
      throw new RouterResponseError(detail);
    }
    // Der Router meldet den tatsächlich genutzten Anbieter im Feld "provider" (z. B. openrouter nach free-auto).
    const provider = typeof data?.provider === "string" ? data.provider : "";
    const agentOk = typeof data?.agent === "string" && data.agent.length > 0;
    if (!data || typeof data.result !== "string" || !data.result.trim() || !agentOk) {
      throw new RouterResponseError("Der Router hat eine ungültige Antwort geliefert.");
    }
    if ((task.isPrivate || task.agent === "local") && (data.agent !== "local" || (provider && provider !== "local"))) {
      throw new RouterResponseError("Unerwarteter Anbieter in der Router-Antwort.");
    }
    return {
      status: "review",
      agent: data.agent,
      requestedAgent: isAgent(data.requestedAgent) ? data.requestedAgent : task.agent,
      provider: provider || String(data.agent),
      model: typeof data.model === "string" ? data.model : "",
      isPrivate: task.isPrivate || data.isPrivate === true,
      result: data.result,
      sources: Array.isArray(data.sources) ? data.sources.filter((s: unknown): s is string => typeof s === "string") : [],
      via: "router",
    };
  } catch (e) {
    if (e instanceof RouterUnreachableError) throw e;
    if (e instanceof Error && /Zeitüberschreitung/.test(e.message)) throw e;
    // requestUrl wirft bei Verbindungsfehlern (Router aus, PC offline).
    // HTTP-Fehler des Routers sind oben als normale Error mit Status geworfen worden.
    // Alles andere (Verbindung abgelehnt, Host nicht erreichbar, DNS) gilt als „Router nicht erreichbar“.
    if (e instanceof RouterResponseError) throw e;
    throw new RouterUnreachableError("Der PC-Router ist nicht erreichbar: " + (e instanceof Error ? e.message : String(e)));
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}
