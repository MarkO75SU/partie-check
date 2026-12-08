import { expect, test } from "@playwright/test";

/* SEO-Dateien und Metadaten: muessen im Build erreichbar und korrekt sein. */

test("robots.txt und sitemap.xml werden ausgeliefert", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("Sitemap:");

  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  const xml = await sitemap.text();
  expect(xml).toContain("<urlset");
  expect(xml).toContain("https://partie-check.vercel.app/");
});

test("Google-Bestaetigungsdatei liegt im Wurzelverzeichnis", async ({ request }) => {
  const res = await request.get("/google211d83e26b790307.html");
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain("google-site-verification");
});

test("Metadaten: Canonical, Open Graph, JSON-LD, genau eine h1", async ({ page }) => {
  for (const path of ["/", "/app.html"]) {
    await page.goto(path);
    const meta = await page.evaluate(() => ({
      canonical: document.querySelector('link[rel="canonical"]')?.href || "",
      ogImage: document.querySelector('meta[property="og:image"]')?.content || "",
      ld: document.querySelector('script[type="application/ld+json"]')?.textContent || "",
      h1: document.querySelectorAll("h1").length,
      lang: document.documentElement.lang,
    }));
    expect(meta.canonical).toContain("partie-check.vercel.app");
    expect(meta.ogImage).toContain("og-image.png");
    expect(meta.ld).toContain("@context");
    expect(meta.h1, `${path}: genau eine h1`).toBe(1);
    expect(meta.lang).toBe("de");
  }
});

test("Manifest und Icons erreichbar", async ({ request }) => {
  for (const file of ["/manifest.webmanifest", "/favicon.svg", "/icon-192.png", "/og-image.png"]) {
    const res = await request.get(file);
    expect(res.status(), file).toBe(200);
  }
});
