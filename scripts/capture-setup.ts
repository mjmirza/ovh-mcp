// Captures the PUBLIC OVHcloud pages a first-time user meets, in a fresh browser with no login,
// so no account, key, or e-mail can appear. Run after any change to those pages.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const out = new URL("../assets/setup/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
// Each clip leaves out the OVHcloud logo, which its trademark policy reserves (see docs/CREDITS.md).
const shots: Array<[string, string, { x: number; y: number; width: number; height: number }]> = [
  ["01-create-token.png", "https://eu.api.ovh.com/createToken/?GET=/*&POST=/*&PUT=/*", { x: 0, y: 220, width: 820, height: 480 }],
  ["02-api-console.png", "https://eu.api.ovh.com/console/", { x: 0, y: 120, width: 1280, height: 620 }],
];
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, locale: "en-GB", colorScheme: "light" });
  for (const [file, url, clip] of shots) {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: out + file, clip });
    process.stdout.write(`${file} <- ${page.url()}\n`);
    await page.close();
  }
} finally {
  await browser.close();
}
