// app.js - brewOS dashboard.
//
// Talks to Supabase's REST API (PostgREST) directly with fetch():
//   GET   /rest/v1/shots?select=*                 list shots
//   GET   /rest/v1/readings?shot_id=eq.<id>       readings of one shot
//   PATCH /rest/v1/shots?id=eq.<id>               edit a shot
// Only the publishable key is used, in the "apikey" header.
//
// Note on column names: the live "shots" table stores the roast date in a
// column called "date" and also has a "grind" column.

"use strict";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let allShots = [];        // every shot from the database
let selectedId = null;    // id of the shot shown on the right
let charts = [];          // Chart.js instances currently on screen

// Shortcut for document.getElementById
const $ = (id) => document.getElementById(id);

// The three sensors. "key" is the readings column, "color" a CSS variable.
// minSpan: the y axis always covers at least this range. Without it Chart.js
//   zooms in on temperature so far that +/-0.3 C of noise looks huge.
// fromZero: start the y axis at 0 (pressure and weight start at nothing).
const SERIES = [
  { key: "temp_c",       label: "Temperature", unit: "°C",  color: "--temp",     decimals: 1, minSpan: 4,  fromZero: false },
  { key: "pressure_bar", label: "Pressure",    unit: "bar", color: "--pressure", decimals: 1, minSpan: 10, fromZero: true },
  { key: "weight_g",     label: "Weight",      unit: "g",   color: "--weight",   decimals: 1, minSpan: 10, fromZero: true },
];

// ---------------------------------------------------------------------------
// Talking to Supabase
// ---------------------------------------------------------------------------

// Throw a friendly error if config.js is missing or still has placeholders.
function checkConfig() {
  if (typeof SUPABASE_URL === "undefined" || typeof SUPABASE_KEY === "undefined") {
    throw new Error("config.js is missing. Copy frontend/config.example.js to frontend/config.js and fill in your Supabase URL and publishable key.");
  }
  if (SUPABASE_URL.includes("your-project-ref") || SUPABASE_KEY.includes("xxxx")) {
    throw new Error("config.js still has the placeholder values. Put your real Supabase URL and publishable key in frontend/config.js.");
  }
  if (SUPABASE_KEY.startsWith("sb_secret_")) {
    throw new Error("config.js contains a SECRET key (sb_secret_...). Never put it in a web page. Use the publishable key (sb_publishable_...).");
  }
}

// Send one request to the REST API. Returns parsed JSON (or null for empty
// replies). Throws an Error with a message that says what to do.
async function api(path, options = {}) {
  checkConfig();
  const headers = {
    apikey: SUPABASE_KEY,            // the ONLY auth header we send
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };

  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...options, headers });
  } catch (e) {
    throw new Error("Couldn't reach Supabase. Check your internet connection and SUPABASE_URL in config.js.");
  }

  if (!res.ok) {
    // PostgREST explains errors in a JSON body: {"message": "...", "hint": "..."}
    let detail = "";
    try {
      const body = await res.json();
      detail = [body.message, body.hint].filter(Boolean).join(" ");
    } catch (e) { /* body wasn't JSON */ }

    if (res.status === 401 || res.status === 403) {
      throw new Error(`Supabase refused the request (HTTP ${res.status}). Check that SUPABASE_KEY in config.js is the publishable key and that the tables allow access for it. Supabase said: ${detail}`);
    }
    throw new Error(`Supabase request failed (HTTP ${res.status}). ${detail}`);
  }

  const text = await res.text();     // PATCH with return=minimal replies empty
  return text ? JSON.parse(text) : null;
}

function showError(message) {
  $("error").textContent = message;
  $("error").hidden = false;
}
function clearError() {
  $("error").hidden = true;
}

// ---------------------------------------------------------------------------
// Small formatting helpers
// ---------------------------------------------------------------------------

// "2026-12-24T00:27:11Z" -> "24 Dec 2026, 19:27" in the viewer's time zone
function formatDateTime(iso) {
  return new Date(iso).toLocaleString(undefined, {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

// "2026-12-01" (a plain date, no time zone) -> "1 Dec 2026"
function formatDate(ymd) {
  if (!ymd) return "unknown";
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

// Local calendar day of a timestamp as "YYYY-MM-DD", to compare with <input type=date>
function localDay(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 4 -> "★★★★☆"
function stars(rating) {
  if (!rating) return "not rated";
  return "★".repeat(rating) + "☆".repeat(5 - rating);
}

// Read a CSS variable such as --temp from the stylesheet
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// ---------------------------------------------------------------------------
// Shot catalogue (left side)
// ---------------------------------------------------------------------------

async function loadShots() {
  clearError();
  $("refresh").disabled = true;
  try {
    allShots = await api("shots?select=*&order=created_at.desc");
    renderList();
  } catch (e) {
    allShots = [];
    renderList();
    showError(e.message);
  } finally {
    $("refresh").disabled = false;
  }
}

// Apply the filters and sort order to allShots.
function visibleShots() {
  const minRating = Number($("min-rating").value);
  const from = $("from").value;   // "" or "YYYY-MM-DD"
  const to = $("to").value;

  const shots = allShots.filter((s) => {
    if (minRating > 0 && (s.rating == null || s.rating < minRating)) return false;
    const day = localDay(s.created_at);
    if (from && day < from) return false;   // "YYYY-MM-DD" strings sort like dates
    if (to && day > to) return false;
    return true;
  });

  const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at);
  const sort = $("sort").value;
  if (sort === "newest") shots.sort(newestFirst);
  if (sort === "oldest") shots.sort((a, b) => -newestFirst(a, b));
  if (sort === "rating") {
    // Best first; unrated shots go to the bottom; ties -> newest first.
    shots.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || newestFirst(a, b));
  }
  return shots;
}

function renderList() {
  const list = $("shot-list");
  list.replaceChildren();
  const shots = visibleShots();
  const empty = $("list-empty");

  if (allShots.length === 0) {
    empty.textContent = "No shots yet. Press the BOOT button on the board to record one, then click Refresh.";
    empty.hidden = false;
    $("count").textContent = "";
    return;
  }
  if (shots.length === 0) {
    empty.textContent = "No shots match these filters. Lower the minimum rating, widen the dates, or click Clear filters.";
    empty.hidden = false;
  } else {
    empty.hidden = true;
  }
  $("count").textContent = `${shots.length} of ${allShots.length} shots`;

  for (const s of shots) {
    // Build elements with textContent (not innerHTML) so text typed into the
    // notes/bean fields can never be run as HTML.
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shot";
    btn.setAttribute("aria-current", String(s.id === selectedId));
    btn.addEventListener("click", () => selectShot(s.id));

    const bean = document.createElement("span");
    bean.className = "bean";
    bean.textContent = s.bean || "Unknown bean";

    const rating = document.createElement("span");
    rating.className = "stars";
    rating.textContent = stars(s.rating);
    rating.setAttribute("aria-label", s.rating ? `rating ${s.rating} of 5` : "not rated");

    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = `#${s.id} · ${formatDateTime(s.created_at)} · roast date ${formatDate(s.date)}`;

    btn.append(bean, rating, meta);
    const li = document.createElement("li");
    li.append(btn);
    list.append(li);
  }
}

// ---------------------------------------------------------------------------
// Selected shot (right side)
// ---------------------------------------------------------------------------

async function selectShot(id) {
  selectedId = id;
  renderList();                     // highlight the selected row
  const shot = allShots.find((s) => s.id === id);
  if (!shot) return;

  $("detail-empty").hidden = true;
  $("detail").hidden = false;
  $("detail-title").textContent = `Shot #${shot.id}: ${shot.bean || "Unknown bean"}`;
  $("detail-sub").textContent = `${formatDateTime(shot.created_at)} · roast date ${formatDate(shot.date)} · ${stars(shot.rating)}`;
  fillForm(shot);

  destroyCharts();
  $("charts-empty").hidden = false;
  $("charts-empty").textContent = "Loading readings...";
  $("table-wrap").hidden = true;

  try {
    const readings = await api(
      `readings?shot_id=eq.${encodeURIComponent(id)}&select=t_ms,temp_c,pressure_bar,weight_g&order=t_ms.asc`
    );
    if (selectedId !== id) return;  // user clicked another shot meanwhile
    renderCharts(readings);
    renderTable(readings);
  } catch (e) {
    $("charts-empty").textContent = "Couldn't load the readings for this shot.";
    showError(e.message);
  }
}

function destroyCharts() {
  charts.forEach((c) => c.destroy());
  charts = [];
  $("charts").replaceChildren();
}

// One small line chart per sensor that has data. They share the same time
// axis (0 to end of shot) and line up vertically, so a moment in the shot is
// at the same x position in all three. Each has its own y scale, so
// temperature (~93) doesn't flatten pressure (~9).
function renderCharts(readings) {
  destroyCharts();

  if (readings.length === 0) {
    $("charts-empty").textContent = "This shot has no readings. The upload may have failed: check the board's serial log.";
    $("charts-empty").hidden = false;
    return;
  }

  // Only draw sensors with at least one non-null value.
  const present = SERIES.filter((s) => readings.some((r) => r[s.key] != null));
  if (present.length === 0) {
    $("charts-empty").textContent = "All sensor values for this shot are empty (no sensors were enabled).";
    $("charts-empty").hidden = false;
    return;
  }
  $("charts-empty").hidden = true;

  const maxT = readings[readings.length - 1].t_ms / 1000;
  const textMuted = cssVar("--text-muted");
  const gridColor = "rgba(239, 230, 221, 0.08)";   // faint, recessive grid

  present.forEach((series, i) => {
    const isLast = i === present.length - 1;
    const color = cssVar(series.color);
    const values = readings.map((r) => r[series.key]).filter((v) => v != null);
    const peak = Math.max(...values);
    // Suggested y range: data range widened (around its middle) to minSpan.
    const lo = Math.min(...values);
    const mid = (lo + peak) / 2;
    const half = Math.max(peak - lo, series.minSpan) / 2;
    const yMin = series.fromZero ? 0 : mid - half;
    const yMax = series.fromZero ? Math.max(peak, series.minSpan) : mid + half;

    // Panel: title (with colour swatch) + canvas
    const panel = document.createElement("div");
    panel.className = "chart-panel";
    const h = document.createElement("h3");
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = color;
    const summary = document.createElement("span");
    summary.className = "summary";
    summary.textContent = `peak ${peak.toFixed(series.decimals)} ${series.unit}`;
    h.append(sw, `${series.label} (${series.unit})`, summary);
    const box = document.createElement("div");
    box.className = "chart-box";
    if (isLast) box.style.height = "175px";   // room for the time labels
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `${series.label} over time, peak ${peak.toFixed(series.decimals)} ${series.unit}`);
    box.append(canvas);
    panel.append(h, box);
    $("charts").append(panel);

    const chart = new Chart(canvas, {
      type: "line",
      data: {
        datasets: [{
          label: series.label,
          // {x: seconds, y: value}; null values leave a gap in the line
          data: readings.map((r) => ({ x: r.t_ms / 1000, y: r[series.key] })),
          borderColor: color,
          backgroundColor: color,
          borderWidth: 2,
          pointRadius: 0,            // no dots on every sample...
          pointHoverRadius: 5,       // ...but a clear dot under the cursor
          pointHoverBorderWidth: 2,
          pointHoverBorderColor: cssVar("--surface"),
          tension: 0.2,
          spanGaps: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        // Hover anywhere along the x axis (not just exactly on the line).
        interaction: { mode: "index", intersect: false },
        onHover: (event, active) => syncHover(active.length ? active[0].index : null),
        plugins: {
          legend: { display: false },   // the panel title names the series
          tooltip: {
            displayColors: false,
            callbacks: {
              title: (items) => `t = ${items[0].parsed.x.toFixed(1)} s`,
              label: (item) => `${series.label}: ${item.parsed.y.toFixed(series.decimals)} ${series.unit}`,
            },
          },
        },
        scales: {
          x: {
            type: "linear",
            min: 0,
            max: Math.ceil(maxT),
            grid: { color: gridColor },
            border: { display: false },
            ticks: { display: isLast, color: textMuted, stepSize: 5, callback: (v) => `${v} s` },
            title: { display: isLast, text: "Time since shot start", color: textMuted },
          },
          y: {
            // "suggested": Chart.js rounds these out to tidy tick values.
            suggestedMin: yMin,
            suggestedMax: yMax,
            grid: { color: gridColor },
            border: { display: false },
            ticks: { color: textMuted, maxTicksLimit: 4 },
            // Same y-axis width on every chart so the plots line up exactly.
            afterFit: (axis) => { axis.width = 44; },
          },
        },
      },
    });
    charts.push(chart);
  });

  // Clear the hover dot in every chart when the mouse leaves the charts.
  $("charts").onmouseleave = () => syncHover(null);
}

// Show the same moment (sample index) highlighted in every chart.
function syncHover(index) {
  for (const c of charts) {
    if (index == null) {
      c.setActiveElements([]);
      c.tooltip.setActiveElements([], { x: 0, y: 0 });
    } else {
      const el = [{ datasetIndex: 0, index }];
      const point = c.getDatasetMeta(0).data[index];
      if (!point) continue;
      c.setActiveElements(el);
      c.tooltip.setActiveElements(el, { x: point.x, y: point.y });
    }
    c.update("none");
  }
}

// Plain table of the readings (useful for screen readers and exact values).
function renderTable(readings) {
  const fmt = (v, d) => (v == null ? "-" : v.toFixed(d));
  const rows = readings.map((r) => {
    const tr = document.createElement("tr");
    for (const text of [fmt(r.t_ms / 1000, 1), fmt(r.temp_c, 2), fmt(r.pressure_bar, 2), fmt(r.weight_g, 2)]) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.append(td);
    }
    return tr;
  });
  $("table-body").replaceChildren(...rows);
  $("table-wrap").hidden = readings.length === 0;
}

// ---------------------------------------------------------------------------
// Edit form
// ---------------------------------------------------------------------------

function fillForm(shot) {
  $("f-bean").value = shot.bean ?? "";
  $("f-date").value = shot.date ?? "";
  $("f-grind").value = shot.grind ?? "";
  $("f-rating").value = shot.rating ?? "";
  $("f-notes").value = shot.notes ?? "";
  $("save-status").textContent = "";
}

async function saveShot(event) {
  event.preventDefault();             // stop the browser reloading the page
  if (selectedId == null) return;

  // Empty fields are saved as null (= "unknown") rather than "".
  const orNull = (v) => (v.trim() === "" ? null : v.trim());
  const changes = {
    bean: orNull($("f-bean").value),
    date: orNull($("f-date").value),
    grind: $("f-grind").value === "" ? null : Number($("f-grind").value),
    rating: $("f-rating").value === "" ? null : Number($("f-rating").value),
    notes: orNull($("f-notes").value),
  };

  $("save").disabled = true;
  $("save-status").textContent = "Saving...";
  try {
    await api(`shots?id=eq.${encodeURIComponent(selectedId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(changes),
    });
    // Update our copy instead of reloading everything.
    const shot = allShots.find((s) => s.id === selectedId);
    Object.assign(shot, changes);
    renderList();
    $("detail-title").textContent = `Shot #${shot.id}: ${shot.bean || "Unknown bean"}`;
    $("detail-sub").textContent = `${formatDateTime(shot.created_at)} · roast date ${formatDate(shot.date)} · ${stars(shot.rating)}`;
    $("save-status").textContent = "Saved.";
    clearError();
  } catch (e) {
    $("save-status").textContent = "Not saved.";
    showError(e.message);
  } finally {
    $("save").disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Wire up the page
// ---------------------------------------------------------------------------

for (const id of ["sort", "min-rating", "from", "to"]) {
  $(id).addEventListener("change", renderList);
}
$("clear-filters").addEventListener("click", () => {
  $("min-rating").value = "0";
  $("from").value = "";
  $("to").value = "";
  renderList();
});
$("refresh").addEventListener("click", loadShots);
$("edit-form").addEventListener("submit", saveShot);

if (typeof Chart === "undefined") {
  showError("Chart.js didn't load from cdn.jsdelivr.net. Check your internet connection and reload.");
} else {
  loadShots();
}
