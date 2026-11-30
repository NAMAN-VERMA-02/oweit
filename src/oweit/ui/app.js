import { h } from "./dom.js";
import "./hover.js";
import { isOpen, seen, startTour } from "./tour.js";

const token = new URLSearchParams(location.hash.slice(1)).get("t") || "";
const main = document.getElementById("main");
const toast = document.getElementById("toast");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const STRIKE_MS = 380;
const SVG = "http://www.w3.org/2000/svg";
const GROUPS = [
  ["soon", "Due soon"],
  ["later", "Later"],
  ["none", "No date"],
  ["kept", "Kept"],
];
const CHANNELS = {
  whatsapp: ["i-chat", "WhatsApp"],
  gmail: ["i-mail", "email"],
};

let state = null;

function icon(id) {
  const s = document.createElementNS(SVG, "svg");
  s.setAttribute("class", "ico");
  s.setAttribute("aria-hidden", "true");
  const u = document.createElementNS(SVG, "use");
  u.setAttribute("href", `#${id}`);
  s.append(u);
  return s;
}

// ---- dates in plain words ----

function ymd(iso) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}
const fmt = (opts) => new Intl.DateTimeFormat("en-GB", opts);
function dayMonth(d, today) {
  const o = { day: "numeric", month: "short" };
  if (d.getFullYear() !== today.getFullYear()) o.year = "numeric";
  return fmt(o).format(d);
}
function longDay(d, today) {
  return `${fmt({ weekday: "long" }).format(d)}, ${dayMonth(d, today)}`;
}
function shortDay(d, today) {
  return `${fmt({ weekday: "short" }).format(d)} ${dayMonth(d, today)}`;
}
function daysBetween(a, b) {
  return Math.round((b - a) / 864e5);
}
function dueWords(iso, today) {
  const d = ymd(iso);
  const n = daysBetween(today, d);
  if (n === 0) return ["due today", false];
  if (n === 1) return [`by tomorrow, ${shortDay(d, today)}`, false];
  if (n < 0) return [`was due ${longDay(d, today)}`, true];
  return [`by ${longDay(d, today)}`, false];
}
function reminderWords(iso, today) {
  const n = daysBetween(today, ymd(iso));
  if (n <= 0) return "Reminder: on the next check";
  if (n === 1) return "Reminder: tomorrow";
  return `Reminder: ${shortDay(ymd(iso), today)}`;
}

// ---- the pencil strike ----

// One wobbling stroke per rendered line of the quote, drawn over the text.
function strikePaths(p, svg) {
  const text = p.firstChild;
  const range = document.createRange();
  range.selectNodeContents(text);
  const box = svg.getBoundingClientRect();
  const lines = [];
  for (const r of range.getClientRects()) {
    if (r.width < 4) continue;
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.top - r.top) < r.height / 2) {
      last.right = Math.max(last.right, r.right);
    } else {
      lines.push({ left: r.left, right: r.right, top: r.top, height: r.height });
    }
  }
  svg.replaceChildren();
  svg.setAttribute("viewBox", `0 0 ${box.width} ${box.height}`);
  const total = lines.reduce((n, l) => n + (l.right - l.left), 0) || 1;
  let delay = 0;
  return lines.map((l, i) => {
    const x0 = l.left - box.left - 4;
    const x1 = l.right - box.left + 4;
    const y = l.top - box.top + l.height * 0.58;
    const w = x1 - x0;
    const j = (n) => ((i * 7 + n * 3) % 5) - 2; // fixed wobble, so a redraw looks the same
    const d =
      `M${x0} ${y + j(0)} C${x0 + w * 0.3} ${y - 3 + j(1)}, ${x0 + w * 0.55} ${y + 3 + j(2)}, ` +
      `${x0 + w * 0.78} ${y - 1 + j(3)} S${x1 - 6} ${y + 1.5}, ${x1} ${y - 1 + j(4)}`;
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("pathLength", "1");
    const share = w / total;
    path.style.setProperty("--dur", `${Math.round(STRIKE_MS * share)}ms`);
    path.style.setProperty("--delay", `${Math.round(delay)}ms`);
    delay += STRIKE_MS * share;
    svg.append(path);
    return path;
  });
}

function drawStrike(li, animate) {
  const p = li.querySelector("blockquote p");
  const svg = li.querySelector(".strike");
  const paths = strikePaths(p, svg);
  const instant = !animate || reduced.matches;
  for (const path of paths) path.classList.add(instant ? "drawn" : "drawing");
  return new Promise((done) => setTimeout(done, instant ? 0 : STRIKE_MS + 40));
}

function redrawKept() {
  for (const li of main.querySelectorAll("#kept .promise")) drawStrike(li, false);
}

// ---- api ----

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "X-Token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

function say(msg) {
  toast.textContent = msg;
  toast.hidden = false;
  toast.getBoundingClientRect(); // commit the hidden state so the rise-in transitions
  toast.classList.add("show");
  clearTimeout(say.t);
  say.t = setTimeout(hideToast, 5000);
}
function hideToast() {
  toast.classList.remove("show");
  clearTimeout(say.h);
  say.h = setTimeout(() => !toast.classList.contains("show") && (toast.hidden = true), reduced.matches ? 0 : 440);
}

// ---- motion helpers (all skipped under reduced motion) ----

const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const still = () => reduced.matches || !Element.prototype.animate;

// FLIP: remember where every promise is, then slide the survivors from there to where they land.
function positions() {
  return new Map([...main.querySelectorAll(".promise")].map((li) => [li.dataset.id, li.getBoundingClientRect()]));
}
function flip(before) {
  if (still()) return;
  for (const li of main.querySelectorAll(".promise")) {
    const old = before.get(li.dataset.id);
    if (!old) {
      if (before.size) li.classList.add("entering");
      continue;
    }
    const dy = old.top - li.getBoundingClientRect().top;
    if (Math.abs(dy) > 1) {
      li.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 220, easing: EASE });
    }
  }
}

// Counts tween over 400ms; the first paint and reduced motion set them directly.
function tween(el, to) {
  const from = Number(el.dataset.n ?? to);
  el.dataset.n = to;
  if (from === to || still()) return void (el.textContent = to);
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min((now - t0) / 400, 1);
    el.textContent = Math.round(from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const lastCounts = {};

// ---- render ----

function promiseItem(p, today) {
  const kept = p.group === "kept";
  const [iconId, channel] = CHANNELS[p.channel] || ["i-mail", p.channel];
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "strike");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("preserveAspectRatio", "none");
  const who = h("p", { class: "who" }, `To ${p.to}`);
  if (p.due) {
    const [words, late] = dueWords(p.due, today);
    who.append(" · ", h("span", { class: "due" + (late ? " late" : "") }, words));
  }
  const when = h(
    "p",
    { class: "when" },
    h("span", { class: `tag ${p.channel === "whatsapp" ? "tag-chat" : "tag-mail"}` }, icon(iconId), channel === "email" ? "Email" : channel),
    h("span", {}, `said ${shortDay(ymd(p.said), today)}`),
    kept ? null : h("span", {}, reminderWords(p.remind_on, today)),
  );
  const li = h(
    "li",
    { class: "promise", tabindex: "-1", "data-id": p.id },
    h("blockquote", {}, h("p", {}, p.quote), svg),
    who,
    when,
  );
  if (!kept) li.append(actions(p, li));
  return li;
}

function spinner() {
  return h("span", { class: "btn-spin", "aria-hidden": "true" });
}

function busy(li, btn, on) {
  li.querySelectorAll("button").forEach((b) => (b.disabled = on));
  btn.classList.toggle("loading", on);
}

function actions(p, li) {
  return h(
    "div",
    { class: "actions" },
    h("button", { class: "keep", type: "button", onclick: (e) => keep(p, li, e.currentTarget) }, icon("i-check"), "Kept", spinner()),
    h("button", { type: "button", onclick: (e) => snooze(p, li, 1, e.currentTarget) }, "Snooze 1 day", spinner()),
    h("button", { type: "button", onclick: (e) => snooze(p, li, 7, e.currentTarget) }, "Snooze 1 week", spinner()),
  );
}

function section(key, title, items, today) {
  const ul = h("ul", {});
  ul.append(...items.map((p) => promiseItem(p, today)));
  return h(
    "section",
    { id: key, class: `block cat-${key}`, "aria-labelledby": `h-${key}` },
    h("h2", { id: `h-${key}` }, title, " ", h("span", { class: "count", "data-key": key, "data-to": items.length }, String(items.length))),
    ul,
  );
}

function errorView(e) {
  const db = e.data?.db || state?.db || "";
  if (e.status === 403 || !token) {
    return h(
      "section",
      { class: "block cat-plain state" },
      h("h2", {}, "This page lost its key"),
      h("p", {}, "oweit ui gives each run a fresh link with a one-time key in it. Run the command again and open the link it prints."),
      h("pre", { class: "cmd" }, "oweit ui"),
    );
  }
  return h(
    "section",
    { class: "block cat-plain state" },
    h("h2", {}, "Can't open the promise database"),
    h("p", {}, e.data?.error || e.message),
    db ? h("p", {}, "Looking at ", h("span", { class: "path" }, db)) : null,
    h(
      "p",
      { class: "small" },
      "Check the path and that its folder is writable. Point oweit at another file with ",
      h("span", { class: "path" }, "oweit --db PATH ui"),
      " or the db line in config.toml.",
    ),
  );
}

function emptyView(db) {
  return h(
    "section",
    { class: "block cat-plain state" },
    h("h2", {}, "Nothing imported yet"),
    h("p", {}, "Export a WhatsApp chat (without media) or a Gmail mbox, then scan it. oweit finds the promises you made and lists them here."),
    h("pre", { class: "cmd" }, 'oweit scan "WhatsApp Chat with Riya.txt" Sent.mbox'),
    h("p", {}, h("button", { class: "keep", type: "button", onclick: (e) => loadDemo(e.currentTarget) }, "Try it with demo data", spinner())),
    h("p", { class: "small" }, "The scan needs a Claude or Gemini key. This page never uses one. Reload it after the scan."),
    h("p", { class: "small" }, "Looking for promises in ", h("span", { class: "path" }, db)),
  );
}

function render() {
  const today = ymd(state.today);
  document.getElementById("today").textContent = new Intl.DateTimeFormat("en-GB", {
    weekday: "long", day: "numeric", month: "long",
  }).format(today);
  document.getElementById("reminder").textContent = state.header.reminder || "";
  document.getElementById("now").textContent = state.header.now || "";
  document.getElementById("dbpath").textContent = state.db;
  main.setAttribute("aria-busy", "false");
  document.getElementById("demo-banner").hidden = !state.demo;
  heroSync();
  main.replaceChildren();
  const ps = state.promises;
  if (!ps.length) {
    main.append(state.imported ? h("section", { class: "block cat-plain state" }, h("h2", {}, "Nothing owed. Nice.")) : emptyView(state.db));
    return;
  }
  const open = ps.filter((p) => p.group !== "kept");
  if (!open.length) main.append(h("section", { class: "block cat-plain state" }, h("h2", {}, "Nothing owed. Nice."), h("p", {}, "Every promise below is kept.")));
  for (const [key, title] of GROUPS) {
    const items = ps.filter((p) => p.group === key);
    if (items.length) main.append(section(key, title, items, today));
  }
  for (const c of main.querySelectorAll(".count")) {
    c.dataset.n = lastCounts[c.dataset.key] ?? c.dataset.to;
    tween(c, Number(c.dataset.to));
    lastCounts[c.dataset.key] = Number(c.dataset.to);
  }
  document.fonts.ready.then(redrawKept);
  watchReveals();
}

async function load() {
  try {
    const first = !state;
    state = await api("/api/state");
    const before = positions();
    if (first && document.startViewTransition && !reduced.matches && !document.hidden) {
      // a view transition that never gets a frame (hidden or throttled page) must not block the first paint
      let rendered = false;
      const paint = () => rendered || ((rendered = true), render());
      const vt = document.startViewTransition(paint);
      await Promise.race([vt.updateCallbackDone.catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
      paint();
    } else {
      render();
      flip(before);
    }
  } catch (e) {
    main.setAttribute("aria-busy", "false");
    main.replaceChildren(errorView(e));
  }
}

// ---- demo and tour ----

const isEmpty = () => !state.promises.length && !state.imported;

async function loadDemo(btn) {
  btn?.classList.add("loading");
  if (btn) btn.disabled = true;
  try {
    await api("/api/demo", {});
  } catch (e) {
    btn?.classList.remove("loading");
    if (btn) btn.disabled = false;
    return say(`Couldn't start the demo: ${e.message}`);
  }
  await load().then(() => state && !seen() && openTour());
  startTour();
}

// ---- welcome hero: before anything is imported, or in demo ----
function heroSync() {
  const demo = state.demo;
  document.getElementById("hero").hidden = !(demo || isEmpty());
  document.getElementById("hero-a").textContent = demo ? "See what's due soon" : "Try it with demo data";
  document.getElementById("hero-b").textContent = demo ? "Use my data" : "How it works";
  document.getElementById("hero-line").textContent = demo
    ? "14 sample promises from made-up chats and emails. Mark one kept, snooze another, and see how the day's reminder works."
    : "oweit finds the promises you made in WhatsApp chats and email, and reminds you once a day. Never while you're busy.";
}
document.getElementById("hero-a").addEventListener("click", (e) => {
  if (!state.demo) return loadDemo(e.currentTarget);
  const first = main.querySelector(".block");
  first?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  first?.querySelector("button")?.focus({ preventScroll: true });
});
document.getElementById("hero-b").addEventListener("click", () =>
  state.demo ? document.getElementById("use-mine").click() : openTour());

const openTour = (opts = {}) => state && startTour({ empty: isEmpty(), loadDemo: () => loadDemo(), ...opts });
document.getElementById("help").addEventListener("click", () => openTour());
document.getElementById("use-mine").addEventListener("click", () => openTour({ last: true, empty: false }));

// ---- actions ----

async function keep(p, li, btn) {
  busy(li, btn, true);
  try {
    await api("/api/done", { id: p.id });
  } catch (e) {
    busy(li, btn, false);
    return say(`Couldn't mark that kept: ${e.message}`);
  }
  await drawStrike(li, true);
  await new Promise((r) => setTimeout(r, still() ? 0 : 260));
  if (!still()) await li.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: EASE, fill: "forwards" }).finished;
  const next = li.nextElementSibling || li.previousElementSibling;
  await load().then(() => state && !seen() && openTour());
  const target = next && main.querySelector(`[data-id="${next.dataset.id}"]`);
  (target || main.querySelector(".promise"))?.focus();
}

async function snooze(p, li, days, btn) {
  busy(li, btn, true);
  try {
    await api("/api/snooze", { id: p.id, days });
  } catch (e) {
    busy(li, btn, false);
    return say(`Couldn't snooze that: ${e.message}`);
  }
  await load().then(() => state && !seen() && openTour());
  const again = main.querySelector(`[data-id="${p.id}"]`);
  again?.focus();
  // nudged later: a few px to the right and back
  if (!still()) again?.animate([{ transform: "none" }, { transform: "translateX(10px)" }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(0.65, 0, 0.35, 1)" });
  say(days === 1 ? "Snoozed for a day." : "Snoozed for a week.");
}

// Browsers without scroll-driven animations get a one-time fade-up as items scroll in.
// Everything is visible by default; the class only adds a short animation.
let io;
function watchReveals() {
  if (CSS.supports("animation-timeline: view()") || still() || !window.IntersectionObserver) return;
  io ||= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      if (e.boundingClientRect.top > innerHeight * 0.6) e.target.classList.add("fallback-reveal");
      io.unobserve(e.target);
    }
  });
  main.querySelectorAll(".block").forEach((el) => io.observe(el));
}

// ---- keyboard ----

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !isOpen()) hideToast();
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const items = [...main.querySelectorAll("#soon .promise, #later .promise, #none .promise, #kept .promise")];
  const cur = e.target.closest?.(".promise");
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length && e.target.tagName !== "BUTTON") {
    e.preventDefault();
    const i = items.indexOf(cur);
    const next = e.key === "ArrowDown" ? Math.min(i + 1, items.length - 1) : Math.max(i - 1, 0);
    items[i === -1 ? 0 : next].focus();
  } else if (e.key === "Enter" && e.target === cur && !cur.closest("#kept")) {
    cur.querySelector("button.keep")?.click();
  }
});

let resizing;
addEventListener("resize", () => {
  clearTimeout(resizing);
  resizing = setTimeout(redrawKept, 120);
});

load().then(() => state && !seen() && openTour());
