import { readFileSync } from "node:fs";
// usefree.space AI-Models-Katalog (https://usefree.space/?tab=ai-models, Daten: freepool.json).
// Enthält ausschließlich öffentliche Basis-URLs und Modellnamen, niemals API-Schlüssel.


export const FREEPOOL_URL = "https://usefree.space/freepool.json";

export interface CatalogModel {
  id: string;
  label: string;
}

export interface CatalogProvider {
  id: string;
  name: string;
  baseUrl: string;
  envKey: string;
  modelEnv?: string;
  models: CatalogModel[];
  defaultModel: string;
  freeLimitNote: string;
  needsAccountId: boolean;
  keyless?: boolean;
  signupUrl?: string;
  accountIdEnv?: string;
  excludedModels?: { id: string; label: string; apiStyle: string; output: string[] }[];
}

export interface NonOpenAiProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiStyle: string;
  reason: string;
  keyless: boolean;
  models: { id: string; label: string; apiStyle: string; output: string[]; freeLimitNote: string }[];
}

export interface CatalogCounts {
  freepoolProviders: number;
  freepoolModels: number;
  openAiCompatibleProviders: number;
  openAiCompatibleChatModels: number;
  excludedNonChatModelsAtOpenAiProviders: number;
  nonOpenAiProviders: number;
  nonOpenAiModels: number;
}

export interface UsefreeCatalog {
  source: string;
  page?: string;
  freepoolGenerated?: string | null;
  refreshedAt?: string;
  counts: CatalogCounts;
  notes?: string;
  providers: CatalogProvider[];
  nonOpenAiProviders: NonOpenAiProvider[];
}

/** Die 8 bekannten Anbieter stehen immer zuerst (Fallback-Reihenfolge von free-auto). */
export const TOP_PROVIDER_IDS = [
  "groq", "openrouter", "google-ai-studio", "mistral",
  "nvidia-nim", "sambanova", "cohere", "cloudflare-workers-ai",
];

const KNOWN: Record<string, [string, string, string]> = {
  "Groq": ["groq", "GROQ_API_KEY", "GROQ_MODEL"],
  "OpenRouter": ["openrouter", "OPENROUTER_API_KEY", "OPENROUTER_MODEL"],
  "Google AI Studio": ["google-ai-studio", "GEMINI_API_KEY", "GOOGLE_AI_STUDIO_MODEL"],
  "Mistral": ["mistral", "MISTRAL_API_KEY", "MISTRAL_MODEL"],
  "NVIDIA NIM": ["nvidia-nim", "NVIDIA_API_KEY", "NVIDIA_MODEL"],
  "SambaNova Cloud": ["sambanova", "SAMBANOVA_API_KEY", "SAMBANOVA_MODEL"],
  "Cohere": ["cohere", "COHERE_API_KEY", "COHERE_MODEL"],
  "Cloudflare Workers AI": ["cloudflare-workers-ai", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_MODEL"],
};

const PREFERRED_DEFAULT: Record<string, string> = {
  "groq": "openai/gpt-oss-120b",
  "openrouter": "nvidia/nemotron-3-super-120b-a12b:free",
  "google-ai-studio": "gemini-2.5-flash",
  "mistral": "mistral-small-2603",
  "nvidia-nim": "nvidia/nemotron-3-super-120b-a12b",
  "sambanova": "Meta-Llama-3.3-70B-Instruct",
  "cohere": "command-a-03-2025",
  "cloudflare-workers-ai": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
};

export function slugify(s: string): string {
  return s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

function envBase(brand: string): string {
  return brand.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function outputs(m: any): string[] {
  const o = m?.modalities?.output;
  return Array.isArray(o) ? o.filter((x: unknown) => typeof x === "string") : [];
}

function isChatModel(m: any): boolean {
  return m?.apiStyle === "openai" && outputs(m).includes("text");
}

function safeHttps(url: unknown): string {
  return typeof url === "string" && /^https:\/\/[^\s]+$/.test(url) ? url : "";
}

/**
 * Wandelt freepool.json in den kompakten Katalog um (gleiche Logik wie router/build-usefree-catalog.py).
 * Anbieter = eindeutige API-Basis-URL. OpenAI-kompatibel = mindestens ein Modell mit apiStyle "openai" und Text-Ausgabe.
 */
export function parseFreepool(data: unknown, refreshedAt?: string): UsefreeCatalog {
  const d = data as any;
  if (!d || !Array.isArray(d.models) || d.models.length === 0) {
    throw new Error("freepool.json enthält keine Modellliste.");
  }
  const models: any[] = d.models.filter((m: any) => m && typeof m === "object" &&
    typeof m.api === "string" && typeof m.brand === "string" && typeof m.model === "string");
  const groups = new Map<string, any[]>();
  for (const m of models) {
    if (!groups.has(m.api)) groups.set(m.api, []);
    groups.get(m.api)!.push(m);
  }
  const providers: CatalogProvider[] = [];
  const nonOpenAi: NonOpenAiProvider[] = [];
  for (const [api, ms] of groups) {
    const brand: string = ms[0].brand;
    const chat = ms.filter(isChatModel);
    const other = ms.filter(m => !isChatModel(m));
    if (!chat.length) {
      const styles = Array.from(new Set(ms.map(m => String(m.apiStyle)))).sort();
      const outs = Array.from(new Set(ms.flatMap(outputs))).sort();
      nonOpenAi.push({
        id: slugify(brand), name: brand, baseUrl: api, apiStyle: styles.join(","),
        reason: !styles.includes("openai") ? "native API (nicht OpenAI-kompatibel)" : "nur " + outs.join("/") + "-Ausgabe, kein Chat",
        keyless: ms.every(m => m.key === "none"),
        models: ms.map(m => ({ id: m.model, label: String(m.name ?? m.model), apiStyle: String(m.apiStyle), output: outputs(m), freeLimitNote: String(m.free?.text ?? "") })),
      });
      continue;
    }
    if (!/^https:\/\//.test(api)) continue;
    const known = KNOWN[brand];
    const base = envBase(brand);
    const pid = known ? known[0] : slugify(brand);
    const ids = chat.map(m => String(m.model));
    let def = PREFERRED_DEFAULT[pid];
    if (!def || !ids.includes(def)) def = ids[0];
    const limits = Array.from(new Set(chat.map(m => String(m.free?.text ?? "")).filter(Boolean)));
    const p: CatalogProvider = {
      id: pid,
      name: brand,
      baseUrl: api,
      envKey: known ? known[1] : base.replace(/_API$/, "") + "_API_KEY",
      modelEnv: known ? known[2] : base + "_MODEL",
      models: chat.map(m => ({ id: String(m.model), label: String(m.name ?? m.model) })),
      defaultModel: def,
      freeLimitNote: limits.join("; ").slice(0, 300),
      needsAccountId: api.includes("{account_id}"),
      keyless: chat.every(m => m.key === "none"),
      signupUrl: safeHttps(chat[0].url),
    };
    if (p.needsAccountId) p.accountIdEnv = "CLOUDFLARE_ACCOUNT_ID";
    if (other.length) {
      p.excludedModels = other.map(m => ({ id: String(m.model), label: String(m.name ?? m.model), apiStyle: String(m.apiStyle), output: outputs(m) }));
    }
    providers.push(p);
  }
  providers.sort((a, b) => {
    const ia = TOP_PROVIDER_IDS.indexOf(a.id), ib = TOP_PROVIDER_IDS.indexOf(b.id);
    return (ia < 0 ? TOP_PROVIDER_IDS.length : ia) - (ib < 0 ? TOP_PROVIDER_IDS.length : ib);
  });
  const catalog: UsefreeCatalog = {
    source: FREEPOOL_URL,
    page: "https://usefree.space/?tab=ai-models",
    freepoolGenerated: typeof d.generated === "string" ? d.generated : null,
    counts: {
      freepoolProviders: groups.size,
      freepoolModels: models.length,
      openAiCompatibleProviders: providers.length,
      openAiCompatibleChatModels: providers.reduce((n, p) => n + p.models.length, 0),
      excludedNonChatModelsAtOpenAiProviders: providers.reduce((n, p) => n + (p.excludedModels?.length ?? 0), 0),
      nonOpenAiProviders: nonOpenAi.length,
      nonOpenAiModels: nonOpenAi.reduce((n, p) => n + p.models.length, 0),
    },
    notes: "Reihenfolge = Fallback-Reihenfolge für free-auto (Groq zuerst). baseUrl + /chat/completions. Nur öffentliche URLs und Modellnamen, niemals API-Schlüssel. #privat geht niemals an diese Anbieter.",
    providers,
    nonOpenAiProviders: nonOpenAi,
  };
  if (refreshedAt) catalog.refreshedAt = refreshedAt;
  if (!providers.length) throw new Error("freepool.json enthält keine OpenAI-kompatiblen Anbieter.");
  return catalog;
}

/** Prüft einen gespeicherten/geladenen Katalog grob und gibt ihn bereinigt zurück, sonst null. */
export function validateCatalog(raw: unknown): UsefreeCatalog | null {
  const c = raw as any;
  if (!c || !Array.isArray(c.providers) || !c.providers.length) return null;
  const seen = new Set<string>();
  const providers: CatalogProvider[] = [];
  for (const p of c.providers) {
    if (!p || typeof p.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(p.id) || seen.has(p.id)) return null;
    if (typeof p.name !== "string" || typeof p.baseUrl !== "string" || !/^https:\/\//.test(p.baseUrl)) return null;
    if (typeof p.defaultModel !== "string" || !p.defaultModel) return null;
    if (!Array.isArray(p.models)) return null;
    seen.add(p.id);
    providers.push({
      ...p,
      envKey: typeof p.envKey === "string" ? p.envKey : "",
      freeLimitNote: typeof p.freeLimitNote === "string" ? p.freeLimitNote : "",
      needsAccountId: p.needsAccountId === true || p.baseUrl.includes("{account_id}"),
      models: p.models.filter((m: any) => m && typeof m.id === "string").map((m: any) => ({ id: m.id, label: typeof m.label === "string" ? m.label : m.id })),
    });
  }
  return {
    source: typeof c.source === "string" ? c.source : FREEPOOL_URL,
    page: typeof c.page === "string" ? c.page : undefined,
    freepoolGenerated: typeof c.freepoolGenerated === "string" ? c.freepoolGenerated : null,
    refreshedAt: typeof c.refreshedAt === "string" ? c.refreshedAt : undefined,
    counts: c.counts && typeof c.counts === "object" ? c.counts : parseCountsFallback(providers, c),
    providers,
    nonOpenAiProviders: Array.isArray(c.nonOpenAiProviders) ? c.nonOpenAiProviders : [],
  };
}

function parseCountsFallback(providers: CatalogProvider[], c: any): CatalogCounts {
  const non = Array.isArray(c?.nonOpenAiProviders) ? c.nonOpenAiProviders : [];
  return {
    freepoolProviders: providers.length + non.length,
    freepoolModels: providers.reduce((n, p) => n + p.models.length + (p.excludedModels?.length ?? 0), 0) +
      non.reduce((n: number, p: any) => n + (Array.isArray(p?.models) ? p.models.length : 0), 0),
    openAiCompatibleProviders: providers.length,
    openAiCompatibleChatModels: providers.reduce((n, p) => n + p.models.length, 0),
    excludedNonChatModelsAtOpenAiProviders: providers.reduce((n, p) => n + (p.excludedModels?.length ?? 0), 0),
    nonOpenAiProviders: non.length,
    nonOpenAiModels: non.reduce((n: number, p: any) => n + (Array.isArray(p?.models) ? p.models.length : 0), 0),
  };
}

export const EMBEDDED_CATALOG: UsefreeCatalog = validateCatalog(JSON.parse(readFileSync(new URL("./usefree-catalog.json", import.meta.url), "utf8"))) ?? (() => { throw new Error("router/usefree-catalog.json ist ungültig."); })();

export function catalogSummary(c: UsefreeCatalog): string {
  const k = c.counts;
  return k.openAiCompatibleProviders + " OpenAI-kompatible Anbieter mit " + k.openAiCompatibleChatModels +
    " Chat-Modellen (usefree.space gesamt: " + k.freepoolProviders + " Anbieter / " + k.freepoolModels + " Modelle)";
}
