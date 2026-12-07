# Cybervex Digital · Invoice Generator

A standalone, local-first invoice generator for Cybervex Digital. It is fully independent of
the older `Invoice Generator - Cybervex` project: separate folder, dependencies and browser
storage keys, and no shared database.

## Run

```bash
npm install
cp .env.example .env   # then fill it in (see below)
npm run dev:server     # API server on http://127.0.0.1:5181 (needs MongoDB)
npm run dev            # app on http://localhost:5180 (forwards /api to the server)
npm test               # unit tests; server tests run if MongoDB is on localhost
npm run build          # static build in dist/
npm start              # production: serves the API and dist/ on PORT
```

Node.js 22.10 or newer is required.

## Workflow

- **Invoices**: dashboard with outstanding/overdue totals (per currency), search and status filters.
- **New invoice / editor**: live A4 preview. Use *Save draft*, then *Issue invoice* once it's complete.
- **Download PDF**: vector A4 PDF with selectable text (Inter font, embedded).
- **Print**: prints only the invoice, on A4, with no app controls.
- **More**: *Duplicate*, *Return to draft* (only if no payments), *Void*, *Delete draft*.
- **Settings**: business profile, bank/payment details, number prefix, default currency/terms/taxes,
  logo variant, and backup export/import.

## Business rules

- An invoice lists its **services** (as bullets) and one **overall budget** for all of them.
  Invoices saved before this change are upgraded automatically: their line items become services, and
  their exact item total becomes the budget.
- Money is calculated in integer minor units. Each figure is rounded once (half away from zero), in
  the order printed: budget → discount → tax on the discounted amount → untaxed additional charges →
  total → payments → balance.
- Tax is never assumed. Add taxes per invoice, or as defaults in Settings.
- Status is derived: **Draft**, **Awaiting payment**, **Partially paid**, **Overdue**, **Paid**, **Void**.
  "Paid" only comes from recorded payments (with explicit confirmation) that cover the total. The app
  records payments; it does not process them.
- Invoice numbers (`CVD-YYYY-0001`) are generated automatically. Duplicates are blocked, and numbers
  from deleted drafts are never reused.
- Legal name, address, email, tax IDs and bank details are left blank on purpose. Until they're filled
  in they print as grey `[placeholders]`, and an invoice can't be issued while required ones are missing.

## Data & privacy

Without cloud sync, invoices are stored only in this browser's `localStorage` (keys prefixed
`cybervex-invoice:v1:`). Clearing browser data deletes them, so use **Settings → Export backup**
regularly and store the file securely.

## Cloud sync (MongoDB)

With the API server running and `VITE_API_URL` set (normally `/api`), users sign in and their invoices and
settings sync across devices. The browser copy stays the working copy (instant, works offline); every change
is queued and uploaded, and the latest data is downloaded on sign-in and when the tab regains focus.
The first sign-in on a browser uploads the invoices already stored there. Leave `VITE_API_URL` empty to run
local-only.

The server ([`server/`](server/)) is a small Express app. It keeps the data in MongoDB (`users`, `invoices`,
`settings`), checks every request against the signed-in user, and blocks duplicate invoice numbers per account.
Settings in `.env` (see [`.env.example`](.env.example)): `MONGODB_URI`, `MONGODB_DB`, `JWT_SECRET` (a long
random string), `PORT`, and the SMTP values. None of these reach the browser; only `VITE_` values do.

### Logins

There is no public sign-up. Manage logins on the server:

```bash
npm run user -- add you@example.com        # asks for the password
npm run user -- password you@example.com   # change a password
npm run user -- list
npm run user -- remove you@example.com     # deletes the login and all its data
```

### Moving existing data from Supabase

Supabase is only read, never changed, and running it again is safe.

```bash
npm run migrate -- you@example.com   # asks for that account's Supabase password
```

This copies the account's invoices and settings, checks every record arrived unchanged, and creates the
MongoDB login with the same email, user id and password. To copy every account at once, add
`SUPABASE_SERVICE_ROLE_KEY` to `.env` and run `npm run migrate -- --all`, then set each password with
`npm run user -- password <email>`.

## Email (Send mail)

**Send mail** on the dashboard emails the invoice or quotation PDF to the client through the
Titan mailbox (`smtp.titan.email`, port 465). The API server sends it, using `SMTP_USER` and `SMTP_PASS`
from `.env` (optional: `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM_NAME`). Only signed-in users can send.
Never put the SMTP password in a `VITE_` variable: those are bundled into the browser.

## Assets

- `public/brand/cybervex-logo-silver.png`: the official logo from the company website project, trimmed.
- `public/brand/cybervex-logo-black.png`: the same artwork with its colour set to black (alpha
  preserved), used for the monochrome invoice.
- `public/fonts/Inter-*.ttf`: Inter 4.1 (SIL Open Font License, see `Inter-LICENSE.txt`).
