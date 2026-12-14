# Deploying to Cloudflare Workers

The site runs as **one Cloudflare Worker**, `pickleball-certificate-authenticator`, built with
[OpenNext for Cloudflare](https://opennext.js.org/cloudflare). It serves everything: the
server-rendered pages, `/api/certificates/[id]`, `/api/pdf`, `/api/send-contact-info`, static
files and optimised images.

## Where the data lives

Certificates are **not** stored in this app or in Cloudflare. They live in the WordPress
admin system at `certificate.thepickleballscoreboard.com` (REST namespace `cac/v1`), where
they are created and edited. The Worker reads them over HTTPS on every lookup, exactly as the
previous DigitalOcean app did. Nothing is written anywhere by this app; the contact form only
sends an email. So there is no database to migrate or synchronise, and switching between
hosts can never lose a record.

## Configuration

| Name | Kind | Where it is set |
|---|---|---|
| `BASE_URL` | runtime variable | `wrangler.jsonc` (`https://pickleballcertifiedauthentic.com`) |
| `NEXT_PUBLIC_API_URL` | build time | `cf/targets.mjs` (empty: the contact form posts to its own site) |
| `NEXT_PUBLIC_CAPTCHA_SITE_KEY` | build time, public | your shell, when building (it appears in every page's HTML) |
| `EMAIL_HOST`, `EMAIL_USER`, `EMAIL_PASSWORD`, `CAPTCHA_SECRET_KEY` | Worker secrets | `npx wrangler secret put NAME`, or the dashboard. Never in git |
| `ASSETS`, `IMAGES`, `WORKER_SELF_REFERENCE` | bindings | `wrangler.jsonc` (the last one points at this same Worker) |

The Worker's `*.workers.dev` address is a review copy: it sits behind Cloudflare Access (only
the account owner can sign in) and every response on it carries `X-Robots-Tag: noindex`. The
custom domain is not affected by that Access application.

## Build and deploy

Needs Node.js 22.19 or later (or 24), as wrangler 4 requires, and `npx wrangler login` once.

```powershell
npm ci
$env:NEXT_PUBLIC_CAPTCHA_SITE_KEY = '<the public reCAPTCHA v3 site key>'
npm run cf:build      # builds into .open-next, verifies it, prints the build hash
npm run cf:deploy     # uploads that build to the Worker; never touches DNS
```

`cf:build` refuses to run if a `.env*` file (other than `.env.example`) exists, so no local
secret can end up inside the bundle. `cf:deploy` re-verifies the build first. Every deploy is
a new version of the same Worker, so earlier versions stay recoverable:

```powershell
npx wrangler deployments list
npx wrangler rollback <version-id>
```

A version keeps the secrets it was deployed with. Rolling back to a version from before a
secret was added removes that secret from the live Worker (wrangler warns and asks in a
terminal, and proceeds without asking otherwise). To go back to the current build with the
current secrets, use `npm run cf:deploy` instead.

Checks: `npm run cf:test` (Worker helper tests) and, once the site is live,
`npm run cf:smoke -- --expect worker` (smoke test of the live domain; it changes nothing,
and its one POST, a contact request without a captcha token, is rejected with 400 before any
mail code runs; add `--no-post` to skip it).

## Going live and rolling back

- **Cutover** (once, after the domain's nameservers are Cloudflare's): attaches
  `pickleballcertifiedauthentic.com` to the Worker. It refuses to run unless the build hash
  matches the tested one, the four secrets exist and the nameservers are Cloudflare's.
  ```powershell
  $env:CONFIRM_CUTOVER = 'pickleballcertifiedauthentic.com'; $env:EXPECT_BUILD_HASH = '<hash>'; npm run cf:cutover
  ```
  Run it in a terminal: wrangler then asks before replacing the domain's existing A/AAAA
  records (answer yes). Without a terminal it replaces them without asking. Later deploys
  leave the domain attached.
- **Rollback to DigitalOcean** (while that app still runs): deploys a small forwarder
  (`cf/rollback/proxy.js`) as a new version of the same Worker. No DNS change.
  ```powershell
  $env:CONFIRM_ROLLBACK = 'pickleballcertifiedauthentic.com'; npm run cf:rollback
  ```
  Return with `npm run cf:deploy`.

Do not merge this branch into `main` while the DigitalOcean app is kept as a fallback: it
auto-deploys from `main`.
