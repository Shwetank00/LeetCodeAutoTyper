// MV3 Service Worker — Contest explicit + Code-tab select + upper-half focus + Monaco-assist typing

const tasks = new Map();
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "LC_START") {
        await startTask(msg);
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === "LC_STOP") {
        await stopTask(msg.tabId);
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: "Unknown message" });
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;
});
chrome.debugger.onDetach.addListener(({ tabId }) => tasks.delete(tabId));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evalInPage(tabId, func, args = []) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func,
    args,
  });
  return result;
}

/* ---------------- Page helpers (self-contained) ---------------- */

// Is this a /contest/ route?
function __isContest__() {
  try {
    return /\/contest\//.test(location.pathname);
  } catch {
    return false;
  }
}

// Click the "Code" tab if present (avoids focusing Testcase panel)
function __ensureCodeTab__() {
  function visible(el) {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.bottom > 0 &&
      r.right > 0 &&
      r.top < (innerHeight || 0) &&
      r.left < (innerWidth || 0)
    );
  }
  function hasText(el, rx) {
    const t = (el.innerText || el.textContent || "").trim();
    return rx.test(t);
  }
  const RX = /^code$/i;
  // common tab roles/selectors
  const cands = [
    ...document.querySelectorAll(
      '[role="tab"],[role="button"],button,div[aria-controls],a'
    ),
  ].filter((el) => visible(el) && hasText(el, RX));

  for (const el of cands) {
    // if it looks selected already, skip clicking
    const ariaSel = el.getAttribute && el.getAttribute("aria-selected");
    if (ariaSel === "true") return true;
    try {
      el.click();
      return true;
    } catch {}
  }

  // fallback: scan elements that *contain* the word Code (tab containers)
  const all = Array.from(document.querySelectorAll("*")).filter(visible);
  for (const el of all) {
    if (hasText(el, /\bCode\b/i)) {
      try {
        el.click();
        return true;
      } catch {}
    }
  }
  return false;
}

// Same-origin Monaco point (deep + shadow DOM); null if not reachable
function __getMonacoPoint__() {
  function qAllDeep(root, sel) {
    const out = [];
    const seen = new Set();
    (function walk(node) {
      if (!node || seen.has(node)) return;
      seen.add(node);
      try {
        if (node.querySelectorAll) out.push(...node.querySelectorAll(sel));
      } catch {}
      const tw = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
      while (tw.nextNode()) {
        const el = tw.currentNode;
        if (el.shadowRoot) walk(el.shadowRoot);
      }
      if (node.querySelectorAll) {
        node.querySelectorAll("iframe")?.forEach((f) => {
          try {
            if (f.contentDocument) walk(f.contentDocument);
          } catch {}
        });
      }
    })(root || document);
    return out;
  }
  const nodes = qAllDeep(document, ".monaco-editor,.view-lines");
  if (!nodes.length) return null;
  const ed = nodes.find((e) => e.classList.contains("view-lines")) || nodes[0];
  const r = ed.getBoundingClientRect();
  return { x: Math.round(r.left + 18), y: Math.round(r.top + 14) };
}

// Contest: find the *largest* visible iframe and return points in its UPPER band
function __contestUpperPoints__() {
  const frames = Array.from(document.querySelectorAll("iframe"))
    .map((f) => {
      const r = f.getBoundingClientRect();
      const vis =
        r.width > 200 &&
        r.height > 140 &&
        r.bottom > 0 &&
        r.right > 0 &&
        r.top < (innerHeight || document.documentElement.clientHeight) &&
        r.left < (innerWidth || document.documentElement.clientWidth);
      return { r, vis, area: Math.max(0, r.width * r.height) };
    })
    .filter((x) => x.vis)
    .sort((a, b) => b.area - a.area);

  if (!frames.length) return [];

  const r = frames[0].r;
  // Only TOP 45% to avoid Testcase (usually bottom)
  const top = r.top + Math.round(r.height * 0.12);
  const mid = r.top + Math.round(r.height * 0.22);
  const high = r.top + Math.round(r.height * 0.34);
  const ys = [top, mid, high];

  const xs = [
    Math.round(r.left + r.width * 0.62),
    Math.round(r.left + r.width * 0.72),
    Math.round(r.left + r.width * 0.82),
  ];

  const pts = [];
  for (const y of ys) for (const x of xs) pts.push({ x, y });
  return pts;
}

// Dense right-pane grid but CLIPPED to upper half
function __rightPaneUpperGrid__() {
  const vw = innerWidth || document.documentElement.clientWidth || 1200;
  const vh = innerHeight || document.documentElement.clientHeight || 800;
  const left = Math.round(vw * 0.58),
    right = Math.round(vw * 0.97);
  const top = Math.round(vh * 0.1),
    bottom = Math.round(vh * 0.52); // upper ~40%
  const cols = 5,
    rows = 4;
  const pts = [];
  for (let i = 0; i < rows; i++) {
    const y = Math.round(top + ((bottom - top) * (i + 0.5)) / rows);
    for (let j = 0; j < cols; j++) {
      const x = Math.round(left + ((right - left) * (j + 0.5)) / cols);
      pts.push({ x, y });
    }
  }
  return pts;
}

// Caret to top via Monaco if available
function __caretTop__() {
  function tryWin(win) {
    try {
      const m = win?.monaco?.editor;
      const list = m?.getEditors?.();
      const ed = list && list.length ? list[list.length - 1] : null;
      if (!ed) return false;
      ed.focus();
      ed.setPosition({ lineNumber: 1, column: 1 });
      ed.revealPositionInCenter({ lineNumber: 1, column: 1 });
      return true;
    } catch {
      return false;
    }
  }
  if (tryWin(window)) return true;
  for (const f of document.querySelectorAll("iframe")) {
    try {
      if (tryWin(f.contentWindow)) return true;
    } catch {}
  }
  return false;
}

// Format doc via Monaco if available
function __formatDoc__() {
  function tryWin(win) {
    try {
      const m = win?.monaco?.editor;
      const list = m?.getEditors?.();
      const ed = list && list.length ? list[list.length - 1] : null;
      const a =
        ed && ed.getAction && ed.getAction("editor.action.formatDocument");
      if (a) a.run();
      return !!a;
    } catch {
      return false;
    }
  }
  if (tryWin(window)) return true;
  for (const f of document.querySelectorAll("iframe")) {
    try {
      if (tryWin(f.contentWindow)) return true;
    } catch {}
  }
  return false;
}

/* ---------------- CDP helpers ---------------- */
async function attachDebugger(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    if (/already attached/i.test(e.message)) {
      try {
        await chrome.debugger.detach({ tabId });
      } catch {}
      await chrome.debugger.attach({ tabId }, "1.3");
    } else throw e;
  }
  await chrome.debugger.sendCommand({ tabId }, "Page.bringToFront");
}
async function detachDebugger(tabId) {
  try {
    await chrome.debugger.detach({ tabId });
  } catch {}
}
async function clickAt(tabId, x, y) {
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    clickCount: 1,
    pointerType: "mouse",
  });
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1,
    pointerType: "mouse",
  });
}
async function sendKey(tabId, key, code, vk, modifiers = 0) {
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
}
const ARROW_DOWN = (tabId) => sendKey(tabId, "ArrowDown", "ArrowDown", 40);
const ARROW_RIGHT = (tabId) => sendKey(tabId, "ArrowRight", "ArrowRight", 39);
const HOME_CTRL = (tabId) => sendKey(tabId, "Home", "Home", 36, 2);
async function insertAll(tabId, text) {
  await chrome.debugger.sendCommand({ tabId }, "Input.insertText", { text });
}
async function sendCharEdge(tabId, ch) {
  if (ch === "\r") ch = "\n";
  if (ch === "\n" || ch === "\t") return insertAll(tabId, ch);
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "char",
    text: ch,
    unmodifiedText: ch,
  });
}
async function typeChars(tabId, str, delay, abortRef, edgeMode) {
  for (let i = 0; i < str.length; i++) {
    if (abortRef.aborted) break;
    const ch = str[i] === "\r" ? "\n" : str[i];
    if (edgeMode) await sendCharEdge(tabId, ch);
    else await insertAll(tabId, ch);
    if (delay > 0) await sleep(delay);
  }
}
async function ENTER(tabId) {
  await insertAll(tabId, "\n");
}

/* ---------------- Monaco-assist cooperative typing ---------------- */
function sanitizePunctuation(s) {
  return s
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
}
async function typeCoop(tabId, code, delay, edgeMode, abortRef) {
  const lines = code.split("\n");
  const isCloseLine = (s) => /^\s*\}/.test(s);

  for (let i = 0; i < lines.length; i++) {
    if (abortRef.aborted) break;

    const raw = lines[i];
    const trimmedLeft = raw.replace(/^\s+/, ""); // let Monaco indent

    const m = trimmedLeft.match(/^\}(.*)$/); // closing brace line
    if (m) {
      await ARROW_DOWN(tabId); // go to Monaco's auto '}'
      await ARROW_RIGHT(tabId); // step over it
      const tail = m[1] || ""; // e.g., ";", " else {"
      if (tail) await typeChars(tabId, tail, delay, abortRef, edgeMode);
      if (i < lines.length - 1 && !isCloseLine(lines[i + 1]))
        await ENTER(tabId);
      continue;
    }

    if (trimmedLeft.length)
      await typeChars(tabId, trimmedLeft, delay, abortRef, edgeMode);
    if (i < lines.length - 1) {
      if (!isCloseLine(lines[i + 1])) await ENTER(tabId);
      // else: next is '}', we arrow into it next loop
    }
  }
}

/* ---------------- Focus strategies ---------------- */
async function focusNormal(tabId) {
  const monoPt = await evalInPage(tabId, __getMonacoPoint__);
  if (monoPt) {
    await clickAt(tabId, monoPt.x, monoPt.y);
    return true;
  }

  // clip to upper half to avoid testcase on normal pages too
  const grid = await evalInPage(tabId, __rightPaneUpperGrid__);
  for (const p of grid) {
    await clickAt(tabId, p.x, p.y);
    await sleep(60);
  }
  return true;
}

async function focusContest(tabId) {
  // Make sure "Code" tab is selected
  await evalInPage(tabId, __ensureCodeTab__);
  await sleep(150);

  // Try same-origin Monaco first
  const monoPt = await evalInPage(tabId, __getMonacoPoint__);
  if (monoPt) {
    await clickAt(tabId, monoPt.x, monoPt.y);
    return true;
  }

  // Then try upper-band points within the largest iframe (avoid bottom/Testcase)
  const pts = await evalInPage(tabId, __contestUpperPoints__);
  if (pts.length) {
    for (const p of pts) {
      await clickAt(tabId, p.x, p.y);
      await sleep(60);
    }
    return true;
  }

  // Final sweep: upper grid of right pane
  const grid = await evalInPage(tabId, __rightPaneUpperGrid__);
  for (const p of grid) {
    await clickAt(tabId, p.x, p.y);
    await sleep(60);
  }
  return true;
}

/* ---------------- Core task ---------------- */
async function startTask({
  tabId,
  code,
  delay,
  jumpTop,
  instant,
  edgeMode,
  sanitize,
}) {
  await stopTask(tabId);

  code = (code || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (sanitize) code = sanitizePunctuation(code);

  const isContest = await evalInPage(tabId, __isContest__);

  await attachDebugger(tabId);
  const abortRef = { aborted: false };
  tasks.set(tabId, { abort: abortRef });

  try {
    if (isContest) await focusContest(tabId);
    else await focusNormal(tabId);

    if (jumpTop) {
      const moved = await evalInPage(tabId, __caretTop__);
      if (!moved) await sendKey(tabId, "Home", "Home", 36, 2); // Ctrl+Home fallback
    }

    if (instant || delay === 0) {
      await insertAll(tabId, code); // Monaco assist still applies on paste
    } else {
      await typeCoop(
        tabId,
        code,
        Math.max(0, Number(delay) || 0),
        edgeMode,
        abortRef
      );
    }

    await evalInPage(tabId, __formatDoc__);
  } finally {
    await detachDebugger(tabId);
    tasks.delete(tabId);
  }
}

async function stopTask(tabId) {
  const t = tasks.get(tabId);
  if (t) {
    t.abort.aborted = true;
    await detachDebugger(tabId);
    tasks.delete(tabId);
  }
}
