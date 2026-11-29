// Renders terminal output to PNG for the README. The audit runs on sample data and the doctor on
// a mocked API with demo keys, so no real account, key, or ID ever lands in an image.
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

const out = new URL("../assets/terminal/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const entry = new URL("../dist/index.js", import.meta.url).pathname;
const audit = execFileSync(process.execPath, [entry, "audit", "--demo"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
const doctor = execFileSync(process.execPath, ["--import", "tsx", new URL("./doctor-sample.ts", import.meta.url).pathname], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const browser = await chromium.launch();
try {
  for (const [name, cmd, text] of [["audit", "npx ovh-mcp audit --demo", audit], ["doctor", "npx ovh-mcp doctor", doctor]] as const) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 200 }, deviceScaleFactor: 2 });
    await page.setContent(`<body style="margin:0;background:#f4f2ef;padding:24px;font-family:ui-monospace,Menlo,monospace">
<div style="background:#1c1a19;color:#eee8e2;border-radius:12px;padding:18px 22px;font-size:14px;line-height:1.55;white-space:pre">
<span style="color:#9a938c">$ </span>${esc(cmd)}
${esc(text.trimEnd())}</div></body>`);
    await page.locator("div").screenshot({ path: `${out}${name}.png` });
    await page.close();
  }
} finally {
  await browser.close();
}
process.stdout.write(`saved ${out}audit.png and doctor.png\n`);
