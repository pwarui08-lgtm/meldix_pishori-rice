# Meldix Pishori Rice

One project, one website, one Vercel deployment: a React + Vite storefront and its API.
The API runs as a Vercel serverless function on the **same address** as the website, so there is
no second server, no CORS and no URL to keep in sync.

```
https://your-site.vercel.app/            -> the React app (static files from Vite)
https://your-site.vercel.app/api/...     -> the API (one serverless function)
```

## Project layout

```
api/[...path].js   Vercel serverless function: receives every /api/* request
server/            The API code (Express app, routes, controllers, models, SQL, Pesapal client, tests)
src/, public/      The React app (unchanged from the old client/ folder)
index.html         Vite entry
vite.config.js     Vite config (dev server proxies /api to the local API on port 5000)
vercel.json        Build output, function bundle, and routing rules
.env.example       Every environment variable, documented
```

How a request is routed (`vercel.json`):

| URL | Served by |
| --- | --- |
| a real file (`/assets/...`, `/images/grade1.svg`, `/favicon.svg`) | Vercel's static hosting |
| `/api/*` | the serverless function `api/[...path].js` |
| any other path (`/admin`, `/cart`, `/payment/status`) | `index.html` (the React app takes over) |

## Local development

Requirements: Node.js 22.

```bash
npm install
cp .env.example .env      # then fill in DATABASE_URL, ADMIN_PASSWORD, JWT_SECRET
npm run dev               # API on :5000 + website on http://localhost:5173
```

`npm run dev` starts both halves; the website proxies `/api` to the local API, which behaves exactly
like the deployed function. Other commands:

| Command | What it does |
| --- | --- |
| `npm run build` | Builds the website into `dist/` (what Vercel runs) |
| `npm test` | All backend tests (no real database or Pesapal needed) |
| `npm run lint` | oxlint |
| `npm run db:check` | Connects to PostgreSQL with `DATABASE_URL` and prints the time |
| `npm run supabase:check` | Checks the Supabase REST key (optional) |
| `npm run pesapal:register-ipn -- <url>` | One-time Pesapal IPN registration |

## Deploying to Vercel (one project)

1. Push this project to GitHub (the repository root is the project root; there is no `client/` or `server/` sub-project any more).
2. Vercel -> **Add New -> Project** -> import the repository. Vercel detects **Vite**; leave the root directory empty. Build settings come from `vercel.json`.
3. Before the first deploy, add the environment variables below (Settings -> Environment Variables), for **Production** (and Preview if you use it).
4. Deploy. Open the URL: the shop is at `/`, the admin page is reached from the site as before, and `https://<your-url>/api/health` should answer `{"ok":true,"database":"postgresql"}`.

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Supabase **pooler** connection string. Transaction pooler (port 6543) is recommended for serverless. Never the direct `db.<ref>.supabase.co` host (IPv6 only). |
| `ADMIN_PASSWORD` | yes | Admin login password. |
| `JWT_SECRET` | yes | 32+ random characters. Signs admin sessions. |
| `PESAPAL_CONSUMER_KEY`, `PESAPAL_CONSUMER_SECRET`, `PESAPAL_API_URL`, `PESAPAL_IPN_ID`, `PESAPAL_CALLBACK_URL` | for online payment | See "Pesapal payments". Without them checkout still saves orders and the site says online payment is not available yet. |
| `PESAPAL_CANCELLATION_URL` | no | Defaults to the callback URL plus `?cancelled=1`. |
| `DATABASE_POOL_MAX`, `DATABASE_SSL_CA` | no | Pool size per running copy (default 3 on Vercel); CA bundle for verified TLS. |

`SUPABASE_URL` / `SUPABASE_SECRET_KEY` are only needed for `npm run supabase:check` on your own computer.
Environment variable changes take effect on the **next deployment** (Deployments -> Redeploy).

Database tables are created automatically (idempotently) the first time each running copy of the API
handles a request, using `server/sql/002`-`004`. Existing orders, products, pictures and stock are never
dropped or reset. `server/sql/001_payments.sql` is run once by hand in the Supabase SQL editor (see below).

## Database and orders

The API uses the existing `orders` table and never drops or truncates tables. Columns:
`id TEXT PRIMARY KEY`, `customer JSONB`, `items JSONB`, `subtotal NUMERIC`, `delivery_fee NUMERIC`,
`total NUMERIC`, `payment_status TEXT`, `order_status TEXT`, `created_at TIMESTAMPTZ`.

The server validates customer fields and product IDs and recalculates prices, delivery fees and totals
from the database; prices sent by the browser are ignored. An order is reported successful only after
PostgreSQL returns the inserted row, and a per-checkout idempotency key makes retries safe. Listing
orders, order status updates and catalogue/fee editing require the admin token.

## Admin

`POST /api/admin/login` checks the server-only `ADMIN_PASSWORD` and returns an 8-hour HMAC-signed bearer
token, kept by the browser in `sessionStorage`. No password or admin decision lives in the frontend.
API responses are sent with `Cache-Control: no-store` (except product pictures, which are immutable).

## Products, prices and delivery fees

Stored in the `products` and `site_settings` tables and edited on the Admin page. The four starting
products are added once, the first time the tables are created.

## Pesapal payments

Flow: the customer submits an order (saved as `pending`), then clicks **Pay now**. The server creates a
Pesapal checkout for the amount stored in the database. Pesapal returns the customer to `/payment/status`
and also calls the IPN URL; in both cases the server asks Pesapal for the real status and only marks an
order `paid` for a COMPLETED payment with the matching reference, amount and currency (KES). Nothing the
browser sends can mark an order paid.

Setup (sandbox first):

1. Run `server/sql/001_payments.sql` once in the Supabase SQL editor.
2. Set `PESAPAL_CONSUMER_KEY`, `PESAPAL_CONSUMER_SECRET` and `PESAPAL_API_URL` in Vercel.
3. Set `PESAPAL_CALLBACK_URL` to `https://<your-url>/payment/status`.
4. Register the IPN URL once from your computer (with `.env` holding the same Pesapal key/secret):
   `npm run pesapal:register-ipn -- https://<your-url>/api/payments/pesapal/ipn`
   Add the printed `PESAPAL_IPN_ID` to Vercel and redeploy.
5. Switch to the live API URL and live keys only after sandbox testing.

## Product pictures

On the Admin page each product has a **Picture** chooser: one of the four built-in pictures, or an upload.
The browser shrinks photos before sending. Uploads are stored in `product_images` and served at
`/api/images/<id>`. Only JPG, PNG and WebP (checked by their real bytes), up to 2 MB, admin only.
Pressing **Save** on the product puts the picture on the website. Note: Vercel limits request bodies to
about 4.5 MB, comfortably above this 2 MB cap.

## Stock levels (kg)

Each product has a **Stock (kg)** number. Customers can only order what is in stock; less than 1 kg
counts as out of stock. Placing an order takes its kilograms out of stock in the same database
transaction that saves it, so two customers can never get the same last kilogram. Retrying a checkout
never takes stock twice; cancelling an order returns its kg once; reopening it takes them again (refused
if there is not enough). Saving a product only changes stock if a new number was typed.

## Tests

`npm test` runs seven suites against the real Express app with an in-memory stand-in for PostgreSQL
(and a simulated Pesapal): `apiSmoke`, `catalogSmoke`, `imageSmoke`, `paymentSmoke`, `stockSmoke`,
`vercelSmoke` and `routingSmoke` (the one-deployment routing and function-entry checks).

## Security notes

- Never commit `.env`; it is git-ignored. Rotate any secret that was ever shared (zip files, chat, screenshots).
- PostgreSQL TLS certificate verification is relaxed by default for compatibility with the Supabase
  pooler. To enforce it, add the Supabase CA certificate file to the project and set `DATABASE_SSL_CA`
  to its path (and make sure the file is bundled with the function via `functions.includeFiles` in `vercel.json`).
