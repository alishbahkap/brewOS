# Putting the dashboard online (GitHub Pages)

GitHub hosts the dashboard for free at:

**https://alishbahkap.github.io/brewOS/**

A GitHub Actions workflow ([`.github/workflows/pages.yml`](.github/workflows/pages.yml))
builds `config.js` from two repository secrets and publishes the `frontend/`
folder. After the one-time setup below, every push to `main` that changes
`frontend/` or `scripts/` updates the site by itself.

## First: lock the database down

The publishable key is **public by design**. It's sent to every visitor's
browser, and anyone can read it from `config.js`. That's fine *only* if
the database decides what that key may do.

So **before the first deploy**, do the steps in
[`database/README.md`](database/README.md#setting-it-up-do-this-once-in-this-order):
create the owner and board users, turn off sign-ups, run `roles.sql` and
[`database/lockdown.sql`](database/lockdown.sql), and flash the board with its
login. Without that, anyone who opens the site could add or edit shots.

## One-time setup

### 1. Tell GitHub to publish with Actions

On GitHub, open the repository, then **Settings** > **Pages** (left sidebar).
Under **Build and deployment** > **Source**, choose **GitHub Actions**.

### 2. Add the two secrets

**Settings** > **Secrets and variables** > **Actions** > **New repository
secret**. Add two secrets:

| Name                       | Value |
|----------------------------|-------|
| `SUPABASE_URL`             | `https://<your-project-ref>.supabase.co` (Supabase: **Project Settings** > **Data API**) |
| `SUPABASE_PUBLISHABLE_KEY` | Your **publishable** key, starting with `sb_publishable_` (Supabase: **Project Settings** > **API Keys**) |

**Only the publishable key.** Never the secret key (`sb_secret_...`) and never
the old `service_role` key: they bypass every rule in the database. The
workflow checks this and stops with an error if you paste the wrong one. If
that ever happens, delete the secret here and also **rotate** that key in
Supabase (API Keys > the key's menu), because it may have been exposed.

### 3. Run the workflow

Open the **Actions** tab, click **Deploy dashboard to GitHub Pages** in the
left list, then **Run workflow** > **Run workflow**. Wait for the green tick
(about a minute). The run's **deploy** box shows the link.

From now on it also runs by itself on every push to `main` that changes
the site.

### 4. Open the site

**https://alishbahkap.github.io/brewOS/**

You should see your shots and **Live** in the footer. Try **Owner sign in**.

## Check that no secret key was published

Open **https://alishbahkap.github.io/brewOS/config.js** in your browser. It
should show exactly two values:

- `SUPABASE_URL`: your `https://....supabase.co` address
- `SUPABASE_KEY`: a key that starts with **`sb_publishable_`**

If you ever see `sb_secret_` (or a long key starting with `eyJ`), take the
site down at once (**Settings** > **Pages** > **Unpublish site**, or delete
the secret and re-run the workflow, which will then fail), and rotate that key
in Supabase.

You can also check from PowerShell:

```powershell
(Invoke-WebRequest https://alishbahkap.github.io/brewOS/config.js).Content
```

## If something goes wrong

| What you see | What to do |
|--------------|------------|
| The workflow fails at **Write frontend/config.js** | Read its message. Usually a secret is missing, has a typo, or isn't a publishable key. Fix the secret and re-run. |
| The workflow fails at **Deploy** with a permissions / environment error | Check step 1: Pages source must be **GitHub Actions**. |
| The site shows "Supabase refused the request" | The lockdown may be missing the read rules: re-run `database/lockdown.sql`. |
| The site loads but looks old | Pages can take a minute or two; reload with Ctrl+F5. |

## Notes

- The workflow only has the permissions it needs: read the code, write to
  Pages.
- `index.html` has a Content Security Policy: the page only loads code and
  fonts from itself and `cdn.jsdelivr.net`, and only talks to `*.supabase.co`.
- Everything uses relative links, which is why the site works under `/brewOS/`.
