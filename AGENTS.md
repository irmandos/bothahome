# BothaHome — bothahome.co.za

This is a static HTML/CSS/JS site deployed on GitHub Pages via GitHub Actions.

## graphify

This project has a knowledge graph at graphify-out/ (gitignored — generated build artifact).

**On fresh clone:** Run `graphify extract . --code-only --out . && graphify cluster-only .` to build the graph first. This is AST-only (free, no API key needed).

**After graph exists:** For codebase questions, run `graphify query "<question>"` first. This returns a scoped subgraph at ~71x fewer tokens than raw file reading.

Rules:
- Run `graphify query "<question>"` before any file reading or grepping for code structure questions.
- Use `graphify path "<A>" "<B>"` for relationships between two concepts.
- Use `graphify explain "<concept>"` for focused explanations.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

## Tech Stack

- Framework: Vanilla HTML/CSS/JS
- Build: Node.js build.js (sharp, CleanCSS, Terser). Build-time stamps: copyright year, build-version meta, og-image.png (from dark-logo.svg), hero webp variants. Copies robots.txt/sitemap.xml/fonts.
- Fonts: self-hosted latin woff2 (Oswald 300, Raleway) in src/assets/fonts, declared in assets/css/fonts.css — no Google Fonts CDN.
- Security: meta CSP in every page + Cloudflare edge headers (HSTS/XFO/nosniff/Referrer-Policy) via a Response Header Transform rule; domain is Cloudflare-proxied (Full strict).
- Accessibility: prefers-reduced-motion respected in CSS (home.css, small.css) and cards.js.
- Tests: Vitest + JSDOM (tests/website.test.js)
- CI/CD: GitHub Actions (.github/workflows/deploy.yml)
- Hosting: GitHub Pages
- DNS: Cloudflare