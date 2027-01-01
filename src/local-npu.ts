// Lokale S25-NPU (MobiInfer) Anbindung über OpenAI-kompatiblen Loopback-Server.
// Erlaubt http:// ausschließlich für Loopback-Hosts (127.0.0.1, localhost, [::1]).
// Alle anderen externen Hosts erfordern weiterhin zwingend https://.

import { HttpPost, HttpResult, ProviderError, buildMessages } from "./free-direct";

export const DEFAULT_LOCAL_NPU_URL = "http://127.0.0.1:8080/v1";

export type HttpGet = (url: string, headers: Record<string, string>) => Promise<HttpResult>;

export interface LocalNpuConfig {
  enabled: boolean;
  url: string;
  model: string;
  apiKey: string;
  routePrivate: boolean;
}

export const DEFAULT_LOCAL_NPU_CONFIG: LocalNpuConfig = {
  enabled: false,
  url: DEFAULT_LOCAL_NPU_URL,
  model: "",
  apiKey: "",
  routePrivate: true,
};

export interface LocalNpuStatus {
  ok: boolean;
  url: string;
  models: string[];
  activeModel: string;
  message: string;
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

/**
 * Validiert eine API-Basis-URL für den Direkt-Modus:
 * - https:// ist für alle Hosts erlaubt
 * - http:// ist ausschließlich für Loopback-Hosts (127.0.0.1, localhost, [::1]) erlaubt
 * - Zugangsdaten, Query-Parameter und Fragmente sind verboten.
 */
export function validateDirectUrl(input: string, label = "API"): string {
  const raw = input.trim();
  if (!raw) throw new Error(label + ": URL darf nicht leer sein.");
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(label + ": URL darf keine Zugangsdaten, Parameter oder Fragmente enthalten.");
  }
  if (url.protocol === "https:") {
    return url.toString().replace(/\/+$/, "");
  }
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) {
    return url.toString().replace(/\/+$/, "");
  }
  throw new Error(label + ": nur HTTPS ist erlaubt (HTTP nur für lokales 127.0.0.1 / localhost).");
}

export function normalizeLocalNpuUrl(input: string): string {
  return validateDirectUrl(input, "Lokaler NPU-Server");
}

function npuHeaders(apiKey: string, withJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (withJson) headers["Content-Type"] = "application/json";
  const key = (apiKey || "").trim();
  if (key) headers.Authorization = "Bearer " + key;
  return headers;
}

export function parseModelsResponse(text: string): string[] {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const ids: string[] = [];
  for (const item of list) {
    const id = typeof item === "string"
      ? item.trim()
      : typeof item?.id === "string"
        ? item.id.trim()
        : typeof item?.name === "string"
          ? item.name.trim()
          : "";
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export async function fetchLocalNpuModels(cfg: LocalNpuConfig, get: HttpGet): Promise<string[]> {
  const base = normalizeLocalNpuUrl(cfg.url || DEFAULT_LOCAL_NPU_URL);
  let res: HttpResult;
  try {
    res = await get(base + "/models", npuHeaders(cfg.apiKey, false));
  } catch {
    throw new ProviderError(
      "MobiInfer Local API Server noch nicht gestartet oder nicht erreichbar (" + base + "). Bitte in MobiInfer den Local API Server auf Port 8080 aktivieren.",
      0,
      true,
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ProviderError("Lokaler NPU-Server (/models): HTTP " + res.status, res.status);
  }
  return parseModelsResponse(res.text);
}

export async function testLocalNpu(cfg: LocalNpuConfig, get: HttpGet): Promise<LocalNpuStatus> {
  let base: string;
  try {
    base = normalizeLocalNpuUrl(cfg.url || DEFAULT_LOCAL_NPU_URL);
  } catch (e) {
    return {
      ok: false,
      url: cfg.url,
      models: [],
      activeModel: "",
      message: e instanceof Error ? e.message : String(e),
    };
  }
  try {
    const models = await fetchLocalNpuModels(cfg, get);
    const configured = (cfg.model || "").trim();
    const activeModel = configured || models[0] || "";
    if (!activeModel) {
      return {
        ok: false,
        url: base,
        models,
        activeModel: "",
        message: "Server erreichbar (" + base + "), aber kein Modell in MobiInfer geladen.",
      };
    }
    return {
      ok: true,
      url: base,
      models,
      activeModel,
      message: "Verbunden · Modell: " + activeModel + (models.length > 1 ? " (+" + (models.length - 1) + " weitere)" : ""),
    };
  } catch (e) {
    return {
      ok: false,
      url: base,
      models: [],
      activeModel: "",
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

function extractChatText(out: any): string {
  const content = out?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((p: any) => typeof p?.text === "string")
      .map((p: any) => p.text)
      .join("\n");
  }
  return "";
}

export async function callLocalNpu(
  prompt: string,
  context: string,
  cfg: LocalNpuConfig,
  post: HttpPost,
  get: HttpGet,
  modelOverride?: string,
): Promise<{ result: string; model: string; url: string }> {
  const base = normalizeLocalNpuUrl(cfg.url || DEFAULT_LOCAL_NPU_URL);
  let model = (modelOverride || "").trim() || (cfg.model || "").trim();
  if (!model) {
    const models = await fetchLocalNpuModels(cfg, get);
    if (!models.length) {
      throw new ProviderError(
        "Kein Modell im MobiInfer Local API Server gefunden (" + base + "/models). Bitte in MobiInfer ein Modell laden oder ein Modell in den Einstellungen angeben.",
        0,
      );
    }
    model = models[0];
  }

  const messages = buildMessages(prompt, context);
  let res: HttpResult;
  try {
    res = await post(
      base + "/chat/completions",
      npuHeaders(cfg.apiKey, true),
      JSON.stringify({ model, messages, stream: false }),
    );
  } catch {
    throw new ProviderError(
      "MobiInfer Local API Server nicht erreichbar (" + base + "). Bitte prüfen, ob der Local API Server in MobiInfer läuft.",
      0,
      true,
    );
  }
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
  return { result, model: typeof out?.model === "string" && out.model.trim() ? out.model.trim() : model, url: base };
}

/**
 * Entscheidet, ob eine Anfrage über die lokale S25-NPU (MobiInfer) geroutet wird.
 */
export function shouldRouteToLocalNpu(
  cfg: LocalNpuConfig,
  isPrivate: boolean,
  targetAgent: string,
  executionMode: "auto" | "router" | "direct",
  routerUnreachable = false,
): boolean {
  if (targetAgent === "local-npu") return true;
  if (isPrivate) {
    if (!cfg.routePrivate) return false;
    if (cfg.enabled) return true;
    if (executionMode === "direct" || routerUnreachable) return true;
    return false;
  }
  return cfg.enabled;
}
