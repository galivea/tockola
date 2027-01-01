/**
 * Real desktop E2E over CDP — the layer the browser-demo Playwright suite
 * cannot reach.
 *
 * Unit / Playwright suites run against `npm run dev` with `isTauri=false`,
 * so every `invoke()` returns in-memory demo data. The real WebView2 + IPC
 * serialization + capabilities + CSP + COM path is therefore invisible to a
 * green test. Several shipped defects (titlebar covered by a modal mask, tray
 * hiding the window, CSP disabled, publisher mismatch) were all caught by hand.
 *
 * This script boots the real desktop app via `tauri dev --config` with a
 * WebView2 remote debugging port and an isolated identifier (so it never
 * collides with a running instance's user-data-folder), connects over CDP,
 * and asserts the real runtime end to end. Strictly read-only: it never
 * creates, edits or deletes a task, and it terminates only the process tree
 * it launched itself.
 *
 * Must be launched from a clean Windows PATH (PowerShell, not Git Bash —
 * Git Bash's /usr/bin/link.exe hijacks MSVC link.exe during cargo build):
 *   pwsh -c "cd D:/workspace/tockola; node scripts/desktop-e2e.mjs"
 * Or via npm from PowerShell:
 *   npm run test:desktop
 *
 * Options:
 *   --port <n>     WebView2 CDP port (default: 9223)
 *   --timeout <ms> Startup timeout (default: 120000)
 */

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const port = Number(opt("port", "9223"));
const timeout = Number(opt("timeout", "120000"));

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cfg = JSON.stringify({
  identifier: "galivea.tockola.e2e",
  app: {
    windows: [{ label: "main", additionalBrowserArgs: `--remote-debugging-port=${port}` }],
  },
});
const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");
const child = spawn(process.execPath, [cli, "dev", "--config", cfg], {
  stdio: ["ignore", "pipe", "pipe"],
});
let buildLog = "";
child.stdout.on("data", (d) => (buildLog += d.toString()));
child.stderr.on("data", (d) => (buildLog += d.toString()));

async function waitForCdp() {
  const url = `http://127.0.0.1:${port}/json/version`;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`tauri dev exited early (${child.exitCode}):\n${buildLog.slice(-1500)}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await sleep(400);
  }
  throw new Error(`CDP port ${port} did not become ready within ${timeout}ms:\n${buildLog.slice(-1500)}`);
}

let browser;
try {
  console.log(`Booting real desktop app (CDP ${port}, isolated identifier)...`);
  await waitForCdp();
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const page = pages.find((p) => !p.url().startsWith("devtools")) ?? pages[0];
  if (!page) throw new Error("No desktop webview page found over CDP");

  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console.error: ${m.text()}`);
  });

  await page.locator(".wx-row").first().waitFor({ state: "visible", timeout: 30000 });
  console.log(`Connected: ${page.url()}\n`);

  // 1. Real runtime: window chrome on top (the mask-covers-titlebar defect).
  const hit = await page.evaluate(() => {
    const el = document.elementFromPoint(200, 12);
    return el?.closest(".titlebar") ? "titlebar" : (el?.className ?? "none");
  });
  check("titlebar receives pointer events at top edge", hit === "titlebar", hit);
  check("window control buttons present", (await page.locator('[data-testid="win-close"]').count()) === 1);

  // 2. Real data reached the UI through the COM command layer.
  const rows = await page.locator(".wx-row").count();
  check("real task list loaded via COM", rows > 0, `${rows} rows`);

  // 3. CSP + least-privilege capabilities: no policy or permission denials.
  const policyErrors = problems.filter((p) =>
    /Content Security Policy|Refused to|permission|not allowed|denied/i.test(p)
  );
  check("CSP and capabilities permit normal operation", policyErrors.length === 0, policyErrors.join(" | "));

  // 4. Open the editor page: the mask-covers-titlebar defect specifically
  // appeared on the new/edit page. Verify the chrome stays on top while the
  // full-screen editor dialog is open, and that the editor renders.
  await page.locator('[data-testid="create-task"]').click();
  await page.locator('[role="dialog"]').first().waitFor({ timeout: 10000 });
  const hitInEditor = await page.evaluate(() => {
    const el = document.elementFromPoint(200, 12);
    return el?.closest(".titlebar") ? "titlebar" : (el?.className ?? "none");
  });
  check("titlebar stays on top with editor open", hitInEditor === "titlebar", hitInEditor);
  check("editor identity section rendered", (await page.locator('[data-testid="edit-name"]').count()) === 1);
  check("editor settings section rendered", (await page.locator("#sec-settings").count()) === 1);
  await page.locator('[role="dialog"] .close').first().click();

  check("no uncaught runtime errors during the run", problems.length === 0, problems.join(" | "));
} finally {
  await browser?.close().catch(() => {});
  // Kill only the process tree we spawned (tauri dev -> cargo run -> exe ->
  // Vite). Never kill by process name, so a user's running instance is safe.
  try {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
}

console.log(`\n=== ${failed === 0 ? "ALL PASSED" : `${failed} FAILED`} ===`);
process.exit(failed ? 1 : 0);
