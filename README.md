# Obsidian KI-Zentrale

**Deutsch** · Plugin für Obsidian (Desktop und Mobile), das Notizen mit kostenlosen Cloud-KI-APIs, einem lokalen PC-Router und der lokalen NPU eines Android-Smartphones (auch per Tailscale) verbindet – inklusive sicherer Vault-Tools und lokaler NPU-Skills.

**English** · An Obsidian plugin (desktop and mobile) that connects your notes to free cloud AI APIs, a local PC router, and the on-device NPU of an Android phone (including over Tailscale) – with safe Vault Tools and local NPU skills.

## Funktionen / Features

- **Rechter Reiter / Right sidebar:** Ein Seitenpanel mit Direkt-Chat, Notiz-Kontext, S25-NPU-Schalter, Live-Statuscheck, Vault-Tools und Schnell-Aktionen. / A side panel with direct chat, note context, the S25 NPU switch, live health check, Vault Tools and quick actions.
- **🧰 Vault-Tools (v1.5.0):** Automatisches Lesen und Suchen (`list_notes`, `search_notes`, `read_note`, max. 4 Runden) mit Statuszeile. Schreibzugriffe (`create_note`, `update_note`, `append_note`) erfolgen niemals still im Hintergrund, sondern immer über eine Vorschau-Karte mit **✅ Übernehmen / ❌ Verwerfen** (mit Konfliktprüfung). Sensible Pfade (`.obsidian/`, `.git/`, `.env`, Schlüssel-/Backup-Dateien) sind gesperrt. / Automatic read/search tools with a live status bar; write tools always show a preview approval card before changing any note.
- **⚡ Live-NPU-Check & Tailscale-Support (v1.6.0):** Button **⚡ NPU testen** und Befehl `S25 NPU-Verbindung testen` prüfen `<localNpuUrl>/models` mit 4s-Timeout (`🟢 NPU bereit: <Modell>` oder freundlicher Offline-Hinweis). HTTP ist für Loopback (`127.0.0.1`, `localhost`), Tailscale (`100.64.0.0/10`, `*.ts.net`) und privates LAN erlaubt; externe Server erfordern weiterhin zwingend HTTPS. / Live `/models` health check with 4s timeout, friendly offline hints, and safe HTTP support for loopback, Tailscale, and private LAN while enforcing HTTPS for public hosts.
- **⚡ Lokale NPU-Skills (v1.6.0):** Drei vorgefertigte, `#privat`-sichere Workflows direkt im rechten Reiter und in der Befehlspalette:
  - **📋 Tages-Briefing (Lokal):** Liest `Start.md` und offene `- [ ]`-Aufgaben rein lesend zu einem priorisierten Tages-Briefing.
  - **📥 Notizen-Triage (Lokal):** Prüft Inbox- und aktuelle Notizen und schlägt Frontmatter, Tags und `[[Wikilinks]]` per Freigabe-Karte vor.
  - **💬 Themen-Chat-Update (Lokal):** Ordnet die aktive Notiz dem passenden Themen-Chat unter `Chats/` zu (`1 Thema = 1 Chat`) und schlägt einen kurzen Anhang vor.
- **45 kostenlose APIs / 45 free APIs:** Direkter Zugriff auf OpenAI-kompatible Gratis-Anbieter aus dem [usefree.space](https://usefree.space)-Katalog, ohne PC-Router. Schlüssel werden nur lokal in den Plugin-Daten gespeichert.
- **🔒 `#privat` Offline-Modus / strict offline mode:** Private Anfragen (`#privat`, `80_Private/`, Ordner mit `privat*`) gehen ausschließlich an die lokale NPU bzw. an lokales Ollama über den PC-Router, niemals an eine Cloud-API.
- **✨ Für Graph aufbereiten & 🎯 Nächste Schritte:** Ergänzt Frontmatter und echte `[[Wikilinks]]` (mit Vorschau) bzw. extrahiert Zusammenfassung und nächste Schritte.
- **PC-Router (optional):** `router/` enthält einen kleinen lokalen Server (Port 4310) und eine MCP-Brücke für Aufträge aus dem Vault.

## Installation mit BRAT / Install with BRAT

1. Installiere und aktiviere das Community-Plugin **BRAT** (Beta Reviewers Auto-update Tester).
2. Öffne **BRAT-Einstellungen → Add Beta plugin** und trage `RauschFrequenz/obsidian-ki-zentrale` ein.
3. Aktiviere **KI-Zentrale** unter **Einstellungen → Community-Plugins**.

### Manuelle Installation / Manual installation

Lade `main.js`, `manifest.json` und `styles.css` aus dem [Release 1.6.0](https://github.com/RauschFrequenz/obsidian-ki-zentrale/releases/tag/1.6.0) herunter und lege sie in `<Vault>/.obsidian/plugins/ki-zentrale/` ab.

## Lokale NPU einrichten (Handy & PC per Tailscale)

### Direkt auf dem Smartphone (offline)
1. MobiInfer auf dem Android-Gerät öffnen und ein Modell laden.
2. Den **Local API Server** auf Port **8080** starten.
3. In Obsidian rechts den **KI-Zentrale**-Reiter öffnen, **⚡ S25 NPU (MobiInfer)** einschalten (Standard-URL: `http://127.0.0.1:8080/v1`) und **⚡ NPU testen** antippen.

### Vom PC aus unterwegs (über Tailscale)
1. Tailscale auf PC und Smartphone mit demselben Konto anmelden (am Smartphone optional **Always-on-VPN** aktivieren).
2. In den KI-Zentrale-Einstellungen am PC als **Lokaler NPU-Server URL** die private Tailscale-Adresse deines Handys eintragen, z. B. `http://<your-phone-tailscale-ip>:8080/v1` (wird nur lokal in `data.json` gespeichert, nicht synchronisiert).
3. **⚡ NPU testen** klicken – das geladene Modell wird automatisch über `/v1/models` erkannt.

## PC-Router (optional)

Benötigt Node.js 22.18 oder neuer. / Requires Node.js 22.18 or newer.

```bash
cd router
cp .env.example .env   # Windows: Copy-Item .env.example .env
# API-Schlüssel nur in .env eintragen, niemals committen. / Put API keys only in .env, never commit them.
npm start
```

Der Router lauscht standardmäßig nur auf `127.0.0.1:4310`. Für Zugriff aus dem lokalen Netz ist ein `ROUTER_TOKEN` mit mindestens 24 Zeichen Pflicht.

## Entwicklung / Development

```bash
npm install
npm test     # baut main.js und führt Plugin- und Router-Tests aus
npm run build
```

## Datenschutz / Privacy

API-Schlüssel und gerätespezifische URLs gehören ausschließlich in die lokalen Plugin-Einstellungen (`data.json`) oder in `router/.env`. Diese Dateien sind per `.gitignore` ausgeschlossen.

## Lizenz / License

[MIT](LICENSE) © 2027 RauschFrequenz
