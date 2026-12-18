# TrueBlastr frontend

From this directory run npm start. The backend runs separately with npm start on port 5000.
Set REACT_APP_API_URL in .env to the backend origin (local default: http://localhost:5000); trailing slashes are normalized. Restart the dev server after changing .env.

src/utilities/api.js defines the shared API URL and formats backend errors, timestamps and statuses. src/utilities/apiAuth.js attaches authentication to backend requests only, handles expired sessions, and protects newer sessions from stale responses. src/utilities/downloads.js handles authenticated CSV downloads and API failures.

Signup/login issue a workspace session. On refresh GET /me verifies that session before protected screens load; connection errors allow retry without deleting the session. Logging out clears the saved workspace; changes from another tab trigger session revalidation.

Contacts, templates, blocklist, unsubscribe lists, campaign queue/progress, analytics and exports use backend response formats. Suppression searches preserve plus-addressed emails. Template previews use sandboxed frames. Test emails use the sender configured on the backend, with no hardcoded sender dropdown.

Send now submits scheduleTime: null. Schedule submits a future ISO timestamp. Campaign acceptance means queued/scheduled, not that every message has already been delivered. Sending controls reflect workspace mail configuration. Backend SendGrid configuration must be supplied separately; see ../backend/SENDGRID.md. Never place provider credentials in frontend variables.

Run npm test for UI/request contract tests. Run npm run build for a production bundle. No live emails are sent by the tests.

## Source layout

- `src/pages/`: login, contacts, campaigns, templates, blocklist, and unsubscribe screens.
- `src/component/`: reusable header, loader, template picker, test-mail dialog, and suppression list.
- `src/styling/`: application CSS.
- `src/assets/`: images.
- `src/tests/`: frontend tests.
- `src/App.js`: screen routes and session state.
- `src/index.js`: React entry point.
- `src/utilities/api.js`, `src/utilities/apiAuth.js`, `src/utilities/downloads.js`: shared API, session, and CSV helpers.
- `src/setupTests.js`: test environment setup.

## Email template editor

The template library offers four starting designs and proper create, rename, duplicate, and delete dialogs. The full-screen editor has content/layout blocks, a style and settings panel, inline rich-text editing, personalisation, image upload/URL insertion, undo/redo, desktop/mobile views, and an isolated preview with optional sample contact values. Save remains explicit; unsaved changes are protected on close and browser refresh.

TemplateEditor.js lives in src/component; its styles live in src/styling/TemplateEditor.css. Starter HTML and preview helpers are in src/utilities/templateContent.js. Preview sample data never changes saved placeholders. Update starter example links and the company postal address before sending.

Uploaded images are stored by the backend and require a publicly reachable PUBLIC_API_URL for use outside the local machine.

## Simple email layouts

The editor now uses named sections, columns, and independently wrapped content blocks. Use Email sections on the left to insert a one-, two-, or three-column section between existing sections. Select content and use the right-hand horizontal/vertical position controls, Center both ways, height, and padding. Selecting a column exposes insertion before/after it; column widths rebalance equally, with up to four columns per section and at least one remaining column. Move, duplicate, delete, and undo work on the selected scope shown in the breadcrumb.

Vertical middle/bottom positioning adds a 160px container if its height is Auto; the height field can change or clear it. Saved HTML uses presentation tables and align/valign attributes instead of flexbox positioning. Simple existing body content is adapted locally when opened; its data is not changed until Save. Imported merged or multi-row tables retain their structure and do not expose the simple column tools.

## Contact report images

In Campaign analytics > Contact details, click a recipient email to open a read-only details popup. Download as image saves that recipient as a PNG. The table toolbar has a separate Download as image button for all contacts matching the current search, recipient filter and engagement view.

Exports use readable recipient cards, not the wide table. Up to four contacts fit on each image; a larger selection downloads as one ZIP containing numbered PNG pages. Each report includes the campaign name, selected view and capture time. Values are frozen when the popup opens or the table export starts, so live updates cannot change a report halfway through. Missing values remain NA, while zero counts and No remain visible. Location and device fields reuse existing click metadata.

Progress and cancellation are available during export. Large selections take longer and use browser memory; use search/filters to narrow the selection when needed. Image generation runs locally in the browser without remote screenshot services. JSZip is loaded only for multi-page exports. No backend or environment configuration is required.

## Campaign preview and test copies

Click the campaign preview image in the analytics header to open Preview & test. The dialog shows a scrollable, sandboxed email with desktop/mobile widths. Search emails across all existing workspace contact lists to preview personalization, then select one or more saved test users and explicitly send preview emails. Each test recipient uses their own saved name and email, independently of the contact displayed on screen. The backend renders the saved campaign with its button URL override and configured compliance footer. Preview copies disable tracking and unsubscribe actions, carry test-only SendGrid identifiers, and do not create campaign recipients or analytics events. Original campaign HTML/CSS remain unchanged. Suppressed recipients remain blocked.

The backend provides authenticated GET /api/campaign/preview and GET /api/campaign/preview-contacts; the existing POST /api/campaign/send-test-mail requires testRecipientIds (1 to 20 saved workspace test-user IDs), plus emailId for campaign copies or subject/body/style for a selected template. Raw recipient addresses are no longer accepted. No new environment variables or dependencies are required. A browser preview approximates layout; use the emailed copy to check a real mail client.

## Shared workspace test list

Both Send test email and the campaign Preview & test dialog provide Manage test list. Add, edit or remove up to 20 users, each with first name, last name and email. Duplicate emails are checked case-insensitively. Search names/emails in the multi-select, then select the recipients to send a separate personalized copy to each. Unknown emails must be saved through Manage test list first. Changes refresh the open picker immediately. The list starts empty; existing marketing contacts are not copied automatically.

Results distinguish provider acceptance, definite rejection, suppression and an unconfirmed send. Accepted/unconfirmed recipients are removed from the retry selection; failures are never automatically retried. If the whole HTTP response is lost, check inboxes/provider activity before retrying. Test copies have no active tracking or unsubscribe actions, and do not affect campaign analytics or marketing lists.

## Campaign actions

Use the three-dot menu at the end of each campaign row. Duplicate opens the existing creation form with copied content/settings and a unique _copy name; no copy is saved until Send now or Schedule is submitted. Scheduling resets and must be chosen again. A missing original list must be replaced. The original content remains loaded unless a replacement template is selected. Opening Create campaign normally clears a prior duplicate draft.

Delete campaign opens an explicit permanent-delete confirmation. Sending/review campaigns cannot be deleted. On success the row disappears; on failure the dialog retains the campaign and explains the error. The campaign report/sending records are deleted, while marketing contacts/lists, saved templates and suppressions stay intact. Minimal backend routes preserve unsubscribe and old-link behavior.

Duplicate forms select the original saved template when its reference still exists. Older campaigns without a reference use an unambiguous content match, ignoring outer HTML whitespace. Deleted templates show Select template while retaining the copied campaign content. New campaign submissions store the selected template reference; changing the dropdown explicitly replaces the content.

## Bulk campaign report export

Select campaigns using their row checkboxes, then click Export reports (N) at the top right. Select all applies only to the current search; previously selected hidden campaigns stay selected and remain included in the selected count. Clear selection removes all selections. Reports follow the current campaign display order. Preparing Excel disables repeated exports and selection edits. Errors keep the selection available for correction/retry.

One .xlsx workbook contains one Campaign reports sheet with the exporting user name, account email and UTC export timestamp above a continuous table. The approved 20 columns appear once, with campaign names identifying each group of recipient rows and no blank separators. The common header is frozen and includes Excel filters. Columns have readable widths and URLs wrap; missing values remain NA and zero counts remain numeric zero. Campaigns without recipients are noted above the header. Each campaign retains its default analytics view. Dates are UTC. Values reflect data read during generation.

Exports allow up to 500 campaigns and must fit Excel's 1,048,576-row single-sheet limit. Missing/inaccessible or concurrently deleted campaigns fail the request instead of silently skipping reports. Downloads use the existing authenticated API session.

Campaign list pagination: the default is 10 campaigns per page, with 5/10/15/20 options and Previous/Next controls. Pages of 15/20 fetch ten rows first, then their remainder when the bottom sentinel becomes visible (or via Load remaining campaigns). Search is debounced and runs across the workspace on the backend. Select loaded campaigns applies only to visible loaded rows; individual selections persist across pages for bulk export. Background refresh preserves loaded rows, pauses in hidden tabs/analytics, and resumes on return. Failed requests offer Retry instead of an empty-workspace message.
