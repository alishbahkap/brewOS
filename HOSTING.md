# Hosting (GitHub Pages)

Site: https://alishbahkap.github.io/brewOS/

[`pages.yml`](.github/workflows/pages.yml) builds `config.js` from two
repository secrets and publishes `frontend/`. It runs on every push to `main`
that touches `frontend/`, `scripts/` or the workflow, and can be run by hand
from the Actions tab.

Run [`database/lockdown.sql`](database/lockdown.sql) before the first deploy:
the publishable key is public, so the database rules are what protect the data.

## Setup

1. **Settings > Pages > Source:** GitHub Actions.
2. **Settings > Secrets and variables > Actions**, add:

   | Secret                     | Value |
   |----------------------------|-------|
   | `SUPABASE_URL`             | `https://<project-ref>.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | the `sb_publishable_...` key |

   Never an `sb_secret_` or `service_role` key: those bypass every rule.
   `make-config.js` refuses them. If one is ever pasted, delete the secret
   and rotate that key in Supabase.
3. **Actions > Deploy dashboard to GitHub Pages > Run workflow.**

## Check

`https://alishbahkap.github.io/brewOS/config.js` should hold only the URL and
an `sb_publishable_` key. If it shows `sb_secret_` or `eyJ...`, unpublish the
site (**Settings > Pages**) and rotate the key.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Fails at "Write frontend/config.js" | A secret is missing or wrong; the log says which. |
| Fails at "Deploy" | Pages source must be GitHub Actions. |
| "Supabase refused the request" | Re-run `database/lockdown.sql`. |
| Old version shown | Wait a minute, then Ctrl+F5. |
