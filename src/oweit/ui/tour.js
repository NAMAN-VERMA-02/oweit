import { h } from "./dom.js";
import { clearFocus, focusOn } from "./focus.js";

const KEY = "oweit-tour-seen";
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const phone = matchMedia("(max-width: 600px)");
const SCAN = 'oweit scan "WhatsApp Chat with Riya.txt" Sent.mbox';

export const seen = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
const remember = () => {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    /* private mode: the tour just shows again next time */
  }
};

const STEPS = [
  {
    target: () => document.getElementById("today-block"),
    title: "Everything you said you'd do",
    body: "oweit read your chats and mail and kept the promises you made. This page only reads that list. It never calls an AI.",
  },
  {
    target: () => document.querySelector("main section.block h2"),
    title: "Grouped by how soon",
    body: "Due soon is the next 7 days plus anything overdue. Later, No date and Kept follow.",
  },
  {
    target: () => document.querySelector(".promise blockquote"),
    title: "Your own words",
    body: "The exact sentence you wrote, who it was to, which channel and when. The due date is in plain words.",
  },
  {
    target: () => document.querySelector(".promise .actions"),
    title: "Kept, or later",
    body: "Kept strikes it out in pencil and moves it to Kept. Snooze pushes its next reminder back a day or a week.",
  },
  {
    target: () => document.getElementById("reminder") || document.getElementById("now"),
    title: "Where reminders come from",
    body: "oweit tick sends at most one gentle reminder a day and skips busy times. oweit schedule install runs it every 30 minutes.",
  },
  {
    target: () => document.getElementById("today-block"),
    title: "Now your own promises",
    body: "Scan an export of your chats or mail, then open this page without --demo.",
    cmd: `${SCAN}\noweit ui`,
  },
];

let steps = [];
let i = 0;
let box = null;
let opener = null;
let marked = null;
let raf = 0;

export const isOpen = () => !!box;

export function startTour({ empty = false, last = false, loadDemo } = {}) {
  finish(false);
  opener = document.activeElement;
  steps = empty
    ? [
        {
          target: () => document.querySelector("main .state"),
          title: "Start with demo data?",
          body: "Look around with made-up promises first. Nothing in the demo is yours, and it is deleted when you stop oweit ui.",
          demo: loadDemo,
        },
      ]
    : STEPS.filter((s) => s.target());
  if (!steps.length) return;
  i = last ? steps.length - 1 : 0;
  box = h("div", { class: "tour", role: "dialog", "aria-modal": "true", "aria-labelledby": "tour-title", "aria-describedby": "tour-body" });
  document.body.append(box);
  document.addEventListener("keydown", onKey, true);
  addEventListener("resize", queue);
  addEventListener("scroll", queue, { passive: true });
  show();
}

function show() {
  const step = steps[i];
  const el = step.target();
  if (!el) return next();
  marked?.classList.remove("tour-target");
  marked = el;
  el.classList.add("tour-target");
  focusOn(el.closest(".block") || el, () => finish(true));
  const r = el.getBoundingClientRect();
  const want = phone.matches ? 90 : Math.max((innerHeight - r.height) / 2, 24);
  scrollTo({ top: Math.max(scrollY + r.top - want, 0), behavior: reduced.matches ? "auto" : "smooth" });
  const last = i === steps.length - 1;
  const dots = h("span", { class: "dots", "aria-hidden": "true" }, steps.map((_, n) => h("i", { class: n === i ? "on" : "" })));
  box.replaceChildren(
    ...[
    h("h2", { id: "tour-title" }, step.title),
    h("p", { id: "tour-body" }, step.body),
    step.cmd ? h("pre", { class: "cmd" }, step.cmd) : null,
    h(
      "div",
      { class: "tour-foot" },
      steps.length > 1 ? dots : null,
      steps.length > 1 ? h("span", { class: "sr" }, `Step ${i + 1} of ${steps.length}`) : null,
      h("span", { class: "tour-btns" },
        h("button", { type: "button", class: "link", onclick: () => finish(true) }, "Skip"),
        i > 0 ? h("button", { type: "button", onclick: back }, "Back") : null,
        h("button", { type: "button", class: "keep", id: "tour-next", onclick: step.demo ? () => demo(step) : next },
          step.demo ? "Load demo data" : last ? "Done" : "Next"),
      ),
    ),
  ].filter(Boolean));
  box.querySelector("#tour-next").focus({ preventScroll: true });
  place();
  setTimeout(place, 320); // after the scroll and the block's lift settle
}

async function demo(step) {
  finish(true);
  await step.demo();
}

const next = () => (i < steps.length - 1 ? (i++, show()) : finish(true));
const back = () => i > 0 && (i--, show());

function queue() {
  raf ||= requestAnimationFrame(() => {
    raf = 0;
    place();
  });
}

// Below the target when there is room, else above; never over it. A bottom sheet on phones (CSS).
function place() {
  if (!box || !marked) return;
  if (phone.matches) {
    box.style.top = box.style.left = "";
    return;
  }
  const r = marked.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const gap = 14;
  let top = r.bottom + gap;
  if (top + h > innerHeight - 8) top = r.top - gap - h;
  if (top < 8) top = Math.min(Math.max(r.bottom + gap, 8), innerHeight - h - 8);
  box.style.top = `${Math.max(top, 8)}px`;
  box.style.left = `${Math.min(Math.max(r.left, 16), innerWidth - w - 16)}px`;
}

function onKey(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    finish(true);
  } else if (e.key === "ArrowRight" && !steps[i].demo) {
    e.preventDefault();
    next();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    back();
  } else if (e.key === "Tab") {
    const f = [...box.querySelectorAll("button")];
    const at = f.indexOf(document.activeElement);
    if (e.shiftKey && at <= 0) (e.preventDefault(), f.at(-1).focus());
    else if (!e.shiftKey && at === f.length - 1) (e.preventDefault(), f[0].focus());
  }
}

function finish(done) {
  if (!box) return;
  if (done) remember();
  document.removeEventListener("keydown", onKey, true);
  removeEventListener("resize", queue);
  removeEventListener("scroll", queue);
  marked?.classList.remove("tour-target");
  marked = null;
  box.remove();
  box = null;
  clearFocus();
  (opener?.isConnected ? opener : document.body).focus?.({ preventScroll: true });
}
