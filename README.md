# Obsidian KI-Zentrale

**Deutsch** · Plugin für Obsidian (Desktop und Mobile), das Notizen mit kostenlosen Cloud-KI-APIs, einem lokalen PC-Router und der lokalen NPU eines Android-Smartphones verbindet.

**English** · An Obsidian plugin (desktop and mobile) that connects your notes to free cloud AI APIs, a local PC router, and the on-device NPU of an Android phone.

## Funktionen / Features

- **Rechter Reiter / Right sidebar:** Ein Seitenpanel mit Direkt-Chat, Notiz-Kontext, S25-NPU-Schalter und Schnell-Aktionen. / A side panel with direct chat, note context, the S25 NPU switch and quick actions.
- **45 kostenlose APIs / 45 free APIs:** Direkter Zugriff auf die OpenAI-kompatiblen Gratis-Anbieter aus dem [usefree.space](https://usefree.space)-Katalog, ohne PC-Router. Schlüssel werden nur lokal in den Plugin-Daten gespeichert. / Direct access to the OpenAI-compatible free providers from the usefree.space catalog, without the PC router. API keys are stored only locally in the plugin data.
- **S25 Hexagon NPU / MobiInfer:** Lokale Modelle über den MobiInfer Local API Server unter `http://127.0.0.1:8080/v1`, mit automatischer Modellerkennung über `/v1/models` und Button **NPU testen**. / Local models via the MobiInfer local API server at `http://127.0.0.1:8080/v1`, with automatic model detection and a connection test.
- **🔒 `#privat` Offline-Modus / strict offline mode:** Private Anfragen gehen ausschließlich an die lokale NPU bzw. an lokales Ollama über den PC-Router, niemals an eine Cloud-API. / Private requests go only to the local NPU or local Ollama through the PC router, never to a cloud API.
- **✨ Für Graph aufbereiten / Prepare for graph:** Ergänzt Frontmatter (`status: offen | aktiv | erledigt | blockiert`) und echte `[[Wikilinks]]` zu vorhandenen Notizen; erfundene Links werden entfernt. Änderungen werden erst nach Vorschau übernommen. / Adds frontmatter and real wikilinks to existing notes; invented links are removed. Changes are applied only after a preview.
- **🎯 Nächste Schritte / Next steps:** Erstellt aus der aktiven Notiz eine kurze Zusammenfassung, offene To-dos und priorisierte nächste Schritte. / Extracts a short summary, open to-dos and prioritized next steps from the active note.
- **PC-Router (optional):** `router/` enthält einen kleinen lokalen Server (Port 4310) und eine MCP-Brücke für Aufträge aus dem Vault. / `router/` contains a small local server (port 4310) and an MCP bridge for jobs from the vault.

## Installation mit BRAT / Install with BRAT

1. Installiere und aktiviere das Community-Plugin **BRAT** (Beta Reviewers Auto-update Tester). / Install and enable the **BRAT** community plugin.
2. Öffne **BRAT-Einstellungen → Add Beta plugin** und trage `RauschFrequenz/obsidian-ki-zentrale` ein. / Open **BRAT settings → Add Beta plugin** and enter `RauschFrequenz/obsidian-ki-zentrale`.
3. Aktiviere **KI-Zentrale** unter **Einstellungen → Community-Plugins**. / Enable **KI-Zentrale** under **Settings → Community plugins**.

### Manuelle Installation / Manual installation

Lade `main.js`, `manifest.json` und `styles.css` aus dem [Release 1.4.0](https://github.com/RauschFrequenz/obsidian-ki-zentrale/releases/tag/1.4.0) herunter und lege sie in `<Vault>/.obsidian/plugins/ki-zentrale/` ab. / Download `main.js`, `manifest.json` and `styles.css` from the release and put them into `<Vault>/.obsidian/plugins/ki-zentrale/`.

## Lokale NPU einrichten / Set up the local NPU

1. MobiInfer auf dem Android-Gerät öffnen und ein Modell laden. / Open MobiInfer on the Android device and load a model.
2. Den **Local API Server** auf Port **8080** starten (nur lokal). / Start the **Local API Server** on port **8080** (local only).
3. In Obsidian rechts den **KI-Zentrale**-Reiter öffnen, **⚡ S25 NPU (MobiInfer)** einschalten und **NPU testen** antippen. / Open the **KI-Zentrale** panel on the right, enable **⚡ S25 NPU (MobiInfer)** and tap **NPU testen**.

## PC-Router (optional)

Benötigt Node.js 22.18 oder neuer. / Requires Node.js 22.18 or newer.

```bash
cd router
cp .env.example .env   # Windows: Copy-Item .env.example .env
# API-Schlüssel nur in .env eintragen, niemals committen. / Put API keys only in .env, never commit them.
npm start
```

Der Router lauscht standardmäßig nur auf `127.0.0.1:4310`. Für Zugriff aus dem lokalen Netz ist ein `ROUTER_TOKEN` mit mindestens 24 Zeichen Pflicht. / By default the router listens only on `127.0.0.1:4310`. Network access requires a `ROUTER_TOKEN` of at least 24 characters.

## Entwicklung / Development

```bash
npm install
npm test     # baut main.js und führt Plugin- und Router-Tests aus
npm run build
```

## Datenschutz / Privacy

API-Schlüssel gehören ausschließlich in die lokalen Plugin-Einstellungen oder in `router/.env`. Diese Dateien sind per `.gitignore` ausgeschlossen. / API keys belong only in the local plugin settings or in `router/.env`. Those files are excluded via `.gitignore`.

## Lizenz / License

[MIT](LICENSE) © 2027 RauschFrequenz
