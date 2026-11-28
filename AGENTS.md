# AGENTS.md

Personal blog (denzilferreira.com) — **plain Hugo** (no blogdown/R needed), theme **PaperMod**, deployed via **Netlify** on push to `master`.

## Structure

- `content/post/YYYY-MM-DD-slug/index.en.md` — posts are Hugo *page bundles*; the `.en` suffix matches `DefaultContentLanguage: en`. Post images live in an `images/` subfolder of the bundle; reference them relative (`images/foo.png`).
- `themes/PaperMod/` — vendored upstream clone (no `.git`); prefer site-level overrides in `layouts/partials/extend_head.html` / `extend_footer.html` over editing the theme.
- `config.yaml` — YAML config. PaperMod quirks: `keywords`, `images` must be **lists**; social icons use `name:` (icon keys from `themes/PaperMod/layouts/_partials/svg.html`, e.g. `googlescholar`, `email` — not `mail`).
- `public/` is gitignored build output; never commit it.

## Build & preview

- `hugo` to build, `hugo server --port 1313` to preview (auto-reload).
- Hugo must be **≥ 0.128** (extended build recommended); local and Netlify are pinned to the same version: Fedora's `hugo` package in `/usr/bin/hugo`, `HUGO_VERSION` in `netlify.toml`, `blogdown.hugo.version` in `.Rprofile`. Bump all together.
- The old blogdown/anatole setup (Hugo 0.81) is gone as of the 2026-11 theme migration; R is not required.

## Gotchas

- Pushing to `master` triggers a production deploy; branch/PR previews run `hugo -F -b $DEPLOY_PRIME_URL`. Keep `CNAME` (denzilferreira.com) and `publish = "public"` intact.
- Mermaid: posts use the site shortcode `layouts/shortcodes/mermaid.html` (`{{<mermaid>}}...{{</mermaid>}}`); the mermaid.js CDN script is loaded conditionally from `layouts/partials/extend_footer.html` via `.HasShortcode "mermaid"`.
- CV page at `/cv/`: content lives in `data/cv.yaml` (single source of truth), rendered by `layouts/cv/single.html` (uses `hugo.Data`, not deprecated `site.Data`). To update, re-export the LinkedIn PDF and re-parse it into `data/cv.yaml` — LinkedIn has no public API; never try to fetch it at runtime.
- Lectures page at `/lectures/`: `content/lectures.en.md` (`layout: lectures`) rendered by `layouts/lectures/single.html`, data from `data/videos.yaml` (`sections` → each with `videos`). Old `/videos/` URLs 301 to `/lectures/` via `static/_redirects` — Hugo copies that file to the site root; the Hugo `redirects:` config key is a no-op here (this Hugo version needs a custom output format + layout, not worth it for two rules). `hugo server` ignores `_redirects`, so `/videos/` 404s locally but redirects on Netlify.
- Projects page at `/projects/`: `content/projects.en.md` (`layout: projects`) rendered by `layouts/projects/single.html`, data from `data/projects.yaml` (`sections` → each with `projects`). URLs are built from `owner:` / `org:` keys, so an entry with `org: true` points into the AWAREframework org (that is where STOP lives) rather than the personal profile. Repo names are appended verbatim — they are URL-safe, do not encode them.
- Home Mastodon feed: `layouts/partials/mastodon_feed.html` fetches latest toots client-side from the Mastodon API (CORS-enabled, no build-time fetch); configured via `params.mastodon` in `config.yaml`. It's injected via the site override `layouts/_partials/index_profile.html` (a copy of the theme partial — re-diff after theme upgrades). Inside `<script>` blocks use bare `{{ .value }}`, NOT `| jsonify` — html/template already JS-escapes and jsonify causes double-quoting.
- `markup.goldmark.renderer.unsafe: true` is required — posts contain raw HTML (e.g. YouTube thumbnail links).
- Code highlighting uses classes (`noClasses: false`) styled by PaperMod.
