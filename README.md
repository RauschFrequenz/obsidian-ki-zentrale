# Obsidian KI-Zentrale

**Deutsch** · Plugin für Obsidian (Desktop und Mobile, `isDesktopOnly: false`), das Notizen mit **45 kostenlosen Cloud-KI-APIs** (`usefree.space`), einem **lokalen PC-Router** und der **lokalen S25-Hexagon-NPU** (MobiInfer, lokal oder über Tailscale) verbindet – inklusive **`#privat`-Offline-Schutz**, **Vault-Tools mit Freigabe-Karten**, **Resojot-Skill-Integration**, **eigenen dynamischen NPU-Skills**, **Wochenrückblick** und **Graph-Waisen-Radar**.

**English** · An Obsidian plugin (desktop and mobile) connecting your notes to 45 free cloud AI APIs (`usefree.space`), a local PC router, and an on-device S25 Hexagon NPU (MobiInfer / Tailscale) – with a strict `#privat` offline guard, approval-gated Vault Tools, Resojot skill actions, custom Markdown NPU skills, local weekly review, and a read-only graph orphan radar.

---

## Neu in v1.10.0

- **⚡ Live-Streaming & ⏹ Abbrechen:** OpenAI-kompatible Antworten (lokale S25-NPU & Direkt-APIs) streamen live Token für Token ins Multi-KI-Chatfenster (mit automatischem Fallback auf `requestUrl`). Laufende Prozesse lassen sich direkt im Chat (**⏹ Abbrechen**) oder im **📊 Live-Dashboard** (**⏹ Stopp**) sofort stoppen.
- **`/skill`-Kurzbefehle im Multi-KI-Chat:** Tippe `/skills`, `/hilfe`, `/projektplan`, `/pdf`, `/routing`, `/status` oder `/aufräumen` direkt im Chatfenster (inkl. 1-Tap-Chips für PC & S25). Skills mit `localOnly: true` bleiben strikt auf der lokalen S25-NPU.
- **🎙️ Geschärfter Resojot-Transkript-Filter:** Normale Doku-, Hilfe-, Tages- oder Repo-Notizen, die nur das Wort „Resojot“ erwähnen, werden nicht mehr fälschlich als Transkript gelistet — nur echte Audio-Einbettungen, Transkript-Frontmatter oder Aufnahme-Notizen.
- **🧩 1-Klick-On-Demand-Plugin-Schaltzentrale:** Befehl `🧩 On-Demand Plugin-Schaltzentrale öffnen` und **🧩 Plugins**-Button im Seitenpanel zum Live-Zuschalten/Ausschalten installierter Community-Plugins (ohne jemals ein Plugin zu löschen; `ki-zentrale` & `obsidian-git` sind geschützt, `easy-sync` trägt einen Git-Hinweis).

---

## Funktionsübersicht (v1.8.0)

### 1. Rechter Reiter & KI-Routing
- **45 kostenlose KI-APIs (`usefree.space`):** Eingebetteter Anbieter-Katalog (z. B. Groq, Gemini, Cerebras, OpenRouter, Mistral, GitHub Models u. v. m.) mit Live-Sync für öffentliche Modell-Listen. API-Keys bleiben ausschließlich lokal in `data.json` auf dem jeweiligen Gerät.
- **Lokale S25-Hexagon-NPU (MobiInfer & Tailscale):** Direktverbindung zu einer lokalen OpenAI-kompatiblen NPU-API (`http://127.0.0.1:8080/v1` auf dem Smartphone oder per Tailscale/LAN vom PC). Inklusive **⚡ NPU testen** Live-Statuscheck (`/v1/models`).
- **Ausführungsmodi:** `auto` (PC-Router zuerst, sonst Direkt-API), `router` (nur PC-Router) und `direct` (ohne PC – ideal für Obsidian Mobile).

### 2. Datenschutz & `#privat`-Offline-Schutz
- **Strikt lokal für `#privat`:** Notizen mit `#privat` im Inhalt, im Frontmatter oder im Pfad sowie der globale Schalter **🔒 `#privat` (nur NPU)** werden **niemals** an Cloud-APIs gesendet.
- Ist keine lokale NPU bzw. kein lokaler PC-Router erreichbar, wird die Anfrage aktiv blockiert (`PrivateOfflineBlockedError`), statt still auf eine Cloud-API auszuweichen.

### 3. 🧰 Vault-Tools mit Freigabe-Karten (v1.5.0)
- **Lesend (automatisch, max. 4 Runden):** `list_notes`, `search_notes`, `read_note` mit Live-Statuszeile im rechten Reiter.
- **Schreibend (immer mit Bestätigung):** `create_note`, `update_note`, `append_note` schreiben **niemals** still im Hintergrund. Jede Änderung erscheint als Vorschau-Karte mit **✅ Übernehmen / ❌ Verwerfen** inklusive Konfliktprüfung.
- **Gesperrte Pfade:** `.obsidian/`, `.git/`, `.env`, Schlüssel-, Secret- und Backup-Dateien sind für Vault-Tools hart gesperrt.

### 4. ⚡ Eingebaute lokale NPU-Skills (v1.6.0 & v1.8.0)
Alle lokalen NPU-Skills laufen strikt lokal (S25-NPU oder lokaler PC-Router):
- **📋 Tages-Briefing (Lokal):** Liest `Start.md` und offene Aufgaben (`- [ ]`) rein lesend.
- **📥 Notizen-Triage (Lokal):** Prüft Inbox-Notizen und schlägt Frontmatter, Tags und `[[Wikilinks]]` per Freigabe-Karte vor.
- **💬 Themen-Chat-Update (Lokal):** Ordnet die aktive Notiz nach der Regel *1 Thema = 1 Chat* dem passenden Thread unter `Chats/` zu (Freigabe-Karte).
- **🗓️ Wochenrückblick (Lokal, neu in v1.8.0):** Liest die letzten 7 Tage aus `Tagesnotizen/` (konfigurierbar) rein lesend und erstellt einen strukturierten Rückblick in 4 Abschnitten (*Erfolge & Ergebnisse*, *Entscheidungen*, *Lernfortschritt*, *Offene Punkte für nächste Woche*) – zum Speichern als neue Notiz oder Kopieren (überschreibt niemals bestehende Notizen).
- **🕸️ Graph-Waisen-Radar (Lokal, neu in v1.8.0):** Analysiert den `[[Wikilink]]`-Graphen des Vaults, erkennt isolierte Waisen-Notizen (0 eingehende & 0 ausgehende Links; Vorlagen-, Archiv- und Systemordner werden ausgeschlossen) und erzeugt rein lesend konkrete `[[Wikilink]]`-Verbindungsvorschläge zu bestehenden Hub-Notizen.

### 5. 🧩 Eigene dynamische NPU-Skills (neu in v1.8.0)
- Konfigurierbarer Ordner (Standard: `Vorlagen/NPU-Skills`).
- Jede `.md`-Datei im Ordner wird mit optionalem YAML-Frontmatter geparst und erscheint direkt im rechten Reiter (mit **↻**-Aktualisieren-Button):

```markdown
---
title: Meeting-Zusammenfassung
icon: 📝
description: Extrahiert Entscheidungen und offene Punkte aus der aktiven Notiz
localOnly: true
mode: readonly
---
Fasse die Notiz „{{active_title}}“ ({{date}}) kompakt zusammen und liste alle offenen Punkte auf:

{{active_note}}
```

- **Unterstützte Platzhalter:** `{{active_note}}`, `{{active_title}}`, `{{active_path}}`, `{{date}}`.
- **Sicherheits-Defaults:** `localOnly: true` (niemals Cloud-Fallback) und `mode: readonly` (oder `mode: proposal` für Freigabe-Karten über Vault-Tools).

### 6. 🎙️ Resojot-Skill-Integration (v1.7.0)
- **🎙️ Resojot-Transkript aufbereiten (Lokal/NPU):** Strukturiert die aktive Transkript-Notiz verlustfrei zum Speichern als neue Notiz oder Kopieren – standardmäßig strikt lokal und `#privat`-geschützt.
- **📚 Resojot-Begriffe & Status prüfen:** Prüft rein lesend Plugin-Status/Version, erkannte Transkript-Notizen und Fachbegriffsvorschläge (auch auf Obsidian Mobile ohne Obsidian-CLI; kein automatischer Mikrofonstart, kein Löschen).

---

## Installation

### Über BRAT (empfohlen)
1. Installiere das Community-Plugin **BRAT** in Obsidian.
2. Wähle **Add Beta plugin** und trage `RauschFrequenz/obsidian-ki-zentrale` ein.
3. Aktiviere **KI-Zentrale** unter *Einstellungen → Community-Plugins*.

### Manuelle Installation
Lade `main.js`, `manifest.json` und `styles.css` aus dem aktuellen [GitHub-Release](https://github.com/RauschFrequenz/obsidian-ki-zentrale/releases) herunter und kopiere sie in `<DeinVault>/.obsidian/plugins/ki-zentrale/`.

---

## Lokale NPU einrichten (Handy & PC per Tailscale)

### Direkt auf dem Smartphone (offline)
1. MobiInfer auf dem Android-Gerät öffnen und ein Modell laden.
2. Den **Local API Server** auf Port **8080** starten.
3. In Obsidian rechts den **KI-Zentrale**-Reiter öffnen, **⚡ S25 NPU (MobiInfer)** einschalten (Standard-URL: `http://127.0.0.1:8080/v1`) und **⚡ NPU testen** antippen.

### Vom PC aus unterwegs (über Tailscale)
1. Tailscale auf PC und Smartphone mit demselben Konto anmelden (am Smartphone optional **Always-on-VPN** aktivieren).
2. In den KI-Zentrale-Einstellungen am PC als **Lokaler NPU-Server URL** die private Tailscale-Adresse deines Handys eintragen, z. B. `http://<your-phone-tailscale-ip>:8080/v1` (wird nur lokal in `data.json` gespeichert, nicht synchronisiert).
3. **⚡ NPU testen** klicken – das geladene Modell wird automatisch über `/v1/models` erkannt.

HTTP ist für Loopback (`127.0.0.1`, `localhost`), Tailscale (`100.64.0.0/10`, `*.ts.net`) und private LAN-Adressen erlaubt. Externe NPU-Server erfordern HTTPS.

## PC-Router (optional)

Benötigt Node.js 22.18 oder neuer. / Requires Node.js 22.18 or newer.

```bash
cd router
cp .env.example .env   # Windows: Copy-Item .env.example .env
# API-Schlüssel nur in .env eintragen, niemals committen. / Put API keys only in .env, never commit them.
npm start
```

Der Router lauscht standardmäßig nur auf `127.0.0.1:4310`. Für Zugriff aus dem lokalen Netz ist ein `ROUTER_TOKEN` mit mindestens 24 Zeichen Pflicht.

---

## Entwicklung, Tests & CI

```bash
npm ci
npm test
npm run build
```

- **Test-Suite:** 9 Testmodule mit insgesamt **256 Unit-Tests** (Direct-Routing, lokale NPU & Tailscale-Validierung, NPU-Aktionen, Vault-Tools & Konfliktprüfung, lokale Skills, Resojot-Skill, eigene NPU-Skills, Wochenrückblick, Graph-Waisen-Radar), zusätzlich 7 Router-Tests.
- **CI:** GitHub Actions (`.github/workflows/ci.yml`) prüft bei jedem Push auf `main` und jedem Pull Request automatisch `npm ci`, `npm test`, `npm run build` sowie das Vorhandensein und die Größe der Release-Artefakte (`main.js`, `manifest.json`, `styles.css`).

---

## Sicherheit & Architektur

- **Keine Telemetrie, kein Tracking:** Alle Anfragen gehen ausschließlich an die von dir konfigurierten Endpunkte (lokale NPU, eigener PC-Router oder explizit gewählter API-Anbieter).
- **Kein Remote-Code-Loading:** Vollständig gebündeltes CommonJS-Plugin (`esbuild`, `platform: browser`), kompatibel mit Obsidian Desktop und Mobile.
- **Netzwerkverbindungen:** Das Plugin verbindet sich mit dem konfigurierten PC-Router, der lokalen NPU und den gewählten KI-Anbietern und lädt optional den öffentlichen Anbieter-Katalog von usefree.space. Einige Cloud-Anbieter benötigen ein eigenes Konto und einen API-Schlüssel.
- **Lizenz:** [MIT](LICENSE)

## Neu in v1.9.0 — Einheitliches Multi-KI Chatfenster & Live-Dashboard
- **💬 Multi-KI Chatfenster** (`ki-zentrale:open-multi-ai-chat`): Ein einziges Chatfenster in Obsidian für PC & S25 mit 1-Klick-KI-Umschalter (**Auto-Routing**, **S25-NPU lokal**, **Groq**, **Gemini**, **OpenRouter**, **Claude**, **ChatGPT**, **DeepSeek**, **Grok**, **Perplexity**), Mehrrunden-Verlauf, dynamischem Notiz-Kontext-Schalter, **Kopieren** / **In Notiz anhängen** sowie **Chat als Markdown speichern**.
- **📊 Live-Dashboard (NPU & Chat)** (`ki-zentrale:open-live-dashboard`): Status-Karten für lokale S25-NPU (`/v1/models`), Multi-KI Chatfenster und PC-Router (`:4310`), live tickende Übersicht aller laufenden Prozesse/Aufgaben sowie Verlauf der letzten Ergebnisse.
