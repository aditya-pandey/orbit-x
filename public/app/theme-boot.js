// Light or dark, decided before the page draws. Loaded as a plain (blocking)
// script in every page's <head>, ahead of the stylesheets, so a dark page
// never flashes white first. The CSP allows it because it is a file, not an
// inline script.
//
// The choice is "system" (follow the computer), "light" or "dark", kept in
// localStorage under ox-theme. Settings > Appearance changes it (theme.js).
(function () {
  var KEY = "ox-theme";
  var media = window.matchMedia("(prefers-color-scheme: dark)");
  function choice() {
    var saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* private mode: follow the system */ }
    return saved === "light" || saved === "dark" ? saved : "system";
  }
  function apply() {
    var c = choice();
    var theme = c === "system" ? (media.matches ? "dark" : "light") : c;
    var root = document.documentElement;
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === "dark" ? "#0B0D1F" : "#F3F5FB";
    document.dispatchEvent(new CustomEvent("ox-theme", { detail: theme }));
  }
  apply();
  // The computer switched (sunset), or another tab changed the setting.
  media.addEventListener("change", apply);
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(); });
  document.addEventListener("ox-theme-choice", apply);
  document.addEventListener("DOMContentLoaded", function () {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = document.documentElement.dataset.theme === "dark" ? "#0B0D1F" : "#F3F5FB";
  });
})();
