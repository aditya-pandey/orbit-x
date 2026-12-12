// Dark mode, the parts CSS cannot reach.
//
// Most colour comes from tokens in orbit.css, which switch by themselves when
// <html data-theme> changes (theme-boot.js sets it). Two things are drawn by
// script with fixed colours, so this module swaps them:
//   1. Chart colours written into SVG attributes and inline styles (app
//      colours, shades, outcome colours). Each light colour has one dark
//      partner, checked with the dataviz validator against the dark surface.
//   2. Brand marks (<img>): the indigo marks become their white "reversed"
//      versions, and the light lockup becomes the dark one.
// A MutationObserver applies the swap to anything drawn later, so the pages
// themselves never need to know which mode is on.

const KEY = "ox-theme";

export const isDark = () => document.documentElement.dataset.theme === "dark";

export function themeChoice() {
  try { return localStorage.getItem(KEY) ?? "system"; } catch { return "system"; }
}
export function setThemeChoice(choice) {
  try { choice === "system" ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, choice); } catch { /* not saved; this tab still switches */ }
  document.dispatchEvent(new Event("ox-theme-choice"));
}

// Light colour -> dark partner. Apps (validated as a set, all pairs, dark
// surface #14172C: CVD ΔE 11.5, normal 15.2, every one over 3:1), then the
// indigo shades used for parts of a whole, then the outcome colours.
const DARK = {
  "#3D43C9": "#5076EA", "#0E9C8C": "#16B09B", "#E0702A": "#B6522D", "#B23A6B": "#B93C8C", "#7A6A12": "#A69C13", "#7A7F9C": "#8C90AC",
  "#4A50C8": "#7D84F2", "#A5AAEC": "#4B51A8", "#DE6758": "#F0806F",
  "#23289F": "#C3C7FF", "#7A80DE": "#6A70DC", "#C9CCF5": "#383D82", "#DFE1F7": "#2A2E62", "#ECEDFA": "#22264F",
  "#1C2199": "#CDD0FF", "#3036B4": "#ACB1FB", "#6A70D6": "#6E74E2", "#8A90E2": "#5A60C8", "#AAAFEC": "#474DA8",
};
const LIGHT = Object.fromEntries(Object.entries(DARK).map(([a, b]) => [b, a]));

const hex = (value) => {
  if (!value) return null;
  if (value[0] === "#") return value.toUpperCase();
  const m = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)\)$/);
  return m ? `#${m.slice(1, 4).map((n) => (+n).toString(16).padStart(2, "0")).join("").toUpperCase()}` : null;
};
const ATTRS = ["fill", "stroke", "stop-color"];
const STYLES = ["backgroundColor", "color", "borderColor", "fill", "stroke"];

function recolour(node, table) {
  // The design system's swatches show the exact colours they name.
  if (node.closest(".ds-swatches")) return;
  for (const a of ATTRS) {
    const to = table[node.getAttribute(a)?.toUpperCase()];
    if (to) node.setAttribute(a, to);
  }
  if (node.style?.length) for (const p of STYLES) {
    const to = table[hex(node.style[p])];
    if (to) node.style[p] = to;
  }
}

// Brand marks. Marks on the indigo band (phone bar, sign-in panel) and the
// design system's swatches already pick their own version.
const DARK_SRC = (src) => src
  .replace("orbit-experience-lockup-light.svg", "orbit-experience-lockup-dark.svg")
  .replace(/\/(orbit-symbol|tool-[a-z]+)\.svg$/, "/$1-reversed.svg");
function remark(img, dark) {
  if (img.closest(".rail, .login-side, .ds-mark, .ds-marks")) return;
  const src = img.getAttribute("src") ?? "";
  if (dark && src.startsWith("/app/brand/") && !img.dataset.lightSrc) {
    const to = DARK_SRC(src);
    if (to !== src) { img.dataset.lightSrc = src; img.setAttribute("src", to); }
  } else if (!dark && img.dataset.lightSrc) {
    img.setAttribute("src", img.dataset.lightSrc);
    delete img.dataset.lightSrc;
  }
}

function sweep(root, dark) {
  const table = dark ? DARK : LIGHT;
  const all = root.querySelectorAll ? [root, ...root.querySelectorAll("[fill], [stroke], [stop-color], [style], img")] : [];
  for (const node of all) {
    if (!(node instanceof Element)) continue;
    if (node.tagName === "IMG") remark(node, dark);
    else recolour(node, table);
  }
}

if (!window.__oxTheme) {
  window.__oxTheme = true;
  const observer = new MutationObserver((records) => {
    if (!isDark()) return;
    for (const r of records) {
      if (r.type === "attributes") sweep(r.target, true);
      else for (const n of r.addedNodes) if (n.nodeType === 1) sweep(n, true);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: [...ATTRS, "style", "src"] });
  document.addEventListener("ox-theme", () => sweep(document.documentElement, isDark()));
  if (isDark()) sweep(document.documentElement, true);
}
