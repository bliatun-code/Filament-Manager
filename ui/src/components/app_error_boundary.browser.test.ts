import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";

const ORIGIN = "http://filament-manager.test";

// Runs the real main.tsx and App.tsx. Only the lazy pages and banners are
// replaced, so the test covers where the boundaries sit in the app.
const pageStubs: Record<string, string> = {
  dashboard: `export default () => <h1>Dashboard works</h1>;`,
  inventory: `export default () => <h1>Inventory works</h1>;`,
  printers: `export default () => <h1>Printers works</h1>;`,
  projects: `export default () => <h1>Projects works</h1>;`,
  statistics: `export default () => { throw new Error("statistics render failed"); };`,
  settings: `throw new Error("settings module failed");`,
};

async function buildApp({ failRoot = false } = {}) {
  const requireFromUi = createRequire(new URL("../../package.json", import.meta.url));
  const [{ build }, { default: react }] = await Promise.all([
    import(pathToFileURL(requireFromUi.resolve("vite")).href),
    import(pathToFileURL(requireFromUi.resolve("@vitejs/plugin-react")).href),
  ]);
  const stubs = new Map<string, string>(
    Object.entries(pageStubs).map(([page, source]) => [`./pages/${page}`, source]),
  );
  stubs.set("./components/plate_reminder_banner", `throw new Error("banner module failed");`);
  if (failRoot) {
    stubs.set("./components/quick_actions", `export const QuickActions = () => { throw new Error("shell failed"); };`);
  }
  const prefix = "\0app-error-boundary:";
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)),
    configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    logLevel: "error",
    plugins: [
      {
        name: "app-error-boundary-stubs",
        enforce: "pre",
        resolveId: (id: string, importer?: string) =>
          importer?.replaceAll("\\", "/").endsWith("/src/App.tsx") && stubs.has(id) ? `${prefix}${id}.jsx` : null,
        load: (id: string) =>
          id.startsWith(prefix)
            ? `import React from "react";\n${stubs.get(id.slice(prefix.length, -".jsx".length))}`
            : null,
      },
      react(),
    ],
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      rolldownOptions: { input: fileURLToPath(new URL("../main.tsx", import.meta.url)) },
    },
  });
  const files = new Map<string, string | Uint8Array>();
  let entry = "";
  for (const file of (Array.isArray(result) ? result : [result]).flatMap((item) => item.output)) {
    files.set(`/${file.fileName}`, file.type === "chunk" ? file.code : file.source);
    if (file.type === "chunk" && file.isEntry) {
      entry = `/${file.fileName}`;
    }
  }
  assert.ok(entry);
  return { entry, files };
}

async function openApp(page: Page, { entry, files }: Awaited<ReturnType<typeof buildApp>>) {
  page.setDefaultTimeout(6000);
  let documentLoads = 0;
  await page.route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") {
      documentLoads += 1;
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
      });
    }
    const body = files.get(pathname);
    if (body === undefined) {
      return route.fulfill({ status: 404 });
    }
    const contentType = pathname.endsWith(".js")
      ? "text/javascript"
      : pathname.endsWith(".css")
        ? "text/css"
        : pathname.endsWith(".svg")
          ? "image/svg+xml"
          : "application/octet-stream";
    return route.fulfill({ contentType, body: typeof body === "string" ? body : Buffer.from(body) });
  });
  await page.goto(`${ORIGIN}/`);
  return () => documentLoads;
}

test("a failing page keeps the app usable and offers a reload", async (context) => {
  const [app, brokenShell, browser] = await Promise.all([
    buildApp(),
    buildApp({ failRoot: true }),
    chromium.launch({ headless: true }),
  ]);
  try {
    for (const [name, nav] of [
      ["a render error", "Statistics"],
      ["a page module that fails to load", "Settings"],
    ]) {
      await context.test(`${name} stays inside the page area`, async () => {
        const page = await browser.newPage({ locale: "en-US" });
        try {
          const documentLoads = await openApp(page, app);
          // The plate reminder module fails here too and must stay silent.
          await page.getByRole("heading", { name: "Dashboard works" }).waitFor();
          assert.equal(await page.getByRole("alert").count(), 0);

          const navigation = page.getByRole("navigation");
          await navigation.getByRole("button", { name: nav, exact: true }).click();
          const alert = page.getByRole("main").getByRole("alert");
          await alert.getByText("Something went wrong. Try again.").waitFor();

          await navigation.getByRole("button", { name: "Printers", exact: true }).click();
          await page.getByRole("heading", { name: "Printers works" }).waitFor();
          assert.equal(await page.getByRole("alert").count(), 0);

          await navigation.getByRole("button", { name: nav, exact: true }).click();
          assert.equal(documentLoads(), 1);
          await alert.getByRole("button", { name: "Refresh" }).click();
          await page.getByRole("heading", { name: "Dashboard works" }).waitFor();
          assert.equal(documentLoads(), 2);
        } finally {
          await page.close();
        }
      });
    }

    await context.test("an error outside the pages shows the notice instead of a blank window", async () => {
      const page = await browser.newPage({ locale: "nb-NO" });
      try {
        const documentLoads = await openApp(page, brokenShell);
        const alert = page.getByRole("alert");
        await alert.getByText("Noe gikk galt. Prøv igjen.").waitFor();
        await alert.getByRole("button", { name: "Oppdater" }).click();
        await page.waitForLoadState("load");
        await alert.waitFor();
        assert.equal(documentLoads(), 2);
      } finally {
        await page.close();
      }
    });
  } finally {
    await browser.close();
  }
});
