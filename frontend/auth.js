"use strict";

// Owner sign-in. Tokens live in sessionStorage only (gone when the tab closes); the password is never stored.
const BrewAuth = (() => {
  const STORAGE_KEY = "brewos.session";
  const REFRESH_EARLY_MS = 60 * 1000;
  const RETRY_MS = 30 * 1000;  // retry a refresh that failed on the network

  let session = null;
  let refreshTimer = null;
  let refreshing = null;  // in-flight refresh, shared so it only runs once
  const listeners = [];

  function readStored() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      const s = raw ? JSON.parse(raw) : null;
      if (s && typeof s.access_token === "string" && typeof s.refresh_token === "string"
          && Number.isFinite(s.expires_at)) return s;
    } catch (e) {}
    return null;
  }
  function writeStored(s) {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch (e) {}
  }
  function clearStored() {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }

  async function authRequest(path, body, accessToken) {
    const headers = { apikey: SUPABASE_KEY, "Content-Type": "application/json" };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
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
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error(res.status === 400 || res.status === 401 ? "Wrong email or password."
        : res.status === 429 ? "Too many attempts. Wait a minute and try again."
        : `Sign-in failed (HTTP ${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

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
        // Network or server trouble: keep the session while the token is still valid.
        if (e.status === 0 || e.status >= 500) {
          if (session && session.expires_at > Date.now()) { scheduleRefresh(RETRY_MS); throw e; }
        }
        endSession("Session expired, sign in again.");
        throw e;
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  // Timers pause in background tabs, so check again on return.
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

  const isSignedIn = () => session != null;

  async function signIn(email, password) {
    const data = await authRequest("token?grant_type=password", { email, password });
    setSession(sessionFrom(data));
    notify("signed-in");
  }

  function signOut(reason) {
    const token = session?.access_token;
    endSession(reason || "signed-out");
    if (token) authRequest("logout", null, token).catch(() => {});
  }

  async function accessToken() {
    if (!session) throw new Error("Not signed in.");
    if (session.expires_at - Date.now() < REFRESH_EARLY_MS) await refresh();
    return session.access_token;
  }

  // brewos_role from the JWT, for the UI only; the database enforces the real check.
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

  function init() {
    const stored = readStored();
    if (!stored) return;
    session = stored;
    if (stored.expires_at - Date.now() < REFRESH_EARLY_MS) refresh().catch(() => {});
    else scheduleRefresh();
  }

  return { init, signIn, signOut, accessToken, isSignedIn, role, onChange };
})();
