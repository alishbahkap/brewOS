# Dashboard

Plain static site: no framework, no build step, relative links only (so it
works under `/brewOS/` on Pages).

- **Carousel:** the 10 latest shots, two cards at a time, padded with empty
  cards. Card title is the drink, or the bean if there's none.
- **Week view:** a tile per day; opening one shows that day's pours as buttons
  (labelled with their logged time).
- **Shot view:** pressure, temperature, weight and flow charts, plus a data
  table. Flow is worked out from weight; it isn't stored.
- **Live:** polls every 10 s; new shots slide in. A new shot shows
  "Recording..." until its reading count stops changing. After 3 failed polls
  the footer says Offline and polling slows to 30 s.
- **Owner editing:** "Owner sign in" in the footer. Only the `owner` role gets
  "Edit details" and photo upload. The session lives in `sessionStorage`
  (per tab).
- **Photos:** resized to 1600 px and re-saved as JPEG (drops GPS/EXIF), then
  stored as `shot-photos/<id>.jpg`. Needs `database/photos.sql`. Stock photos
  otherwise ([credits](images/CREDITS.md)).

## Run locally

```powershell
copy config.example.js config.js   # then fill in the URL and publishable key
python -m http.server 8000
```

Open http://localhost:8000. `?demo` shows fake data with no database;
`?demo&live` also adds a fake shot every 15 s.

After editing `style.css` or a `.js` file, bump the `?v=` number in
`index.html` so browsers drop the cached copy.

| File                | Contents |
|---------------------|----------|
| `index.html`        | Layout and Content Security Policy |
| `style.css`         | Styles |
| `app.js`            | Data, live updates, charts, editing, photos |
| `auth.js`           | Owner sign-in (Supabase Auth) |
| `demo.js`           | Fake data for `?demo` |
| `config.example.js` | Template for the gitignored `config.js` |
