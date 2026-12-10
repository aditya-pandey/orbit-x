// Interactive SVG charting primitives for orbit experience Pulse.
// Zero external JS dependencies; crisp 1:1 pixel text, smooth area/line curves,
// rounded bars, nice Y-axis gridlines, hover crosshair, and floating tooltips.

import { el, formatNumber } from "/app/console.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const METRIC_LABELS = {
  people: "People",
  visitors: "Visitors",
  events: "Events",
  bookings: "Conversions",
};

// A report can bring its own metrics: metricLabels { key: label } (the
// tooltip lists them in that order) and money: [keys shown as currency].
function metricLabel(key, report) {
  if (report?.metricLabels?.[key]) return report.metricLabels[key];
  if (key === "bookings" && report?.conversionLabel) return report.conversionLabel;
  return METRIC_LABELS[key] ?? key;
}

function metricKeys(report) {
  return Object.keys(report?.metricLabels ?? METRIC_LABELS);
}

export function formatMetric(key, value, report) {
  if (report?.money?.includes(key) && report.currency) {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: report.currency, maximumFractionDigits: 0 }).format(value);
    } catch {
      // An unknown currency code: fall back to a plain number.
    }
  }
  return formatNumber(value);
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

// Rounds up a raw maximum to a clean, human-friendly chart ceiling (e.g. 4, 10, 25, 50, 100...).
function niceScale(rawMax) {
  if (rawMax <= 0) return { max: 4, ticks: [0, 1, 2, 3, 4] };
  const roughStep = rawMax / 4;
  const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / pow10;
  let step;
  if (norm <= 1) step = 1 * pow10;
  else if (norm <= 2) step = 2 * pow10;
  else if (norm <= 2.5) step = 2.5 * pow10;
  else if (norm <= 5) step = 5 * pow10;
  else step = 10 * pow10;
  step = Math.max(1, Math.ceil(step));
  const max = Math.ceil(rawMax / step) * step;
  const ticks = [];
  for (let v = 0; v <= max; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(max);
  return { max: ticks[ticks.length - 1], ticks };
}

export function formatBucketShort(bucket, granularity) {
  if (granularity === "hour") return bucket.slice(11, 16);
  const [year, month, day] = bucket.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

export function formatBucketFull(bucket, granularity) {
  const [year, month, day] = bucket.slice(0, 10).split("-").map(Number);
  const dateStr = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  if (granularity === "hour") return `${dateStr} · ${bucket.slice(11, 16)}`;
  return dateStr;
}

// Monotone cubic Hermite spline path clamped at baseline so smooth curves never overshoot below 0.
function smoothPath(points, baseY) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const n = points.length;
  const d = [];
  const m = new Array(n).fill(0);

  for (let i = 0; i < n - 1; i += 1) {
    const dx = points[i + 1].x - points[i].x || 1;
    d.push((points[i + 1].y - points[i].y) / dx);
  }
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else m[i] = (d[i - 1] + d[i]) / 2;
  }

  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = (p1.x - p0.x) / 3;
    const c1x = p0.x + dx;
    const c1y = Math.min(baseY, p0.y + m[i] * dx);
    const c2x = p1.x - dx;
    const c2y = Math.min(baseY, p1.y - m[i + 1] * dx);
    path += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }
  return path;
}

export function renderTimeSeries(container, report, metric, chartType = "area") {
  const rows = report.rows ?? [];
  if (rows.length === 0) {
    container.replaceChildren(el("div", "empty", "No data available for the selected range."));
    return;
  }

  const width = Math.max(480, Math.floor(container.clientWidth || 860));
  const height = 290;
  const pad = { top: 18, right: 18, bottom: 32, left: 46 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const baseY = pad.top + innerH;

  const rawMax = Math.max(0, ...rows.map((r) => Number(r[metric] ?? 0)));
  const { max, ticks } = niceScale(rawMax);

  const shell = el("div", "chart-shell");
  const svg = svgEl("svg", {
    class: "chart-svg",
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `${metricLabel(metric, report)} over time by ${report.granularity}`,
  });

  // Gradient definition for area fill
  const gradId = `orbit-area-grad-${Math.random().toString(36).slice(2, 8)}`;
  const defs = svgEl("defs");
  const grad = svgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" });
  grad.append(
    svgEl("stop", { offset: "0%", "stop-color": "var(--product)", "stop-opacity": "0.24" }),
    svgEl("stop", { offset: "100%", "stop-color": "var(--product)", "stop-opacity": "0.01" }),
  );
  defs.append(grad);
  svg.append(defs);

  // Horizontal gridlines & Y ticks
  for (const tickVal of ticks) {
    const y = baseY - (tickVal / max) * innerH;
    svg.append(svgEl("line", {
      x1: pad.left,
      x2: width - pad.right,
      y1: y.toFixed(1),
      y2: y.toFixed(1),
      class: tickVal === 0 ? "chart-axis" : "chart-grid",
    }));
    const label = svgEl("text", {
      x: pad.left - 10,
      y: (y + 3.5).toFixed(1),
      "text-anchor": "end",
      class: "chart-tick",
    });
    label.textContent = formatMetric(metric, tickVal, report);
    svg.append(label);
  }

  // Geometry per bucket
  const slot = innerW / rows.length;
  const points = rows.map((row, idx) => {
    const value = Number(row[metric] ?? 0);
    const x = chartType === "bar" || rows.length === 1
      ? pad.left + idx * slot + slot / 2
      : pad.left + (idx / (rows.length - 1)) * innerW;
    const y = baseY - (value / max) * innerH;
    return { x, y, value, row, idx };
  });

  const barNodes = [];
  const dotNodes = [];

  if (chartType === "bar") {
    const barW = Math.max(4, Math.min(34, slot * 0.64));
    for (const pt of points) {
      const barH = Math.max(pt.value > 0 ? 3 : 1, baseY - pt.y);
      const bar = svgEl("rect", {
        x: (pt.x - barW / 2).toFixed(1),
        y: (baseY - barH).toFixed(1),
        width: barW.toFixed(1),
        height: barH.toFixed(1),
        rx: Math.min(4, barW / 2).toFixed(1),
        class: pt.value > 0 ? "chart-bar" : "chart-bar empty",
      });
      barNodes.push(bar);
      svg.append(bar);
    }
  } else {
    const lineD = smoothPath(points, baseY);
    if (chartType === "area" && points.length > 0) {
      const first = points[0];
      const last = points[points.length - 1];
      const areaD = `${lineD} L ${last.x.toFixed(2)} ${baseY.toFixed(2)} L ${first.x.toFixed(2)} ${baseY.toFixed(2)} Z`;
      svg.append(svgEl("path", { d: areaD, fill: `url(#${gradId})` }));
    }
    svg.append(svgEl("path", { d: lineD, class: "chart-line" }));

    const showAllDots = rows.length <= 36;
    for (const pt of points) {
      const dot = svgEl("circle", {
        cx: pt.x.toFixed(1),
        cy: pt.y.toFixed(1),
        r: showAllDots && pt.value > 0 ? 3 : 0,
        class: "chart-dot",
      });
      dotNodes.push(dot);
      svg.append(dot);
    }
  }

  // Hover crosshair (hidden until pointer enters)
  const crosshair = svgEl("line", {
    x1: 0,
    x2: 0,
    y1: pad.top,
    y2: baseY,
    class: "chart-crosshair",
    visibility: "hidden",
  });
  svg.append(crosshair);

  // Evenly spaced X-axis ticks (max ~7 labels so they stay crisp)
  const maxLabels = Math.min(rows.length, width < 640 ? 5 : 8);
  const labelIndices = new Set([0, rows.length - 1]);
  if (maxLabels > 2) {
    const step = (rows.length - 1) / (maxLabels - 1);
    for (let i = 1; i < maxLabels - 1; i += 1) labelIndices.add(Math.round(i * step));
  }
  for (const idx of labelIndices) {
    const pt = points[idx];
    const anchor = idx === 0 ? "start" : idx === rows.length - 1 ? "end" : "middle";
    const x = idx === 0 ? pad.left : idx === rows.length - 1 ? width - pad.right : pt.x;
    const label = svgEl("text", {
      x: x.toFixed(1),
      y: height - 8,
      "text-anchor": anchor,
      class: "chart-tick",
    });
    label.textContent = formatBucketShort(rows[idx].bucket, report.granularity);
    svg.append(label);
  }

  // Floating tooltip DOM element
  const tooltip = el("div", "chart-tooltip");
  tooltip.setAttribute("role", "status");

  function showHover(idx) {
    const pt = points[idx];
    crosshair.setAttribute("x1", pt.x.toFixed(1));
    crosshair.setAttribute("x2", pt.x.toFixed(1));
    crosshair.setAttribute("visibility", "visible");

    if (chartType === "bar") {
      barNodes.forEach((node, i) => node.classList.toggle("dim", i !== idx));
    } else {
      dotNodes.forEach((node, i) => {
        const active = i === idx;
        node.classList.toggle("active", active);
        node.setAttribute("r", active ? "5" : (rows.length <= 36 && points[i].value > 0 ? "3" : "0"));
      });
    }

    const title = el("div", "chart-tooltip-title", formatBucketFull(pt.row.bucket, report.granularity));
    const metricOrder = [metric, ...metricKeys(report).filter((m) => m !== metric)];
    const tipRows = metricOrder.map((key) => {
      const r = el("div", key === metric ? "chart-tooltip-row primary" : "chart-tooltip-row");
      r.append(el("span", "", metricLabel(key, report)), el("span", "chart-tooltip-val", formatMetric(key, pt.row[key] ?? 0, report)));
      return r;
    });
    tooltip.replaceChildren(title, ...tipRows);
    tooltip.classList.add("visible");

    const flipLeft = pt.x > width * 0.65;
    const leftPx = flipLeft ? Math.max(8, pt.x - 196) : Math.min(width - 196, pt.x + 14);
    const topPx = Math.max(8, Math.min(height - 130, pt.y - 24));
    tooltip.style.left = `${leftPx}px`;
    tooltip.style.top = `${topPx}px`;
  }

  function clearHover() {
    crosshair.setAttribute("visibility", "hidden");
    tooltip.classList.remove("visible");
    if (chartType === "bar") {
      barNodes.forEach((node) => node.classList.remove("dim"));
    } else {
      dotNodes.forEach((node, i) => {
        node.classList.remove("active");
        node.setAttribute("r", rows.length <= 36 && points[i].value > 0 ? "3" : "0");
      });
    }
  }

  // Transparent hover hit targets covering every bucket cleanly
  const hitW = innerW / rows.length;
  for (let i = 0; i < rows.length; i += 1) {
    const x = chartType === "bar" || rows.length === 1
      ? pad.left + i * hitW
      : Math.max(pad.left, points[i].x - hitW / 2);
    const w = chartType === "bar" || rows.length === 1
      ? hitW
      : Math.min(width - pad.right - x, i === 0 || i === rows.length - 1 ? hitW / 2 : hitW);
    const hit = svgEl("rect", {
      x: x.toFixed(1),
      y: pad.top,
      width: Math.max(4, w).toFixed(1),
      height: innerH,
      class: "chart-hit",
    });
    hit.addEventListener("mouseenter", () => showHover(i));
    hit.addEventListener("mousemove", () => showHover(i));
    svg.append(hit);
  }
  svg.addEventListener("mouseleave", clearHover);

  shell.append(svg, tooltip);
  container.replaceChildren(shell);
}
