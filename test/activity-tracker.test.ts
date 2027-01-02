import assert from "node:assert/strict";
import {
  ActivityTracker,
  formatClockTime,
  formatElapsed,
  sourceBadgeLabel,
  summarizeTaskTitle,
} from "../src/activity-tracker";

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log("PASS " + name);
    passed += 1;
  } catch (e) {
    console.error("FAIL " + name + ":", e);
    failed += 1;
  }
}

async function main() {
  await test("ActivityTracker verfolgt laufende NPU- und Chat-Prozesse und berechnet Stats", () => {
    const tracker = new ActivityTracker(10);
    let notifications = 0;
    const unsub = tracker.subscribe(() => { notifications += 1; });

    const id1 = tracker.start({ source: "local-npu", agent: "local-npu", via: "local-npu", title: "Notiz zusammenfassen", startedAt: 1000 });
    const id2 = tracker.start({ source: "multi-ai-chat", agent: "groq", via: "router", title: "Architektur-Frage", startedAt: 2000 });

    assert.equal(tracker.running().length, 2);
    assert.equal(tracker.running()[0].id, id2);
    const s1 = tracker.stats();
    assert.equal(s1.runningTotal, 2);
    assert.equal(s1.runningNpu, 1);
    assert.equal(s1.runningChat, 1);

    const done = tracker.finish(id1, { model: "qwen4-les-hexagon.gguf", finishedAt: 4500 });
    assert.ok(done);
    assert.equal(done.durationMs, 3500);
    assert.equal(done.model, "qwen4-les-hexagon.gguf");
    assert.equal(done.status, "done");

    const err = tracker.fail(id2, "Timeout", 5000);
    assert.ok(err);
    assert.equal(err.status, "error");
    assert.equal(err.durationMs, 3000);
    assert.equal(err.errorMessage, "Timeout");

    const s2 = tracker.stats();
    assert.equal(s2.runningTotal, 0);
    assert.equal(s2.completedTotal, 2);
    assert.equal(s2.completedNpu, 1);
    assert.equal(s2.completedChat, 1);
    assert.equal(s2.errorTotal, 1);
    assert.equal(notifications, 4);

    unsub();
    tracker.clearHistory();
    assert.equal(tracker.history().length, 0);
    assert.equal(notifications, 4);
  });

  await test("ActivityTracker begrenzt Verlauf und löscht bei clearHistory keine laufenden Tasks", () => {
    const tracker = new ActivityTracker(3);
    for (let i = 0; i < 5; i++) {
      const id = tracker.start({ source: "local-npu", agent: "local-npu", title: "Job " + i, startedAt: i * 100 });
      tracker.finish(id, { finishedAt: i * 100 + 50 });
    }
    assert.equal(tracker.history().length, 3);
    assert.equal(tracker.history()[0].title, "Job 4");

    const runningId = tracker.start({ source: "multi-ai-chat", agent: "auto", title: "Noch aktiv", startedAt: 9000 });
    tracker.clearHistory();
    assert.equal(tracker.history().length, 0);
    assert.equal(tracker.running().length, 1);
    assert.equal(tracker.running()[0].id, runningId);
  });

  await test("Format-Helfer formatieren Zeitdauer, Uhrzeit, Badges und Titel sauber", () => {
    assert.equal(formatElapsed(420), "0.4 s");
    assert.equal(formatElapsed(12340), "12.3 s");
    assert.equal(formatElapsed(74000), "1m 14s");
    assert.match(formatClockTime(Date.now()), /^\d{2}:\d{2}:\d{2}$/);
    assert.equal(sourceBadgeLabel("local-npu"), "🧠 NPU");
    assert.equal(sourceBadgeLabel("multi-ai-chat"), "💬 Chat");
    assert.equal(sourceBadgeLabel("skill"), "⚙️ Skill");
    assert.equal(sourceBadgeLabel("router"), "🌐 Router");
    assert.equal(summarizeTaskTitle("  Hallo\n\nWelt  "), "Hallo Welt");
    assert.equal(summarizeTaskTitle("a".repeat(20), 10).length, 10);
  });

  console.log("\nactivity-tracker.test: " + passed + " bestanden, " + failed + " fehlgeschlagen");
  if (failed > 0) process.exit(1);
}

void main();
