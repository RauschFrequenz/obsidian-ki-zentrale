import { existsSync as configExists } from "node:fs";
import { fileURLToPath as configFileURL } from "node:url";
const localConfig = configFileURL(new URL("./.env", import.meta.url));
if (configExists(localConfig)) process.loadEnvFile(localConfig);

import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import readline from "node:readline";

const here = path.dirname(fileURLToPath(import.meta.url));
const vaultRoot = await fs.realpath(path.resolve(process.env.VAULT_PATH || path.join(here, "..", "Hauptvault")));
const MAX_FILE = 1024 * 1024;

function privateContent(text: string): boolean {
  const value = text.replace(/^\uFEFF/, "");
  if (/(^|[^\p{L}\p{N}_])#privat(?![\p{L}\p{N}_-])/iu.test(value)) return true;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(value);
  if (!fm) return false;
  const front = fm[1] + "\n";
  return /^(?:isPrivate|private)\s*:\s*["']?true["']?\s*$/im.test(front)
    || /^(?:tags|tag)\s*:[^\r\n]*\bprivat\b/im.test(front)
    || /^(?:tags|tag)\s*:\s*\r?\n(?:[ \t]*-[^\r\n]*\r?\n)*[ \t]*-[ \t]*["']?#?privat["']?[ \t]*\r?$/im.test(front);
}

function segments(input: unknown, allowRoot = false): string[] {
  if (allowRoot && (input === undefined || input === "")) return [];
  if (typeof input !== "string" || !input || input.length > 1000) throw new Error("Ungültiger Pfad.");
  if (input.startsWith("/") || input.includes("\\") || /[\x00-\x1f:]/.test(input)) throw new Error("Nur relative Vault-Pfade sind erlaubt.");
  const parts = input.split("/");
  for (const p of parts) {
    if (!p || p === "." || p === ".." || p.startsWith(".") || /[. ]$/.test(p)) {
      throw new Error("Pfad ist nicht erlaubt.");
    }
  }
  if (parts[0].toLowerCase() === "80_private") throw new Error("Private Notizen sind nicht über MCP verfügbar.");
  return parts;
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}

async function resolveSafe(parts: string[]): Promise<string> {
  let current = vaultRoot;
  for (const p of parts) {
    current = path.join(current, p);
    const st = await fs.lstat(current);
    if (st.isSymbolicLink()) throw new Error("Symbolische Links sind nicht erlaubt.");
    if (!inside(vaultRoot, await fs.realpath(current))) throw new Error("Pfad verlässt den Vault.");
  }
  return current;
}

async function readNote(parts: string[]): Promise<string> {
  if (!parts.length || !parts[parts.length - 1].toLowerCase().endsWith(".md")) {
    throw new Error("Es können nur Markdown-Notizen (.md) gelesen werden.");
  }
  const target = await resolveSafe(parts);
  const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.nlink > 1) throw new Error("Diese Datei kann nicht gelesen werden.");
    if (st.size > MAX_FILE) throw new Error("Die Notiz ist größer als 1 MiB.");
    const text = await handle.readFile("utf8");
    if (privateContent(text)) throw new Error("Private Notizen sind nicht über MCP verfügbar.");
    return text;
  } finally {
    await handle.close();
  }
}

async function listNotes(folder: unknown): Promise<string[]> {
  const start = segments(folder, true);
  const result: string[] = [];
  async function walk(parts: string[]): Promise<void> {
    if (result.length >= 500) return;
    const dir = await resolveSafe(parts);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (result.length >= 500) break;
      if (e.isSymbolicLink() || e.name.startsWith(".")) continue;
      const next = [...parts, e.name];
      try {
        segments(next.join("/"));
        if (e.isDirectory()) await walk(next);
        else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
          await readNote(next);
          result.push(next.join("/"));
        }
      } catch {
        // Nicht freigegebene oder nicht lesbare Notizen auslassen.
      }
    }
  }
  await walk(start);
  return result;
}

function requiredText(v: unknown, name: string, max = MAX_FILE): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(name + " fehlt.");
  if (Buffer.byteLength(v, "utf8") > max) throw new Error(name + " ist zu groß.");
  return v;
}

async function createIn(folder: "01_Inbox" | "30_Runs", args: Record<string, unknown>) {
  const title = requiredText(args.title, "title", 200).replace(/[\r\n]+/g, " ").trim();
  const content = requiredText(args.content, "content");
  const agent = args.agent === undefined ? (folder === "01_Inbox" ? "groq" : "mcp") : requiredText(args.agent, "agent", 100);
  if (folder === "01_Inbox" && !["claude", "chatgpt", "deepseek", "gemini", "grok", "perplexity", "groq", "local"].includes(agent)) {
    throw new Error("Unbekannter Agent.");
  }
  if (privateContent(title) || privateContent(content)) {
    throw new Error("Private Inhalte bitte direkt in Obsidian unter 80_Private speichern.");
  }
  if (args.filename !== undefined) {
    const f = args.filename;
    if (typeof f !== "string" || !/^[^/\\]+\.md$/i.test(f) || segments(f).length !== 1) {
      throw new Error("filename muss ein einfacher Markdown-Dateiname ohne Ordner sein.");
    }
  }
  const id = new Date().toISOString().slice(0, 10) + "-" +
    (title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "notiz") +
    "-" + randomUUID().slice(0, 8);
  const filename = typeof args.filename === "string" ? args.filename : id + ".md";

  const dirPath = path.join(vaultRoot, folder);
  try { await fs.mkdir(dirPath); }
  catch (e: any) { if (e?.code !== "EEXIST") throw e; }
  const dir = await resolveSafe([folder]);
  if (!(await fs.stat(dir)).isDirectory()) throw new Error(folder + " ist kein Ordner.");

  const meta: Record<string, unknown> = {
    type: folder === "01_Inbox" ? "task" : "run",
    id,
    status: folder === "01_Inbox" ? "queued" : "review",
    agent,
    isPrivate: false,
    created: new Date().toISOString(),
    project: "[[20_Projects/Obsidian-KI-Zentrale]]",
    tags: [folder === "01_Inbox" ? "auftrag" : "ergebnis"],
  };
  if (args.task !== undefined && folder === "30_Runs") {
    const taskParts = segments(args.task);
    if (taskParts[0] !== "01_Inbox") throw new Error("task muss auf eine Notiz in 01_Inbox verweisen.");
    await readNote(taskParts);
    if (/[\[\]#|^]/.test(String(args.task))) throw new Error("Ungültiger Aufgabenpfad.");
    meta.task = "[[" + taskParts.join("/").replace(/\.md$/i, "") + "]]";
  }
  const front = Object.entries(meta).map(([k, v]) => k + ": " + JSON.stringify(v)).join("\n");
  const data = "---\n" + front + "\n---\n# " + title + "\n\n" + content + "\n";
  await fs.writeFile(path.join(dir, filename), data, { encoding: "utf8", flag: "wx" });
  return { path: folder + "/" + filename, status: meta.status };
}

const objectSchema = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false });

const writeProps = {
  title: { type: "string", description: "Titel der neuen Notiz." },
  content: { type: "string", description: "Markdown-Inhalt." },
  agent: { type: "string", description: "Agent-ID, z. B. claude oder groq." },
  filename: { type: "string", description: "Optionaler einfacher .md-Dateiname. Bestehende Dateien werden nie überschrieben." },
};

const tools = [
  {
    name: "read",
    description: "Liest eine nicht private Markdown-Notiz aus dem Vault. Ohne path werden verfügbare Notizen aufgelistet, optional gefiltert nach folder.",
    inputSchema: objectSchema({
      path: { type: "string", description: "Relativer Pfad zu einer .md-Notiz." },
      folder: { type: "string", description: "Ordner zum Auflisten, wenn path fehlt." },
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: "inbox",
    description: "Listet Aufträge in 01_Inbox (action=list) oder legt dort einen neuen Auftrag mit status queued an (action=create). Der Auftrag wird nicht automatisch ausgeführt.",
    inputSchema: objectSchema({
      action: { type: "string", enum: ["list", "create"] },
      ...writeProps,
    }, ["action"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "write_run",
    description: "Erstellt ein neues Ergebnis ausschließlich in 30_Runs mit status review. Überschreibt keine Dateien.",
    inputSchema: objectSchema({
      ...writeProps,
      task: { type: "string", description: "Optionaler relativer Pfad zum zugehörigen Auftrag in 01_Inbox." },
    }, ["title", "content"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

async function callTool(name: unknown, args: Record<string, unknown>): Promise<unknown> {
  const tool = tools.find(t => t.name === name);
  if (!tool) throw new Error("Unbekanntes Werkzeug.");
  for (const k of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, k)) throw new Error("Unbekanntes Argument: " + k);
  }
  if (name === "read") {
    if (args.path !== undefined) {
      const parts = segments(args.path);
      return { path: parts.join("/"), content: await readNote(parts) };
    }
    return { files: await listNotes(args.folder), limit: 500 };
  }
  if (name === "inbox") {
    if (args.action === "list") return { files: await listNotes("01_Inbox"), limit: 500 };
    if (args.action === "create") return await createIn("01_Inbox", args);
    throw new Error("action muss list oder create sein.");
  }
  if (name === "write_run") return await createIn("30_Runs", args);
  throw new Error("Unbekanntes Werkzeug.");
}

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(line: string): Promise<void> {
  if (!line.trim()) return;
  let req: any;
  try { req = JSON.parse(line); }
  catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  if (!req || typeof req !== "object" || Array.isArray(req) || req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(req, "id")) return; // Benachrichtigungen
  const id = req.id;
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
  try {
    switch (req.method) {
      case "initialize": {
        const supported = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
        const requested = req.params?.protocolVersion;
        reply({
          protocolVersion: supported.includes(requested) ? requested : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "ki-zentrale-vault", version: "1.0.0" },
        });
        break;
      }
      case "ping": reply({}); break;
      case "tools/list": reply({ tools }); break;
      case "tools/call": {
        try {
          const args = req.params?.arguments ?? {};
          if (typeof args !== "object" || Array.isArray(args)) throw new Error("Ungültige Argumente.");
          const result = await callTool(req.params?.name, args);
          reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
        } catch (e) {
          reply({ isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] });
        }
        break;
      }
      default:
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) await handle(line);
