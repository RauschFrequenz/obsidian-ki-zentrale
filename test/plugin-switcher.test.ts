import {
  PROTECTED_PLUGIN_IDS,
  WARN_SYNC_PLUGIN_IDS,
  buildPluginGroups,
  classifyPluginGroup,
} from "../src/plugin-switcher";

let failures = 0;
let passed = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (cond) passed++; else failures++;
}

check("ki-zentrale und obsidian-git sind geschützt",
  PROTECTED_PLUGIN_IDS.has("ki-zentrale") && PROTECTED_PLUGIN_IDS.has("obsidian-git"));
check("easy-sync hat Sync-Warnung", WARN_SYNC_PLUGIN_IDS.has("easy-sync"));

check("Gruppierung erkennt Kern, KI, Smart, Kreativ, Sync, Sonstige",
  classifyPluginGroup("ki-zentrale", "KI-Zentrale") === "core" &&
  classifyPluginGroup("copilot", "Copilot") === "ai" &&
  classifyPluginGroup("smart-templates", "Smart Templates") === "smart" &&
  classifyPluginGroup("obsidian-excalidraw-plugin", "Excalidraw") === "creative" &&
  classifyPluginGroup("easy-sync", "Easy Sync") === "sync" &&
  classifyPluginGroup("custom-foo", "Foo") === "other");

const manifests = {
  "ki-zentrale": { id: "ki-zentrale", name: "KI-Zentrale", version: "1.10.0" },
  "obsidian-git": { id: "obsidian-git", name: "Git", version: "2.30.0" },
  "easy-sync": { id: "easy-sync", name: "Easy Sync", version: "1.0.0" },
  "copilot": { id: "copilot", name: "Copilot", version: "2.5.0" },
  "obsidian-excalidraw-plugin": { id: "obsidian-excalidraw-plugin", name: "Excalidraw", version: "2.0.0" },
};

const groups = buildPluginGroups(manifests, ["ki-zentrale", "obsidian-git"]);
check("buildPluginGroups erzeugt 4 Gruppen", groups.length === 4, String(groups.length));
const syncGroup = groups.find(g => g.id === "sync");
check("easy-sync trägt Git-Warnung und ist aus",
  !!syncGroup && syncGroup.items[0].warning?.includes("Git") && !syncGroup.items[0].enabled);

const coreGroup = groups.find(g => g.id === "core");
check("Kern-Plugins sind geschützt und aktiv",
  !!coreGroup && coreGroup.items.every(i => i.protected && i.enabled));

const filtered = buildPluginGroups(manifests, ["ki-zentrale"], "excali");
check("Suchfilter findet Excalidraw", filtered.length === 1 && filtered[0].items[0].id === "obsidian-excalidraw-plugin");

console.log("\n" + passed + " passed, " + failures + " failed");
if (failures) process.exit(1);
