const $ = (s) => document.querySelector(s);
const codeEl = $("#code");
const delayEl = $("#delay");
const jumpEl = $("#jumpTop");
const instantEl = $("#instant");
const edgeEl = $("#edgeMode");
const sanitizeEl = $("#sanitize");
const statusEl = $("#status");

function setStatus(msg, kind = "muted") {
  statusEl.className = kind;
  statusEl.textContent = msg;
}
async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}
function resolveMode() {
  const delay = Math.max(0, Number(delayEl.value) || 0);
  let instant = !!instantEl.checked;
  if (delay > 0 && instant) {
    instant = false;
    instantEl.checked = false;
  }
  return { delay, instant };
}

$("#start").addEventListener("click", async () => {
  const tabId = await getActiveTabId();
  if (!tabId) return setStatus("No active tab.", "err");

  let code = codeEl.value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!code.trim()) return setStatus("Paste some code first.", "err");

  const { delay, instant } = resolveMode();
  const jumpTop = !!jumpEl.checked;
  const edgeMode = !!edgeEl.checked;
  const sanitize = !!sanitizeEl.checked;

  setStatus(instant ? "Starting (instant)…" : `Starting (typing ${delay} ms)…`);
  const resp = await chrome.runtime.sendMessage({
    type: "LC_START",
    tabId,
    code,
    delay,
    jumpTop,
    instant,
    edgeMode,
    sanitize,
  });
  if (!resp?.ok) setStatus(resp?.error || "Failed to start.", "err");
  else setStatus("Running…", "ok");
});

$("#stop").addEventListener("click", async () => {
  const tabId = await getActiveTabId();
  if (!tabId) return;
  const resp = await chrome.runtime.sendMessage({ type: "LC_STOP", tabId });
  if (!resp?.ok) setStatus(resp?.error || "Nothing to stop.", "muted");
  else setStatus("Stopped.", "ok");
});

// restore saved delay
chrome.storage.local.get(["lastDelay"]).then(({ lastDelay }) => {
  if (typeof lastDelay === "number") delayEl.value = lastDelay;
});
delayEl.addEventListener("change", () => {
  const v = Math.max(0, Number(delayEl.value) || 0);
  chrome.storage.local.set({ lastDelay: v });
});
