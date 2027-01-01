// Lokale S25-NPU (MobiInfer) Anbindung über OpenAI-kompatiblen Server.
// Erlaubt http:// für Loopback (127.0.0.1, localhost, [::1]), Tailscale (100.64.0.0/10, *.ts.net)
// und privates LAN (RFC1918) beim lokalen NPU-Server.
// Externe Cloud-Hosts erfordern weiterhin zwingend https://.

import { HttpPost, HttpResult, ProviderError, buildMessages } from "./free-direct";

export const DEFAULT_LOCAL_NPU_URL = "http://127.0.0.1:8080/v1";
export const NPU_HEALTH_TIMEOUT_MS = 4000;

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

function parseIpv4(hostname: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some(n => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

/**
 * Erkennt lokale/private Ziele für den NPU-Server:
 * - Loopback (127.0.0.1, localhost, ::1)
 * - Tailscale CGNAT (100.64.0.0/10) und MagicDNS (*.ts.net)
 * - Privates LAN (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
 */
export function isPrivateOrTailscaleHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (isLoopbackHost(h)) return true;
  if (h.endsWith(".ts.net") && h.length > ".ts.net".length) return true;
  const ip = parseIpv4(h);
  if (!ip) return false;
  const [a, b] = ip;
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64.0.0/10
  if (a === 10) return true; // RFC1918 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
  return false;
}

/**
 * Validiert eine API-Basis-URL für den Direkt-Modus (Cloud-APIs):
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

/**
 * Validiert die lokale NPU-Server-URL:
 * - https:// ist für alle Hosts erlaubt
 * - http:// ist für Loopback (127.0.0.1 / localhost), Tailscale (100.64.0.0/10, *.ts.net) und privates LAN erlaubt
 * - Öffentliche http://-Hosts, Zugangsdaten, Query-Parameter und Fragmente bleiben verboten.
 */
export function normalizeLocalNpuUrl(input: string): string {
  const label = "Lokaler NPU-Server";
  const raw = input.trim();
  if (!raw) throw new Error(label + ": URL darf nicht leer sein.");
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(label + ": URL darf keine Zugangsdaten, Parameter oder Fragmente enthalten.");
  }
  if (url.protocol === "https:") {
    return url.toString().replace(/\/+$/, "");
  }
  if (url.protocol === "http:" && isPrivateOrTailscaleHost(url.hostname)) {
    return url.toString().replace(/\/+$/, "");
  }
  throw new Error(label + ": nur HTTPS ist erlaubt (HTTP nur für 127.0.0.1, Tailscale 100.64.0.0/10 / *.ts.net oder privates LAN).");
}

export function formatNpuOfflineHint(baseUrl: string, err?: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const isTimeout = /timeout|zeitüberschreitung|aborted/i.test(raw);
  const prefix = isTimeout
    ? "NPU nicht erreichbar (Zeitüberschreitung)"
    : "NPU nicht erreichbar";
  return prefix + " – bitte MobiInfer-Server auf dem Handy starten (Tailscale/WLAN prüfen, Ziel: " + baseUrl + ").";
}

export function formatLocalNpuStatusBadge(status: LocalNpuStatus): string {
  if (status.ok && status.activeModel) {
    const extra = status.models.length > 1 ? " (+" + (status.models.length - 1) + " weitere)" : "";
    return "🟢 NPU bereit: " + status.activeModel + extra;
  }
  if (!status.ok && /kein Modell/i.test(status.message)) {
    return "🟡 " + status.message;
  }
  return "🔴 " + (status.message || "NPU nicht erreichbar – bitte MobiInfer-Server auf dem Handy starten (Tailscale/WLAN prüfen).");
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label + ": Zeitüberschreitung nach " + ms + " ms")), ms);
    promise.then(
      val => { clearTimeout(timer); resolve(val); },
      err => { clearTimeout(timer); reject(err); },
    );
  });
}

export async function fetchLocalNpuModels(cfg: LocalNpuConfig, get: HttpGet, timeoutMs = NPU_HEALTH_TIMEOUT_MS): Promise<string[]> {
  const base = normalizeLocalNpuUrl(cfg.url || DEFAULT_LOCAL_NPU_URL);
  let res: HttpResult;
  try {
    res = await withTimeout(get(base + "/models", npuHeaders(cfg.apiKey, false)), timeoutMs, "NPU /models");
  } catch (e) {
    throw new ProviderError(formatNpuOfflineHint(base, e), 0, true);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ProviderError("Lokaler NPU-Server (/models): HTTP " + res.status, res.status);
  }
  return parseModelsResponse(res.text);
}

export async function testLocalNpu(cfg: LocalNpuConfig, get: HttpGet, timeoutMs = NPU_HEALTH_TIMEOUT_MS): Promise<LocalNpuStatus> {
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
    const models = await fetchLocalNpuModels(cfg, get, timeoutMs);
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
  } catch (e) {
    throw new ProviderError(formatNpuOfflineHint(base, e), 0, true);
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
    return executionMode === "direct" || routerUnreachable;
  }
  if (!cfg.enabled) return false;
  if (executionMode === "direct" || executionMode === "auto") return true;
  return routerUnreachable;
}
