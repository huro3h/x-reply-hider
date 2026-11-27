const ATTR = "data-xrh-targets";
const MESSAGE_SOURCE = "x-reply-hider";
const normalize = (h) => h.trim().replace(/^@/, "").toLowerCase();

let users = [];
let showTrace = false;
let showToMe = false;

async function loadUsers() {
  const { users, handles } = await chrome.storage.sync.get(["users", "handles"]);
  if (users) return users;
  const migrated = (handles || []).map((h) => ({ handle: normalize(h), enabled: true }));
  await chrome.storage.sync.set({ users: migrated });
  await chrome.storage.sync.remove("handles");
  return migrated;
}

function publish() {
  document.documentElement.setAttribute(ATTR, JSON.stringify({
    enabled: users.filter((u) => u.enabled).map((u) => u.handle),
    all: users.map((u) => u.handle),
    trace: showTrace,
    toMe: showToMe,
  }));
}

Promise.all([loadUsers(), chrome.storage.sync.get({ showTrace: false, showToMe: false })]).then(([loaded, options]) => {
  users = loaded;
  showTrace = options.showTrace;
  showToMe = options.showToMe;
  publish();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !(changes.users || changes.showTrace || changes.showToMe)) return;
  if (changes.users) users = changes.users.newValue || [];
  if (changes.showTrace) showTrace = Boolean(changes.showTrace.newValue);
  if (changes.showToMe) showToMe = Boolean(changes.showToMe.newValue);
  publish();
});

let saving = Promise.resolve();

async function saveNames(found) {
  const registered = new Set(users.map((u) => u.handle));
  const { names = {} } = await chrome.storage.local.get("names");
  let changed = false;
  for (const [handle, name] of Object.entries(found)) {
    if (!registered.has(handle) || typeof name !== "string" || names[handle] === name) continue;
    names[handle] = name;
    changed = true;
  }
  if (changed) await chrome.storage.local.set({ names });
}

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== MESSAGE_SOURCE) return;
  const found = e.data.names || {};
  saving = saving.then(() => saveNames(found)).catch(() => {});
});
