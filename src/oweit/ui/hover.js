// Buttons follow the pointer a little: tilt up to 2deg, a pull of up to 3px, a light sheen.
// Only with a fine pointer and motion allowed; CSS reads --rx --ry --tx --ty --mx --my.
const ok = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
let target = null;
let pending = null;
let frame = 0;

function apply() {
  frame = 0;
  if (!target || !pending) return;
  const r = target.getBoundingClientRect();
  const px = Math.min(Math.max((pending.x - r.left) / r.width, 0), 1);
  const py = Math.min(Math.max((pending.y - r.top) / r.height, 0), 1);
  const s = target.style;
  s.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
  s.setProperty("--my", `${(py * 100).toFixed(1)}%`);
  s.setProperty("--rx", `${((0.5 - py) * 4).toFixed(2)}deg`);
  s.setProperty("--ry", `${((px - 0.5) * 4).toFixed(2)}deg`);
  s.setProperty("--tx", `${((px - 0.5) * 6).toFixed(2)}px`);
  s.setProperty("--ty", `${((py - 0.5) * 6).toFixed(2)}px`);
}

function reset(el) {
  for (const k of ["--mx", "--my", "--rx", "--ry", "--tx", "--ty"]) el.style.removeProperty(k);
}

document.addEventListener("pointermove", (e) => {
  if (!ok.matches) return;
  const b = e.target.closest?.("button:not(.link):not(:disabled)");
  if (b !== target) {
    if (target) reset(target);
    target = b;
  }
  if (!target) return;
  pending = { x: e.clientX, y: e.clientY };
  frame ||= requestAnimationFrame(apply);
});

document.addEventListener("pointerleave", () => target && (reset(target), (target = null)), true);
