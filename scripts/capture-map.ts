// Renders the sample estate map in light and dark for the README. Sample data only, never an account.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { startMapServer } from "../src/map/server.js";
import { loadConfig } from "../src/config.js";

const out = new URL("../assets/map/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const h = await startMapServer(loadConfig({}, {}), { demo: true, port: 43470 });
const browser = await chromium.launch();
try {
  for (const theme of ["light", "dark"] as const) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2, colorScheme: theme });
    await page.addInitScript((t) => {
      localStorage.setItem("ovhmap-theme", t);
      localStorage.setItem("ovhmap-notice:sample", "1");
    }, theme);
    await page.goto(h.url, { waitUntil: "networkidle" });
    await page.waitForSelector(".react-flow__node", { timeout: 20000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}estate-map-${theme}.png` });
    await page.close();
  }
} finally {
  await browser.close();
  await h.close();
}
process.stdout.write(`saved ${out}estate-map-light.png and estate-map-dark.png\n`);
