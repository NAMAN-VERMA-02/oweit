// Focus mode: the thing you're using comes forward, sibling blocks step back (see app.css).
const scrim = document.getElementById("scrim");
let active = null;
let onExit = null;

export function focusOn(el, exit) {
  if (active && active !== el) active.classList.remove("is-active");
  active = el;
  onExit = exit || null;
  el.classList.add("is-active");
  document.body.classList.add("focus-mode");
  scrim.hidden = false;
}

export function clearFocus() {
  active?.classList.remove("is-active");
  active = null;
  document.body.classList.remove("focus-mode");
  scrim.hidden = true;
  const exit = onExit;
  onExit = null;
  exit?.();
}

scrim.addEventListener("click", clearFocus);
