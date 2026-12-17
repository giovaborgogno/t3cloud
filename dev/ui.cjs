const { chromium } = require("playwright");

const [credential, screenshot] = process.argv.slice(2);
const origin = process.env.BERTH_DEV_ORIGIN ?? "http://127.0.0.1:43919";

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  });
  await page.goto(`${origin}/pair#token=${credential}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(9000);
  const start = page.getByRole("button", { name: "Start", exact: true });
  if (await start.count()) {
    await start.click();
    await page.waitForTimeout(6000);
  }
  console.log("url", page.url().split("#")[0]);
  console.log("text", (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 700));
  if (screenshot) await page.screenshot({ path: screenshot });
  await browser.close();
})();
