# SHEREBOY TECH LTD — Full-Stack Company Website

A complete company website for **SHEREBOY TECH LTD**: public marketing site, dynamic
projects/reviews/services, articles from SHEREBOY BLOG, an admin dashboard, and a Gemini-powered "SHEREBOY AI
Assistant" — all served from a single Node.js/Express app, backed by Supabase (PostgreSQL).

Stack: **HTML/CSS/vanilla JS** (frontend) · **Node.js/Express** (backend) · **Supabase
PostgreSQL** (database + storage) · **Gemini API** (AI assistant) · **Render** (hosting).

---

## 1. Create the Supabase project

1. Go to [supabase.com](https://supabase.com) → **New project**.
2. Choose a name, database password, and region. Wait for it to finish provisioning.
3. In **Project Settings → API**, copy:
   - **Project URL** → this is your `SUPABASE_URL`
   - **service_role key** (NOT the `anon` key) → this is your `SUPABASE_SERVICE_ROLE_KEY`

   ⚠️ The service role key bypasses all row-level security and must **only** ever live in
   your server's `.env` file — never in frontend code, never committed to Git.

## 2. Create the database tables

1. In your Supabase project, open **SQL Editor → New query**.
2. Open `database/schema.sql` from this project, paste its full contents in, and click **Run**.
3. This creates all tables: `users`, `company_settings`, `services`, `projects`, `reviews`,
   `blog_posts`, `categories`, `tags`, `blog_tags`, `admin_sessions`, `activity_log`, `ai_chat_log`.

## 3. Configure Supabase Storage (for images)

1. In Supabase, go to **Storage → Create a new bucket**.
2. Name it `shereboy-media` (or choose your own name, and set `SUPABASE_STORAGE_BUCKET` to
   exactly the same name, in `.env` and on Render).
3. Make the bucket **public**, so uploaded images can be displayed on the website. If uploads fail,
   **Admin > System** shows whether the bucket exists and whether it is public.
4. That's it — the backend (`server/routes/upload.js`) handles all uploads through this bucket;
   the browser never talks to Supabase Storage directly.

## 4. Get a Gemini API key

1. Go to [Google AI Studio](https://aistudio.google.com/) → **Get API key** → create a key.
2. Copy the key.

## 5. Where to place the Gemini API key

Put it **only** in your `.env` file (or Render's environment variable settings) as:

```
GEMINI_API_KEY=your_real_key_here
```

It is read exclusively by `server/routes/aiChat.js` on the backend. The browser only ever
calls `POST /api/ai/chat` on your own server — it never sees this key.

## 6. Configure environment variables

Copy `.env.example` to `.env` and fill in real values:

```bash
cp .env.example .env
```

| Variable | Where to get it |
|---|---|
| `SUPABASE_URL` | Supabase → Project Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API |
| `SUPABASE_STORAGE_BUCKET` | The bucket name you created (step 3) |
| `GEMINI_API_KEY` | Google AI Studio |
| `SESSION_SECRET` | Any long random string (e.g. `openssl rand -hex 32`) |
| `ADMIN_USERNAME` | Whatever username you want to log in with |
| `ADMIN_PASSWORD_HASH` | See step 9 below |

## 7. Run locally

```bash
npm install
npm start
```

The site runs at `http://localhost:10000` (or whatever `PORT` you set).

## 8. Deploy to Render

1. Push this project to a GitHub repository (the `.gitignore` already excludes `.env` and
   `node_modules`).
2. In [Render](https://render.com), click **New → Web Service**, connect your repo.
3. Render will detect `render.yaml` automatically. Otherwise set manually:
   - Build command: `npm install`
   - Start command: `npm start`
4. In the Render dashboard, add the environment variables from your `.env` (Render marks
   `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `ADMIN_USERNAME`,
   `ADMIN_PASSWORD_HASH` as "sync: false" so you must enter them manually in the dashboard —
   this keeps them out of your Git repo).
5. Deploy. Render provides `PORT` automatically; the app reads it via `process.env.PORT`.

## 9. Create the first admin account

You don't need a signup form — the admin account is defined entirely through environment
variables (`ADMIN_USERNAME` + `ADMIN_PASSWORD_HASH`).

1. Choose a username and a strong password.
2. Generate the bcrypt hash of your password:

   ```bash
   node scripts/hash-password.js "your-chosen-password"
   ```

3. Copy the printed hash into `ADMIN_PASSWORD_HASH` in `.env` (or Render's env vars).
4. Set `ADMIN_USERNAME` to your chosen username.
5. Log in at `/admin/login` (this loads the same page as `/admin` — the login screen shows
   automatically until you're authenticated).

You can add more admins later by inserting rows into the `users` table (`password_hash` must
be a bcrypt hash, same as above) — the login system checks both the env-based root admin and
the `users` table.

## 10. Run the 2026-10 database update (once)

In Supabase → **SQL Editor**, run `database/migrations/2026-10-29-portfolio-media-admin.sql`.
It is safe to run more than once. It adds project ordering, a per-project Live Preview switch,
service benefit lists, editable core values and the media library table. The site keeps working
before you run it — those features simply show a notice in the dashboard until then.

`database/migrations/2026-10-29-optional-service-catalogue.sql` is **optional**: review the
wording, keep only services you really offer, then run it to add the full service catalogue.

For private admin documents, create a second Storage bucket named `shereboy-private`
(or set `SUPABASE_PRIVATE_BUCKET`) and leave it **not public**.

## 11. Using the admin dashboard (`/admin`)

| Section | What it does |
|---|---|
| **Overview** | Live counts (projects, drafts, enquiries, unread), enquiries per month, project status, content completeness, recent activity |
| **Manage Projects** | Add / edit / delete, upload thumbnails, category, status, technologies, live address, publish/draft, featured, Live Preview switch, search, filters, sorting, pagination, reorder |
| **Project Previews** | Checks whether each live website allows being shown inside your site, and turns the Live Preview button on/off |
| **Services** | The “What We Build” section, including benefit checklists |
| **About the Company** | Introduction, mission, vision, core values, founder photo & bio, CAC number and certificate (image or PDF), contact details, social links, logo |
| **Images & Documents** | Checks every image the website uses (flags broken links), plus a media library: upload images/PDFs, descriptions (alt text), replace in place, private documents, delete |
| **Affiliate Integration** | Read-only status of the SHEREBOY AFFILIATE CONCEPT integration: connection, API availability, available and featured product counts, last sync, last error, data-quality warnings, refresh button, link to the affiliate website |
| **SHEREBOY BLOG Connection** | Read-only status of the blog integration: connection, API availability, last sync, published count, last error, refresh button, link to the blog |
| **Client Reviews** | Genuine client reviews |
| **Contact Messages** | Inbox with search, unread filter, reply by email/WhatsApp |
| **Administrator Accounts** | Administrators only — add accounts, set role (*Administrator* or *Editor*), reset passwords |
| **Security & Activity** | Administrators only — every sign-in, failed sign-in and change |

### Live Preview and embedding

Visitors can open a project's real website inside a device-frame preview. Some sites forbid
being shown inside other sites (`X-Frame-Options` or CSP `frame-ancestors`). The server checks
this first; blocked sites show an “Open Website in New Tab” option instead of a blank frame.
For your own apps, allow previews by adding `https://shereboytechltd.site` to their
`frame-ancestors` setting (and removing `X-Frame-Options: SAMEORIGIN`).

## 12. SHEREBOY BLOG integration (Insights section)

Articles are written, published and hosted on **SHEREBOY BLOG**
(https://shereblog-news.onrender.com). This site never stores or edits them — the old internal
blog editor and `/api/blog` endpoints were removed. Old `/blog/<slug>` links redirect to
`/#insights`. The `blog_posts`, `categories`, `tags` and `blog_tags` tables were left untouched
for historical reference; nothing reads them any more.

How it works:

1. The server reads `GET <BLOG_API_BASE_URL>/api/public/articles` (published summaries only).
2. Results are kept in memory for `BLOG_CACHE_TTL_SECONDS` (5 min). Visitors always get an
   instant answer; stale copies are refreshed in the background.
3. When an article is published, edited, unpublished or deleted, SHEREBOY BLOG calls
   `POST /api/blog-feed/webhook` (HMAC-signed with `BLOG_WEBHOOK_SECRET`) and the cache refreshes
   immediately. A periodic refresh every 15 minutes is the fallback.
4. If the blog is offline, the last good copy is shown for up to `BLOG_STALE_MAX_SECONDS` (6 h);
   after that the section shows a friendly "temporarily unavailable" message instead of
   possibly outdated articles. The rest of the website is never affected.
5. **Read More** opens the original article on SHEREBOY BLOG
   (`/article.html?slug=<slug>`); **Explore All Articles** opens the blog homepage.

Setup: set `BLOG_WEBHOOK_SECRET` here and the same value as `COMPANY_SITE_WEBHOOK_SECRET` on
SHEREBOY BLOG, plus `COMPANY_SITE_WEBHOOK_URL=https://shereboytechltd.site/api/blog-feed/webhook`
on the blog. Without the webhook, new articles still appear within about 5 minutes.

## 13. SHEREBOY AFFILIATE CONCEPT integration (Affiliate Product page)

Products are managed only on **SHEREBOY AFFILIATE CONCEPT** (https://shereboyaffiliateconcept.shop);
this site never stores or edits them.

- **Navigation → Affiliate Product** opens `/affiliate-products`: featured products, search, category
  filters (only categories that have products), Load More, and loading/empty/error states.
- **Homepage → Featured Products** shows up to 4 products marked *featured* on the affiliate platform
  (topped up with products marked *deal* if fewer than 4 are featured). The section stays hidden if
  there are no products or the platform is unreachable.
- **Explore Product** opens that product's own page on SHEREBOY AFFILIATE CONCEPT in a new tab. If that
  page link is unusable, the partner-store tracking link is used exactly as supplied (every query
  parameter preserved). Products with neither show a disabled "Currently unavailable" button.
- Out-of-stock products are not showcased. Products don't get pages of their own here, so the
  affiliate platform keeps ownership of each product URL in search engines.

Sync works like the blog: the server reads `GET <AFFILIATE_API_BASE_URL>/api/public/products` (all
pages), caches it in memory for `AFFILIATE_CACHE_TTL_SECONDS`, refreshes in the background, refreshes
immediately on a signed webhook (`POST /api/affiliate-feed/webhook`, secret `AFFILIATE_WEBHOOK_SECRET`),
and runs a periodic refresh every 15 minutes. If the platform is offline, the last good copy is used for
up to `AFFILIATE_STALE_MAX_SECONDS` (6 h) and then a friendly "temporarily unavailable" message is shown.

Setup on the affiliate platform: `COMPANY_SITE_WEBHOOK_URL=https://shereboytechltd.site/api/affiliate-feed/webhook`
and `COMPANY_SITE_WEBHOOK_SECRET` equal to this site's `AFFILIATE_WEBHOOK_SECRET`.

## 14. Connected services and Render free hosting

Pages never wait for SHEREBOY BLOG or SHEREBOY AFFILIATE CONCEPT. A page view starts a
background check of both (`server/serviceMonitor.js`), and the Insights and product sections
fill in once each service confirms that it can reach its database (`GET /api/health`). While a
service wakes, visitors see the last saved list (up to 6 hours old) or a "starting up" message. If
a service stays offline, the rest of the website keeps working. Status is under **Admin > System**.

Free Render services sleep after a period without traffic, and the wake-up can take a minute or
more. This code cannot remove that delay. Check Render's current plan terms for limits on free
instance hours. Moving a service to a paid plan keeps it running, which is the only way to avoid
the cold start.

## 15. Google Search Console

1. In [Search Console](https://search.google.com/search-console), add a property for
   `https://shereboytechltd.site` and choose the **HTML tag** verification method.
2. Copy only the `content` value from the tag Google shows you.
3. On Render, set `GOOGLE_SITE_VERIFICATION` to that value and let the service redeploy.
4. Click **Verify** in Search Console.
5. Under **Sitemaps**, submit `sitemap.xml`.

Submitting a sitemap asks Google to read it. It does not guarantee indexing or rankings.

## 16. Tests

`npm test` starts the server in production mode against a throw-away local stand-in for the
database. It never contacts Supabase or the live site. Do not write-test against the values in
`.env`: they point at the production database.

## 17. Email marketing and newsletter (Resend)

**Set up, in this order:**

1. Create or open your account at [resend.com](https://resend.com) and create an API key. A
   **Full access** key also keeps Resend's contact list in step with your subscribers. A
   **Sending access** key sends everything fine, but contacts won't appear in Resend's dashboard.
2. Under **Domains**, add `shereboytechltd.site` and copy the records Resend shows into your DNS.
   - **DKIM:** a TXT record, normally at `resend._domainkey`.
   - **SPF:** a TXT and an MX record on the `send` subdomain. A name may only have **one** SPF
     record, so remove any other `v=spf1` record there.
   - **DMARC:** a TXT record at `_dmarc`. Start with `v=DMARC1; p=none`, and tighten it once mail is
     passing reliably.
3. Press **Verify** and wait until the domain shows as verified. Until then Resend only sends to your
   own account address, so subscribers can't receive anything.
4. Under **Webhooks**, add `https://shereboytechltd.site/api/email/webhook` with all email events
   selected, and copy its signing secret.
5. On Render, set `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`, `RESEND_WEBHOOK_SECRET`,
   `APP_BASE_URL` and `EMAIL_TOKEN_SECRET` (see `.env.example`). Add these to what is there; don't
   replace existing variables.
6. Back up the database, then run `database/migrations/2026-11-02-email-marketing.sql`.
7. Subscribe with your own address, confirm it, and open **Admin > Email Marketing**. Send yourself a
   test email, and check that the delivery status updates.

**How sending works:** campaigns are queued in the database and sent in batches in the background, so
a restart loses nothing and can't send twice. **Accepted** means Resend took the message; **Delivered**
only appears after Resend's signed webhook confirms it. Opens and clicks are incomplete by nature,
because of mail-app privacy features.

**Free hosting:** a sleeping server can't send. A scheduled campaign goes out when the server next
wakes, so to keep to the time, have a scheduler call `POST /api/email/cron` with the header
`Authorization: Bearer <EMAIL_CRON_SECRET>` every few minutes, or use a paid always-on plan.

**Who can do what:** only administrators can open the email center. Nobody can resubscribe someone
who opted out; only that person's own confirmed request can. Removing a subscriber keeps their address
on the suppression list. **Individual emails** are for people who expect to hear from you, and are
limited to 10 recipients per send and 50 per 24 hours. Bulk email goes only to confirmed subscribers.

## 18. Staff ID cards and identity verification

**Set up, in this order:**

1. Back up the database, then run `database/migrations/2026-12-25-identity-verification.sql` in the
   Supabase **SQL Editor**. It only adds new tables and is safe to run more than once.
2. In Supabase **Storage**, check that the bucket `shereboy-private` exists and is **not public**.
   Staff photographs are kept there.
3. On Render, add `IDENTITY_TOKEN_SECRET` (`openssl rand -hex 32`). Set it before you register anyone
   and keep it stable: after a change, a card can't be printed again until it gets a new QR code.
4. Check that `APP_BASE_URL` is `https://shereboytechltd.site`, because printed QR codes contain it, and
   that Resend is set up (section 17).
5. Deploy, register one person, print the card, scan it with a phone and approve the request.

**How it works:** only administrators (not editors) see **Admin > ID Card Management** and
**Verification Requests**. A QR code holds a random address and nothing about the person. Scanning it
opens the request form at `/verify`; it never approves anything. After an administrator checks the
record and decides, the requester is emailed a private link that works for 30 days.

**Good to know:**

- Suspended, revoked and expired cards can't be approved, and result links already sent stop
  confirming them. Revoking is permanent.
- An unknown number gets the same answer as a real one, so the form can't be used to look up staff.
- Sending a result again creates a new link and switches off the old one.
- The audit log can't be edited or deleted through the database API.
- Bots are held back by a hidden puzzle the browser solves, plus request limits. No outside CAPTCHA
  account is needed.

## 19. Corporate ID cards, departments and announcements

**Set up, in this order:**

1. Back up the database, then run `database/migrations/2026-12-26-corporate-id-management.sql` in the
   Supabase **SQL Editor**, after the 2026-12-25 one. It only adds tables and columns, keeps cards that
   already exist, and is safe to run more than once. The current site keeps working with it.
2. Deploy the new code.
3. In **About the Company**, check the CAC registration type, tagline, brand colours, address and phone.
   Every card takes them from there.
4. In **ID Card Management > Card Settings**, add the authorised signatory and signature.
5. In **Card Templates**, upload the front and back artwork (portrait, 54 x 85.6 mm, 300 DPI: 638 x 1011
   pixels, or 709 x 1082 with a 3 mm bleed), place the items on it and make it the default. Until then
   cards use a plain built-in design.

**ID cards:** the category decides the number (`SB-CEO-001`, `SB-STF-001`), the fields and the validity.
Categories, departments and job titles are data: add them in the dashboard, not in code. A CEO or
Executive card can't be downloaded or verified until someone with executive authority confirms the
position. The main administrator has that authority and can give it to others under **Accounts**. Card
changes, downloads and prints are written to the audit log. Editing a card or its template never changes
its QR code. Print at 100% ("Actual size").

**Announcements:** editors and administrators can prepare them, with a live preview of the homepage.
They start and end by themselves in the chosen time zone. A page shows one per position, the highest
priority first. Visitors who prefer reduced motion see a version that does not move.

## Project structure

```
sheroboytech/
├── public/                  # Frontend (HTML/CSS/vanilla JS)
│   ├── index.html
│   ├── css/style.css
│   ├── js/app.js
│   ├── admin/                # Admin dashboard (not linked from public nav)
│   │   ├── index.html
│   │   ├── admin.css
│   │   ├── admin.js
│   │   ├── identity.js       # ID cards and verification requests
│   │   ├── id-catalogue.js   # Departments, job titles, ID categories, card settings
│   │   ├── card-*.js         # Card layout, templates editor, PNG/PDF renderer
│   │   └── announcements.js  # Announcement manager and live preview
├── server/
│   ├── server.js             # App entry point
│   ├── database.js           # Supabase client (service role — backend only)
│   ├── auth.js                # Login/logout/session logic
│   ├── activityLog.js
│   ├── blogFeed.js            # Cached, validated client for the SHEREBOY BLOG public API
│   ├── affiliateFeed.js       # Cached, validated client for the affiliate products API
│   ├── webhookAuth.js         # Shared HMAC verification for partner webhooks
│   ├── dbCompat.js            # Works before/after the 2026-10 migration
│   ├── previewCheck.js        # Can a project website be shown in an iframe?
│   ├── seo.js                 # sitemap.xml, robots.txt, per-page meta tags
│   ├── uploadStore.js         # Upload validation + storage
│   ├── middleware/security.js # Rate limiting + input sanitizing
│   └── routes/
│       ├── auth.js
│       ├── projects.js
│       ├── reviews.js
│       ├── blogFeed.js       # SHEREBOY BLOG feed + webhook + admin status
│       ├── affiliateFeed.js  # Affiliate products feed + webhook + admin status
│       ├── services.js
│       ├── company.js
│       ├── aiChat.js          # Secure Gemini proxy
│       ├── dashboard.js
│       ├── upload.js
│       ├── media.js           # Media library
│       ├── identity*.js       # Public verification + ID card administration
│       ├── idCatalogue.js     # Departments, titles, categories, templates, card settings
│       ├── announcements.js   # Announcements: public feed and administration
│       └── adminUsers.js      # Admin accounts + activity log
├── database/schema.sql        # Run once in Supabase SQL Editor
├── database/migrations/       # Run in order (see step 10)
├── scripts/hash-password.js   # Generates bcrypt hash for admin password
├── .env.example
├── render.yaml
└── package.json
```

## Security notes

- The Supabase **service role key** and **Gemini API key** are read only from `process.env`
  on the backend — never sent to the browser, never in frontend files, never logged.
- Admin routes require an authenticated session (`express-session`, HTTP-only cookies).
- Passwords are hashed with bcrypt; plaintext passwords are never stored.
- Login attempts are rate-limited; the AI chat endpoint has its own stricter rate limit.
- All admin write endpoints re-validate input server-side, regardless of frontend checks.
- Every admin write must carry the per-session CSRF token (`X-CSRF-Token`).
- Roles (`admin`, `editor`) are enforced on the server; editors cannot manage accounts,
  view security logs or delete files.
- Uploads: JPEG/PNG/WEBP/GIF images (5MB) and PDFs (10MB) only, verified by file signature,
  stored under random names. SVG is rejected. Private documents are served only through
  short-lived signed links.
- A Content-Security-Policy blocks inline scripts; CORS is closed to other origins unless
  listed in `ALLOWED_ORIGINS`.
- The admin dashboard is not linked from the public navigation and isn't the primary
  security mechanism — authentication is.

## Notes on placeholders

Fields like `[COMPANY ADDRESS]`, `[CEO BIO]`, `[INSERT CAC NUMBER HERE]`, and the
`PLACEHOLDER_INSTAGRAM_URL` / `PLACEHOLDER_TIKTOK_URL` / `PLACEHOLDER_YOUTUBE_URL` values in
`company_settings` are intentional — replace them from **Company Settings** in the admin
dashboard once you have the real information. Nothing was invented.
