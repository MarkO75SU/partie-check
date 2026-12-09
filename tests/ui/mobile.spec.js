import { expect, test } from "@playwright/test";

/* Smartphone-Layout: wenig Kopfbereich, eine Tab-Zeile, Karten statt gequetschter Tabellen. */

const PHONE = { width: 390, height: 844 };

test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

test("Mobil: Kopfbereich bleibt klein und die Tabs sind eine Zeile", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/app.html");

  const chrome = await page.evaluate(() => {
    const h = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().height);
    return { topbar: h(".topbar"), notice: h(".notice"), tabs: h(".tabs") };
  });

  // Vorher: 151 + 134 + 141 = 426 px. Jetzt deutlich unter 200 px.
  expect(chrome.tabs, "Tab-Leiste einzeilig").toBeLessThan(60);
  expect(chrome.topbar + chrome.notice + chrome.tabs).toBeLessThan(200);

  // Alle neun Tabs bleiben erreichbar (Leiste ist wischbar, nicht abgeschnitten).
  await expect(page.locator(".tab")).toHaveCount(9);
  const scrollable = await page.evaluate(() => {
    const el = document.querySelector(".tabs");
    return el.scrollWidth > el.clientWidth;
  });
  expect(scrollable, "Leiste seitlich wischbar").toBe(true);

  // Aktiver Tab wird beim Wechsel eingeblendet.
  await page.locator('.tab[data-tab="faq"]').click();
  await expect(page.locator("#tab-faq")).toHaveClass(/active/);
  await page.waitForTimeout(400);
  const visible = await page.evaluate(() => {
    const el = document.querySelector('.tab[data-tab="faq"]');
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth + 1;
  });
  expect(visible, "FAQ-Tab sichtbar").toBe(true);

  expect(errors).toEqual([]);
});

test("Mobil: Kennzahlen stehen zu zweit nebeneinander", async ({ page }) => {
  await page.goto("/app.html");
  const cols = await page.evaluate(() =>
    getComputedStyle(document.querySelector(".cards")).gridTemplateColumns.split(" ").length);
  expect(cols).toBe(2);
});

test("Mobil: Partientabelle wird zur Karte, nichts wird abgeschnitten", async ({ page }) => {
  await page.goto("/app.html#partien");
  await page.waitForTimeout(1200);

  const layout = await page.evaluate(() => {
    const table = document.querySelector("#g-table");
    const head = table.querySelector("thead");
    const row = table.querySelector("tbody tr");
    return {
      theadHidden: getComputedStyle(head).display === "none",
      rowDisplay: row ? getComputedStyle(row).display : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

  expect(layout.theadHidden, "Kopfzeile auf dem Telefon ausgeblendet").toBe(true);
  expect(layout.rowDisplay, "Zeile als Karte").toBe("grid");
  expect(layout.overflow, "kein waagerechtes Scrollen der Seite").toBeLessThanOrEqual(0);
});
