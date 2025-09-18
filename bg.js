// bg.js — MV3 Service Worker
// Robust LeetCode auto-typer (Chrome/Edge).
// - Runs in background (keeps going if popup closes)
// - Edge Keystroke Mode: reliable per-char typing in Edge
// - Disables Monaco smart features while typing to avoid extra braces/quotes
// - Optional sanitize of “smart” punctuation from chat/Docs
// - Auto-formats once after finishing

const tasks = new Map(); // tabId -> { abort }

// ===== Messaging =====
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
  return true; // async
});

chrome.debugger.onDetach.addListener(({ tabId }) => {
  tasks.delete(tabId);
});

// ===== Small utils =====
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

// Find a safe click point inside Monaco’s text area (page context)
function getEditorPoint() {
  const editor = document.querySelector(".monaco-editor");
  const lines = editor && (editor.querySelector(".view-lines") || editor);
  if (!lines) return null;
  const r = lines.getBoundingClientRect();
  return { x: Math.round(r.left + 18), y: Math.round(r.top + 14) };
}

// ===== Monaco controls (run in page) =====
function withMonacoEditor(fn) {
  const m = (window.monaco && window.monaco.editor) || null;
  if (!m) return null;
  let ed = null;
  if (typeof m.getEditors === "function") {
    const list = m.getEditors();
    if (list && list.length) ed = list[list.length - 1];
  }
  if (!ed) return null;
  return fn(ed, m);
}

function disableSmartTyping() {
  // Save current options; apply minimal-automation options
  return withMonacoEditor((ed) => {
    const prev = (ed.getRawOptions && ed.getRawOptions()) || {};
    const safe = {
      autoClosingBrackets: "never",
      autoClosingQuotes: "never",
      formatOnType: false,
      formatOnPaste: false,
      autoIndent: "none",
      suggestOnTriggerCharacters: false,
      quickSuggestions: false,
      tabCompletion: "off",
      acceptSuggestionOnEnter: "off",
    };
    ed.updateOptions(safe);
    window.__LC_PREV_OPTS__ = prev;
    return true;
  });
}

function restoreSmartTyping() {
  return withMonacoEditor((ed) => {
    const prev = window.__LC_PREV_OPTS__;
    if (prev) ed.updateOptions(prev);
    delete window.__LC_PREV_OPTS__;
    return true;
  });
}

function setCaretTop() {
  return withMonacoEditor((ed) => {
    ed.focus();
    ed.setPosition({ lineNumber: 1, column: 1 });
    ed.revealPositionInCenter({ lineNumber: 1, column: 1 });
    return true;
  });
}

async function formatDocument() {
  return withMonacoEditor(async (ed) => {
    try {
      const action =
        ed.getAction && ed.getAction("editor.action.formatDocument");
      if (action) await action.run();
    } catch {
      /* ignore */
    }
  });
}

// ===== CDP helpers =====
async function attachDebugger(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    if (/already attached/i.test(e.message)) {
      try {
        await chrome.debugger.detach({ tabId });
      } catch {}
      await chrome.debugger.attach({ tabId }, "1.3");
    } else {
      throw e;
    }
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

// Fallback (rarely needed now that we have setCaretTop)
async function ctrlHome(tabId) {
  const keyCode = 36; // Home
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    windowsVirtualKeyCode: keyCode,
    key: "Home",
    modifiers: 2,
  });
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "keyUp",
    windowsVirtualKeyCode: keyCode,
    key: "Home",
    modifiers: 2,
  });
}

async function insertAll(tabId, text) {
  await chrome.debugger.sendCommand({ tabId }, "Input.insertText", { text });
}

// ===== Edge-safe keystroke path =====
// Newlines/tabs via insertText; everything else via 'char' event.
async function sendCharEdge(tabId, ch) {
  if (ch === "\r") ch = "\n";
  if (ch === "\n" || ch === "\t") {
    await chrome.debugger.sendCommand({ tabId }, "Input.insertText", {
      text: ch,
    });
    return;
  }
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "char",
    text: ch,
    unmodifiedText: ch,
  });
}

// ===== Typing loops =====
async function typeSlowInsert(tabId, text, delay, abortRef) {
  for (let i = 0; i < text.length; i++) {
    if (abortRef.aborted) break;
    const ch = text[i] === "\r" ? "\n" : text[i];
    await chrome.debugger.sendCommand({ tabId }, "Input.insertText", {
      text: ch,
    });
    if (delay > 0) await sleep(delay);
  }
}

async function typeSlowEdge(tabId, text, delay, abortRef) {
  for (let i = 0; i < text.length; i++) {
    if (abortRef.aborted) break;
    let ch = text[i];
    if (ch === "\r") ch = "\n";
    await sendCharEdge(tabId, ch);
    if (delay > 0) await sleep(delay);
  }
}

// ===== Sanitization =====
function sanitizePunctuation(s) {
  return s
    .normalize("NFKC") // normalize full-width lookalikes
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'") // curly single quotes -> '
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"') // curly/double primes -> "
    .replace(/[\u2013\u2014\u2212]/g, "-") // en/em/minus -> -
    .replace(/\u2026/g, "...") // ellipsis -> ...
    .replace(/\u00A0/g, " ") // NBSP -> space
    .replace(/[\u200B-\u200D\uFEFF]/g, ""); // zero-width -> remove
}

// ===== Core task =====
async function startTask({
  tabId,
  code,
  delay,
  jumpTop,
  instant,
  edgeMode,
  sanitize,
}) {
  await stopTask(tabId); // cancel any previous run

  const pt = await evalInPage(tabId, getEditorPoint);
  if (!pt) throw new Error("LeetCode editor not found on this page.");

  await attachDebugger(tabId);
  const abortRef = { aborted: false };
  tasks.set(tabId, { abort: abortRef });

  try {
    // Prepare editor & make Monaco "dumb" for the duration
    await evalInPage(tabId, disableSmartTyping);
    await clickAt(tabId, pt.x, pt.y);
    if (jumpTop) {
      const moved = await evalInPage(tabId, setCaretTop);
      if (!moved) await ctrlHome(tabId); // fallback
    }

    code = (code || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (sanitize) code = sanitizePunctuation(code);

    if (instant || delay === 0) {
      await insertAll(tabId, code);
    } else if (edgeMode) {
      await typeSlowEdge(
        tabId,
        code,
        Math.max(0, Number(delay) || 0),
        abortRef
      );
    } else {
      await typeSlowInsert(
        tabId,
        code,
        Math.max(0, Number(delay) || 0),
        abortRef
      );
    }

    // Single-shot format at the end
    await evalInPage(tabId, formatDocument);
  } finally {
    // Restore Monaco & clean up
    try {
      await evalInPage(tabId, restoreSmartTyping);
    } catch {}
    await detachDebugger(tabId);
    tasks.delete(tabId);
  }
}

async function stopTask(tabId) {
  const t = tasks.get(tabId);
  if (t) {
    t.abort.aborted = true;
    try {
      await evalInPage(tabId, restoreSmartTyping);
    } catch {}
    await detachDebugger(tabId);
    tasks.delete(tabId);
  }
}
