// app.js - brewOS dashboard.
//
// Talks to Supabase's REST API (PostgREST) directly with fetch():
//   GET   /rest/v1/shots?select=*                 list shots
//   GET   /rest/v1/shots?created_at=gt.<time>     shots newer than <time> (live polling)
//   GET   /rest/v1/readings?shot_id=eq.<id>       readings of one shot
//   PATCH /rest/v1/shots?id=eq.<id>               edit a shot (signed-in owner only)
//   POST  /storage/v1/object/list/shot-photos      which shots have your own photo
//   POST/DELETE /storage/v1/object/shot-photos/<id>.jpg   upload / remove a photo (owner only)
// Reads use only the publishable key, in the "apikey" header. Edits also send
// the owner's own access token as "Authorization: Bearer ..." (see auth.js);
// the publishable key is never sent as a Bearer token.
//
// Note on column names: the live "shots" table stores the roast date in a
// column called "date" and also has a "grind" column.
//
// Everything that comes from the database is untrusted (anyone with the
// publishable key can insert rows), so it's only ever put on the page with
// textContent, never innerHTML.
//
// Page sections (see index.html):
//   1. hero       - the 5 most recent shots as a swipeable stack of photo cards
//   2. week view  - one tile per day; click a day to open its latest pour
//   3. detail     - full-screen view of one shot: facts, numbers, charts
//   footer        - "Live" indicator, owner sign in / sign out
//
// The site is read-only for visitors: the edit button and form are only
// created (not just un-hidden) once the owner has signed in.
//
// Demo mode: add ?demo to the URL (see demo.js). ?demo&live adds fake shots.
// Demo mode is always read-only and has no sign-in.

"use strict";

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const PARAMS = new URLSearchParams(location.search);
const DEMO = PARAMS.has("demo");
const DEMO_LIVE = DEMO && PARAMS.has("live");

const HERO_COUNT = 5;            // how many recent shots the card stack shows
const POLL_MS = 10000;           // look for new shots every 10 s...
const POLL_SLOW_MS = 30000;      // ...or every 30 s after repeated failures
const FAILS_BEFORE_SLOW = 3;     // failures in a row before slowing down / showing "Offline"
const FRESH_MS = 120000;         // a shot younger than 2 min may still be uploading readings
const MAX_PENDING_POLLS = 30;    // stop waiting for a shot's readings after ~5 min of polls
const EPOCH = "1970-01-01T00:00:00Z";

// Photos for the hero cards (CC0, see images/CREDITS.md). A shot always gets
// the same photo: shot id modulo the number of photos.
const COFFEE_IMAGES = ["images/coffee-1.jpg", "images/coffee-2.jpg", "images/coffee-3.jpg",
                       "images/coffee-4.jpg", "images/coffee-5.jpg"];

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let allShots = [];               // every shot, newest first
let dayIndex = new Map();        // "YYYY-MM-DD" -> that day's shots, newest first
let loaded = false;              // has the first full load succeeded?
let newestIso = null;            // created_at of the newest shot, exactly as the database sent it

// Readings. A finished shot's readings never change, so they're fetched once.
// A brand-new shot's readings are still arriving (the board uploads them in
// batches after creating the shot row), so those are re-fetched on every poll
// until the count stops growing ("pending").
const readingsFinal = new Map();     // shot id -> readings array (complete)
const readingsInflight = new Map();  // shot id -> Promise (request under way)
const pending = new Map();           // shot id -> { readings, count, same, polls }
const arrivedLive = new Set();       // ids of shots that appeared while the page was open

let heroIndex = 0;               // first card in view in the carousel
let weekStart = null;            // Date: Monday of the week shown in week view
let detailId = null;             // shot open in the detail overlay (null = closed)
let charts = [];                 // Chart.js instances in the detail overlay
let lastFocus = null;            // element to re-focus when the overlay closes

// Your own photos (Supabase Storage bucket "shot-photos", one <id>.jpg per
// shot). Shots without one use a stock coffee photo.
const photos = new Map();        // shot id -> photo URL
const PHOTO_BUCKET = "shot-photos";
const PHOTO_MAX_PX = 1600;       // longest side after shrinking
const PHOTO_EVERY_POLLS = 6;     // re-check the photo list about once a minute
let pollCount = 0;

let pollTimer = null;            // setTimeout handle of the next poll
let polling = false;             // a poll is running right now
let failures = 0;                // polls that failed in a row
let liveState = null;            // what the footer indicator shows now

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
// replies). Throws an Error with a message that says what to do; the error's
// .status is the HTTP status (0 if the request didn't get through at all).
async function api(path, options = {}) {
  checkConfig();
  const headers = {
    apikey: SUPABASE_KEY,
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };

  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...options, headers });
  } catch (e) {
    const err = new Error("Couldn't reach Supabase. Check your internet connection and SUPABASE_URL in config.js.");
    err.status = 0;
    throw err;
  }

  if (!res.ok) {
    // PostgREST explains errors in a JSON body: {"message": "...", "hint": "..."}
    let detail = "";
    try {
      const body = await res.json();
      detail = [body.message, body.hint].filter(Boolean).join(" ");
    } catch (e) { /* body wasn't JSON */ }

    const err = new Error(res.status === 401 || res.status === 403
      ? `Supabase refused the request (HTTP ${res.status}). Check that SUPABASE_KEY in config.js is the publishable key and that the tables allow access for it. Supabase said: ${detail}`
      : `Supabase request failed (HTTP ${res.status}). ${detail}`);
    err.status = res.status;
    throw err;
  }

  const text = await res.text();     // PATCH with return=minimal replies empty
  return text ? JSON.parse(text) : null;
}

// Where the data comes from: Supabase, or the fake data in demo.js.
const source = DEMO ? BrewDemo.createSource({ live: DEMO_LIVE }) : {
  listShots: () => api("shots?select=*&order=created_at.desc"),
  // created_at contains "+" (as in +00:00), which must be encoded or the
  // server would read it as a space.
  shotsSince: (iso) => api(`shots?select=*&created_at=gt.${encodeURIComponent(iso)}&order=created_at.asc`),
  readings: (id) => api(`readings?shot_id=eq.${encodeURIComponent(id)}&select=t_ms,temp_c,pressure_bar,weight_g&order=t_ms.asc`),
  // Edit one shot as the signed-in owner. return=representation sends the
  // changed row back, so we can tell if nothing was actually saved.
  updateShot: async (id, changes) => {
    const token = await BrewAuth.accessToken();
    const rows = await api(`shots?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation", Authorization: `Bearer ${token}` },
      body: JSON.stringify(changes),
    });
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Nothing was saved: the database didn't accept the change.");
    return rows[0];
  },
};

// Can this visitor edit? Only a signed-in user labelled "owner" (see
// database/roles.sql), never in demo mode. The database enforces the same rule.
const canEdit = () => !DEMO && BrewAuth.isSignedIn() && BrewAuth.role() === "owner";

function showError(message) {
  $("error").textContent = message;
  $("error").hidden = false;
}
function clearError() {
  $("error").hidden = true;
}

// ---------------------------------------------------------------------------
// Readings: fetched once when complete, re-fetched while still arriving
// ---------------------------------------------------------------------------

// Could this shot's readings still be uploading?
function mightBeUploading(shot) {
  return arrivedLive.has(shot.id) || Date.now() - Date.parse(shot.created_at) < FRESH_MS;
}

// Is this shot still waiting for the rest of its readings?
const isRecording = (id) => pending.has(id);

// Readings of one shot (a Promise of an array). Complete readings come from
// the cache; a recording shot returns what has arrived so far.
function getReadings(shot) {
  const id = shot.id;
  if (readingsFinal.has(id)) return Promise.resolve(readingsFinal.get(id));
  if (pending.has(id)) return Promise.resolve(pending.get(id).readings);
  if (readingsInflight.has(id)) return readingsInflight.get(id);

  const p = source.readings(id).then((readings) => {
    if (mightBeUploading(shot)) {
      // Don't trust this yet: keep re-fetching on each poll (see refreshPending).
      pending.set(id, { readings, count: readings.length, same: 0, polls: 0 });
    } else {
      readingsFinal.set(id, readings);
    }
    return readings;
  }).finally(() => readingsInflight.delete(id));
  readingsInflight.set(id, p);
  return p;
}

// Called on every poll: re-fetch the readings of recording shots. Once the
// count has stayed the same for two polls in a row, the upload is done: cache
// the readings and draw the real trace.
async function refreshPending() {
  for (const [id, st] of [...pending]) {
    const shot = allShots.find((s) => s.id === id);
    const readings = await source.readings(id);
    const unchanged = readings.length === st.count;
    // 0 readings "not changing" doesn't count while the shot is new: the first
    // batch usually lands a few seconds after the shot row.
    const countsAsStable = unchanged && (readings.length > 0 || !mightBeUploading(shot));
    st.same = countsAsStable ? st.same + 1 : 0;
    st.count = readings.length;
    st.readings = readings;
    st.polls++;
    if (st.same >= 2 || st.polls >= MAX_PENDING_POLLS) {
      pending.delete(id);
      readingsFinal.set(id, readings);
      refreshShotViews(id);
    }
  }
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

// Group shots by local day (allShots is newest first, so each day's list is too).
function rebuildDayIndex() {
  dayIndex = new Map();
  for (const s of allShots) {
    const key = ymd(s.created_at);
    if (!dayIndex.has(key)) dayIndex.set(key, []);
    dayIndex.get(key).push(s);
  }
}
const shotsOnDay = (day) => dayIndex.get(day) || [];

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

// Numbers can come from anyone's insert: only format real finite numbers.
const fmt = (v, decimals) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(decimals) : "-");

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

// Create an element with a class and text (textContent, never innerHTML, so
// text from the database can never run as HTML).
function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

// "● Recording..." label for shots whose readings are still arriving.
function recordingLabel() {
  const span = el("span", "recording");
  span.append(el("span", "rec-dot"), "Recording...");
  return span;
}

// A little SVG picture of a shot (used on the week view's day tiles):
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
  const maxW = Math.max(40, ...readings.map((r) => (Number.isFinite(r.weight_g) ? r.weight_g : 0)));
  // [column, value that maps to the bottom, value that maps to the top, colour, dashed?]
  const lines = [
    ["temp_c", 60, 100, cssVar("--weight"), true],
    ["weight_g", 0, maxW, cssVar("--weight"), false],
    ["pressure_bar", 0, 11, cssVar("--pressure"), false],
  ];
  for (const [key, lo, hi, color, dashed] of lines) {
    const pts = readings
      .filter((r) => Number.isFinite(r[key]) && Number.isFinite(r.t_ms))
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

// First full load. Returns true on success. On failure the page shows the
// error, and the poll loop keeps retrying quietly.
async function loadShots() {
  try {
    allShots = await source.listShots();
  } catch (e) {
    if (!loaded) {
      allShots = [];
      rebuildDayIndex();
      weekStart = mondayOf(new Date());
      renderAll();
      showError(e.message);
    }
    return false;
  }
  loaded = true;
  clearError();
  newestIso = allShots.length ? allShots[0].created_at : null;
  rebuildDayIndex();
  heroIndex = 0;
  weekStart = mondayOf(allShots.length ? new Date(allShots[0].created_at) : new Date());
  renderAll();
  return true;
}

function renderAll() {
  renderHero();
  renderWeek();
}

// Redraw only the parts of the page that show this shot's readings.
function refreshShotViews(id) {
  const shot = allShots.find((s) => s.id === id);
  if (!shot) return;
  const card = $("stack").querySelector(`.card[data-id="${id}"]:not(.leaving)`);
  if (card) fillCardMeta(card, shot);
  const day = ymd(shot.created_at);
  if (shotsOnDay(day)[0]?.id === id) replaceDayTile(day);
  if (detailId === id) renderDetailReadings(shot);
}

// ---------------------------------------------------------------------------
// Live updates: poll for new shots
// ---------------------------------------------------------------------------

function startPolling() {
  if (DEMO && !DEMO_LIVE) return;           // plain demo mode never polls
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(pollTimer);   // pause while the tab is hidden
    else poll();                                    // catch up at once when it's back
  });
  schedulePoll();
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (document.hidden) return;
  pollTimer = setTimeout(poll, failures >= FAILS_BEFORE_SLOW ? POLL_SLOW_MS : POLL_MS);
}

async function poll() {
  if (polling) return;
  polling = true;
  clearTimeout(pollTimer);
  try {
    if (!loaded) {
      if (!(await loadShots())) throw new Error("still can't load shots");
    } else {
      const fresh = await source.shotsSince(newestIso || EPOCH);
      if (fresh.length) handleNewShots(fresh);
      await refreshPending();
      if (++pollCount % PHOTO_EVERY_POLLS === 0) loadPhotos();
    }
    failures = 0;
  } catch (e) {
    failures++;                             // quiet: only the footer indicator changes
  } finally {
    polling = false;
    updateLiveIndicator();
    schedulePoll();
  }
}

// New shots arrived (oldest first).
function handleNewShots(fresh) {
  const prevNewest = allShots[0];
  const added = [];
  for (const shot of fresh) {
    if (allShots.some((s) => s.id === shot.id)) continue;
    allShots.unshift(shot);
    arrivedLive.add(shot.id);
    added.push(shot);
  }
  if (added.length === 0) return;
  newestIso = allShots[0].created_at;
  rebuildDayIndex();

  // Card stack: slide the new shot(s) in at the front.
  if (!prevNewest) renderHero();
  else addHeroCards(added);

  // Week view: if it was showing the newest week, follow the new shot into a
  // new week; otherwise just redraw the day tiles that changed.
  const newestWeek = mondayOf(new Date(allShots[0].created_at));
  const wasOnNewestWeek = !prevNewest || weekStart.getTime() === mondayOf(new Date(prevNewest.created_at)).getTime();
  if (wasOnNewestWeek && newestWeek.getTime() !== weekStart.getTime()) {
    weekStart = newestWeek;
    renderWeek();
  } else {
    new Set(added.map((s) => ymd(s.created_at))).forEach(replaceDayTile);
    updateWeekMeta();
  }

  // Start tracking the new shots' readings (they show "Recording..." meanwhile).
  added.forEach((s) => getReadings(s).then(() => refreshShotViews(s.id)).catch(() => {}));

  // The detail view, if open, is left alone: just tell the user.
  const last = added[added.length - 1];
  showToast(added.length === 1
    ? `New shot · ${hhmm(last.created_at)} · ${shotTitle(last)}`
    : `${added.length} new shots`);
}

// Footer indicator: "Live", or "Offline" after repeated failures.
function updateLiveIndicator() {
  const state = DEMO ? (DEMO_LIVE ? "demo-live" : "demo") : (failures >= FAILS_BEFORE_SLOW ? "offline" : "live");
  if (state === liveState) return;          // don't touch the DOM if nothing changed
  liveState = state;
  const text = { live: "Live", offline: "Offline", demo: "Demo", "demo-live": "Demo · live" }[state];
  $("live").dataset.state = state;
  $("live-text").textContent = text;
  $("live").title = state === "offline"
    ? "Can't reach the database right now. Retrying every 30 seconds."
    : state === "live" ? "Checking for new shots every 10 seconds." : "Demo data, not the real database.";
}

// Small message at the bottom of the screen that fades away by itself.
let toastTimer = null;
function showToast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  requestAnimationFrame(() => t.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove("show");
    setTimeout(() => { if (!t.classList.contains("show")) t.hidden = true; }, 300);
  }, 4000);
}

// ---------------------------------------------------------------------------
// 1. Hero carousel: landscape cards, two at a time, swipeable
// ---------------------------------------------------------------------------

const MIN_CARDS = 3;              // fill the row with empty cards up to this many (2 in view + 1 peeking)

function recentShots() {
  return allShots.slice(0, HERO_COUNT);   // allShots is already newest first
}

// Title line of a shot (cards, week tiles, detail view): the "bean" field.
// NOTE: the firmware still writes "SIMULATED" here. Later this line should
// show the drink name instead (Latte, Cappuccino...), once the board or the
// edit form records it.
const shotTitle = (shot) => shot.bean || "Unknown bean";

// Notes as shown on the page. Older simulated shots have the note
// "simulated" in lower case; show it in capitals like the title.
const notesText = (shot) => (typeof shot.notes === "string" && shot.notes.trim().toLowerCase() === "simulated" ? "SIMULATED" : shot.notes);

function renderHero() {
  const recent = recentShots();
  const track = $("stack");
  track.replaceChildren(...recent.map(makeCard));
  padEmptyCards();
  $("carousel").scrollTo({ left: 0, behavior: "instant" });

  if (recent.length === 0) {
    $("hero-date").textContent = "No shots yet";
    $("hero-bean").textContent = "Press the BOOT button on the board to pull your first shot. It will appear here by itself.";
  }
  updateHero();
}

// Keep at least MIN_CARDS cards in the row: add or drop empty placeholders.
function padEmptyCards() {
  const track = $("stack");
  const real = track.querySelectorAll(".card:not(.empty-card):not(.leaving)").length;
  let empties = [...track.querySelectorAll(".empty-card")];
  while (real + empties.length > MIN_CARDS && empties.length) empties.pop().remove();
  for (let n = real + empties.length; n < MIN_CARDS; n++) {
    const blank = el("div", "card empty-card", "No pour yet");
    blank.setAttribute("aria-hidden", "true");
    track.append(blank);
  }
}

// One card: details on the left, coffee photo on the right.
function makeCard(shot) {
  const card = el("button", "card");
  card.type = "button";
  card.dataset.id = shot.id;   // lets other code find this shot's card
  // A card opens just its own shot (no switching to other pours that day).
  card.addEventListener("click", () => openDetail(shot.id, card));

  const body = el("div", "card-body");
  const top = el("div", "row-between");
  top.append(el("span", "label", "Logged"), el("span", "label", hhmm(shot.created_at)));
  body.append(top,
              el("div", "card-date", dayMonth(shot.created_at)),
              el("div", "card-title", shotTitle(shot)),
              el("div", "card-meta", " "));

  // Coffee photo (decorative, so empty alt text).
  const photo = el("div", "photo");
  const img = el("img");
  img.src = photoUrl(shot.id);
  img.alt = "";
  img.loading = "lazy";
  photo.append(img);

  card.append(body, photo);
  card.setAttribute("aria-label", `${dayMonth(shot.created_at)} ${hhmm(shot.created_at)}, ${shotTitle(shot)}. Open full shot.`);
  fillCardMeta(card, shot);
  return card;
}

// Bottom line of a card: "4 / 5 · notes", or "Recording..." while the
// shot's readings are still arriving.
function fillCardMeta(card, shot) {
  const meta = card.querySelector(".card-meta");
  const show = () => {
    if (isRecording(shot.id)) {
      meta.replaceChildren(recordingLabel());
      return;
    }
    const rating = el("span", "rating", shot.rating ? `Rated ${shot.rating} / 5` : "Not rated");
    meta.replaceChildren(rating, el("span", "notes", notesText(shot) || "No notes"));
  };
  show();
  getReadings(shot).then(show).catch(() => {});
}

// Put new shots' cards at the front (they fade in), drop cards past the
// 5th and spare empty placeholders, and scroll back to the start so the
// new card is in view.
function addHeroCards(added) {
  const track = $("stack");
  for (const shot of added) {
    const card = makeCard(shot);
    card.classList.add("arriving");
    track.prepend(card);
    setTimeout(() => card.classList.remove("arriving"), 500);
  }
  const real = [...track.querySelectorAll(".card:not(.empty-card)")];
  real.slice(HERO_COUNT).forEach((old) => old.remove());
  padEmptyCards();
  // Wait two frames so the browser has finished re-snapping to the new
  // layout, then glide back to the start.
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("carousel").scrollTo({ left: 0, behavior: reduced ? "instant" : "smooth" });
  }));
  updateHero();
}

// Distance from one card to the next (card width + gap), in pixels.
function cardStep() {
  const cards = $("stack").children;
  if (cards.length > 1) return cards[1].offsetLeft - cards[0].offsetLeft;
  return cards.length ? cards[0].offsetWidth : 1;
}

// Update the heading, counter, arrows and edge fades from the scroll position.
function updateHero() {
  const recent = recentShots();
  const box = $("carousel");
  const step = cardStep() || 1;
  const maxScroll = box.scrollWidth - box.clientWidth;
  const atStart = box.scrollLeft <= 2;
  const atEnd = box.scrollLeft >= maxScroll - 2;
  heroIndex = Math.round(box.scrollLeft / step);
  const fullyVisible = Math.max(1, Math.floor((box.clientWidth + 1) / step));

  box.classList.toggle("more-left", !atStart);
  box.classList.toggle("more-right", !atEnd);
  $("hero-prev").disabled = atStart;
  $("hero-next").disabled = atEnd;

  if (recent.length) {
    const newest = recent[0];
    $("hero-date").textContent = `${dayMonth(newest.created_at)},`;
    $("hero-bean").textContent = shotTitle(newest);
    const first = Math.min(heroIndex + 1, recent.length);
    const last = Math.min(heroIndex + fullyVisible, recent.length);
    $("hero-count").textContent = first === last ? `${pad(first)} / ${pad(recent.length)}`
                                                 : `${pad(first)}–${pad(last)} / ${pad(recent.length)}`;
  } else {
    $("hero-count").textContent = "";
  }
  $("hero-hint").hidden = recent.length === 0;
}

// Arrows: move one card along (the carousel snaps to whole cards).
function scrollCards(direction) {
  $("carousel").scrollBy({ left: direction * cardStep() });
}

// Mouse drag (touch screens and trackpads already swipe natively).
// A drag of more than a few pixels doesn't count as a click on a card.
function enableDragScroll(box) {
  let startX = 0, startScroll = 0, pointer = null, dragged = false;
  box.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    pointer = e.pointerId;
    startX = e.clientX;
    startScroll = box.scrollLeft;
    dragged = false;
  });
  box.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointer) return;
    const dx = e.clientX - startX;
    if (!dragged && Math.abs(dx) > 6) {
      dragged = true;
      box.classList.add("dragging");
      box.setPointerCapture(pointer);
    }
    if (dragged) box.scrollLeft = startScroll - dx;
  });
  const end = (e) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    if (!dragged) return;
    box.classList.remove("dragging");
    // Settle on the nearest card.
    const step = cardStep() || 1;
    box.scrollTo({ left: Math.round(box.scrollLeft / step) * step, behavior: "smooth" });
  };
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  // Swallow the click that follows a drag.
  box.addEventListener("click", (e) => {
    if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; }
  }, true);
}

// ---------------------------------------------------------------------------
// 2. Week view
// ---------------------------------------------------------------------------

function weekDays() {
  return [...Array(7)].map((_, i) => addDays(weekStart, i));
}

function renderWeek() {
  $("days").replaceChildren(...weekDays().map(makeDayTile));
  updateWeekMeta();
}

// Heading, arrow buttons and empty message of the week view.
function updateWeekMeta() {
  const days = weekDays();
  const first = days[0], last = days[6];
  // "21 – 27 Dec", or "29 Dec – 4 Jan" when the week crosses a month
  $("week-range").textContent = first.getMonth() === last.getMonth()
    ? `${first.getDate()} – ${dayMonth(last)}`
    : `${dayMonth(first)} – ${dayMonth(last)}`;
  // Don't page into weeks that haven't happened yet.
  $("week-next").disabled = addDays(weekStart, 7) > new Date();
  const oldest = allShots.length ? new Date(allShots[allShots.length - 1].created_at) : new Date();
  $("week-prev").disabled = weekStart <= mondayOf(oldest);

  const anyThisWeek = days.some((d) => shotsOnDay(ymd(d)).length > 0);
  const empty = $("week-empty");
  if (allShots.length === 0) {
    empty.textContent = loaded ? "No shots yet. Press the BOOT button on the board to record one." : "";
  } else if (!anyThisWeek) {
    empty.textContent = "No pours this week. Use the arrows to see other weeks.";
  }
  empty.hidden = anyThisWeek || !empty.textContent;
}

// One day tile.
function makeDayTile(d) {
  const key = ymd(d);
  const pours = shotsOnDay(key);              // newest first
  const tile = el("button", "day" + (pours.length ? " has-shots" : ""));
  tile.type = "button";
  tile.dataset.day = key;
  tile.disabled = pours.length === 0;
  const top = el("div", "top");
  top.append(el("span", "dow", weekday(d)), el("span", "num", String(d.getDate())));
  const mini = el("div", "mini");
  const bottom = el("div", "bottom");
  if (pours.length) {
    const latest = pours[0];
    bottom.append(el("span", null, shotTitle(latest)),
                  el("span", null, pours.length > 1 ? `${pours.length} pours` : ""));
    getReadings(latest).then((r) => {
      if (isRecording(latest.id)) {
        mini.classList.add("is-recording");
        mini.replaceChildren(recordingLabel());     // no half-drawn trace
      } else {
        mini.classList.remove("is-recording");
        mini.replaceChildren(miniTrace(r));
      }
    }).catch(() => {});
    tile.dataset.id = latest.id;   // lets closeDetail() find it again after a redraw
    tile.setAttribute("aria-label", `${weekday(d)} ${dayMonth(d)}, ${shotTitle(latest)}: ${pours.length} pour${pours.length > 1 ? "s" : ""}. Open the latest.`);
    // Open the day's latest pour; the detail view lets you switch to the others.
    tile.addEventListener("click", () => openDetail(latest.id, tile, { dayPours: true }));
  } else {
    mini.style.background = "none";
    bottom.append(el("span", null, "No log"));
  }
  tile.append(top, mini, bottom);
  return tile;
}

// Swap one day's tile for a freshly built one (only if it's on screen),
// keeping keyboard focus on it if it had it.
function replaceDayTile(key) {
  const old = $("days").querySelector(`.day[data-day="${key}"]`);
  if (!old) return;
  const fresh = makeDayTile(parseYmd(key));
  const hadFocus = document.activeElement === old;
  old.replaceWith(fresh);
  if (hadFocus) fresh.focus();
}

// ---------------------------------------------------------------------------
// 3. Detail overlay
// ---------------------------------------------------------------------------

// dayPours: show buttons for the other pours of the same day (only when
// opened from the week view).
let detailDayPours = false;
function openDetail(id, fromElement, { dayPours = false } = {}) {
  const shot = allShots.find((s) => s.id === id);
  if (!shot) return;
  detailId = id;
  detailDayPours = dayPours;
  lastFocus = fromElement || document.activeElement;

  $("detail").hidden = false;
  document.body.classList.add("no-scroll");
  $("detail").scrollTop = 0;
  renderEditControls();
  fillDetailInfo(shot);
  renderDayPours(shot);
  $("d-close").focus();

  destroyCharts();
  $("charts-empty").textContent = "Loading readings...";
  $("charts-empty").hidden = false;
  $("table-wrap").hidden = true;
  renderStats($("d-stats"), [["-", "g out"], ["-", "°C avg"], ["-", "sec shot time"], ["-", "bar peak"], ["-", "g/s avg"]]);

  getReadings(shot).then(() => {
    if (detailId === id) renderDetailReadings(shot);
  }).catch((e) => {
    if (detailId !== id) return;
    $("charts-empty").textContent = "Couldn't load the readings for this shot.";
    showError(e.message);
  });
}

// Numbers, charts and table of the open shot (or "Recording..." while its
// readings are still arriving).
function renderDetailReadings(shot) {
  if (isRecording(shot.id)) {
    destroyCharts();
    $("charts-empty").replaceChildren(recordingLabel(), " The trace appears as soon as the board has finished uploading.");
    $("charts-empty").hidden = false;
    $("table-wrap").hidden = true;
    return;
  }
  getReadings(shot).then((readings) => {
    if (detailId !== shot.id) return;
    const s = shotStats(readings);
    renderStats($("d-stats"), [
      [fmt(s.weightFinal, 1), "g out"], [fmt(s.tempAvg, 1), "°C avg"], [String(s.seconds ?? "-"), "sec shot time"],
      [fmt(s.pressurePeak, 1), "bar peak"], [fmt(s.flowAvg, 2), "g/s avg"],
    ]);
    renderCharts(readings, s);
    renderTable(readings);
  });
}

function closeDetail() {
  const id = detailId;
  detailId = null;
  destroyCharts();
  $("detail").hidden = true;
  document.body.classList.remove("no-scroll");
  // Put keyboard focus back where it was. If the page was redrawn meanwhile,
  // the old element is gone, so find its redrawn twin (same kind, same
  // data-id), falling back to anything showing this shot.
  let target = lastFocus;
  if (!target || !document.contains(target)) {
    const kind = lastFocus && lastFocus.classList.contains("day") ? ".day" : ".card";
    target = document.querySelector(`${kind}[data-id="${lastFocus?.dataset.id}"]`)
          || document.querySelector(`[data-id="${id}"]`);
  }
  if (target) target.focus();
}

// If the shot's day has more than one pour, show one pill per pour
// ("19:40", "19:27") so you can switch between them without leaving.
// Each button is one pour, labelled with the time it was logged (not how
// long it took: that's the "seconds" number below).
function renderDayPours(shot) {
  const pours = shotsOnDay(ymd(shot.created_at));
  $("d-pours-box").hidden = !detailDayPours || pours.length < 2;
  $("d-pours-label").textContent = `${pours.length} pours on ${dayMonth(shot.created_at)} · logged at`;
  $("d-pours").replaceChildren(...pours.map((p) => {
    const pill = el("button", "pill", hhmm(p.created_at));
    pill.type = "button";
    pill.setAttribute("aria-pressed", String(p.id === shot.id));
    pill.setAttribute("aria-label", `Pour logged at ${hhmm(p.created_at)}`);
    pill.addEventListener("click", () => { if (p.id !== detailId) openDetail(p.id, lastFocus, { dayPours: true }); });
    return pill;
  }));
}

function fillDetailInfo(shot) {
  $("d-logged").textContent = `Logged ${weekday(shot.created_at)} at ${hhmm(shot.created_at)}`;
  $("d-photo").src = photoUrl(shot.id);
  $("d-date").textContent = dayMonth(shot.created_at);
  $("d-bean").textContent = shotTitle(shot);
  $("d-roast").textContent = shot.date ? dayMonthYear(parseYmd(shot.date)) : "Not set";
  $("d-grind").textContent = shot.grind ?? "Not set";
  $("d-rating-text").textContent = shot.rating ? `${shot.rating} / 5` : "Not rated";
  $("d-id").textContent = `#${shot.id}`;
  $("d-notes").textContent = notesText(shot) || "-";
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
  $("charts-empty").hidden = false;
  if (readings.length === 0) {
    $("charts-empty").textContent = "This shot has no readings. The upload may have failed: check the board's serial log.";
    return;
  }

  const flow = flowSeries(readings);
  const valuesOf = (key) => (key === "flow" ? flow : readings.map((r) => (Number.isFinite(r[key]) ? r[key] : null)));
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
            titleFont: { family: "Inter", weight: "500", size: 13 },
            bodyFont: { family: "Inter", size: 13 },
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
            ticks: { display: isLast, color: tick, stepSize: 5, font: { family: "Inter", size: 12 }, callback: (v) => `${v}s` },
          },
          y: {
            min: yMin, max: yMax,
            grid: { color: grid }, border: { display: false },
            ticks: { color: tick, font: { family: "Inter", size: 12 },
                     callback: (v) => (Number.isInteger(v) ? v : v.toFixed(1)) },
            // Exactly three labels: bottom, middle, top (like the design).
            afterBuildTicks: (axis) => { axis.ticks = [yMin, (yMin + yMax) / 2, yMax].map((value) => ({ value })); },
            // Same y-axis width in every chart so the plots line up exactly.
            afterFit: (axis) => { axis.width = 38; },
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
// Edit form (inside the detail overlay, signed-in owner only)
// ---------------------------------------------------------------------------

// Put the "Edit details" button under the shot's facts if the owner is
// signed in, or take the button and any open form away if not. Visitors
// never have them in the page at all.
function renderEditControls(statusText = "") {
  $("edit-form")?.remove();
  $("edit-controls")?.remove();
  $("d-view").hidden = false;
  if (!canEdit() || detailId == null) return;

  const box = el("div", "edit-controls");
  box.id = "edit-controls";
  const button = el("button", "link", "Edit details");
  button.id = "d-edit";
  button.type = "button";
  button.addEventListener("click", showEditForm);
  const status = el("span", "small muted", statusText);
  status.id = "save-status";
  status.setAttribute("role", "status");
  box.append(button, status);
  box.append(photoControls(detailId));
  $("d-view").append(box);
}

// ---------------------------------------------------------------------------
// Your own photos (Supabase Storage)
// ---------------------------------------------------------------------------

// The photo for a shot: yours if you uploaded one, otherwise a stock photo
// (always the same one for a shot: shot id modulo the number of photos).
function photoUrl(id) {
  return photos.get(Number(id)) || COFFEE_IMAGES[Math.abs(Number(id) || 0) % COFFEE_IMAGES.length];
}

// Send one request to the Storage API. Same error style as api().
async function storageApi(path, options = {}) {
  checkConfig();
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/storage/v1/${path}`, {
      ...options, headers: { apikey: SUPABASE_KEY, ...(options.headers || {}) },
    });
  } catch (e) {
    const err = new Error("Couldn't reach Supabase. Check your internet connection.");
    err.status = 0;
    throw err;
  }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
  if (!res.ok) {
    const said = body && typeof body.message === "string" ? body.message : `HTTP ${res.status}`;
    const err = new Error(said);
    err.status = res.status;
    throw err;
  }
  return body;
}

// Find out which shots have your own photo. Quiet on failure (cards just
// keep their stock photos). Updates any card whose photo changed.
async function loadPhotos() {
  if (DEMO) return;
  let files;
  try {
    files = await storageApi(`object/list/${PHOTO_BUCKET}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: "", limit: 1000, offset: 0, sortBy: { column: "name", order: "asc" } }),
    });
  } catch (e) {
    return;
  }
  if (!Array.isArray(files)) return;
  const next = new Map();
  for (const f of files) {
    // Only accept names this page makes itself: "<digits>.jpg".
    const m = typeof f?.name === "string" && /^(\d{1,15})\.jpg$/.exec(f.name);
    if (!m) continue;
    const version = encodeURIComponent(String(f.updated_at || f.created_at || ""));
    next.set(Number(m[1]), `${SUPABASE_URL}/storage/v1/object/public/${PHOTO_BUCKET}/${m[1]}.jpg?v=${version}`);
  }
  const changed = [...new Set([...photos.keys(), ...next.keys()])].filter((id) => photos.get(id) !== next.get(id));
  photos.clear();
  next.forEach((url, id) => photos.set(id, url));
  changed.forEach(updatePhotoViews);
}

// Show a shot's current photo wherever it appears.
function updatePhotoViews(id) {
  const img = $("stack").querySelector(`.card[data-id="${id}"] .photo img`);
  if (img) img.src = photoUrl(id);
  if (detailId === id) $("d-photo").src = photoUrl(id);
  if (detailId === id && $("photo-thumb")) {
    $("photo-thumb").src = photoUrl(id);
    $("photo-remove").hidden = !photos.has(id);
    $("photo-upload").textContent = photos.has(id) ? "Replace photo" : "Upload photo";
  }
}

// Shrink a photo to at most PHOTO_MAX_PX on its longest side and re-save it
// as JPEG. Re-saving also drops hidden data in the file, such as the GPS
// location a phone camera stores.
async function preparePhoto(file) {
  if (!file.type.startsWith("image/")) throw new Error("That file isn't a picture.");
  if (file.size > 40 * 1024 * 1024) throw new Error("That picture is too big (over 40 MB).");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch (e) {
    throw new Error("Couldn't read that picture. Try a JPG or PNG.");
  }
  const scale = Math.min(1, PHOTO_MAX_PX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.55]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= 5 * 1024 * 1024) return blob;     // the bucket's limit
  }
  throw new Error("Couldn't make that picture small enough to upload.");
}

// Thumbnail + "Upload photo" / "Remove photo" for the open shot (owner only).
function photoControls(id) {
  const box = el("div", "photo-controls");
  box.id = "photo-controls";
  const thumb = el("img", "thumb");
  thumb.id = "photo-thumb";
  thumb.alt = "Photo for this shot";
  thumb.src = photoUrl(id);

  const picker = el("input");
  picker.type = "file";
  picker.accept = "image/*";
  picker.hidden = true;
  picker.id = "photo-picker";
  const upload = el("button", "link", photos.has(id) ? "Replace photo" : "Upload photo");
  upload.id = "photo-upload";
  upload.type = "button";
  upload.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    const file = picker.files && picker.files[0];
    picker.value = "";
    if (file) uploadPhoto(id, file);
  });

  const remove = el("button", "link", "Remove photo");
  remove.id = "photo-remove";
  remove.type = "button";
  remove.hidden = !photos.has(id);
  remove.addEventListener("click", () => removePhoto(id));

  const status = el("span", "small muted");
  status.id = "photo-status";
  status.setAttribute("role", "status");
  box.append(thumb, upload, remove, picker, status);
  return box;
}

const setPhotoStatus = (text) => { if ($("photo-status")) $("photo-status").textContent = text; };
function setPhotoBusy(busy) {
  for (const b of [$("photo-upload"), $("photo-remove")]) if (b) b.disabled = busy;
}

// A photo request failed. If the sign-in ran out, sign out like saveShot()
// does; otherwise show what went wrong.
function photoFailed(e, what) {
  if (e.status === 401 || /jwt|expired/i.test(e.message) || !BrewAuth.isSignedIn()) {
    const reason = "Session expired, sign in again.";
    if (BrewAuth.isSignedIn()) BrewAuth.signOut(reason);
    else onAuthChange(false, reason);
    return;
  }
  const hint = /bucket/i.test(e.message) ? " (has database/photos.sql been run?)"
             : /row-level security|policy/i.test(e.message) ? " (only the owner account can change photos)" : "";
  setPhotoStatus(`Couldn't ${what} the photo: ${e.message}${hint}`);
  setPhotoBusy(false);
}

async function uploadPhoto(id, file) {
  if (!canEdit()) return;
  setPhotoBusy(true);
  setPhotoStatus("Preparing...");
  try {
    const blob = await preparePhoto(file);
    setPhotoStatus("Uploading...");
    const token = await BrewAuth.accessToken();
    await storageApi(`object/${PHOTO_BUCKET}/${encodeURIComponent(String(id))}.jpg`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg", "x-upsert": "true", "cache-control": "3600" },
      body: blob,
    });
    photos.set(id, `${SUPABASE_URL}/storage/v1/object/public/${PHOTO_BUCKET}/${id}.jpg?v=${Date.now()}`);
    updatePhotoViews(id);
    setPhotoStatus("Photo uploaded.");
    setPhotoBusy(false);
  } catch (e) {
    photoFailed(e, "upload");
  }
}

async function removePhoto(id) {
  if (!canEdit() || !photos.has(id)) return;
  if (!confirm("Remove your photo from this shot? The card goes back to a stock coffee photo.")) return;
  setPhotoBusy(true);
  setPhotoStatus("Removing...");
  try {
    const token = await BrewAuth.accessToken();
    await storageApi(`object/${PHOTO_BUCKET}/${encodeURIComponent(String(id))}.jpg`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    photos.delete(id);
    updatePhotoViews(id);
    setPhotoStatus("Photo removed.");
    setPhotoBusy(false);
  } catch (e) {
    photoFailed(e, "remove");
  }
}

// A label wrapped around its input: <label><span>Bean</span><input></label>
function field(labelText, input, wide) {
  const label = el("label", wide ? "wide" : null);
  label.append(el("span", "label", labelText), input);
  return label;
}
function input(id, type, attrs = {}) {
  const i = el(type === "textarea" ? "textarea" : "input");
  i.id = id;
  if (type !== "textarea") i.type = type;
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  return i;
}

// Swap the facts for a form (PATCH /rest/v1/shots?id=eq.<id>).
function showEditForm() {
  const shot = allShots.find((s) => s.id === detailId);
  if (!shot || !canEdit()) return;

  const form = el("form", "edit-form");
  form.id = "edit-form";
  const bean = input("f-bean", "text", { maxlength: "200" });
  const date = input("f-date", "date");
  const grind = input("f-grind", "number", { step: "0.1", min: "0", max: "1000" });
  const rating = el("select");
  rating.id = "f-rating";
  for (const [value, text] of [["", "Not rated"], ["5", "5 - excellent"], ["4", "4 - good"],
                               ["3", "3 - okay"], ["2", "2 - poor"], ["1", "1 - bad"]]) {
    const o = el("option", null, text);
    o.value = value;
    rating.append(o);
  }
  const notes = input("f-notes", "textarea", { rows: "3", maxlength: "2000" });
  // .value, not innerHTML: whatever is in the database stays plain text.
  bean.value = shot.bean ?? "";
  date.value = shot.date ?? "";
  grind.value = shot.grind ?? "";
  rating.value = shot.rating != null ? String(shot.rating) : "";
  notes.value = shot.notes ?? "";

  const actions = el("div", "form-actions wide");
  const save = el("button", "solid", "Save");
  save.id = "save";
  save.type = "submit";
  const cancel = el("button", "link", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => { renderEditControls(); $("d-edit")?.focus(); });
  actions.append(save, cancel);

  form.append(field("Bean", bean), field("Roast date", date), field("Grind", grind),
              field("Rating", rating), field("Notes", notes, true), actions);
  form.addEventListener("submit", saveShot);
  $("d-view").hidden = true;
  $("d-view").after(form);
  bean.focus();
}

async function saveShot(event) {
  event.preventDefault();             // stop the browser reloading the page
  if (detailId == null || !canEdit()) return;
  const id = detailId;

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
    const saved = await source.updateShot(id, changes);
    // Update our copy instead of reloading everything.
    const shot = allShots.find((s) => s.id === id);
    Object.assign(shot, changes, saved && typeof saved === "object" ? {
      bean: saved.bean, date: saved.date, grind: saved.grind, rating: saved.rating, notes: saved.notes,
    } : {});
    rebuildDayIndex();
    renderAll();
    if (detailId === id) {
      fillDetailInfo(shot);
      renderDayPours(shot);
      renderEditControls("Saved.");
      $("d-edit")?.focus();
    }
    clearError();
  } catch (e) {
    if (e.status === 401 || e.status === 403 || !BrewAuth.isSignedIn()) {
      // The sign-in is no longer accepted (or a refresh just failed): forget
      // it and drop the edit UI.
      const reason = "Session expired, sign in again.";
      if (BrewAuth.isSignedIn()) BrewAuth.signOut(reason);   // tells onAuthChange
      else onAuthChange(false, reason);
    } else {
      showError(e.message);
      if ($("save")) $("save").disabled = false;
    }
  }
}

// ---------------------------------------------------------------------------
// Owner sign in (footer link + dialog)
// ---------------------------------------------------------------------------

// Footer: "Owner sign in", or "Signed in · Sign out". Nothing in demo mode.
function renderAuthFooter() {
  const box = $("auth");
  if (DEMO) { box.replaceChildren(); return; }
  if (BrewAuth.isSignedIn()) {
    const out = el("button", "link quiet", "Sign out");
    out.type = "button";
    out.addEventListener("click", () => BrewAuth.signOut());
    box.replaceChildren(el("span", "muted", canEdit() ? "Signed in" : "Signed in (view only)"), " · ", out);
  } else {
    const link = el("button", "link quiet", "Owner sign in");
    link.type = "button";
    link.addEventListener("click", openSignIn);
    box.replaceChildren(link);
  }
}

function openSignIn() {
  $("signin-error").textContent = "";
  $("signin-password").value = "";
  $("signin-submit").disabled = false;
  $("signin").showModal();
  $("signin-email").focus();
}

async function submitSignIn(event) {
  event.preventDefault();             // keep the dialog open while we ask Supabase
  const email = $("signin-email").value.trim();
  const passwordBox = $("signin-password");
  $("signin-error").textContent = "";
  $("signin-submit").disabled = true;
  try {
    checkConfig();
    // The password goes into this one request and nowhere else.
    await BrewAuth.signIn(email, passwordBox.value);
    passwordBox.value = "";
    $("signin").close();
    showToast(canEdit() ? "Signed in. You can now edit shots." : "Signed in, but this account can't edit shots.");
  } catch (e) {
    passwordBox.value = "";
    $("signin-error").textContent = e.message;
    $("signin-submit").disabled = false;
    passwordBox.focus();
  }
}

// Signed in or out (also when a session runs out): update the footer and
// add or remove the edit UI.
function onAuthChange(signedIn, reason) {
  renderAuthFooter();
  if (detailId != null) renderEditControls();
  if (!signedIn && reason === "Session expired, sign in again.") {
    showToast(reason);
    showError(reason);
  } else if (!signedIn) {
    showToast("Signed out.");
  }
}

// ---------------------------------------------------------------------------
// Wire up the page
// ---------------------------------------------------------------------------

$("hero-prev").addEventListener("click", () => scrollCards(-1));
$("hero-next").addEventListener("click", () => scrollCards(1));
// Keep the counter, arrows and fades in step with swiping and resizing.
let heroFrame = 0;
const queueHeroUpdate = () => { cancelAnimationFrame(heroFrame); heroFrame = requestAnimationFrame(updateHero); };
$("carousel").addEventListener("scroll", queueHeroUpdate, { passive: true });
addEventListener("resize", queueHeroUpdate);
enableDragScroll($("carousel"));

$("week-prev").addEventListener("click", () => { weekStart = addDays(weekStart, -7); renderWeek(); });
$("week-next").addEventListener("click", () => { weekStart = addDays(weekStart, 7); renderWeek(); });

$("d-close").addEventListener("click", closeDetail);
document.addEventListener("keydown", (e) => {
  // Escape inside the sign-in dialog closes only the dialog (the browser does that).
  if (e.key === "Escape" && detailId != null && !$("signin").open) closeDetail();
});

$("signin-form").addEventListener("submit", submitSignIn);
$("signin-cancel").addEventListener("click", () => { $("signin-password").value = ""; $("signin").close(); });
$("signin").addEventListener("close", () => { $("signin-password").value = ""; });

if (!DEMO) {
  BrewAuth.onChange(onAuthChange);
  BrewAuth.init();
}
renderAuthFooter();
updateLiveIndicator();
if (typeof Chart === "undefined") {
  showError("Chart.js didn't load from cdn.jsdelivr.net. Check your internet connection and reload.");
} else {
  loadShots().then(startPolling);
  loadPhotos();
}
