// demo.js - fake data for demo mode (open the page with ?demo).
//
// Demo mode never talks to Supabase and is always read-only. It's for trying
// the dashboard without a board or a database, and for testing.
//
//   ?demo        12 made-up shots from the last two weeks
//   ?demo&live   the same, plus a new fake shot every 15 seconds. Like the
//                real board, the shot row appears first and its readings
//                arrive in 3 batches over the next ~15 seconds.
//
// app.js uses the object returned by BrewDemo.createSource() exactly like it
// uses Supabase: listShots(), shotsSince(isoTime), readings(shotId).

"use strict";

const BrewDemo = (() => {
  const BEANS = ["Ethiopia Guji", "Colombia Huila", "Brazil Cerrado", "Kenya Nyeri"];
  const SAMPLES = 150;            // 30 s at 5 samples per second
  const BATCH = 50;               // the board uploads readings 50 at a time
  const BATCH_EVERY_MS = 5000;    // ...roughly one batch every 5 seconds
  const NEW_SHOT_EVERY_MS = 15000;

  // Small predictable random numbers, so a shot always looks the same.
  function seeded(seed) {
    let s = seed * 9301 + 49297;
    return () => ((s = (s * 9301 + 49297) % 233280) / 233280) * 2 - 1;   // -1 .. 1
  }

  // A full 30 s shot profile, similar to the firmware's simulation.
  function makeReadings(id) {
    const rnd = seeded(id);
    const out = [];
    for (let i = 0; i < SAMPLES; i++) {
      const t = i * 0.2;
      const p = t < 6 ? 9 * t / 6 : t < 25 ? 9 : 9 - 5 * (1 - Math.cos((t - 25) / 5 * Math.PI)) / 2;
      const w = t < 8 ? 0 : 36 * (t - 8) / 22;
      out.push({
        t_ms: i * 200,
        temp_c: +(92.6 + rnd() * 0.3).toFixed(2),
        pressure_bar: +Math.max(0, p + rnd() * 0.15).toFixed(2),
        weight_g: +Math.max(0, w + rnd() * 0.2).toFixed(2),
      });
    }
    return out;
  }

  function createSource({ live = false } = {}) {
    const now = Date.now();
    const day = 86400000;
    // [days ago, hour, minute, bean index, rating, roasted days before, grind]
    const plan = [
      [0, 7, 42, 0, 5, 6, 11.5], [1, 8, 5, 1, 4, 9, 12], [2, 16, 45, 1, 4, 10, 12.5], [2, 7, 30, 1, 3, 10, 12.5],
      [3, 9, 12, 0, 5, 10, 12], [5, 7, 55, 0, 4, 12, 12], [7, 7, 40, 2, 4, 16, 13], [8, 8, 0, 2, 2, 17, 13.5],
      [10, 7, 20, 3, 3, 16, 12], [12, 7, 5, 3, 5, 18, 11.5], [15, 8, 30, 2, null, null, null], [16, 9, 0, 0, 4, 8, 12],
    ];
    const DRINKS = ["Latte", "Cappuccino", "Espresso", "Flat white", "Cortado", "Americano"];
    const NOTES = ["Tea-like, floral.", "Sweet, a bit thin.", null, "Chocolatey, heavy body.", "Slightly sour, grind finer."];
    const shots = plan.map(([ago, hh, mm, bean, rating, roastedBefore, grind], i) => {
      const d = new Date(now - ago * day);
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() > now) d.setTime(now - 60 * 60000);   // keep "today" in the past
      const roast = roastedBefore == null ? null : new Date(d.getTime() - roastedBefore * day);
      return {
        id: 112 - i,
        created_at: d.toISOString(),
        bean: BEANS[bean],
        rating,
        date: roast ? roast.toISOString().slice(0, 10) : null,
        notes: NOTES[i % NOTES.length],
        grind,
        drink: DRINKS[i % DRINKS.length],
      };
    });
    let nextId = 113;

    if (live) {
      setInterval(() => {
        shots.unshift({
          id: nextId++,
          created_at: new Date().toISOString(),
          bean: BEANS[nextId % BEANS.length],
          rating: null, date: null, notes: "Live demo shot", grind: null, drink: null,
        });
      }, NEW_SHOT_EVERY_MS);
    }

    // Copy data before handing it out, like a network reply would.
    const copy = (x) => JSON.parse(JSON.stringify(x));
    const reply = (x) => new Promise((resolve) => setTimeout(() => resolve(copy(x)), 80));

    return {
      listShots: () => reply(shots),                                    // newest first
      shotsSince: (iso) => reply(shots.filter((s) => s.created_at > iso).reverse()),   // oldest first
      readings(id) {
        const shot = shots.find((s) => s.id === id);
        if (!shot) return reply([]);
        // Readings arrive in batches after the shot row, like the real board.
        const age = Date.now() - Date.parse(shot.created_at);
        const batches = Math.min(SAMPLES / BATCH, Math.floor(age / BATCH_EVERY_MS));
        return reply(makeReadings(id).slice(0, batches * BATCH));
      },
      updateShot() {
        return Promise.reject(new Error("Demo mode is read-only."));
      },
    };
  }

  return { createSource };
})();
