import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const [major, minor] = process.versions.node.split(".").map(Number);

if (major > 22 || (major === 22 && minor >= 18)) {
  const r = spawnSync("node", ["--test", "free-providers.test.ts"], {
    cwd: fileURLToPath(new URL("../router/", import.meta.url)),
    stdio: "inherit",
  });
  process.exit(r.status ?? 1);
} else {
  // Node 20 cannot execute TypeScript directly; bundle the same router tests.
  const outfile = fileURLToPath(new URL("../router/.ci-router.test.mjs", import.meta.url));
  try {
    const result = await build({
      absWorkingDir: root,
      entryPoints: ["router/free-providers.test.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      logLevel: "warning",
    });
    writeFileSync(outfile, result.outputFiles[0].contents);
    const r = spawnSync("node", ["--test", outfile], { cwd: root, stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  } finally {
    rmSync(outfile, { force: true });
  }
}
