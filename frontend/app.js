"use strict";

// ?demo uses fake data from demo.js; ?demo&live also adds fake new shots.
const PARAMS = new URLSearchParams(location.search);
const DEMO = PARAMS.has("demo");
const DEMO_LIVE = DEMO && PARAMS.has("live");

const HERO_COUNT = 10;  // newest shots shown in the carousel
const POLL_MS = 10000;
const POLL_SLOW_MS = 30000;
const FAILS_BEFORE_SLOW = 3;  // failed polls before backing off and showing "Offline"
const FRESH_MS = 120000;  // a shot this new may still be uploading readings
const MAX_PENDING_POLLS = 30;  // give up waiting on a stalled upload after this many polls
const EPOCH = "1970-01-01T00:00:00Z";  // "since" value when there are no shots yet

// Stock photos for shots without an uploaded one.
const COFFEE_IMAGES = ["images/coffee-1.jpg", "images/coffee-2.jpg", "images/coffee-3.jpg",
                       "images/coffee-4.jpg", "images/coffee-5.jpg"];

let allShots = [];
let dayIndex = new Map();  // "YYYY-MM-DD" -> shots that day
let loaded = false;
let newestIso = null;  // raw created_at of the newest shot, for the "gt" poll filter

// Readings cache. pending: id -> { readings, count, same, polls } while a shot may still be uploading.
const readingsFinal = new Map();
const readingsInflight = new Map();
const pending = new Map();
const arrivedLive = new Set();  // shots that appeared while the page was open

let heroIndex = 0;
let weekStart = null;
let detailId = null;
let charts = [];
let lastFocus = null;

const photos = new Map();  // shot id -> uploaded photo URL
const PHOTO_BUCKET = "shot-photos";
const PHOTO_MAX_PX = 1600;
const PHOTO_EVERY_POLLS = 6;  // re-list photos every minute, not every poll
let pollCount = 0;

let pollTimer = null;
let polling = false;
let failures = 0;
let liveState = null;  // last state shown by the Live indicator

const $ = (id) => document.getElementById(id);

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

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
    let detail = "";
    try {
      const body = await res.json();
      detail = [body.message, body.hint].filter(Boolean).join(" ");
    } catch (e) {}

    const err = new Error(res.status === 401 || res.status === 403
      ? `Supabase refused the request (HTTP ${res.status}). Check that SUPABASE_KEY in config.js is the publishable key and that the tables allow access for it. Supabase said: ${detail}`
      : `Supabase request failed (HTTP ${res.status}). ${detail}`);
    err.status = res.status;
    throw err;
  }

  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const source = DEMO ? BrewDemo.createSource({ live: DEMO_LIVE }) : {
  listShots: () => api("shots?select=*&order=created_at.desc"),
  // encodeURIComponent so the "+" in a timezone offset survives.
  shotsSince: (iso) => api(`shots?select=*&created_at=gt.${encodeURIComponent(iso)}&order=created_at.asc`),
  readings: (id) => api(`readings?shot_id=eq.${encodeURIComponent(id)}&select=t_ms,temp_c,pressure_bar,weight_g&order=t_ms.asc`),
  updateShot: async (id, changes) => {
    const token = await BrewAuth.accessToken();
    // return=representation: an update blocked by RLS comes back as 0 rows, not an error.
    const rows = await api(`shots?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation", Authorization: `Bearer ${token}` },
      body: JSON.stringify(changes),
    });
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Nothing was saved: the database didn't accept the change.");
    return rows[0];
  },
};

// UI only; the database enforces the owner role.
const canEdit = () => !DEMO && BrewAuth.isSignedIn() && BrewAuth.role() === "owner";

function showError(message) {
  $("error").textContent = message;
  $("error").hidden = false;
}
function clearError() {
  $("error").hidden = true;
}

function mightBeUploading(shot) {
  return arrivedLive.has(shot.id) || Date.now() - Date.parse(shot.created_at) < FRESH_MS;
}

const isRecording = (id) => pending.has(id);

function getReadings(shot) {
  const id = shot.id;
  if (readingsFinal.has(id)) return Promise.resolve(readingsFinal.get(id));
  if (pending.has(id)) return Promise.resolve(pending.get(id).readings);
  if (readingsInflight.has(id)) return readingsInflight.get(id);

  const p = source.readings(id).then((readings) => {
    if (mightBeUploading(shot)) {
      pending.set(id, { readings, count: readings.length, same: 0, polls: 0 });
    } else {
      readingsFinal.set(id, readings);
    }
    return readings;
  }).finally(() => readingsInflight.delete(id));
  readingsInflight.set(id, p);
  return p;
}

// Readings count as complete once their count holds for two polls.
async function refreshPending() {
  for (const [id, st] of [...pending]) {
    const shot = allShots.find((s) => s.id === id);
    const readings = await source.readings(id);
    const unchanged = readings.length === st.count;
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

const pad = (n) => String(n).padStart(2, "0");

function ymd(dateLike) {
  const d = new Date(dateLike);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
const dayMonth = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const dayMonthYear = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const hhmm = (d) => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const weekday = (d) => new Date(d).toLocaleDateString("en-GB", { weekday: "short" });

function mondayOf(d) {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const daysSinceMonday = (m.getDay() + 6) % 7;
  m.setDate(m.getDate() - daysSinceMonday);
  return m;
}
function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function rebuildDayIndex() {
  dayIndex = new Map();
  for (const s of allShots) {
    const key = ymd(s.created_at);
    if (!dayIndex.has(key)) dayIndex.set(key, []);
    dayIndex.get(key).push(s);
  }
}
const shotsOnDay = (day) => dayIndex.get(day) || [];

function flowSeries(readings) {
  const k = 2;
  return readings.map((r, i) => {
    const a = readings[Math.max(0, i - k)];
    const b = readings[Math.min(readings.length - 1, i + k)];
    if (a.weight_g == null || b.weight_g == null || b.t_ms === a.t_ms) return null;
    const f = (b.weight_g - a.weight_g) / ((b.t_ms - a.t_ms) / 1000);
    return Math.max(0, f);
  });
}

function shotStats(readings) {
  const vals = (key) => readings.map((r) => r[key]).filter((v) => v != null);
  const temps = vals("temp_c");
  const pressures = vals("pressure_bar");
  const weights = readings.filter((r) => r.weight_g != null);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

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

const fmt = (v, decimals) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(decimals) : "-");

// Database values are untrusted, so text always goes in via textContent.
function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function recordingLabel() {
  const span = el("span", "recording");
  span.append(el("span", "rec-dot"), "Recording...");
  return span;
}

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
  const lines = [
    ["temp_c", 60, 100, cssVar("--weight"), true],
    ["weight_g", 0, maxW, cssVar("--weight"), false],
    ["pressure_bar", 0, 11, cssVar("--pressure"), false],
  ];
  for (const [key, lo, hi, color, dashed] of lines) {
    const pts = readings
      .filter((r) => Number.isFinite(r[key]) && Number.isFinite(r.t_ms))
      .map((r) => {
        const x = 6 + (r.t_ms / maxT) * 88;
        const y = 54 - ((r[key] - lo) / (hi - lo)) * 44;
        return `${x.toFixed(1)},${Math.max(2, Math.min(58, y)).toFixed(1)}`;
      });
    if (pts.length < 2) continue;
    const line = document.createElementNS(NS, "polyline");
    line.setAttribute("points", pts.join(" "));
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", dashed ? "1.2" : "1.4");
    line.setAttribute("vector-effect", "non-scaling-stroke");
    line.setAttribute("stroke-linejoin", "round");
    if (dashed) {
      line.setAttribute("stroke-dasharray", "1 2.5");
      line.setAttribute("opacity", "0.75");
    }
    svg.append(line);
  }
  return svg;
}

function renderStats(target, items) {
  target.replaceChildren(...items.map(([value, unit]) => {
    const s = el("div", "stat");
    s.append(el("div", "value", value), el("div", "unit", unit));
    return s;
  }));
}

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

function refreshShotViews(id) {
  const shot = allShots.find((s) => s.id === id);
  if (!shot) return;
  const card = $("stack").querySelector(`.card[data-id="${id}"]:not(.leaving)`);
  if (card) fillCardMeta(card, shot);
  const day = ymd(shot.created_at);
  if (shotsOnDay(day)[0]?.id === id) replaceDayTile(day);
  if (detailId === id) renderDetailReadings(shot);
}

function startPolling() {
  if (DEMO && !DEMO_LIVE) return;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(pollTimer);
    else poll();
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
    failures++;
  } finally {
    polling = false;
    updateLiveIndicator();
    schedulePoll();
  }
}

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

  if (!prevNewest) renderHero();
  else addHeroCards(added);

  const newestWeek = mondayOf(new Date(allShots[0].created_at));
  const wasOnNewestWeek = !prevNewest || weekStart.getTime() === mondayOf(new Date(prevNewest.created_at)).getTime();
  if (wasOnNewestWeek && newestWeek.getTime() !== weekStart.getTime()) {
    weekStart = newestWeek;
    renderWeek();
  } else {
    new Set(added.map((s) => ymd(s.created_at))).forEach(replaceDayTile);
    updateWeekMeta();
  }

  added.forEach((s) => getReadings(s).then(() => refreshShotViews(s.id)).catch(() => {}));

  const last = added[added.length - 1];
  showToast(added.length === 1
    ? `New shot · ${hhmm(last.created_at)} · ${shotTitle(last)}`
    : `${added.length} new shots`);
}

function updateLiveIndicator() {
  const state = DEMO ? (DEMO_LIVE ? "demo-live" : "demo") : (failures >= FAILS_BEFORE_SLOW ? "offline" : "live");
  if (state === liveState) return;
  liveState = state;
  const text = { live: "Live", offline: "Offline", demo: "Demo", "demo-live": "Demo · live" }[state];
  $("live").dataset.state = state;
  $("live-text").textContent = text;
  $("live").title = state === "offline"
    ? "Can't reach the database right now. Retrying every 30 seconds."
    : state === "live" ? "Checking for new shots every 10 seconds." : "Demo data, not the real database.";
}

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

const MIN_CARDS = 3;  // pad with empty cards up to this

function recentShots() {
  return allShots.slice(0, HERO_COUNT);
}

// Card title: the drink, else the bean (older shots have no drink).
const shotTitle = (shot) => shot.drink || shot.bean || "Unknown bean";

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

function makeCard(shot) {
  const card = el("button", "card");
  card.type = "button";
  card.dataset.id = shot.id;
  card.addEventListener("click", () => openDetail(shot.id, card));

  const body = el("div", "card-body");
  const top = el("div", "row-between");
  top.append(el("span", "label", "Logged"), el("span", "label", hhmm(shot.created_at)));
  body.append(top,
              el("div", "card-date", dayMonth(shot.created_at)),
              el("div", "card-title", shotTitle(shot)),
              el("div", "card-rating", " "),
              el("div", "card-meta", " "));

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

function fillCardMeta(card, shot) {
  const rating = card.querySelector(".card-rating");
  const meta = card.querySelector(".card-meta");
  const show = () => {
    rating.replaceChildren(isRecording(shot.id) ? recordingLabel()
                                                : (shot.rating ? `Rated ${shot.rating} / 5` : "Not rated"));
    meta.replaceChildren(el("span", "notes", notesText(shot) || "No notes"));
  };
  show();
  getReadings(shot).then(show).catch(() => {});
}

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
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Two frames so the new cards are laid out before scrolling back.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("carousel").scrollTo({ left: 0, behavior: reduced ? "instant" : "smooth" });
  }));
  updateHero();
}

function cardStep() {
  const cards = $("stack").children;
  if (cards.length > 1) return cards[1].offsetLeft - cards[0].offsetLeft;
  return cards.length ? cards[0].offsetWidth : 1;
}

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
}

function scrollCards(direction) {
  $("carousel").scrollBy({ left: direction * cardStep() });
}

// Mouse drag for the carousel (touch already scrolls natively).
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
    const step = cardStep() || 1;
    box.scrollTo({ left: Math.round(box.scrollLeft / step) * step, behavior: "smooth" });
  };
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  // A drag must not also open the card it ended on.
  box.addEventListener("click", (e) => {
    if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; }
  }, true);
}

function weekDays() {
  return [...Array(7)].map((_, i) => addDays(weekStart, i));
}

function renderWeek() {
  $("days").replaceChildren(...weekDays().map(makeDayTile));
  updateWeekMeta();
}

function updateWeekMeta() {
  const days = weekDays();
  const first = days[0], last = days[6];
  $("week-range").textContent = first.getMonth() === last.getMonth()
    ? `${first.getDate()} – ${dayMonth(last)}`
    : `${dayMonth(first)} – ${dayMonth(last)}`;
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

function makeDayTile(d) {
  const key = ymd(d);
  const pours = shotsOnDay(key);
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
        mini.replaceChildren(recordingLabel());
      } else {
        mini.classList.remove("is-recording");
        mini.replaceChildren(miniTrace(r));
      }
    }).catch(() => {});
    tile.dataset.id = latest.id;
    tile.setAttribute("aria-label", `${weekday(d)} ${dayMonth(d)}, ${shotTitle(latest)}: ${pours.length} pour${pours.length > 1 ? "s" : ""}. Open the latest.`);
    tile.addEventListener("click", () => openDetail(latest.id, tile, { dayPours: true }));
  } else {
    mini.style.background = "none";
    bottom.append(el("span", null, "No log"));
  }
  tile.append(top, mini, bottom);
  return tile;
}

function replaceDayTile(key) {
  const old = $("days").querySelector(`.day[data-day="${key}"]`);
  if (!old) return;
  const fresh = makeDayTile(parseYmd(key));
  const hadFocus = document.activeElement === old;
  old.replaceWith(fresh);
  if (hadFocus) fresh.focus();
}

let detailDayPours = false;  // opened from the week view, so show that day's other pours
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
  let target = lastFocus;
  if (!target || !document.contains(target)) {
    const kind = lastFocus && lastFocus.classList.contains("day") ? ".day" : ".card";
    target = document.querySelector(`${kind}[data-id="${lastFocus?.dataset.id}"]`)
          || document.querySelector(`[data-id="${id}"]`);
  }
  if (target) target.focus();
}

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
  $("d-bean-fact").textContent = shot.bean || "Not set";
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

  const SERIES = [
    { key: "pressure_bar", label: "Pressure", unit: "bar", color: "--pressure",
      summary: () => `peak ${fmt(stats.pressurePeak, 1)} bar`,
      range: () => [0, Math.max(10, Math.ceil(maxOf("pressure_bar")))] },
    { key: "temp_c", label: "Temperature", unit: "°C", color: "--temp",
      summary: () => `avg ${fmt(stats.tempAvg, 1)} °C`,
      range: () => { const lo = Math.floor(minOf("temp_c")), hi = Math.ceil(maxOf("temp_c")), mid = (lo + hi) / 2;
                     const half = Math.max(3, (hi - lo) / 2 + 1); return [mid - half, mid + half]; } },
    { key: "weight_g", label: "Weight", unit: "g", color: "--weight",
      summary: () => `final ${fmt(stats.weightFinal, 1)} g`,
      range: () => [0, Math.max(10, Math.ceil(maxOf("weight_g") * 1.1))] },
    { key: "flow", label: "Flow", unit: "g/s", color: "--flow",
      summary: () => `avg ${fmt(stats.flowAvg, 2)} g/s`,
      range: () => [0, Math.max(4, Math.ceil(maxOf("flow")))] },
  ];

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
          data: readings.map((r, j) => ({ x: r.t_ms / 1000, y: values[j] })),
          borderColor: color,
          backgroundColor: color,
          borderWidth: 1.6,
          pointRadius: 0,
          pointHoverRadius: 4,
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
        interaction: { mode: "index", intersect: false },
        onHover: (event, active) => syncHover(active.length ? active[0].index : null),
        plugins: {
          legend: { display: false },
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
            afterBuildTicks: (axis) => { axis.ticks = [yMin, (yMin + yMax) / 2, yMax].map((value) => ({ value })); },
            afterFit: (axis) => { axis.width = 38; },  // same width on every chart so the x-axes line up
          },
        },
      },
    }));
  });

  $("charts").onmouseleave = () => syncHover(null);
}

function syncHover(index) {
  for (const c of charts) {
    const point = index == null ? null : c.getDatasetMeta(0).data[index];
    const active = point && c.data.datasets[0].data[index].y != null ? [{ datasetIndex: 0, index }] : [];
    c.setActiveElements(active);
    c.tooltip.setActiveElements(active, active.length ? { x: point.x, y: point.y } : { x: 0, y: 0 });
    c.update("none");
  }
}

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

function photoUrl(id) {
  return photos.get(Number(id)) || COFFEE_IMAGES[Math.abs(Number(id) || 0) % COFFEE_IMAGES.length];
}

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
  try { body = text ? JSON.parse(text) : null; } catch (e) {}
  if (!res.ok) {
    const said = body && typeof body.message === "string" ? body.message : `HTTP ${res.status}`;
    const err = new Error(said);
    err.status = res.status;
    throw err;
  }
  return body;
}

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
    // Only "<shot id>.jpg"; anything else in the bucket is ignored.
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

// Resize and re-encode as JPEG; redrawing on a canvas also drops EXIF/GPS data.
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
    if (blob && blob.size <= 5 * 1024 * 1024) return blob;
  }
  throw new Error("Couldn't make that picture small enough to upload.");
}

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

function showEditForm() {
  const shot = allShots.find((s) => s.id === detailId);
  if (!shot || !canEdit()) return;

  const form = el("form", "edit-form");
  form.id = "edit-form";
  const drink = input("f-drink", "text", { maxlength: "100" });
  const bean = input("f-bean", "text", { maxlength: "200" });
  const date = input("f-date", "date");
  const grind = input("f-grind", "number", { step: "0.1", min: "0", max: "1000" });
  const rating = el("select");
  rating.id = "f-rating";
  const words = { 5: "excellent", 4: "good", 3: "okay", 2: "poor", 1: "bad" };
  const choices = [["", "Not rated"]];
  for (let n = 5; n >= 1; n -= 0.5) choices.push([String(n), words[n] ? `${n} - ${words[n]}` : String(n)]);
  for (const [value, text] of choices) {
    const o = el("option", null, text);
    o.value = value;
    rating.append(o);
  }
  const notes = input("f-notes", "textarea", { rows: "3", maxlength: "2000" });
  drink.value = shot.drink ?? "";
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

  form.append(field("Drink", drink), field("Bean", bean), field("Roast date", date), field("Grind", grind),
              field("Rating", rating), field("Notes", notes, true), actions);
  form.addEventListener("submit", saveShot);
  $("d-view").hidden = true;
  $("d-view").after(form);
  drink.focus();
}

async function saveShot(event) {
  event.preventDefault();
  if (detailId == null || !canEdit()) return;
  const id = detailId;

  const orNull = (v) => (v.trim() === "" ? null : v.trim());
  const changes = {
    drink: orNull($("f-drink").value),
    bean: orNull($("f-bean").value),
    date: orNull($("f-date").value),
    grind: $("f-grind").value === "" ? null : Number($("f-grind").value),
    rating: $("f-rating").value === "" ? null : Number($("f-rating").value),
    notes: orNull($("f-notes").value),
  };

  $("save").disabled = true;
  try {
    const saved = await source.updateShot(id, changes);
    const shot = allShots.find((s) => s.id === id);
    Object.assign(shot, changes, saved && typeof saved === "object" ? {
      drink: saved.drink, bean: saved.bean, date: saved.date, grind: saved.grind, rating: saved.rating, notes: saved.notes,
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
      const reason = "Session expired, sign in again.";
      if (BrewAuth.isSignedIn()) BrewAuth.signOut(reason);
      else onAuthChange(false, reason);
    } else {
      showError(e.message);
      if ($("save")) $("save").disabled = false;
    }
  }
}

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
  event.preventDefault();
  const email = $("signin-email").value.trim();
  const passwordBox = $("signin-password");
  $("signin-error").textContent = "";
  $("signin-submit").disabled = true;
  try {
    checkConfig();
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

$("hero-prev").addEventListener("click", () => scrollCards(-1));
$("hero-next").addEventListener("click", () => scrollCards(1));
let heroFrame = 0;
const queueHeroUpdate = () => { cancelAnimationFrame(heroFrame); heroFrame = requestAnimationFrame(updateHero); };
$("carousel").addEventListener("scroll", queueHeroUpdate, { passive: true });
addEventListener("resize", queueHeroUpdate);
enableDragScroll($("carousel"));

$("week-prev").addEventListener("click", () => { weekStart = addDays(weekStart, -7); renderWeek(); });
$("week-next").addEventListener("click", () => { weekStart = addDays(weekStart, 7); renderWeek(); });

$("d-close").addEventListener("click", closeDetail);
document.addEventListener("keydown", (e) => {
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
