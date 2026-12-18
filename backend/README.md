First-party tracking update (2 December 2026): new campaigns use the existing backend pixel/redirect routes and live analytics stream. See [the implementation report and manual testing checklist](SENDGRID.md#first-party-tracking-implementation-report--2-december-2026). No new environment variables are required.

# TrueBlastr backend

20 November: shared Atlas `trueblaster` is explicitly enabled locally with `ALLOW_PRODUCTION_DATABASE_LOCAL=true` in development. The worker stays off and local startup skips automatic index creation and metadata cleanup. Local UI changes affect the production database.

For the current local-only workflow, start with [LOCAL_TESTING.md](LOCAL_TESTING.md). The local worker remains off; local MongoDB uses the isolated trueblaster_local database.

See [SENDGRID.md](SENDGRID.md) for the SendGrid audit, required setup, testing and production deployment runbook.

## Structure

```text
backend/
  server.js
  src/
    config/
    controller/
    middleware/
    models/
    routes/
  scripts/
  test/
  uploads/
```

- `server.js` configures Express, connects MongoDB, starts HTTP and the delivery worker, and handles shutdown.
- `src/config/` contains database and CORS settings.
- `src/controller/` contains request handling and application logic, including campaign delivery, mail rendering, tracking, and signed provider webhooks.
- `src/middleware/` contains authentication, password/token helpers, request validation/error handling, and uploads.
- `src/models/` has one schema per file, with explicit imports and no model index file.
- `src/routes/` only registers endpoints and their middleware/controllers.
- `scripts/` contains explicit workspace provisioning and account index migration commands.
- `test/` exercises the backend against a temporary MongoDB replica set.

## Setup

Start the backend directly with `node server.js`, or use `npm start` (the same command).

Use Node.js 22 or later. From backend run npm ci, then configure .env using .env.example. For local development MONGO_URI must select trueblaster_local; the trueblaster database name is production-only and is rejected locally. AUTH_SECRET and TRACKING_SECRET must be independent random values of at least 32 characters. Never commit .env.

Run npm run workspace:create to create a workspace and its owner. Email is globally unique for email/password login. Signup requires firstName, lastName, email, and password; each signup creates an isolated workspace and owner. Each owner belongs to one workspace. Passwords are scrypt hashes in users. Owner names/email, workspace names/slugs, and sender email are entered interactively; the password is not echoed on a terminal.

Legacy FULL_USERS/LIMITED_USERS entries remain pending and are not imported or accepted for login. The old bootstrap command is disabled because usernames do not establish an email identity. Use signup or workspace:create for new accounts.

When upgrading an earlier username schema, run npm run db:migrate-email before creating additional users. It refuses to remove the old username index if there are accounts without an explicit email mapping.

Run npm start. Delivery is opt-in with ENABLE_CAMPAIGN_WORKER=true. The worker restores only campaigns belonging to this SENDGRID_PROJECT_ID; legacy SES queues remain untouched. No emails are sent by database setup or bootstrap commands.

## Database

One database has workspaces, users, contacts, contact_lists, list_memberships, templates, campaigns, campaign_recipients, campaign_events, and suppressions.

Every business document has workspaceId; every management query derives it from the authenticated account. Email/name uniqueness is scoped to the workspace, except globally unique login emails and workspace slugs. Fixed collections replace list/campaign-named collections. A compound unique key prevents duplicate campaign recipients and list memberships. Suppression uniqueness includes reason so removing a manual block does not remove an unsubscribe or hard-bounce suppression.

Imports and campaign snapshots use MongoDB transactions and require a replica set (Atlas supports this). Imports accept up to 20,000 rows / 10 MB per request. Repeat imports merge contacts by normalized email and add membership without duplicating it. Deleting a list removes membership links, preserving contacts and campaign history.

Campaign content and recipient personalization are snapshots. Accepted by SendGrid is distinct from delivered. Recipient outcomes and immutable events feed analytics; no duplicated per-campaign event collections or separate message-map collection is needed.

## API compatibility and authentication

Existing contact, template, campaign, blocklist, and unsubscribe endpoint names and legacy response field names are retained. POST /login accepts email/password and returns success/message, a signed token, the user profile, and workspace. POST /signup accepts firstName/lastName/email/password and returns the same session shape with status 201. Management requests must include Authorization: Bearer TOKEN. The included frontend changes attach this token to Axios, progress polling, and CSV downloads. POST /logout revokes that user's current sessions. The UI layout is unchanged.

Campaign sending now responds when queued, rather than holding a request open for the full blast. The progress endpoint returns JSON by default; authenticated SSE is still available with Accept: text/event-stream. Tracking endpoints are public but require signed, action-specific recipient tokens. Old unsigned links are intentionally not accepted because they cannot establish safe workspace ownership.

## Sending configuration

SENDGRID_API_KEY, SENDGRID_PROJECT_ID and an allowed, authenticated FROM_EMAIL are required to send. Configure FROM_NAME and REPLY_TO_EMAIL for the sender and replies. Campaign creation also requires SENDGRID_WEBHOOK_PUBLIC_KEY. Company name is optional; sender postal compliance comes from administrator-configured workspace/application settings or a centrally approved address already visible in the template. No company/address inputs are accepted from the campaign form. Missing compliance blocks campaign creation/delivery with a configuration error. See SENDGRID.md for approval and fallback rules. Workspace senderEmail must belong to SENDGRID_ALLOWED_SENDERS (defaults to FROM_EMAIL). Clients cannot override the configured sender. All workspaces share this backend integration and pacing configuration; per-customer provider credentials and billing are separate features.

PUBLIC_API_URL is the externally reachable backend origin used in email links. localhost is suitable for local API development only; recipients need a public HTTPS URL for working email tracking/unsubscribe links. IPINFO_TOKEN retains location analytics. TRUST_PROXY is optional and should describe only your trusted reverse proxy, e.g. loopback; the default does not trust forwarded headers.

Historical SES callbacks only: set SES_SNS_TOPIC_ARNS to a comma-separated allowlist of your SES notification topic ARNs and point SNS at /api/campaign/ses-webhook. Signatures and certificate URLs are verified before subscription confirmation or notification processing. Deliveries, bounces, and complaints use SES message IDs to find the correct workspace. Notifications arriving before message persistence return 503 for SNS retry.

The worker leases campaigns in MongoDB and rechecks suppressions immediately before each send. Sending has no automatic provider retries: network timeouts or interrupted sends become unknown/needs_review, preventing blind duplicate sends. Review those recipients against SendGrid before any manual retry. Exactly-once email delivery cannot be guaranteed across SendGrid and MongoDB. Database failures do not trigger automatic resends of a recipient already attempted.

## Tests

npm test starts an isolated temporary MongoDB replica set, exercises real transactions, duplicate imports, two-workspace isolation, object-ID ownership, signed tracking, suppressions, analytics/CSV/progress, logout revocation, and interrupted worker recovery. SendGrid transports and historical SES notifications are stubbed; no live email is sent. Signed webhook batches, duplicates, project isolation, out-of-order events, bounce classification, early callbacks, and unsubscribe confirmation/one-click handling are also tested. mongodb-memory-server may download a MongoDB binary on its first run.

## Existing data

This is a new schema. No old collections are deleted or automatically copied. Existing list/campaign collections do not encode a trustworthy workspace owner; assign owners explicitly in a reviewed migration before importing that data. Old unsigned tracking links require a separate deliberate transition plan if there are live campaigns.

## Dependency sources

The Excel dependency is installed from the maintained official SheetJS distribution: https://docs.sheetjs.com/docs/getting-started/installation/nodejs/. Multer uses its current 2.x upload API: https://github.com/expressjs/multer. SNS verification follows the documented field order and certificate URL checks: https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message-verify-message-signature.html.

## Frontend synchronization

GET /me validates the current session and returns the user profile and workspace metadata, including senderEmail and mailConfigured. It never returns provider credentials or password hashes. Frontend reloads verify this endpoint before displaying workspace screens. The sender shown in test-email UI is read-only; sending remains disabled until backend mail configuration is ready. Existing business API formats are retained. Recipient detail error includes a skip reason when applicable.

## Template images and editor saves

PUT /api/preview/:id accepts optional name along with html/css and saves them atomically within the authenticated workspace. Existing clients that only send html/css remain supported.

POST /api/preview/images accepts one authenticated multipart file (field: file), up to 5 MB. The controller detects PNG/JPEG/GIF/WebP signatures and stores accepted images with generated UUID filenames under uploads/template-images. SVG and non-image files are rejected. GET /api/template-images/:filename serves those public email assets without authentication, with a fixed image content type, nosniff, and immutable caching. URLs use PUBLIC_API_URL.

Image bytes live on disk, not MongoDB. Persist and back up uploads/template-images alongside the database when deploying. Template deletion does not delete images because other templates and already-sent messages can reference them. Image URLs are public and should not contain confidential content.

## Workspace test recipients

Authenticated campaign routes: GET/POST /api/campaign/test-recipients and PUT/DELETE /api/campaign/test-recipients/:id. Each record in test_recipients stores workspaceId, firstName, lastName, normalized email, createdAt and updatedAt. A compound workspaceId/email unique index is declared. Mutations also serialize with workspaces.testListRevision in a transaction, enforcing duplicate protection and the 20-user cap even where automatic index creation is disabled. No environment settings or account migration is needed.

POST /api/campaign/send-test-mail requires testRecipientIds (1 to 20 distinct IDs belonging to the caller's workspace). Supply emailId for a saved campaign, or subject/body/style for a template test. The backend loads current test-user names for separate personalized messages; it ignores the contact selected for on-screen preview when sending. Arbitrary receiver addresses are no longer supported. All users/rendering/configuration are checked before provider calls, suppressions are respected, and results report each recipient as accepted, failed, suppressed or unknown. Provider acceptance does not guarantee delivery. An unknown result must be checked before retrying. No recipients/events are added to campaign reports.

## Campaign duplication and permanent deletion

GET /api/campaign/duplicate-campaign?emailId=NAME returns a read-only workspace-scoped draft: unique suggested _copy/_copy_2 name, subject, exact HTML/CSS, destination override and existing list name. It creates no database records. A deleted original list produces an empty selection and warning. Submit through the ordinary campaign creation endpoint for fresh recipients, suppressions and tracking.

DELETE /api/campaign/campaign accepts {emailId}. Within a transaction it removes the campaign, campaign_recipients and campaign_events. Running/needs_review campaigns, active leases and sending/unknown recipients block deletion. The delete competes with the worker claim on the same campaign document. Public tracking writes also touch eventRevision transactionally, preventing late requests from recreating removed analytics.

Minimal campaign_link_routes remain only for recipients with send evidence. These contain recipient/campaign/workspace identifiers, email, project/attempt/tracking version information and the legacy redirect destination. They contain no campaign content, contact names, IP/device metadata or analytics. They keep old unsubscribe links functional and signed clicks redirecting without recording activity after deletion. Existing contacts, lists, templates and suppression records are preserved. No new environment configuration is required.

Campaign CSV exports contain exactly 20 columns: Campaign, Email, Delivery status, Bounced, Unsubscribed, Sent at, Last activity, Open count, Click count, Last opened, Last clicked, IP, City, Region, Country, Device, Browser, OS, ProcessedAt and ClickedURL. Missing values use NA, zero counts stay zero, and statuses match the contact-detail labels. Timestamps are ISO 8601 UTC for consistent sharing. The export continues to use the selected analytics view and authenticated workspace scope, with spreadsheet formula protection.

## Bulk report workbook

POST /api/campaign/bulk-report accepts {emailIds:[campaignName,...]} with 1 to 500 distinct names in the requested order. All selected campaigns are validated against the authenticated workspace before generation and checked again before download. The controller shares its 20-column formatter with the single-campaign CSV endpoint. It generates one continuous styled ExcelJS table with one shared header, no separator rows, and campaign names in the Campaign column. Metadata above the table identifies the authenticated exporting user, account email and UTC export time; empty campaigns are listed in notes above the header. The common header is frozen and has Excel filters. Plain strings are written as string cells, never formulas.

ExcelJS 4.4.0 is a backend dependency; run npm install (or npm ci with the lockfile) after updating this checkout. No environment variables are added. Workbooks stream to a uniquely owned system temporary directory rather than accumulating all campaign rows in memory. The completed file is sent only after generation succeeds; temporary files are removed after completion, errors or disconnects. Both estimated and actual worksheet row counts are checked against Excel's single-sheet limit. The endpoint does not mutate campaign data or send email. Existing CSV exports remain available.

Large exports can take time before response headers are sent; production reverse-proxy timeouts must allow the expected generation time. Keep disk space available in the system temporary directory.

Campaign listing: GET /api/campaign/campaigns is authenticated and workspace scoped. Parameters: page (default 1), pageSize (5/10/15/20, default 10), search (literal, case insensitive, max 150 chars), offset (0 or 10). Every response contains at most ten lightweight rows plus total/page/pageSize/hasMore/anchor/nextCursor. The second batch requires the preceding anchor and nextCursor as after; these keep new inserts from shifting the current batch. Counts use the same engagement filters as detailed analytics; HTML/CSS and recipient details are never returned in list rows. Existing analytics and campaign-ids endpoints remain available. No environment or database migration is required. Deploy the backend before the frontend that uses this endpoint.
