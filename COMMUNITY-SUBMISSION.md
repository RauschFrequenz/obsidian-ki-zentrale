# Obsidian Community Plugin Store – Submission Guide (v1.8.0)

Dieses Dokument enthält den vollständigen Compliance-Audit sowie die einfügefertigen Daten für die offizielle Einreichung von **KI-Zentrale** bei [`obsidianmd/obsidian-releases`](https://github.com/obsidianmd/obsidian-releases).

---

## 1. Compliance-Audit-Checkliste (v1.8.0)

- [x] **`manifest.json` – `id`:** `"ki-zentrale"` (kleingeschrieben, kein `obsidian` im Namen, eindeutig).
- [x] **`manifest.json` – `name`:** `"KI-Zentrale"` (sauber, enthält kein `Obsidian`).
- [x] **`manifest.json` – `version` & `minAppVersion`:** `"1.8.0"` / `"1.5.0"`, identisch in `package.json` und `versions.json`.
- [x] **`manifest.json` – `description`:** 175 Zeichen (≤ 250 Zeichen), endet mit Punkt, beginnt nicht mit „This plugin“ und wiederholt den Plugin-Namen nicht.
- [x] **`manifest.json` – `author` & `authorUrl`:** `"RauschFrequenz"` / `"https://github.com/RauschFrequenz"`.
- [x] **`manifest.json` – `isDesktopOnly: false`:** Keine Node-spezifischen Imports (`fs`, `path`, `child_process`, `os`, `crypto`, `http`, `https`) im Produktionscode – vollständig Desktop- & Mobile-kompatibel.
- [x] **`LICENSE`:** MIT-Lizenz vorhanden (`Copyright (c) 2027 RauschFrequenz`).
- [x] **Sicherheit & DOM-Hygiene:** 0 Vorkommen von `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval(` oder `new Function(`.
- [x] **Netzwerk-API:** Nutzt durchgängig Obsidians `requestUrl` statt direktem `fetch()`.
- [x] **Obsidian UI-Richtlinien:** Einstellungs-Überschriften nutzen `Setting.setHeading()`; kein `detachLeavesOfType` in `onunload`; kein `console.log`-Spam im Produktionscode.
- [x] **Datenschutz & Secret-Scan:** 0 persönliche IPs, Hostnamen, Benutzernamen oder API-Keys im Repository.
- [x] **Tests & CI:** 256/256 Unit-Tests bestanden (`npm test`), Production-Build grün (`npm run build`), GitHub Actions CI (`.github/workflows/ci.yml`) vorhanden.
- [ ] **Release-Artefakte (vor der Einreichung prüfen):** GitHub Release mit exaktem Tag `1.8.0` (ohne führendes `v`) inklusive `main.js`, `manifest.json` und `styles.css`.

---

## 2. Einfügefertiger JSON-Eintrag für `community-plugins.json`

Am Ende des Arrays in [`obsidianmd/obsidian-releases/community-plugins.json`](https://github.com/obsidianmd/obsidian-releases/blob/master/community-plugins.json) anfügen:

```json
  {
    "id": "ki-zentrale",
    "name": "KI-Zentrale",
    "author": "RauschFrequenz",
    "description": "Connects notes to a local S25 NPU (MobiInfer/Tailscale), PC router, or free AI APIs with safe Vault Tools, custom NPU skills, weekly review, orphan radar, and Resojot actions.",
    "repo": "RauschFrequenz/obsidian-ki-zentrale"
  }
```

---

## 3. Schritt-für-Schritt-Einreichung

Der aktuell offiziell dokumentierte Weg ist das [Obsidian Community Directory](https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin):

1. **GitHub Release 1.8.0 prüfen:** Der Release-Tag auf RauschFrequenz/obsidian-ki-zentrale muss exakt 1.8.0 (ohne v) lauten. Die Dateien main.js, manifest.json und styles.css müssen als Release-Assets hochgeladen sein.
2. Sicherstellen, dass manifest.json, README.md und LICENSE auf main aktuell sind und die CI grün ist.
3. Auf [community.obsidian.md](https://community.obsidian.md) mit dem Obsidian-Konto anmelden und das GitHub-Konto RauschFrequenz verknüpfen.
4. Das Repository RauschFrequenz/obsidian-ki-zentrale als neues Plugin hinzufügen. Das Verzeichnis liest die manifest.json vom Standard-Branch.
5. Hinweise der automatischen Prüfung beheben und das Plugin anschließend veröffentlichen.

### Bisheriges PR-Verfahren

Der JSON-Eintrag oben und die PR-Beschreibung unten entsprechen dem früheren Verfahren über obsidianmd/obsidian-releases. Dieses nur verwenden, falls Obsidian weiterhin Pull Requests für neue Plugins annimmt: Repository forken, den Eintrag ans Ende von community-plugins.json setzen und einen PR gegen master mit dem Titel "Add plugin: KI-Zentrale" öffnen.

---

## 4. Einfügefertige PR-Beschreibung

```markdown
# I am submitting a new Community Plugin

- [x] I attest that I have done my best to deliver a high-quality plugin, am proud of the code I have written, and would recommend it to others. I commit to maintaining the plugin and being responsive to bug reports. If I am no longer able to maintain it, I will make reasonable efforts to find a successor maintainer or withdraw the plugin from the directory.

### Repo URL

Link to my plugin: https://github.com/RauschFrequenz/obsidian-ki-zentrale

### Release Checklist

- [x] The plugin is built for both Obsidian Desktop and Obsidian Mobile (`isDesktopOnly: false`).
- [x] The GitHub release tag (`1.8.0`) matches `manifest.json` and includes `main.js`, `manifest.json`, and `styles.css`.
- [x] `README.md` documents all features, privacy guarantees (`#privat` local-only guard, approval cards for write tools), and installation steps.
- [x] `LICENSE` (MIT) is included at the repository root.
- [x] No unsafe DOM APIs (`innerHTML`/`eval`), no Node-only imports, and all network calls use Obsidian's `requestUrl`.
```
