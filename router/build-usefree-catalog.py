#!/usr/bin/env python3
"""Erzeugt usefree-catalog.json aus https://usefree.space/freepool.json (oder lokaler Kopie)."""
import json, re, sys, urllib.request, collections

src = sys.argv[1] if len(sys.argv) > 1 else "https://usefree.space/freepool.json"
if src.startswith("http"):
    data = json.load(urllib.request.urlopen(src, timeout=30))
else:
    data = json.load(open(src))
models = data["models"]

TOP = ["groq", "openrouter", "google-ai-studio", "mistral", "nvidia-nim", "sambanova", "cohere", "cloudflare-workers-ai"]
KNOWN = {
    "Groq": ("groq", "GROQ_API_KEY", "GROQ_MODEL"),
    "OpenRouter": ("openrouter", "OPENROUTER_API_KEY", "OPENROUTER_MODEL"),
    "Google AI Studio": ("google-ai-studio", "GEMINI_API_KEY", "GOOGLE_AI_STUDIO_MODEL"),
    "Mistral": ("mistral", "MISTRAL_API_KEY", "MISTRAL_MODEL"),
    "NVIDIA NIM": ("nvidia-nim", "NVIDIA_API_KEY", "NVIDIA_MODEL"),
    "SambaNova Cloud": ("sambanova", "SAMBANOVA_API_KEY", "SAMBANOVA_MODEL"),
    "Cohere": ("cohere", "COHERE_API_KEY", "COHERE_MODEL"),
    "Cloudflare Workers AI": ("cloudflare-workers-ai", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_MODEL"),
}
PREFERRED_DEFAULT = {
    "groq": "openai/gpt-oss-120b", "openrouter": "nvidia/nemotron-3-super-120b-a12b:free",
    "google-ai-studio": "gemini-2.5-flash", "mistral": "mistral-small-2603",
    "nvidia-nim": "nvidia/nemotron-3-super-120b-a12b", "sambanova": "Meta-Llama-3.3-70B-Instruct",
    "cohere": "command-a-03-2025", "cloudflare-workers-ai": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
}

def slug(s):
    s = s.lower().replace("&", "and")
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", s)).strip("-")

groups = collections.OrderedDict()
for m in models:
    groups.setdefault(m["api"], []).append(m)

providers, non_openai = [], []
for api, ms in groups.items():
    brand = ms[0]["brand"]
    chat = [m for m in ms if m["apiStyle"] == "openai" and "text" in m["modalities"].get("output", [])]
    other = [m for m in ms if m not in chat]
    if not chat:
        styles = sorted(set(m["apiStyle"] for m in ms))
        outs = sorted(set(o for m in ms for o in m["modalities"].get("output", [])))
        reason = "native API (nicht OpenAI-kompatibel)" if "openai" not in styles else "nur " + "/".join(outs) + "-Ausgabe, kein Chat"
        non_openai.append({
            "id": slug(brand), "name": brand, "baseUrl": api, "apiStyle": ",".join(styles),
            "reason": reason, "keyless": all(m["key"] == "none" for m in ms),
            "models": [{"id": m["model"], "label": m["name"], "apiStyle": m["apiStyle"],
                        "output": m["modalities"].get("output", []), "freeLimitNote": m["free"].get("text", "")} for m in ms],
        })
        continue
    if brand in KNOWN:
        pid, envk, menv = KNOWN[brand]
    else:
        pid = slug(brand)
        envk = re.sub(r"_API$", "", re.sub(r"[^A-Z0-9]+", "_", brand.upper()).strip("_")) + "_API_KEY"
        menv = re.sub(r"[^A-Z0-9]+", "_", brand.upper()).strip("_") + "_MODEL"
    ids = [m["model"] for m in chat]
    default = PREFERRED_DEFAULT.get(pid)
    if default not in ids:
        default = ids[0]
    limits = list(dict.fromkeys(m["free"].get("text", "") for m in chat if m["free"].get("text")))
    p = {
        "id": pid, "name": brand, "baseUrl": api, "envKey": envk, "modelEnv": menv,
        "models": [{"id": m["model"], "label": m["name"]} for m in chat],
        "defaultModel": default,
        "freeLimitNote": "; ".join(limits)[:300],
        "needsAccountId": "{account_id}" in api,
        "keyless": all(m["key"] == "none" for m in chat),
        "signupUrl": chat[0].get("url") or "",
    }
    if p["needsAccountId"]:
        p["accountIdEnv"] = "CLOUDFLARE_ACCOUNT_ID"
    if other:
        p["excludedModels"] = [{"id": m["model"], "label": m["name"], "apiStyle": m["apiStyle"],
                                "output": m["modalities"].get("output", [])} for m in other]
    providers.append(p)

providers.sort(key=lambda p: (TOP.index(p["id"]) if p["id"] in TOP else len(TOP),))
ids = [p["id"] for p in providers]
assert len(ids) == len(set(ids)), "doppelte IDs"
envs = [p["envKey"] for p in providers]
assert len(envs) == len(set(envs)), "doppelte envKeys"

chat_count = sum(len(p["models"]) for p in providers)
excluded_count = sum(len(p.get("excludedModels", [])) for p in providers)
non_count = sum(len(p["models"]) for p in non_openai)
catalog = {
    "source": "https://usefree.space/freepool.json",
    "page": "https://usefree.space/?tab=ai-models",
    "freepoolGenerated": data.get("generated"),
    "counts": {
        "freepoolProviders": len(groups),
        "freepoolModels": len(models),
        "openAiCompatibleProviders": len(providers),
        "openAiCompatibleChatModels": chat_count,
        "excludedNonChatModelsAtOpenAiProviders": excluded_count,
        "nonOpenAiProviders": len(non_openai),
        "nonOpenAiModels": non_count,
    },
    "notes": "Reihenfolge = Fallback-Reihenfolge für free-auto (Groq zuerst). baseUrl + /chat/completions. Nur öffentliche URLs und Modellnamen, niemals API-Schlüssel. #privat geht niemals an diese Anbieter.",
    "providers": providers,
    "nonOpenAiProviders": non_openai,
}
out = sys.argv[2] if len(sys.argv) > 2 else "/workspace/obsidian-ki-zentrale/router/usefree-catalog.json"
json.dump(catalog, open(out, "w"), ensure_ascii=False, indent=1)
print(json.dumps(catalog["counts"]))
for p in providers: print(p["id"], p["envKey"], len(p["models"]), p["defaultModel"], "acct" if p["needsAccountId"] else "", "keyless" if p["keyless"] else "", "excl=%d" % len(p.get("excludedModels", [])))
for p in non_openai: print("NON", p["id"], p["reason"], len(p["models"]))
