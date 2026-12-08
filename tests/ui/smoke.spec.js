import { expect, test } from "@playwright/test";

/* Startseite und App: Struktur, Navigation, keine JS-Fehler. Ohne Datenbestand. */

function collectErrors(page) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

test("Startseite: Kernaussage, CTA, kein JS-Fehler", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/");

  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toContainText("warum du nicht besser wirst");
  await expect(page.locator('a[href="/app.html"]').first()).toBeVisible();
  await expect(page.locator(".scale-row")).toHaveCount(3);
  expect(errors).toEqual([]);
});

test("App: laedt und zeigt alle Tabs", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/app.html");

  await expect(page.locator(".tab")).toHaveCount(9);
  await expect(page.locator("#tab-dashboard")).toHaveClass(/active/);
  await expect(page.locator("#onboarding")).toBeVisible();
  expect(errors).toEqual([]);
});

test("App: jeder Tab schaltet ohne Fehler", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/app.html");

  for (const name of ["training", "vergleich", "partien", "elo", "engine", "settings", "faq", "methodik", "dashboard"]) {
    await page.locator(`.tab[data-tab="${name}"]`).click();
    await expect(page.locator(`#tab-${name}`)).toHaveClass(/active/);
    await expect(page.locator(`#tab-${name}`)).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("FAQ: Eintraege vorhanden und aufklappbar", async ({ page }) => {
  await page.goto("/app.html#faq");

  const items = page.locator("#tab-faq .faq-item");
  await expect(items).toHaveCount(35);

  const first = items.first();
  await first.locator("summary").click();
  await expect(first).toHaveAttribute("open", "");
});

test("Rechtliches: Anker springen zum richtigen Abschnitt", async ({ page }) => {
  for (const [hash, id] of [["#impressum", "impressum"], ["#datenschutz", "datenschutz"], ["#credits", "credits"]]) {
    await page.goto(`/app.html${hash}`);
    await expect(page.locator("#tab-legal")).toHaveClass(/active/);
    // Aktivieren und Scrollen laufen asynchron (80 ms + sanftes Scrollen).
    await page.waitForTimeout(1200);
    const visible = await page.evaluate((anchor) => {
      const el = document.getElementById(anchor);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.top < window.innerHeight && r.bottom > 0;
    }, id);
    expect(visible, `${hash} sichtbar`).toBe(true);
  }
});

test("Einstellungen: Nutzername bleibt nach Neuladen erhalten", async ({ page }) => {
  await page.goto("/app.html#settings");
  await page.fill("#set-username", "testnutzer");
  await page.click("#btn-save-settings");
  await page.waitForTimeout(1200);

  await page.reload();
  await page.waitForTimeout(1500);
  await expect(page.locator("#set-username")).toHaveValue("testnutzer");
});
