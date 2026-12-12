// orbit experience sign-in: posts credentials, then redirects to ?next= or Overview.

import "/app/theme.js";

const form = document.getElementById("login-form");
const message = document.getElementById("login-message");

fetch("/api/session")
  .then((r) => r.json())
  .then((s) => {
    if (!s?.workspace?.name) return;
    const h1 = document.querySelector("h1");
    if (h1) h1.textContent = `Sign in to ${s.workspace.name}`;
    document.title = `Sign in · ${s.workspace.name} — orbit experience`;
  })
  .catch(() => {});

// Only follow ?next= to our own console pages, never to another site.
function nextPage() {
  const next = new URLSearchParams(location.search).get("next") ?? "/app";
  return next.startsWith("/app") ? next : "/app";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";
  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value;
  if (!username || !password) {
    message.textContent = "Enter your email or username and your password.";
    return;
  }
  const response = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (response.ok) {
    const answer = await response.json().catch(() => ({}));
    // A temporary password is replaced before anything else.
    location.assign(answer.mustChangePassword ? "/app/admin#account" : nextPage());
    return;
  }
  const body = await response.json().catch(() => ({}));
  message.textContent = body.error?.message ?? `Sign-in failed (HTTP ${response.status}).`;
});
