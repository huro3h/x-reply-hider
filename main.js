const TARGETS_ATTR = "data-xrh-targets";
const HIDDEN_ATTR = "data-xrh-hidden";
const LINE_OFF_ATTR = "data-xrh-line-off";
const CUT_BELOW_ATTR = "data-xrh-cut-below";
const GAP_BELOW_ATTR = "data-xrh-gap-below";
const GAP_ABOVE_ATTR = "data-xrh-gap-above";
const COLLAPSED_ATTR = "data-xrh-collapsed";
const COLLAPSED_END_ATTR = "data-xrh-collapsed-end";
const MESSAGE_SOURCE = "x-reply-hider";
const REPLY_LABEL = /^\s*(返信先|Replying to)/;

let enabled = new Set();
let registered = new Set();
let showTrace = false;
let showToMe = false;
let scanQueued = false;
const reportedNames = new Map();

function readTargets() {
  try {
    const { enabled: e = [], all = [], trace = false, toMe = false } = JSON.parse(document.documentElement.getAttribute(TARGETS_ATTR) || "{}");
    enabled = new Set(e);
    registered = new Set(all);
    showTrace = trace;
    showToMe = toMe;
  } catch {
    enabled = new Set();
    registered = new Set();
    showTrace = false;
    showToMe = false;
  }
}

function tweetDataOf(article) {
  const key = Object.keys(article).find((k) => k.startsWith("__reactFiber"));
  let fiber = key && article[key];
  for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
    const tweet = fiber.memoizedProps?.tweet;
    if (tweet?.id_str) return tweet.retweeted_status ?? tweet;
  }
  return null;
}

function authorLinkOf(article) {
  return article.querySelector('[data-testid="User-Name"] a[href^="/"]');
}

function authorOf(article) {
  const link = authorLinkOf(article);
  return link ? link.getAttribute("href").slice(1).toLowerCase() : null;
}

function hasReplyLabel(article) {
  const names = article.querySelectorAll('[data-testid="User-Name"]');
  const quote = names.length > 1 ? names[1].closest('[role="link"]') : null;
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!REPLY_LABEL.test(node.textContent)) continue;
    const el = node.parentElement;
    if (el.closest('[data-testid="tweetText"]')) continue;
    if (quote && quote.contains(el)) continue;
    return true;
  }
  return false;
}

function currentUser() {
  const avatar = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"] [data-testid^="UserAvatar-Container-"]');
  if (avatar) return avatar.getAttribute("data-testid").slice("UserAvatar-Container-".length).toLowerCase();
  const profile = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
  return profile ? profile.getAttribute("href").slice(1).toLowerCase() : null;
}

function shouldHide(article, tweet, author, focalId, me) {
  if (!enabled.has(author)) return false;
  if (!tweet) return hasReplyLabel(article);
  if (tweet.id_str === focalId) return false;
  if (!tweet.in_reply_to_status_id_str) return false;
  const replyTo = (tweet.in_reply_to_screen_name ?? "").toLowerCase();
  if (replyTo === author) return false;
  if (showToMe && me && replyTo === me) return false;
  return true;
}

function threadLinesOf(cell) {
  const cellRect = cell.getBoundingClientRect();
  const lines = { above: null, below: null };
  for (const el of cell.querySelectorAll("article div")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.width > 3 || r.height === 0 || r.left - cellRect.left > 120) continue;
    if (r.top - cellRect.top <= 1) lines.above ??= el;
    else lines.below ??= el;
  }
  return lines;
}

function captureSeparatorStyle(cell) {
  const root = document.documentElement;
  if (root.style.getPropertyValue("--xrh-sep-color")) return;
  const cellRect = cell.getBoundingClientRect();
  for (const el of cell.querySelectorAll("div")) {
    const cs = getComputedStyle(el);
    if (!(parseFloat(cs.borderBottomWidth) > 0)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < cellRect.width * 0.9 || cellRect.bottom - r.bottom > 1) continue;
    root.style.setProperty("--xrh-sep-color", cs.borderBottomColor);
    root.style.setProperty("--xrh-sep-width", cs.borderBottomWidth);
    return;
  }
}

function visibleSibling(cell, dir) {
  let s = cell[dir];
  while (s && s.hasAttribute(HIDDEN_ATTR)) s = s[dir];
  return s;
}

function captureLineStyle(cell, line) {
  const root = document.documentElement;
  if (root.style.getPropertyValue("--xrh-line-color")) return;
  const r = line.getBoundingClientRect();
  root.style.setProperty("--xrh-line-color", getComputedStyle(line).backgroundColor);
  root.style.setProperty("--xrh-line-x", `${r.left - cell.getBoundingClientRect().left}px`);
  root.style.setProperty("--xrh-line-w", `${r.width}px`);
}

function markGap(prev, below, next, above) {
  captureLineStyle(prev, below);
  below.setAttribute(LINE_OFF_ATTR, "");
  above.setAttribute(LINE_OFF_ATTR, "");
  prev.setAttribute(GAP_BELOW_ATTR, "");
  prev.style.setProperty("--xrh-gap-top", `${below.getBoundingClientRect().top - prev.getBoundingClientRect().top}px`);
  next.setAttribute(GAP_ABOVE_ATTR, "");
  next.style.setProperty("--xrh-gap-height", `${above.getBoundingClientRect().height}px`);
}

function repairThreadLines() {
  for (const cell of document.querySelectorAll(`[${HIDDEN_ATTR}]`)) {
    const prev = visibleSibling(cell, "previousElementSibling");
    const next = visibleSibling(cell, "nextElementSibling");
    const below = prev && threadLinesOf(prev).below;
    const above = next && threadLinesOf(next).above;
    if (below && above) {
      markGap(prev, below, next, above);
      continue;
    }
    if (below) {
      below.setAttribute(LINE_OFF_ATTR, "");
      prev.setAttribute(CUT_BELOW_ATTR, "");
    }
    if (above) above.setAttribute(LINE_OFF_ATTR, "");
  }
}

function drawTraceLines() {
  for (const cell of document.querySelectorAll(`[${COLLAPSED_ATTR}]`)) {
    const prev = cell.previousElementSibling;
    const next = cell.nextElementSibling;
    const below = prev && !prev.hasAttribute(COLLAPSED_ATTR) && threadLinesOf(prev).below;
    const above = next && !next.hasAttribute(COLLAPSED_ATTR) && threadLinesOf(next).above;
    const line = below || above;
    if (line) captureLineStyle(line === below ? prev : next, line);
    const fromPrev = Boolean(below) || prev?.hasAttribute(COLLAPSED_ATTR);
    const toNext = Boolean(above) || next?.hasAttribute(COLLAPSED_ATTR);
    cell.style.setProperty("--xrh-line-top", fromPrev ? "0" : "50%");
    cell.style.setProperty("--xrh-line-bottom", toNext ? "0" : "50%");
    if (!toNext) cell.setAttribute(COLLAPSED_END_ATTR, "");
  }
}

function clearDecorations() {
  for (const attr of [LINE_OFF_ATTR, CUT_BELOW_ATTR, GAP_BELOW_ATTR, GAP_ABOVE_ATTR, COLLAPSED_END_ATTR]) {
    for (const el of document.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);
  }
}

function ensureSeparatorStyle() {
  if (document.documentElement.style.getPropertyValue("--xrh-sep-color")) return;
  for (const cell of document.querySelectorAll(`[data-testid="cellInnerDiv"]:not([${HIDDEN_ATTR}]):not([${COLLAPSED_ATTR}])`)) {
    captureSeparatorStyle(cell);
    if (document.documentElement.style.getPropertyValue("--xrh-sep-color")) return;
  }
}

function textWithEmoji(el) {
  let text = "";
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent;
    else if (node.nodeName === "IMG") text += node.getAttribute("alt") ?? "";
    else if (node.nodeType === Node.ELEMENT_NODE) text += textWithEmoji(node);
  }
  return text;
}

function noteName(handle, tweet, article, pending) {
  if (!registered.has(handle)) return;
  const link = authorLinkOf(article);
  const name = tweet?.user?.name ?? (link && textWithEmoji(link).trim());
  if (!name || reportedNames.get(handle) === name) return;
  reportedNames.set(handle, name);
  pending[handle] = name;
}

function applyMarks(attr, marks) {
  for (const cell of document.querySelectorAll(`[${attr}]`)) {
    if (!marks.has(cell)) {
      cell.removeAttribute(attr);
      if (attr === COLLAPSED_ATTR) {
        cell.style.removeProperty("--xrh-line-top");
        cell.style.removeProperty("--xrh-line-bottom");
      }
    }
  }
  for (const [cell, value] of marks) {
    if (cell.getAttribute(attr) !== value) cell.setAttribute(attr, value);
  }
}

function scan() {
  scanQueued = false;
  const focalId = location.pathname.match(/\/status\/(\d+)/)?.[1] ?? null;
  const toHide = new Map();
  const pendingNames = {};
  const me = showToMe ? currentUser() : null;

  if (registered.size > 0) {
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      const tweet = tweetDataOf(article);
      const author = (tweet?.user?.screen_name ?? authorOf(article) ?? "").toLowerCase();
      noteName(author, tweet, article, pendingNames);
      const cell = article.closest('[data-testid="cellInnerDiv"]');
      if (cell && shouldHide(article, tweet, author, focalId, me)) {
        toHide.set(cell, "");
      }
    }
  }

  applyMarks(HIDDEN_ATTR, showTrace ? new Map() : new Map([...toHide].map(([c]) => [c, ""])));
  applyMarks(COLLAPSED_ATTR, showTrace ? toHide : new Map());

  clearDecorations();
  if (toHide.size > 0) {
    ensureSeparatorStyle();
    if (showTrace) drawTraceLines();
    else repairThreadLines();
  }

  if (Object.keys(pendingNames).length > 0) {
    window.postMessage({ source: MESSAGE_SOURCE, names: pendingNames }, location.origin);
  }
}

function scheduleScan() {
  if (scanQueued) return;
  scanQueued = true;
  requestAnimationFrame(scan);
}

readTargets();
scheduleScan();

new MutationObserver(() => {
  readTargets();
  reportedNames.clear();
  scheduleScan();
}).observe(document.documentElement, { attributes: true, attributeFilter: [TARGETS_ATTR] });

new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
