# brewOS dashboard

A static web page (no build tools) with:

- a swipeable stack of photo cards for your 5 most recent shots,
- a week view (one tile per day; click a day to open its latest pour),
- a full-screen shot view with pressure, temperature, weight and flow charts,
  buttons to switch between pours of the same day, and an edit form for bean,
  roast date, grind, rating and notes.

The card photos are CC0 images from Wikimedia Commons (see
`images/CREDITS.md`).

Flow (g/s) isn't stored in the database: the page works it out from how fast
the weight rises.

## Run it

1. Copy `config.example.js` to `config.js` and fill in your Supabase URL and
   **publishable** key (`sb_publishable_...`). `config.js` is gitignored.
2. Serve this folder (opening `index.html` straight from disk can be blocked
   by the browser):

   ```powershell
   cd frontend
   python -m http.server 8000
   ```

3. Open http://localhost:8000

## Files

| File             | Purpose                                             |
|------------------|-----------------------------------------------------|
| `index.html`     | Page layout                                         |
| `style.css`      | Dark coffee theme, responsive layout                |
| `app.js`         | Loads data from Supabase, draws charts, saves edits |
| `config.example.js` | Template for `config.js`                         |

Chart.js is loaded from cdn.jsdelivr.net. The page sends only the `apikey`
header to Supabase.
