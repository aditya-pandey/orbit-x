// orbit experience Console Shell:
// - Frosted top bar with official orbit experience lockup, breadcrumb,
//   workspace/sandbox switcher, live status pill, and Product Switcher.
// - Night Navy (#01044B → #171C8F) contextual left rail populated by each
//   product's navigation groups via setSidebarMenu(groups, onSelect).

import { el, icon } from "/app/console.js";

export const GROUPS = ["Data", "Insight", "Activation"];

export const PRODUCTS = [
  { slug: "signals",  group: "Data",       name: "Signals",  path: "/app/signals",  icon: "activity",    colour: "#0369A1", line: "Multi-app streams, schemas & diagnostics" },
  { slug: "graph",    group: "Data",       name: "Graph",    path: "/app/graph",    icon: "fingerprint", colour: "#0E7490", line: "Cross-device & cross-app identity links" },
  { slug: "profiles", group: "Data",       name: "Profiles", path: "/app/profiles", icon: "users",       colour: "#1E7B4A", line: "Unified workforce & user profiles" },
  { slug: "pulse",    group: "Insight",    name: "Pulse",    path: "/app/pulse",    icon: "chart",       colour: "#171C8F", line: "Experience Score, ACT/ACTT & app adoption" },
  { slug: "cohorts",  group: "Activation", name: "Cohorts",  path: "/app/cohorts",  icon: "layers",      colour: "#4338CA", line: "Workforce & behavioral segments" },
  { slug: "nudges",   group: "Activation", name: "Nudges",   path: "/app/nudges",   icon: "sparkles",    colour: "#6D28D9", line: "Shift-aware in-app nudges & A/B tests" },
  { slug: "loops",    group: "Activation", name: "Loops",    path: "/app/loops",    icon: "journey",     colour: "#01044B", line: "Automated lifecycle & cross-app flows" },
];

export function productMark(slug) {
  return slug === "home" || slug === "admin" ? "/app/brand/orbit-favicon.svg" : `/app/brand/product-${slug}.svg`;
}

function ensureFontsAndFavicon(current) {
  if (!document.querySelector('link[href*="fonts.googleapis.com"]')) {
    const pre1 = document.createElement("link");
    pre1.rel = "preconnect";
    pre1.href = "https://fonts.googleapis.com";
    const pre2 = document.createElement("link");
    pre2.rel = "preconnect";
    pre2.href = "https://fonts.gstatic.com";
    pre2.crossOrigin = "anonymous";
    const fonts = document.createElement("link");
    fonts.rel = "stylesheet";
    fonts.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Manrope:wght@600;700;800&display=swap";
    document.head.append(pre1, pre2, fonts);
  }
  const favicon = document.createElement("link");
  favicon.rel = "icon";
  favicon.type = "image/svg+xml";
  favicon.href = productMark(current);
  document.head.append(favicon);
}

// ---------- Top-Right Product Switcher Popover ----------

function buildSwitcherPanel(current) {
  const panel = el("nav", "switcher-popover");
  panel.id = "product-switcher";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Switch orbit experience product");

  const header = el("div", "switcher-head");
  header.append(el("span", "switcher-heading", "orbit experience"));
  const homeLink = el("a", "switcher-home-link");
  homeLink.href = "/app";
  if (current === "home") homeLink.setAttribute("aria-current", "page");
  const homeMark = el("img", "product-mark-sm");
  homeMark.src = productMark("home");
  homeMark.alt = "";
  homeLink.append(homeMark, el("span", "", "Workspace Overview"));
  header.append(homeLink);
  panel.append(header);

  const body = el("div", "switcher-body");

  for (const groupName of GROUPS) {
    const section = el("div", "switcher-section");
    section.append(el("div", "switcher-group-label", groupName));
    const grid = el("div", "switcher-grid");

    for (const product of PRODUCTS.filter((p) => p.group === groupName)) {
      const tile = el("a", "switcher-tile");
      tile.href = product.path;
      tile.style.setProperty("--tile-colour", product.colour);
      if (product.slug === current) tile.setAttribute("aria-current", "page");

      const icWrap = el("span", "switcher-tile-icon");
      const mark = el("img", "product-mark-img");
      mark.src = productMark(product.slug);
      mark.alt = "";
      icWrap.append(mark);

      const meta = el("span", "switcher-tile-meta");
      meta.append(el("span", "switcher-tile-name", product.name), el("span", "switcher-tile-line", product.line));

      tile.append(icWrap, meta);
      grid.append(tile);
    }

    section.append(grid);
    body.append(section);
  }

  panel.append(body);
  return panel;
}

function buildSwitcherButton(panel) {
  const wrap = el("div", "switcher-wrap");
  const btn = el("button", "switcher-trigger");
  btn.type = "button";
  btn.title = "Switch product";
  btn.setAttribute("aria-label", "Switch product");
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-controls", "product-switcher");

  const dots = el("span", "switcher-dots");
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 9; i += 1) dots.append(el("i"));
  btn.append(dots, el("span", "switcher-trigger-label", "Products"));

  const setOpen = (open) => {
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  };

  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    setOpen(panel.hidden);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      setOpen(false);
      btn.focus();
    }
  });
  document.addEventListener("click", (event) => {
    if (!panel.hidden && !wrap.contains(event.target)) setOpen(false);
  });

  wrap.append(btn, panel);
  return wrap;
}

// ---------- Top Bar ----------

function buildTopbar(current, product, onMenuToggle) {
  const header = el("header", "topbar");

  const left = el("div", "topbar-left");
  const menuBtn = el("button", "menu-toggle");
  menuBtn.type = "button";
  menuBtn.setAttribute("aria-label", "Toggle menu");
  menuBtn.append(icon("menu"));
  menuBtn.addEventListener("click", onMenuToggle);

  const brand = el("a", "topbar-brand");
  brand.href = "/app";
  const logo = el("img");
  logo.src = "/app/brand/orbit-symbol.svg";
  logo.alt = "";
  brand.append(logo, el("span", "", "orbit"), el("span", "topbar-brand-sub", "experience"));

  const crumb = el("div", "breadcrumb");
  crumb.append(el("span", "sep", "/"));
  const cur = el("span", "current");
  cur.append(el("span", "product-dot"), product ? product.name : current === "admin" ? "Admin" : "Overview");
  crumb.append(cur);

  left.append(menuBtn, brand, crumb);

  const right = el("div", "topbar-right");

  const live = el("span", "live");
  live.id = "live";
  live.setAttribute("aria-live", "polite");
  live.append(el("i"), el("span", "", "Connecting…"));

  const siteLink = el("a", "topbar-ghost");
  siteLink.href = "/app/connect";
  siteLink.append(icon("external", "icon-sm"), el("span", "", "Connect apps"));

  const panel = buildSwitcherPanel(current);
  const switcher = buildSwitcherButton(panel);

  right.append(live, siteLink, switcher);

  fetch("/api/session")
    .then((r) => r.json())
    .then((session) => {
      // A user with a temporary password changes it before anything else.
      if (session?.user?.mustChangePassword && !location.pathname.startsWith("/app/admin")) {
        location.assign("/app/admin#account");
        return;
      }
      if (session?.workspace?.name) {
        left.append(buildSpaceSwitcher(session));
        if (!document.title.includes(session.workspace.name)) {
          document.title = `${document.title} · ${session.workspace.name}`;
        }
        if (session.workspace.appUrl) {
          siteLink.href = session.workspace.appUrl;
          siteLink.target = "_blank";
          siteLink.rel = "noopener";
          const labelSpan = siteLink.querySelector("span");
          if (labelSpan) labelSpan.textContent = session.workspace.name;
        }
      } else if (session?.user) {
        const none = el("span", "ws-none", "No workspace access yet");
        left.append(none);
      }
      if (session?.user && (session.user.platformAdmin || session.role === "owner")) {
        const admin = el("a", "topbar-ghost");
        admin.href = "/app/admin";
        admin.append(icon("shield", "icon-sm"), el("span", "", "Admin"));
        right.insertBefore(admin, switcher);
      }
      if (!session?.authRequired) return;
      const signOut = el("button", "topbar-ghost");
      signOut.type = "button";
      signOut.title = "Sign out";
      signOut.append(icon("logout", "icon-sm"), el("span", "", "Sign out"));
      signOut.addEventListener("click", async () => {
        await fetch("/api/logout", { method: "POST" });
        location.assign("/app/login");
      });
      right.append(signOut);
    })
    .catch(() => {});

  header.append(left, right);
  return header;
}

// ---------- Workspace and sandbox switcher ----------

// The current workspace and sandbox (prod or dev, coloured so you always know
// which one you're changing), your role if you can only look, and a list of
// every workspace and sandbox you may open.
function buildSpaceSwitcher(session) {
  const wrap = el("div", "ws-switch");
  const button = el("button", "ws-button");
  button.type = "button";
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", "false");
  const sandbox = session.workspace.sandbox;
  button.append(
    el("span", "ws-name", session.workspace.name),
    el("span", `ws-sandbox ws-${sandbox === "prod" ? "prod" : "dev"}`, sandbox === "prod" ? "Prod" : sandbox),
  );
  if (session.role === "viewer") button.append(el("span", "ws-role", "View only"));
  button.append(icon("chevronDown", "icon-sm"));
  const menu = el("div", "ws-menu");
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  const close = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  button.addEventListener("click", async () => {
    if (!menu.hidden) return close();
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    if (menu.childElementCount) return;
    try {
      const { spaces } = await (await fetch("/api/spaces")).json();
      const byWorkspace = new Map();
      for (const s of spaces) {
        if (!byWorkspace.has(s.slug)) byWorkspace.set(s.slug, { name: s.workspace, items: [] });
        byWorkspace.get(s.slug).items.push(s);
      }
      const here = `${session.workspace.slug}/${sandbox}`;
      const next = encodeURIComponent(location.pathname + location.hash);
      for (const [, w] of byWorkspace) {
        const row = el("div", "ws-row");
        row.append(el("span", "ws-row-name", w.name));
        const links = el("span", "ws-row-links");
        for (const s of w.items) {
          const a = el("a", `ws-sandbox ws-${s.sandbox === "prod" ? "prod" : "dev"}${s.ref === here ? " is-current" : ""}`, s.sandbox === "prod" ? "Prod" : s.sandbox);
          a.href = `/app/switch?space=${encodeURIComponent(s.ref)}&next=${next}`;
          a.setAttribute("role", "menuitem");
          if (s.ref === here) a.setAttribute("aria-current", "true");
          links.append(a);
        }
        row.append(links);
        menu.append(row);
      }
    } catch {
      menu.append(el("div", "ws-row", "Couldn't load your workspaces."));
    }
  });
  document.addEventListener("click", (event) => {
    if (!wrap.contains(event.target)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  wrap.append(button, menu);
  return wrap;
}

// ---------- Contextual Product Left Sidebar ----------

let sidebarNavEl = null;
let closeMobileMenu = () => {};

function buildSidebar(current, product) {
  const aside = el("aside", "sidebar");
  aside.setAttribute("aria-label", product ? `${product.name} menu` : "Workspace menu");

  const head = el("div", "sidebar-product-head");
  const icWrap = el("span", "sidebar-product-icon");
  const mark = el("img", "product-mark-img");
  mark.src = productMark(current);
  mark.alt = "";
  icWrap.append(mark);
  const titleWrap = el("div", "sidebar-product-meta");
  titleWrap.append(
    el("div", "sidebar-product-name", product ? product.name : current === "admin" ? "Admin" : "Overview"),
    el("div", "sidebar-product-sub", product ? product.group : current === "admin" ? "Workspaces, people, audit" : "orbit experience"),
  );
  head.append(icWrap, titleWrap);

  sidebarNavEl = el("nav", "sidebar-nav");
  aside.append(head, sidebarNavEl);
  return aside;
}

// Pages call setSidebarMenu to populate the left sidebar with their own app menus.
// groups: [{ label: string, items: [{ id, label, icon, badge?, href?, active? }] }]
export function setSidebarMenu(groups, onSelect) {
  if (!sidebarNavEl) return;
  const nodes = [];

  for (const group of groups) {
    const section = el("div", "nav-group");
    if (group.label) section.append(el("div", "nav-group-label", group.label));

    for (const item of group.items) {
      const node = item.href ? el("a", "nav-item") : el("button", "nav-item");
      if (item.href) {
        node.href = item.href;
      } else {
        node.type = "button";
        node.addEventListener("click", () => {
          closeMobileMenu();
          onSelect?.(item.id);
        });
      }
      if (item.id) node.dataset.menuId = item.id;
      if (item.active) node.setAttribute("aria-current", "page");

      const left = el("span", "nav-item-main");
      if (item.icon) left.append(icon(item.icon, "nav-icon"));
      left.append(el("span", "", item.label));
      node.append(left);

      if (item.badge !== undefined && item.badge !== null) {
        const badge = el("span", "nav-badge", String(item.badge));
        badge.dataset.badgeFor = item.id ?? "";
        node.append(badge);
      }

      section.append(node);
    }
    nodes.push(section);
  }

  sidebarNavEl.replaceChildren(...nodes);
}

export function setActiveMenu(id) {
  if (!sidebarNavEl) return;
  for (const node of sidebarNavEl.querySelectorAll("[data-menu-id]")) {
    if (node.dataset.menuId === id) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
}

export function setMenuBadge(id, value) {
  const badge = sidebarNavEl?.querySelector(`[data-badge-for="${id}"]`);
  if (badge) badge.textContent = String(value);
}

// ---------- Bootstrap Shell ----------

function drawShell() {
  const current = document.body.dataset.product ?? "home";
  const product = PRODUCTS.find((p) => p.slug === current);
  ensureFontsAndFavicon(current);

  const mainContent = document.querySelector("main.page");
  if (!mainContent) return;

  const root = el("div", "app-frame");
  const backdrop = el("div", "sidebar-backdrop");
  const sidebar = buildSidebar(current, product);

  closeMobileMenu = () => {
    sidebar.classList.remove("open");
    backdrop.classList.remove("open");
  };
  const toggleMenu = () => {
    sidebar.classList.toggle("open");
    backdrop.classList.toggle("open");
  };
  backdrop.addEventListener("click", closeMobileMenu);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMobileMenu();
  });

  const topbar = buildTopbar(current, product, toggleMenu);
  const body = el("div", "app-body");
  body.append(sidebar, backdrop, mainContent);

  root.append(topbar, body);
  document.body.prepend(root);
}

drawShell();
