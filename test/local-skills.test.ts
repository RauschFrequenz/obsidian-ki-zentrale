import {
  LOCAL_NPU_SKILLS,
  buildLocalSkillPrompt,
  getLocalSkill,
  selectLocalSkillRoute,
} from "../src/local-skills";

let failures = 0;
let passed = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : ""));
  if (cond) passed++; else failures++;
}

check("LOCAL_NPU_SKILLS enthält genau 3 Skills", LOCAL_NPU_SKILLS.length === 3);
check("getLocalSkill findet daily-briefing, note-triage und topic-chat-update",
  getLocalSkill("daily-briefing").readOnly === true &&
  getLocalSkill("note-triage").readOnly === false &&
  getLocalSkill("topic-chat-update").needsActiveNote === true);

let unknownThrew = false;
try { getLocalSkill("does-not-exist" as any); } catch { unknownThrew = true; }
check("getLocalSkill wirft bei unbekannter ID", unknownThrew);

const pBrief = buildLocalSkillPrompt("daily-briefing", { todayIso: "2027-01-01" });
check("daily-briefing Prompt liest Start.md, sucht - [ ] und verbietet Schreib-Tools",
  pBrief.includes("2027-01-01") &&
  pBrief.includes("Start.md") &&
  pBrief.includes("search_notes") &&
  pBrief.includes("- [ ]") &&
  /KEINE Schreib-Tools/i.test(pBrief));

const pTriage = buildLocalSkillPrompt("note-triage", { todayIso: "2027-01-01" });
check("note-triage Prompt scannt Inbox/Notizen und nutzt Freigabe-Karten",
  pTriage.includes("list_notes") &&
  pTriage.includes("read_note") &&
  pTriage.includes("Inbox.md") &&
  pTriage.includes("update_note") &&
  pTriage.includes("Übernehmen"));

const pChat = buildLocalSkillPrompt("topic-chat-update", { activeNotePath: "DJ-Studio.md", todayIso: "2027-01-01" });
check("topic-chat-update Prompt respektiert 1 Thema = 1 Chat und nutzt append_note auf Chats/",
  pChat.includes("DJ-Studio.md") &&
  pChat.includes("Chats") &&
  pChat.includes("1 Thema = 1 Chat") &&
  pChat.includes("append_note") &&
  /KEINEN neuen doppelten Themen-Chat/i.test(pChat));

check("selectLocalSkillRoute nutzt local-npu wenn NPU aktiv",
  selectLocalSkillRoute({ npuEnabled: true, executionMode: "direct", isMobile: true }) === "local-npu" &&
  selectLocalSkillRoute({ npuEnabled: true, executionMode: "auto", isMobile: false }) === "local-npu");
check("selectLocalSkillRoute blockiert auf Handy/Direktmodus ohne NPU (kein Cloud-Leak)",
  selectLocalSkillRoute({ npuEnabled: false, executionMode: "direct", isMobile: false }) === "blocked" &&
  selectLocalSkillRoute({ npuEnabled: false, executionMode: "auto", isMobile: true }) === "blocked");
check("selectLocalSkillRoute erlaubt am PC im Auto/Router-Modus router-local",
  selectLocalSkillRoute({ npuEnabled: false, executionMode: "auto", isMobile: false }) === "router-local");

console.log("\nlocal-skills.test: " + passed + " bestanden, " + failures + " fehlgeschlagen");
if (failures > 0) process.exit(1);
