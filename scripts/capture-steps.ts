// Renders each setup step to a PNG for the README walk. The output comes from setup-steps.ts,
// which runs the real commands with demo keys, so no real account, key or ID is in any image.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { runSteps } from "./setup-steps.js";

const out = new URL("../assets/terminal/steps/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const steps = runSteps();
const browser = await chromium.launch();
try {
  for (const s of steps) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 200 }, deviceScaleFactor: 2 });
    await page.setContent(`<body style="margin:0;background:#f4f2ef;padding:24px;font-family:ui-monospace,Menlo,monospace">
<div style="background:#1c1a19;color:#eee8e2;border-radius:12px;padding:18px 22px;font-size:14px;line-height:1.55;white-space:pre">
<span style="color:#9a938c">$ </span>${esc(s.cmd)}
${esc(s.text.trimEnd())}</div></body>`);
    await page.locator("div").screenshot({ path: `${out}${s.file}.png` });
    await page.close();
  }
} finally {
  await browser.close();
}
process.stdout.write(`saved ${steps.length} step images in ${out}\n`);
