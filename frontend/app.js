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
//
// Page sections (see index.html):
//   1. hero       - the 5 most recent shots as a swipeable card stack
//   2. week view  - one tile per day, pick a day and a pour to see its numbers
//   3. catalogue  - every shot, sortable and filterable
//   4. detail     - full-screen view of one shot: facts, numbers, charts, edit form

"use strict";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let allShots = [];               // every shot from the database, newest first
const readingsCache = new Map(); // shot id -> Promise of its readings (fetched once)
let heroIndex = 0;               // which recent shot is at the front of the stack
let weekStart = null;            // Date: Monday of the week shown in week view
let selectedDay = null;          // "YYYY-MM-DD" picked in week view
let selectedPourId = null;       // shot id picked in the week view's pills
let dayShownId = null;           // shot whose numbers the week view is showing
let sortMode = "newest";         // catalogue sort: "newest" or "rating"
let detailId = null;             // shot open in the detail overlay (null = closed)
let charts = [];                 // Chart.js instances in the detail overlay
let lastFocus = null;            // element to re-focus when the overlay closes

const HERO_COUNT = 5;            // how many recent shots the card stack shows

// Shortcut for document.getElementById
const $ = (id) => document.getElementById(id);

// Read a colour defined in style.css, e.g. cssVar("--pressure")
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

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

// Readings of one shot, fetched only once and then remembered.
function getReadings(id) {
  if (!readingsCache.has(id)) {
    const p = api(`readings?shot_id=eq.${encodeURIComponent(id)}&select=t_ms,temp_c,pressure_bar,weight_g&order=t_ms.asc`)
      .catch((e) => { readingsCache.delete(id); throw e; });   // allow a retry later
    readingsCache.set(id, p);
  }
  return readingsCache.get(id);
}

function showError(message) {
  $("error").textContent = message;
  $("error").hidden = false;
}
function clearError() {
  $("error").hidden = true;
}

// ---------------------------------------------------------------------------
// Dates. Fixed "en-GB" style ("27 Dec") to match the design.
// ---------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, "0");

// Local calendar day of a Date or timestamp, as "YYYY-MM-DD"
function ymd(dateLike) {
  const d = new Date(dateLike);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
// "2026-12-21" (a plain date, no time zone) -> Date at local midnight
function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
const dayMonth = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });             // 27 Dec
const dayMonthYear = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); // 27 Dec 2026
const hhmm = (d) => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });             // 14:10
const weekday = (d) => new Date(d).toLocaleDateString("en-GB", { weekday: "short" });                           // Sun

// Monday 00:00 of the week containing date d
function mondayOf(d) {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const daysSinceMonday = (m.getDay() + 6) % 7;   // getDay(): Sunday = 0
  m.setDate(m.getDate() - daysSinceMonday);
  return m;
}
function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

// ---------------------------------------------------------------------------
// Numbers derived from a shot's readings
// ---------------------------------------------------------------------------

// Flow rate in g/s: how fast the weight in the cup grows. For each sample we
// compare the weight 2 samples before and 2 after (0.8 s apart), which
// smooths out some of the scale noise.
function flowSeries(readings) {
  const k = 2;
  return readings.map((r, i) => {
    const a = readings[Math.max(0, i - k)];
    const b = readings[Math.min(readings.length - 1, i + k)];
    if (a.weight_g == null || b.weight_g == null || b.t_ms === a.t_ms) return null;
    const f = (b.weight_g - a.weight_g) / ((b.t_ms - a.t_ms) / 1000);
    return Math.max(0, f);                       // weight noise can't mean negative flow
  });
}

// Headline numbers for one shot. Values are null when that sensor has no data.
function shotStats(readings) {
  const vals = (key) => readings.map((r) => r[key]).filter((v) => v != null);
  const temps = vals("temp_c");
  const pressures = vals("pressure_bar");
  const weights = readings.filter((r) => r.weight_g != null);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

  // Average flow while espresso is actually dripping: from the first moment
  // there is at least 0.5 g in the cup until the end of the shot.
  let flowAvg = null;
  const first = weights.find((r) => r.weight_g >= 0.5);
  const last = weights[weights.length - 1];
  if (first && last && last.t_ms > first.t_ms) {
    flowAvg = (last.weight_g - first.weight_g) / ((last.t_ms - first.t_ms) / 1000);
  }

  return {
    seconds: readings.length ? Math.round(readings[readings.length - 1].t_ms / 1000) : null,
    tempAvg: temps.length ? mean(temps) : null,
    pressurePeak: pressures.length ? Math.max(...pressures) : null,
    weightFinal: last ? last.weight_g : null,
    flowAvg,
  };
}

const fmt = (v, decimals) => (v == null ? "-" : v.toFixed(decimals));

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

// Create an element with a class and text (textContent, never innerHTML, so
// text typed into bean/notes can never run as HTML).
function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

// Rating as dots: 4 -> ●●●●○ (the empty ones are lighter)
function ratingDots(rating, target) {
  target.replaceChildren();
  if (!rating) {
    target.append(el("span", "off", "○○○○○"));
    target.setAttribute("aria-label", "not rated");
    return target;
  }
  target.append(document.createTextNode("●".repeat(rating)), el("span", "off", "○".repeat(5 - rating)));
  target.setAttribute("aria-label", `rated ${rating} of 5`);
  return target;
}

// A little SVG picture of a shot (used on cards and day tiles):
// pressure (amber), weight (crema) and temperature (dotted).
// The SVG is 100 x 60 units and stretched to fill its box.
function miniTrace(readings) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 60");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "trace");
  svg.setAttribute("aria-hidden", "true");
  if (!readings || readings.length < 2) return svg;

  const maxT = readings[readings.length - 1].t_ms || 1;
  const maxW = Math.max(40, ...readings.map((r) => r.weight_g ?? 0));
  // [column, value that maps to the bottom, value that maps to the top, colour, dashed?]
  const lines = [
    ["temp_c", 60, 100, cssVar("--weight"), true],
    ["weight_g", 0, maxW, cssVar("--weight"), false],
    ["pressure_bar", 0, 11, cssVar("--pressure"), false],
  ];
  for (const [key, lo, hi, color, dashed] of lines) {
    const pts = readings
      .filter((r) => r[key] != null)
      .map((r) => {
        const x = 6 + (r.t_ms / maxT) * 88;                       // 6..94: small side margins
        const y = 54 - ((r[key] - lo) / (hi - lo)) * 44;          // 54 (bottom) .. 10 (top)
        return `${x.toFixed(1)},${Math.max(2, Math.min(58, y)).toFixed(1)}`;
      });
    if (pts.length < 2) continue;
    const line = document.createElementNS(NS, "polyline");
    line.setAttribute("points", pts.join(" "));
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", dashed ? "1.2" : "1.4");
    line.setAttribute("vector-effect", "non-scaling-stroke");    // keep lines thin when stretched
    line.setAttribute("stroke-linejoin", "round");
    if (dashed) {
      line.setAttribute("stroke-dasharray", "1 2.5");
      line.setAttribute("opacity", "0.75");
    }
    svg.append(line);
  }
  return svg;
}

// Fill a container with headline numbers: [[value, unit], ...]
function renderStats(target, items) {
  target.replaceChildren(...items.map(([value, unit]) => {
    const s = el("div", "stat");
    s.append(el("div", "value", value), el("div", "unit", unit));
    return s;
  }));
}

// ---------------------------------------------------------------------------
// Load everything
// ---------------------------------------------------------------------------

async function loadShots() {
  clearError();
  try {
    allShots = await api("shots?select=*&order=created_at.desc");
  } catch (e) {
    allShots = [];
    showError(e.message);
  }
  heroIndex = 0;
  weekStart = mondayOf(allShots.length ? new Date(allShots[0].created_at) : new Date());
  selectedDay = null;
  renderAll();
}

function renderAll() {
  renderHero();
  renderWeek();
  renderCatalogue();
}

// ---------------------------------------------------------------------------
// 1. Hero card stack
// ---------------------------------------------------------------------------

function recentShots() {
  return allShots.slice(0, HERO_COUNT);   // allShots is already newest first
}

function renderHero() {
  const recent = recentShots();
  const stack = $("stack");
  stack.replaceChildren();

  if (recent.length === 0) {
    $("hero-date").textContent = "No shots yet";
    $("hero-bean").textContent = "Press the BOOT button on the board to pull your first shot, then reload this page.";
    $("hero-hint").hidden = true;
    $("hero-prev").hidden = $("hero-next").hidden = true;
    $("hero-count").textContent = "";
    return;
  }
  $("hero-hint").hidden = false;
  $("hero-prev").hidden = $("hero-next").hidden = false;

  recent.forEach((shot, i) => {
    const card = el("button", "card");
    card.type = "button";
    card.dataset.index = i;
    card.addEventListener("click", () => {
      // Front card opens the shot; a card behind it comes to the front.
      if (i === heroIndex) openDetail(shot.id, card);
      else { heroIndex = i; updateHero(); }
    });

    const mini = el("div", "mini");
    const body = el("div", "card-body");
    const top = el("div", "row-between");
    top.append(el("span", "label", "Logged"), el("span", "label", hhmm(shot.created_at)));
    const meta = el("div", "card-meta", " ");
    body.append(top, el("div", "card-date", dayMonth(shot.created_at)),
                el("div", "card-bean", shot.bean || "Unknown bean"), meta);
    card.append(mini, body);
    stack.append(card);

    // Fill in the trace and numbers once this shot's readings arrive.
    getReadings(shot.id).then((readings) => {
      mini.replaceChildren(miniTrace(readings));
      const s = shotStats(readings);
      meta.textContent = `${fmt(s.weightFinal, 0)} g out / ${fmt(s.tempAvg, 0)} °C / ${s.seconds ?? "-"} s`;
    }).catch((e) => showError(e.message));
  });
  updateHero();
}

// Move the cards to their positions for the current heroIndex.
function updateHero() {
  const recent = recentShots();
  for (const card of $("stack").children) {
    const pos = Number(card.dataset.index) - heroIndex;   // 0 = front, -1 = already swiped away
    card.dataset.pos = pos < 0 ? -1 : pos;
    card.style.setProperty("--pos", Math.max(pos, 0));
    card.tabIndex = pos === 0 ? 0 : -1;
    card.setAttribute("aria-hidden", String(pos !== 0));
    const shot = recent[card.dataset.index];
    card.setAttribute("aria-label", `${dayMonth(shot.created_at)} ${hhmm(shot.created_at)}, ${shot.bean || "unknown bean"}. Open full trace.`);
  }
  const shot = recent[heroIndex];
  $("hero-date").textContent = `${dayMonth(shot.created_at)},`;
  $("hero-bean").textContent = shot.bean || "Unknown bean";
  $("hero-count").textContent = `${pad(heroIndex + 1)} / ${pad(recent.length)}`;
  $("hero-prev").disabled = heroIndex === 0;
  $("hero-next").disabled = heroIndex === recent.length - 1;
}

// ---------------------------------------------------------------------------
// 2. Week view
// ---------------------------------------------------------------------------

// Shots of one local day, newest first
function shotsOnDay(day) {
  return allShots.filter((s) => ymd(s.created_at) === day);
}

function renderWeek() {
  const days = [...Array(7)].map((_, i) => addDays(weekStart, i));
  const first = days[0], last = days[6];
  // "21 – 27 Dec", or "29 Dec – 4 Jan" when the week crosses a month
  $("week-range").textContent = first.getMonth() === last.getMonth()
    ? `${first.getDate()} – ${dayMonth(last)}`
    : `${dayMonth(first)} – ${dayMonth(last)}`;
  // Don't page into weeks that haven't happened yet.
  $("week-next").disabled = addDays(weekStart, 7) > new Date();
  const oldest = allShots.length ? new Date(allShots[allShots.length - 1].created_at) : new Date();
  $("week-prev").disabled = weekStart <= mondayOf(oldest);

  // Default selection: the latest day of this week that has shots.
  const dayKeys = days.map(ymd);
  if (!dayKeys.includes(selectedDay) || shotsOnDay(selectedDay).length === 0) {
    selectedDay = [...dayKeys].reverse().find((d) => shotsOnDay(d).length > 0) || null;
    selectedPourId = selectedDay ? shotsOnDay(selectedDay)[0].id : null;
  }

  $("days").replaceChildren(...days.map((d) => {
    const key = ymd(d);
    const pours = shotsOnDay(key);
    const tile = el("button", "day" + (pours.length ? " has-shots" : ""));
    tile.type = "button";
    tile.disabled = pours.length === 0;
    tile.setAttribute("aria-pressed", String(key === selectedDay));
    const top = el("div", "top");
    top.append(el("span", "dow", weekday(d)), el("span", "num", String(d.getDate())));
    const mini = el("div", "mini");
    const bottom = el("div", "bottom");
    if (pours.length) {
      bottom.append(el("span", null, pours[0].bean || "Unknown bean"),
                    el("span", null, pours.length > 1 ? `${pours.length} pours` : ""));
      getReadings(pours[0].id).then((r) => mini.replaceChildren(miniTrace(r))).catch(() => {});
      tile.addEventListener("click", () => {
        selectedDay = key;
        selectedPourId = pours[0].id;
        renderWeek();
      });
    } else {
      mini.style.background = "none";
      bottom.append(el("span", null, "No log"));
    }
    tile.append(top, mini, bottom);
    return tile;
  }));

  renderDayDetail();
}

function renderDayDetail() {
  const pours = selectedDay ? shotsOnDay(selectedDay) : [];
  const shot = pours.find((s) => s.id === selectedPourId) || pours[0];

  if (!shot) {
    $("day-logged").textContent = "";
    $("day-date").textContent = "";
    $("day-bean").textContent = allShots.length ? "No pours this week. Use the arrows to see other weeks." : "No pours yet.";
    $("day-pours").replaceChildren();
    $("day-open").hidden = true;
    $("day-rating").replaceChildren();
    $("day-stats").replaceChildren();
    return;
  }

  $("day-logged").textContent = `Logged ${weekday(shot.created_at)} at ${hhmm(shot.created_at)}`;
  $("day-date").textContent = dayMonth(shot.created_at);
  $("day-bean").textContent = shot.bean || "Unknown bean";
  $("day-open").hidden = false;
  $("day-open").onclick = () => openDetail(shot.id, $("day-open"));
  ratingDots(shot.rating, $("day-rating"));

  // One pill per pour that day: "14:10 · Ethiopia Guji"
  $("day-pours").replaceChildren(...pours.map((p) => {
    const pill = el("button", "pill", `${hhmm(p.created_at)} · ${p.bean || "Unknown bean"}`);
    pill.type = "button";
    pill.setAttribute("aria-pressed", String(p.id === shot.id));
    pill.addEventListener("click", () => { selectedPourId = p.id; renderDayDetail(); });
    return pill;
  }));

  renderStats($("day-stats"), [["-", "g out"], ["-", "°C avg"], ["-", "seconds"]]);
  dayShownId = shot.id;
  getReadings(shot.id).then((readings) => {
    if (dayShownId !== shot.id) return;   // another pour was picked meanwhile
    const s = shotStats(readings);
    renderStats($("day-stats"), [[fmt(s.weightFinal, 1), "g out"], [fmt(s.tempAvg, 1), "°C avg"], [String(s.seconds ?? "-"), "seconds"]]);
  }).catch((e) => showError(e.message));
}

// ---------------------------------------------------------------------------
// 3. Catalogue
// ---------------------------------------------------------------------------

// Apply the filters and sort order.
function visibleShots() {
  const minRating = Number($("min-rating").value);
  const from = $("from").value;   // "" or "YYYY-MM-DD"
  const to = $("to").value;

  const shots = allShots.filter((s) => {
    if (minRating > 0 && (s.rating == null || s.rating < minRating)) return false;
    const day = ymd(s.created_at);
    if (from && day < from) return false;   // "YYYY-MM-DD" strings sort like dates
    if (to && day > to) return false;
    return true;
  });

  const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at);
  if (sortMode === "newest") shots.sort(newestFirst);
  if (sortMode === "rating") {
    // Best first; unrated shots go to the bottom; ties -> newest first.
    shots.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || newestFirst(a, b));
  }
  return shots;
}

function renderCatalogue() {
  const shots = visibleShots();
  const filtersOn = $("min-rating").value !== "0" || $("from").value || $("to").value;
  $("clear-filters").hidden = !filtersOn;

  const empty = $("list-empty");
  if (allShots.length === 0) {
    empty.textContent = "No shots yet. Press the BOOT button on the board to record one, then reload this page.";
  } else if (shots.length === 0) {
    empty.textContent = "No shots match these filters. Lower the minimum rating, widen the dates, or click Clear.";
  }
  empty.hidden = shots.length > 0;

  $("shot-list").replaceChildren(...shots.map((s) => {
    const row = el("button", "shot-row");
    row.type = "button";
    row.dataset.id = s.id;   // lets closeDetail() find the row again after a redraw
    row.addEventListener("click", () => openDetail(s.id, row));

    const when = el("span", "when");
    when.append(el("b", null, dayMonth(s.created_at)), " ", el("span", null, hhmm(s.created_at)));
    const roast = s.date ? `Roasted ${dayMonth(parseYmd(s.date))}` : "Roast date not set";
    const grind = s.grind != null ? ` · Grind ${s.grind}` : "";
    row.append(when, el("span", "bean", s.bean || "Unknown bean"), ratingDots(s.rating, el("span", "dots")),
               el("span", "meta", roast + grind), el("span", "arrow", "→"));
    row.setAttribute("aria-label", `${dayMonth(s.created_at)} ${hhmm(s.created_at)}, ${s.bean || "unknown bean"}. Open shot.`);
    const li = el("li");
    li.append(row);
    return li;
  }));
}

// ---------------------------------------------------------------------------
// 4. Detail overlay
// ---------------------------------------------------------------------------

function openDetail(id, fromElement) {
  const shot = allShots.find((s) => s.id === id);
  if (!shot) return;
  detailId = id;
  lastFocus = fromElement || document.activeElement;

  $("detail").hidden = false;
  document.body.classList.add("no-scroll");
  $("detail").scrollTop = 0;
  showEditForm(false);
  $("save-status").textContent = "";
  fillDetailInfo(shot);
  $("d-close").focus();

  destroyCharts();
  $("charts-empty").textContent = "Loading readings...";
  $("charts-empty").hidden = false;
  $("table-wrap").hidden = true;
  renderStats($("d-stats"), [["-", "g out"], ["-", "°C avg"], ["-", "seconds"], ["-", "bar peak"], ["-", "g/s avg"]]);

  getReadings(id).then((readings) => {
    if (detailId !== id) return;      // closed or switched meanwhile
    const s = shotStats(readings);
    renderStats($("d-stats"), [
      [fmt(s.weightFinal, 1), "g out"], [fmt(s.tempAvg, 1), "°C avg"], [String(s.seconds ?? "-"), "seconds"],
      [fmt(s.pressurePeak, 1), "bar peak"], [fmt(s.flowAvg, 2), "g/s avg"],
    ]);
    renderCharts(readings, s);
    renderTable(readings);
  }).catch((e) => {
    $("charts-empty").textContent = "Couldn't load the readings for this shot.";
    showError(e.message);
  });
}

function closeDetail() {
  const id = detailId;
  detailId = null;
  destroyCharts();
  $("detail").hidden = true;
  document.body.classList.remove("no-scroll");
  // Put keyboard focus back where it was. If saving redrew the page, the old
  // element is gone, so use the shot's new catalogue row instead.
  const target = lastFocus && document.contains(lastFocus)
    ? lastFocus
    : document.querySelector(`.shot-row[data-id="${id}"]`);
  if (target) target.focus();
}

function fillDetailInfo(shot) {
  $("d-logged").textContent = `Logged ${weekday(shot.created_at)} at ${hhmm(shot.created_at)}`;
  $("d-date").textContent = dayMonth(shot.created_at);
  $("d-bean").textContent = shot.bean || "Unknown bean";
  ratingDots(shot.rating, $("d-rating"));
  $("d-roast").textContent = shot.date ? dayMonthYear(parseYmd(shot.date)) : "Not set";
  // Rested = days between roasting and pulling the shot.
  if (shot.date) {
    const days = Math.round((parseYmd(ymd(shot.created_at)) - parseYmd(shot.date)) / 86400000);
    $("d-rested").textContent = `${days} day${days === 1 ? "" : "s"}`;
  } else {
    $("d-rested").textContent = "-";
  }
  $("d-grind").textContent = shot.grind ?? "Not set";
  $("d-id").textContent = `#${shot.id}`;
  $("d-notes").textContent = shot.notes || "-";
}

function destroyCharts() {
  charts.forEach((c) => c.destroy());
  charts = [];
  $("charts").replaceChildren();
}

// The trace card: one small chart per sensor, all sharing the same time axis
// so a moment in the shot sits at the same x position in every chart. Each
// has its own y scale, so temperature (~93) doesn't flatten pressure (~9).
function renderCharts(readings, stats) {
  destroyCharts();
  if (readings.length === 0) {
    $("charts-empty").textContent = "This shot has no readings. The upload may have failed: check the board's serial log.";
    return;
  }

  const flow = flowSeries(readings);
  const valuesOf = (key) => (key === "flow" ? flow : readings.map((r) => r[key]));
  const maxOf = (key) => Math.max(...valuesOf(key).filter((v) => v != null));
  const minOf = (key) => Math.min(...valuesOf(key).filter((v) => v != null));

  // Each panel: column, title, unit, colour, headline, y range [min, max].
  const SERIES = [
    { key: "pressure_bar", label: "Pressure", unit: "bar", color: "--pressure",
      summary: () => `peak ${fmt(stats.pressurePeak, 1)} bar`,
      range: () => [0, Math.max(10, Math.ceil(maxOf("pressure_bar")))] },
    { key: "temp_c", label: "Temperature", unit: "°C", color: "--temp",
      summary: () => `avg ${fmt(stats.tempAvg, 1)} °C`,
      // At least 6 °C tall so +/-0.3 C of noise doesn't look dramatic.
      range: () => { const lo = Math.floor(minOf("temp_c")), hi = Math.ceil(maxOf("temp_c")), mid = (lo + hi) / 2;
                     const half = Math.max(3, (hi - lo) / 2 + 1); return [mid - half, mid + half]; } },
    { key: "weight_g", label: "Weight", unit: "g", color: "--weight",
      summary: () => `final ${fmt(stats.weightFinal, 1)} g`,
      range: () => [0, Math.max(10, Math.ceil(maxOf("weight_g") * 1.1))] },
    { key: "flow", label: "Flow", unit: "g/s", color: "--flow",
      summary: () => `avg ${fmt(stats.flowAvg, 2)} g/s`,
      range: () => [0, Math.max(4, Math.ceil(maxOf("flow")))] },
  ];

  // Only draw sensors that have at least one value.
  const present = SERIES.filter((s) => valuesOf(s.key).some((v) => v != null));
  if (present.length === 0) {
    $("charts-empty").textContent = "All sensor values for this shot are empty (no sensors were enabled).";
    return;
  }
  $("charts-empty").hidden = true;

  const maxT = readings[readings.length - 1].t_ms / 1000;
  const tick = cssVar("--card-muted");
  const grid = "rgba(255, 255, 255, 0.07)";

  present.forEach((series, i) => {
    const isLast = i === present.length - 1;
    const color = cssVar(series.color);
    const [yMin, yMax] = series.range();
    const values = valuesOf(series.key);

    const panel = el("div", "chart-panel");
    const head = el("div", "chart-head");
    head.append(el("span", "label", series.label), el("span", "summary", series.summary()));
    const box = el("div", "chart-box" + (isLast ? " last" : ""));
    const canvas = el("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `${series.label} over time, ${series.summary()}`);
    box.append(canvas);
    panel.append(head, box);
    $("charts").append(panel);

    charts.push(new Chart(canvas, {
      type: "line",
      data: {
        datasets: [{
          label: series.label,
          data: readings.map((r, j) => ({ x: r.t_ms / 1000, y: values[j] })),   // null = gap
          borderColor: color,
          backgroundColor: color,
          borderWidth: 1.6,
          pointRadius: 0,              // no dot on every sample...
          pointHoverRadius: 4,         // ...but one under the cursor
          pointHoverBorderWidth: 2,
          pointHoverBorderColor: "#2b2826",
          tension: 0.25,
          spanGaps: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },   // hover anywhere along x
        onHover: (event, active) => syncHover(active.length ? active[0].index : null),
        plugins: {
          legend: { display: false },  // the panel title names the series
          tooltip: {
            displayColors: false,
            backgroundColor: "rgba(20, 18, 17, 0.92)",
            titleFont: { family: "Inter", weight: "500", size: 11 },
            bodyFont: { family: "Inter", size: 11 },
            callbacks: {
              title: (items) => `t = ${items[0].parsed.x.toFixed(1)} s`,
              label: (item) => `${series.label}: ${item.parsed.y.toFixed(series.unit === "g/s" ? 2 : 1)} ${series.unit}`,
            },
          },
        },
        scales: {
          x: {
            type: "linear", min: 0, max: Math.ceil(maxT),
            grid: { color: grid }, border: { display: false },
            ticks: { display: isLast, color: tick, stepSize: 5, font: { family: "Inter", size: 10 }, callback: (v) => `${v}s` },
          },
          y: {
            min: yMin, max: yMax,
            grid: { color: grid }, border: { display: false },
            ticks: { color: tick, font: { family: "Inter", size: 10 },
                     callback: (v) => (Number.isInteger(v) ? v : v.toFixed(1)) },
            // Exactly three labels: bottom, middle, top (like the design).
            afterBuildTicks: (axis) => { axis.ticks = [yMin, (yMin + yMax) / 2, yMax].map((value) => ({ value })); },
            // Same y-axis width in every chart so the plots line up exactly.
            afterFit: (axis) => { axis.width = 34; },
          },
        },
      },
    }));
  });

  $("charts").onmouseleave = () => syncHover(null);
}

// Highlight the same moment (sample index) in every chart.
function syncHover(index) {
  for (const c of charts) {
    const point = index == null ? null : c.getDatasetMeta(0).data[index];
    const active = point && c.data.datasets[0].data[index].y != null ? [{ datasetIndex: 0, index }] : [];
    c.setActiveElements(active);
    c.tooltip.setActiveElements(active, active.length ? { x: point.x, y: point.y } : { x: 0, y: 0 });
    c.update("none");
  }
}

// Plain table of the readings (exact values, and readable by screen readers).
function renderTable(readings) {
  const flow = flowSeries(readings);
  $("table-body").replaceChildren(...readings.map((r, i) => {
    const tr = el("tr");
    for (const text of [fmt(r.t_ms / 1000, 1), fmt(r.pressure_bar, 2), fmt(r.temp_c, 2), fmt(r.weight_g, 2), fmt(flow[i], 2)]) {
      tr.append(el("td", null, text));
    }
    return tr;
  }));
  $("table-wrap").hidden = readings.length === 0;
}

// ---------------------------------------------------------------------------
// Edit form (inside the detail overlay)
// ---------------------------------------------------------------------------

function showEditForm(show) {
  $("d-view").hidden = show;
  $("edit-form").hidden = !show;
  if (show) {
    const shot = allShots.find((s) => s.id === detailId);
    $("f-bean").value = shot.bean ?? "";
    $("f-date").value = shot.date ?? "";
    $("f-grind").value = shot.grind ?? "";
    $("f-rating").value = shot.rating ?? "";
    $("f-notes").value = shot.notes ?? "";
    $("f-bean").focus();
  }
}

async function saveShot(event) {
  event.preventDefault();             // stop the browser reloading the page
  if (detailId == null) return;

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
  try {
    await api(`shots?id=eq.${encodeURIComponent(detailId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(changes),
    });
    // Update our copy instead of reloading everything.
    const shot = allShots.find((s) => s.id === detailId);
    Object.assign(shot, changes);
    fillDetailInfo(shot);
    renderAll();
    showEditForm(false);
    $("save-status").textContent = "Saved.";
    clearError();
  } catch (e) {
    showError(e.message);
  } finally {
    $("save").disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Wire up the page
// ---------------------------------------------------------------------------

$("hero-prev").addEventListener("click", () => { heroIndex = Math.max(0, heroIndex - 1); updateHero(); });
$("hero-next").addEventListener("click", () => { heroIndex = Math.min(recentShots().length - 1, heroIndex + 1); updateHero(); });
// Swipe the card stack on touch screens.
let touchX = null;
$("stack").addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; }, { passive: true });
$("stack").addEventListener("touchend", (e) => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) < 40) return;
  (dx < 0 ? $("hero-next") : $("hero-prev")).click();
});

$("week-prev").addEventListener("click", () => { weekStart = addDays(weekStart, -7); renderWeek(); });
$("week-next").addEventListener("click", () => { weekStart = addDays(weekStart, 7); renderWeek(); });

for (const btn of document.querySelectorAll(".segmented button")) {
  btn.addEventListener("click", () => {
    sortMode = btn.dataset.sort;
    document.querySelectorAll(".segmented button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    renderCatalogue();
  });
}
for (const id of ["min-rating", "from", "to"]) {
  $(id).addEventListener("change", renderCatalogue);
}
$("clear-filters").addEventListener("click", () => {
  $("min-rating").value = "0";
  $("from").value = "";
  $("to").value = "";
  renderCatalogue();
});

$("d-close").addEventListener("click", closeDetail);
$("d-edit").addEventListener("click", () => showEditForm(true));
$("cancel").addEventListener("click", () => showEditForm(false));
$("edit-form").addEventListener("submit", saveShot);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && detailId != null) closeDetail();
});

if (typeof Chart === "undefined") {
  showError("Chart.js didn't load from cdn.jsdelivr.net. Check your internet connection and reload.");
} else {
  loadShots();
}
