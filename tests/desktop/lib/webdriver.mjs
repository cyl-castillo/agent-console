// Minimal W3C WebDriver client for the desktop suite. No dependencies: fetch
// against tauri-driver, which proxies to WebKitWebDriver. Elements are found
// by role and accessible name wherever the app exposes them, so a check reads
// like what a person (or a screen reader) would look for.

import { writeFile } from "node:fs/promises";

const ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";

/// WebDriver key codes for `press()` chords and `type()`.
export const Key = {
  Control: "",
  Shift: "",
  Alt: "",
  Enter: "",
  Escape: "",
  Tab: "",
  ArrowDown: "",
  ArrowUp: "",
  Backspace: "",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/// Runs in the page. Returns the visible elements with `role` whose
/// accessible name matches `name` (a string is compared whole, after
/// whitespace is collapsed; `{ re, flags }` is a regular expression; null
/// matches any name), under `root` or the document.
///
/// The name is a practical subset of the accname algorithm: aria-labelledby,
/// aria-label, a field's <label> or placeholder, the element's own text, then
/// title. Enough for this app; not a general implementation.
function queryByRole(role, name, root) {
  const IMPLICIT = {
    button: "button,summary,input[type=button],input[type=submit]",
    link: "a[href]",
    navigation: "nav",
    main: "main",
    heading: "h1,h2,h3,h4,h5,h6",
    textbox: "input:not([type]),input[type=text],input[type=search],textarea",
    dialog: "dialog",
    list: "ul,ol",
    listitem: "li",
    region: "section[aria-label],section[aria-labelledby]",
    complementary: "aside",
  };
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const accName = (el) => {
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const text = by
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((n) => n.textContent)
        .join(" ");
      if (clean(text)) return clean(text);
    }
    const label = el.getAttribute("aria-label");
    if (clean(label)) return clean(label);
    if (el.matches("input,textarea,select")) {
      if (el.labels && el.labels.length) return clean(el.labels[0].textContent);
      return clean(el.getAttribute("placeholder")) || clean(el.getAttribute("title"));
    }
    return clean(el.textContent) || clean(el.getAttribute("title"));
  };
  const visible = (el) => {
    if (el.closest("[aria-hidden=true],[inert]")) return false;
    if (el.getClientRects().length === 0) return false;
    return getComputedStyle(el).visibility !== "hidden";
  };
  const matcher =
    name === null || name === undefined
      ? () => true
      : typeof name === "string"
        ? (n) => n === clean(name)
        : (n) => new RegExp(name.re, name.flags || "").test(n);
  const scope = root || document;
  const selector = [`[role="${role}"]`, IMPLICIT[role]].filter(Boolean).join(",");
  return Array.from(scope.querySelectorAll(selector)).filter((el) => {
    const explicit = el.getAttribute("role");
    if (explicit && explicit !== role) return false;
    return visible(el) && matcher(accName(el));
  });
}

const QUERY_BY_ROLE = `return (${queryByRole.toString()}).apply(null, arguments)`;

const describeName = (name) =>
  name === null || name === undefined
    ? ""
    : typeof name === "string"
      ? ` "${name}"`
      : ` /${name.re}/${name.flags ?? ""}`;

/// A RegExp cannot cross the WebDriver wire; send its source.
const wireName = (name) =>
  name instanceof RegExp ? { re: name.source, flags: name.flags } : (name ?? null);

export class WebDriverError extends Error {}

class Element {
  constructor(driver, id, label) {
    this.driver = driver;
    this.id = id;
    this.label = label;
  }
  toJSON() {
    return { [ELEMENT_KEY]: this.id };
  }
  path(rest) {
    return `/element/${this.id}${rest}`;
  }
  click() {
    return this.driver.call("POST", this.path("/click"), {});
  }
  text() {
    return this.driver.call("GET", this.path("/text"));
  }
  attr(name) {
    return this.driver.call("GET", this.path(`/attribute/${encodeURIComponent(name)}`));
  }
  displayed() {
    return this.driver.call("GET", this.path("/displayed"));
  }
  /// Types into the element with real key events (React's onChange fires).
  type(text) {
    return this.driver.call("POST", this.path("/value"), { text });
  }
  focus() {
    return this.driver.exec("arguments[0].focus()", this);
  }
  byRole(role, name, opts = {}) {
    return this.driver.byRole(role, name, { ...opts, within: this });
  }
  queryRole(role, name) {
    return this.driver.queryRole(role, name, this);
  }
}

export class Driver {
  constructor(base, sessionId) {
    this.base = base;
    this.sessionId = sessionId;
  }

  /// Waits for the driver to answer, then opens a session on `application`.
  /// Both waits end: an application that starts and never shows a window
  /// leaves the session request unanswered for as long as it is let.
  static async start({ base, application, readyTimeoutMs = 15000, sessionTimeoutMs = 60000 }) {
    const deadline = Date.now() + readyTimeoutMs;
    for (;;) {
      try {
        await fetch(`${base}/status`, { signal: AbortSignal.timeout(2000) });
        break;
      } catch (err) {
        if (Date.now() > deadline) {
          throw new WebDriverError(`tauri-driver did not answer at ${base}: ${err.message}`);
        }
        await sleep(150);
      }
    }
    let res;
    let body;
    try {
      res = await fetch(`${base}/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          capabilities: {
            alwaysMatch: { browserName: "wry", "tauri:options": { application } },
          },
        }),
        signal: AbortSignal.timeout(sessionTimeoutMs),
      });
      body = await res.json();
    } catch (err) {
      if (err?.name === "TimeoutError") {
        throw new WebDriverError(
          `the application did not open a session in ${sessionTimeoutMs} ms (it started and showed no window, or never started)`,
        );
      }
      throw new WebDriverError(`could not open a session: ${err.message}`);
    }
    if (!res.ok) {
      throw new WebDriverError(`could not open a session: ${JSON.stringify(body.value ?? body)}`);
    }
    return new Driver(base, body.value.sessionId);
  }

  async call(method, path, body) {
    const res = await fetch(`${this.base}/session/${this.sessionId}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const v = json.value ?? {};
      throw new WebDriverError(`${method} ${path}: ${v.error ?? res.status} ${v.message ?? ""}`);
    }
    return json.value;
  }

  wrap(value, label) {
    if (Array.isArray(value)) return value.map((v) => this.wrap(v, label));
    if (value && typeof value === "object" && ELEMENT_KEY in value) {
      return new Element(this, value[ELEMENT_KEY], label);
    }
    return value;
  }

  /// Runs `script` in the page (a function body; `arguments` holds `args`).
  async exec(script, ...args) {
    return this.wrap(await this.call("POST", "/execute/sync", { script, args }));
  }

  title() {
    return this.call("GET", "/title");
  }

  url() {
    return this.call("GET", "/url");
  }

  /// Polls `fn` until it returns something truthy and returns that; throws
  /// with `what` in the message when `timeoutMs` passes first.
  /// An error of the class `stopOn` thrown by `fn` ends the wait at once.
  async waitFor(fn, { timeoutMs = 8000, what = "condition", intervalMs = 120, stopOn } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    for (;;) {
      try {
        const value = await fn();
        if (value) return value;
        lastError = null;
      } catch (err) {
        if (stopOn && err instanceof stopOn) throw err;
        lastError = err;
      }
      if (Date.now() > deadline) {
        const detail = lastError ? ` (last error: ${lastError.message})` : "";
        throw new WebDriverError(`timed out after ${timeoutMs} ms waiting for ${what}${detail}`);
      }
      await sleep(intervalMs);
    }
  }

  /// Visible elements with this role and accessible name, right now.
  async queryRole(role, name, within) {
    const found = await this.exec(QUERY_BY_ROLE, role, wireName(name), within ?? null);
    return found.map((el) => {
      el.label = `${role}${describeName(wireName(name))}`;
      return el;
    });
  }

  /// The first visible element with this role and name; waits for it.
  async byRole(role, name, { within, timeoutMs = 8000 } = {}) {
    const what = `${role}${describeName(wireName(name))}`;
    const found = await this.waitFor(
      async () => {
        const all = await this.queryRole(role, name, within);
        return all.length > 0 ? all : null;
      },
      { timeoutMs, what },
    );
    return found[0];
  }

  /// Waits until no visible element has this role and name.
  async gone(role, name, { within, timeoutMs = 8000 } = {}) {
    const what = `${role}${describeName(wireName(name))} to go away`;
    await this.waitFor(async () => (await this.queryRole(role, name, within)).length === 0, {
      timeoutMs,
      what,
    });
  }

  /// CSS lookup, for the few places the app exposes no role or name.
  async css(selector, { timeoutMs = 8000 } = {}) {
    const value = await this.waitFor(
      () => this.call("POST", "/element", { using: "css selector", value: selector }),
      { timeoutMs, what: `element ${selector}` },
    );
    return this.wrap(value, selector);
  }

  async cssAll(selector) {
    const value = await this.call("POST", "/elements", { using: "css selector", value: selector });
    return this.wrap(value, selector);
  }

  /// Presses a chord: every key goes down in order and comes up in reverse,
  /// e.g. `press(Key.Control, "p")`. Sent to whatever has focus.
  async press(...keys) {
    const actions = [
      ...keys.map((value) => ({ type: "keyDown", value })),
      ...[...keys].reverse().map((value) => ({ type: "keyUp", value })),
    ];
    await this.call("POST", "/actions", {
      actions: [{ type: "key", id: "keyboard", actions }],
    });
    await this.call("DELETE", "/actions");
  }

  /// Drags with the mouse: pressed at the centre of `element`, moved by
  /// (dx, dy) in `steps` moves, released. Pointer actions, so the page gets
  /// the pointer events a hand on the mouse gives it.
  async dragBy(element, dx, dy, { steps = 6 } = {}) {
    const moves = [];
    for (let i = 1; i <= steps; i += 1) {
      moves.push({
        type: "pointerMove",
        duration: 40,
        origin: "pointer",
        x: Math.round((dx * i) / steps) - Math.round((dx * (i - 1)) / steps),
        y: Math.round((dy * i) / steps) - Math.round((dy * (i - 1)) / steps),
      });
    }
    await this.call("POST", "/actions", {
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", duration: 0, origin: element.toJSON(), x: 0, y: 0 },
            { type: "pointerDown", button: 0 },
            { type: "pause", duration: 60 },
            ...moves,
            { type: "pause", duration: 60 },
            { type: "pointerUp", button: 0 },
          ],
        },
      ],
    });
    await this.call("DELETE", "/actions");
  }

  /// Moves the mouse over the centre of `element` (plus an offset) and
  /// leaves it there: what `:hover` answers to. No button is pressed.
  async hover(element, { dx = 0, dy = 0 } = {}) {
    await this.call("POST", "/actions", {
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", duration: 0, origin: element.toJSON(), x: dx, y: dy },
            { type: "pause", duration: 80 },
          ],
        },
      ],
    });
  }

  /// Asks for a window of this size and returns the size it got. Under a
  /// bare virtual display there may be no window manager to grant it.
  async resizeWindow(width, height) {
    try {
      await this.call("POST", "/window/rect", { x: 0, y: 0, width, height });
    } catch {
      /* reported by the caller through what the window measures */
    }
    return this.exec("return { width: window.innerWidth, height: window.innerHeight };");
  }

  async screenshot(path) {
    const png = await this.call("GET", "/screenshot");
    await writeFile(path, Buffer.from(png, "base64"));
    return path;
  }

  /// Ends the session; tauri-driver closes the application with it.
  async close() {
    await this.call("DELETE", "");
  }
}
