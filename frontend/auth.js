// auth.js - owner sign-in for the brewOS dashboard (Supabase Auth).
//
// Visitors can only read. The owner signs in with email + password; Supabase
// answers with two tokens:
//   access_token   a short-lived pass (about 1 hour) sent with edits as
//                  "Authorization: Bearer <access_token>"
//   refresh_token  used once to get a new pair before the access token expires
//
// Rules this file sticks to:
//   - The password is sent in exactly one request (the sign-in) and is never
//     stored or logged.
//   - The tokens live in sessionStorage only: they disappear when the tab is
//     closed. Every storage call is wrapped in try/catch, because storage can
//     be switched off (private windows, strict browser settings).
//   - The publishable key only ever goes in the "apikey" header. The Bearer
//     header only ever carries the signed-in user's access_token.
//
// Endpoints (all on SUPABASE_URL, all with the "apikey" header):
//   POST /auth/v1/token?grant_type=password       { email, password }
//   POST /auth/v1/token?grant_type=refresh_token  { refresh_token }
//   POST /auth/v1/logout                          (Bearer access_token)

"use strict";

const BrewAuth = (() => {
  const STORAGE_KEY = "brewos.session";
  const REFRESH_EARLY_MS = 60 * 1000;     // refresh 1 minute before the token expires
  const RETRY_MS = 30 * 1000;             // refresh failed on the network: try again in 30 s

  let session = null;                     // { access_token, refresh_token, expires_at (ms) }
  let refreshTimer = null;
  let refreshing = null;                  // Promise while a refresh is under way
  const listeners = [];

  // ---- sessionStorage, never allowed to throw ------------------------------
  function readStored() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      const s = raw ? JSON.parse(raw) : null;
      if (s && typeof s.access_token === "string" && typeof s.refresh_token === "string"
          && Number.isFinite(s.expires_at)) return s;
    } catch (e) { /* storage blocked or corrupt: treat as signed out */ }
    return null;
  }
  function writeStored(s) {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch (e) { /* tokens then only last until reload */ }
  }
  function clearStored() {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (e) { /* nothing to clear */ }
  }

  // ---- talking to Supabase Auth --------------------------------------------
  // Returns the parsed JSON reply. Throws an Error whose .status is the HTTP
  // status (0 = network problem). The request body is never logged.
  async function authRequest(path, body, accessToken) {
    const headers = { apikey: SUPABASE_KEY, "Content-Type": "application/json" };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;   // user JWT only
    let res;
    try {
      res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
        method: "POST", headers, body: body ? JSON.stringify(body) : undefined,
        cache: "no-store", credentials: "omit",
      });
    } catch (e) {
      const err = new Error("Couldn't reach Supabase. Check your internet connection.");
      err.status = 0;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty or not JSON */ }
    if (!res.ok) {
      const err = new Error(res.status === 400 || res.status === 401 ? "Wrong email or password."
        : res.status === 429 ? "Too many attempts. Wait a minute and try again."
        : `Sign-in failed (HTTP ${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Keep what we need from a token reply (not the user profile, not the email).
  function sessionFrom(data) {
    if (!data || typeof data.access_token !== "string" || typeof data.refresh_token !== "string") {
      const err = new Error("Supabase sent an unexpected reply.");
      err.status = 500;
      throw err;
    }
    const expiresAt = Number.isFinite(data.expires_at) ? data.expires_at * 1000
                    : Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: expiresAt };
  }

  function setSession(s) {
    session = s;
    writeStored(s);
    scheduleRefresh();
  }

  function notify(reason) {
    for (const fn of listeners) {
      try { fn(isSignedIn(), reason); } catch (e) { console.error(e); }
    }
  }

  // ---- refreshing before expiry --------------------------------------------
  function scheduleRefresh(delay) {
    clearTimeout(refreshTimer);
    if (!session) return;
    const wait = delay ?? Math.max(0, session.expires_at - Date.now() - REFRESH_EARLY_MS);
    refreshTimer = setTimeout(() => { refresh().catch(() => {}); }, wait);
  }

  function refresh() {
    if (!session) return Promise.reject(new Error("Not signed in."));
    if (refreshing) return refreshing;
    const token = session.refresh_token;
    refreshing = authRequest("token?grant_type=refresh_token", { refresh_token: token })
      .then((data) => { setSession(sessionFrom(data)); })
      .catch((e) => {
        if (e.status === 0 || e.status >= 500) {
          // Network or server trouble: keep the session while it's still valid.
          if (session && session.expires_at > Date.now()) { scheduleRefresh(RETRY_MS); throw e; }
        }
        // Refresh token rejected (or the session ran out while offline).
        endSession("Session expired, sign in again.");
        throw e;
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  // A tab that was asleep may have missed its refresh timer.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && session && session.expires_at - Date.now() < REFRESH_EARLY_MS) {
      refresh().catch(() => {});
    }
  });

  function endSession(reason) {
    const wasSignedIn = session != null;
    session = null;
    clearTimeout(refreshTimer);
    clearStored();
    if (wasSignedIn) notify(reason);
  }

  // ---- public API ----------------------------------------------------------
  const isSignedIn = () => session != null;

  async function signIn(email, password) {
    const data = await authRequest("token?grant_type=password", { email, password });
    setSession(sessionFrom(data));
    notify("signed-in");
  }

  // Sign out: forget the tokens here, and ask Supabase to revoke the refresh
  // token (best effort; signing out works even if that request fails).
  function signOut(reason) {
    const token = session?.access_token;
    endSession(reason || "signed-out");
    if (token) authRequest("logout", null, token).catch(() => {});
  }

  // A valid access token, refreshed first if it's about to expire.
  async function accessToken() {
    if (!session) throw new Error("Not signed in.");
    if (session.expires_at - Date.now() < REFRESH_EARLY_MS) await refresh();
    return session.access_token;
  }

  // The "brewos_role" label in the token ("owner", "device" or null), set by
  // database/roles.sql. Only used to decide what to SHOW: the database checks
  // the same label itself before accepting any edit.
  function role() {
    if (!session) return null;
    try {
      const part = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const claims = JSON.parse(atob(part.padEnd(part.length + (4 - part.length % 4) % 4, "=")));
      const r = claims && claims.app_metadata && claims.app_metadata.brewos_role;
      return typeof r === "string" ? r : null;
    } catch (e) {
      return null;
    }
  }

  function onChange(fn) { listeners.push(fn); }

  // Pick up a session from earlier in this tab (e.g. after a reload).
  function init() {
    const stored = readStored();
    if (!stored) return;
    session = stored;
    if (stored.expires_at - Date.now() < REFRESH_EARLY_MS) refresh().catch(() => {});
    else scheduleRefresh();
  }

  return { init, signIn, signOut, accessToken, isSignedIn, role, onChange };
})();
