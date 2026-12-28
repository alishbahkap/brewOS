# brewOS dashboard

A static web page (no build tools) with:

- your 5 most recent shots in a carousel of landscape cards, two at a time
  (date, time and title on the left, a photo on the right, rating and notes
  at the bottom). Swipe it (touch screen or trackpad), drag it with the
  mouse, or use the arrows underneath; the edges fade where there are more
  cards. Empty cards fill in when there are only a few shots. The title is the `bean`
  field, which says `SIMULATED` for now. **To do:** later it should show the
  drink name (Latte, Cappuccino...) instead,
- a week view (one tile per day; click a day to open its latest pour),
- a full-screen shot view with pressure, temperature, weight and flow charts,
  and buttons to switch between pours of the same day,
- **live updates**: new shots from the board slide in by themselves,
- **owner-only editing**: visitors can only look; you sign in to edit bean,
  roast date, grind, rating and notes.

The card photos are CC0 images from Wikimedia Commons (see
`images/CREDITS.md`).

Flow (g/s) isn't stored in the database: the page works it out from how fast
the weight rises.

## Run it on your computer

1. Copy `config.example.js` to `config.js` and fill in your Supabase URL and
   **publishable** key (`sb_publishable_...`). `config.js` is gitignored.
2. Serve this folder (opening `index.html` straight from disk can be blocked
   by the browser):

   ```powershell
   cd frontend
   python -m http.server 8000
   ```

3. Open http://localhost:8000

To put it online, see [`../HOSTING.md`](../HOSTING.md).

## Live updates

Every 10 seconds the page asks Supabase for shots newer than the newest one
it has. A new shot slides in as the front card, the week view updates and a
"New shot" message pops up. If the shot's full view is open, it stays open
and only the message appears.

- A brand-new shot shows **Recording...** until the board has finished
  uploading its readings (the count stops growing for two checks in a row),
  then the trace appears.
- Checking pauses while the tab is hidden and catches up when you come back.
- The footer says **Live**, or **Offline** (grey) after 3 failed checks in a
  row; it then checks every 30 s and goes back to Live by itself.

## Owner sign in

The site is read-only for everyone. The "Edit details" button and form are
not in the page at all until you sign in.

1. Click **Owner sign in** in the footer and enter the email and password of
   your owner user in Supabase (see `database/README.md`). Only a user with
   the `owner` role gets the edit button; any other account (such as the
   board's) is "Signed in (view only)".
2. Open a shot: **Edit details** is now there.
3. **Sign out** in the footer when you're done. Closing the tab also signs
   you out: the sign-in is kept in `sessionStorage`, which is per tab.

Edits send your own sign-in token (`Authorization: Bearer ...`) as well as
the publishable key (`apikey`). The database only accepts edits that carry
the owner's token, and only to those five columns. If your sign-in has run
out, the page signs you out and says "Session expired, sign in again".

## Your own photos

Each card shows a stock coffee photo until you give the shot your own.
Signed in as the owner, open a shot and use **Upload photo** (under Edit
details). Pick any picture; on a phone you can take one with the camera.

- The page shrinks it to at most 1600 px and re-saves it as JPEG before
  uploading. That keeps uploads small and also removes hidden data such as
  the GPS location phones put in photos.
- It's stored in Supabase Storage (bucket `shot-photos`, as `<shot id>.jpg`).
  Anyone can see it; only you can replace or remove it.
- **Replace photo** swaps it, **Remove photo** goes back to the stock photo.
- Needs `database/photos.sql` to have been run once.

## Demo mode (no database needed)

- `index.html?demo` shows 12 made-up shots.
- `index.html?demo&live` also adds a new fake shot every 15 seconds, so you
  can watch the live updates and the Recording state.

Demo mode never talks to Supabase, has no sign-in and can't be edited.

## Seeing your changes

`index.html` loads `style.css?v=12`, `app.js?v=12` and so on. After changing
one of those files, raise the number in `index.html` so browsers fetch the
new copy instead of an old cached one (or press Ctrl+F5).

## Files

| File                | Purpose                                                   |
|---------------------|-----------------------------------------------------------|
| `index.html`        | Page layout                                               |
| `style.css`         | Near-white theme with dark trace cards, responsive layout |
| `app.js`            | Loads data, live updates, charts, owner editing           |
| `auth.js`           | Owner sign in / sign out (Supabase Auth)                  |
| `demo.js`           | Fake data for `?demo`                                     |
| `config.example.js` | Template for `config.js`                                  |

Chart.js and the fonts are loaded from cdn.jsdelivr.net. All links are
relative, so the page also works from a subfolder (like GitHub Pages'
`/brewOS/`).
