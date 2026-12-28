import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

import { t } from "./companion_i18n.js";
import { SELECTABLE_LOCALES, normalizeSelectableLocale } from "./supported_locales.js";

const source = await readFile(new URL("./companion_load_fallback.js", import.meta.url), "utf8");
const html = await readFile(new URL("./index.html", import.meta.url), "utf8");

function element(tagName) {
  return {
    tagName: tagName.toUpperCase(),
    children: [],
    attributes: {},
    listeners: {},
    get childElementCount() {
      return this.children.length;
    },
    append(...children) {
      this.children.push(...children);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
  };
}

function loadPage({ stored = null, languages = [], localStorage } = {}) {
  const root = element("div");
  const listeners = {};
  let reloads = 0;
  const window = {
    localStorage: localStorage ?? { getItem: (key) => (key === "bfm-companion-locale" ? stored : null) },
    location: { reload: () => { reloads += 1; } },
    addEventListener(name, listener, capture = false) {
      listeners[name] = { listener, capture };
    },
  };
  vm.runInNewContext(source, {
    window,
    navigator: { languages, language: languages[0] },
    document: { createElement: element, getElementById: (id) => (id === "app" ? root : null) },
  });
  return {
    root,
    listeners,
    reloads: () => reloads,
    failModule: () => listeners.error.listener({ target: { tagName: "SCRIPT", type: "module" } }),
    shown() {
      const card = root.children[0].children[0].children[0];
      const [copy, button] = card.children;
      return { card, button, texts: [copy.textContent, button.textContent] };
    },
  };
}

test("a module that fails to load leaves a message and a working retry", () => {
  const page = loadPage();
  assert.equal(page.root.childElementCount, 0);
  assert.equal(page.listeners.error.capture, true);

  page.failModule();
  assert.equal(page.shown().card.attributes.role, "alert");
  assert.deepEqual(page.shown().texts, ["Something went wrong. Try again.", "Refresh"]);
  page.shown().button.listeners.click();
  assert.equal(page.reloads(), 1);

  page.failModule();
  assert.equal(page.root.childElementCount, 1);
});

test("the fallback ignores other failed resources and a page that has rendered", () => {
  const page = loadPage();
  page.listeners.error.listener({ target: { tagName: "IMG" } });
  page.listeners.error.listener({ target: { tagName: "LINK", type: "" } });
  page.listeners.error.listener({ target: undefined });
  assert.equal(page.root.childElementCount, 0);

  const app = element("div");
  page.root.append(app);
  page.failModule();
  assert.deepEqual(page.root.children, [app]);
});

test("the fallback copy matches the catalogs and the app's language choice", () => {
  const expected = (locale) => [t(locale, "errors.internal"), t(locale, "shell.refresh")];
  const tags = SELECTABLE_LOCALES.flatMap(({ id, aliases }) => [id, ...aliases]);
  for (const tag of [...tags, "nb-NO", "de-AT", "zh-Hant-TW", "zh_TW", "en-GB"]) {
    const locale = normalizeSelectableLocale(tag);
    for (const options of [{ stored: tag, languages: ["en"] }, { languages: ["xx", tag] }]) {
      const page = loadPage(options);
      page.failModule();
      assert.deepEqual(page.shown().texts, expected(locale), tag);
    }
  }

  const blockedStorage = { getItem() { throw new Error("blocked"); } };
  const page = loadPage({ localStorage: blockedStorage, languages: ["pt-PT", "xx"] });
  page.failModule();
  assert.deepEqual(page.shown().texts, expected("en"));
});

test("the shell loads the fallback before the module graph without inline script", () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([^<]*)<\/script>/g)];
  assert.deepEqual(
    scripts.map(([, attributes, body]) => [attributes.trim(), body.trim()]),
    [
      ['src="/companion/companion_load_fallback.js"', ""],
      ['type="module" src="/companion/app.js"', ""],
    ],
  );
  assert.doesNotMatch(source, /\bimport\b\s*[("'{]/);
});
