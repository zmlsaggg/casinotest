const { chromium: pw } = require("playwright-core");
(async () => {
  const browser = await pw.launch({ executablePath: "/tmp/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto("http://127.0.0.1:5173/", { waitUntil: "networkidle", timeout: 60000 });
  await page.fill("#slot-url", "sneket.net");
  await page.click(".scan-button");
  await page.waitForSelector(".score-explainer", { timeout: 120000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: "/tmp/report-sneket.png" });
  const data = await page.evaluate(() => ({
    score: document.querySelector(".score-panel strong")?.textContent,
    lifted: [...document.querySelectorAll(".explainer-col.lifted li")].map((li) => li.textContent?.trim()),
    missing: [...document.querySelectorAll(".explainer-col.missing li")].map((li) => li.textContent?.trim()),
    next: document.querySelector(".explainer-next")?.textContent?.trim(),
    verdict: document.querySelector(".verdict")?.textContent
  }));
  console.log(JSON.stringify(data, null, 1));
  await browser.close();
})();
