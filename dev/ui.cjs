const { chromium } = require("playwright");

const [pairingUrl, screenshot, message] = process.argv.slice(2);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  });
  await page.goto(pairingUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(9000);
  const start = page.getByRole("button", { name: "Start", exact: true });
  if (await start.count()) {
    await start.click();
    await page.waitForTimeout(6000);
  }
  if (message) {
    await page.getByRole("textbox").first().click();
    await page.keyboard.type(message);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(Number(process.env.BERTH_UI_WAIT_MS ?? "30000"));
  }
  console.log("url", page.url().split("#")[0]);
  console.log("text", (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 1200));
  if (screenshot) await page.screenshot({ path: screenshot });
  await browser.close();
})();
