# Land Contribution

A Telegram mini app for tracking monthly land contributions. Members open it from a Telegram bot, log a payment, and can add a late note. An admin confirms or rejects payments, manages months and instalments, and can see an audit trail. Everyone sees the same amounts and company lines.

This repository has two parts:

- `index.html` at the repo root is the Telegram wrapper page (served on GitHub Pages). It loads Telegram’s Web App SDK, then embeds the live Google Apps Script web app.
- `apps-script/` is the source of that web app: the screens, the rules, and the Google Sheet connection.

The Google Sheet itself is not in this repository. It stays in Google Drive and holds the live names, payments and notes.

## Architecture

```
Telegram bot menu
        │
        ▼
index.html  (this repo, GitHub Pages)
        │  embeds
        ▼
Google Apps Script web app  (Code.gs serves Index.html)
        │  reads/writes
        ▼
A bound Google Sheet  (tabs listed below)
```

Identity comes from Telegram `initData`. The wrapper passes it into `google.script.run` calls. The server checks the signature with the bot token (see Config) and never trusts a name or Telegram ID sent by the page.

The script is meant to be *bound* to its own Google Sheet (`SpreadsheetApp.getActiveSpreadsheet()`). It must not be bound to a legacy or original land spreadsheet. `FORBIDDEN_SPREADSHEET_ID` in `apps-script/Logic.gs` is the safety check for that. In this public copy it is a placeholder; set it to the spreadsheet ID you must never write to.

Timezone is Africa/Johannesburg (SAST). From the 28th of each month the app opens on the next month, if that month exists, and it creates the next month automatically by copying the previous month’s target, per-person amount, instalment pattern (dates shifted by a month) and per-person obligations. `EARLY_OPEN_MONTH` in `Logic.gs` can force one extra month to exist earlier than the 28th (currently `2027-01`).

## Sheet tabs

Amounts are stored in integer cents. Names are listed alphabetically in the app. A private Notes column from any older sheet is not part of this app.

| Tab | Columns | Role |
| --- | --- | --- |
| Settings | key, value | App switches and text (FX rate, payment details, reminder and summary flags, group chat id, and similar) |
| People | id, name, active, joined_month, created_at, updated_at | The member list |
| Months | month_key, label, target_usd_cents, per_person_usd_cents, i1_cents, i1_due, i2_cents, i2_due, i3_cents, i3_due, created_at, updated_at | Month targets and up to three instalments |
| Obligations | id, month_key, person_id, amount_usd_cents, custom, created_at, updated_at | What each person owes that month |
| Payments | id, person_id, month_key, amount_usd_cents, paid_on, note, status, idempotency_key, source, submitted_at, decided_at, decided_by, telegram_user_id, parent_payment_id | Logged payments (`pending`, `confirmed`, or `rejected`). Month totals use confirmed rows. A split payment keeps the same month and points at its parent. |
| CompanyLedger | id, entry_date, description, zar_cents, month_key, status, created_at, created_by, updated_at, entry_type | Company transfers or amounts paid directly |
| IdentityLinks | id, person_id, telegram_user_id, username, first_name, status, requested_at, decided_at, decided_by | Linking a Telegram account to a name on the list |
| LateFlags | id, person_id, month_key, expected_date, note, status, created_at, updated_at, telegram_user_id | Visible late notes |
| NotificationLog | id, key, kind, person_id, recipient_id, month_key, due_date, text, status, created_at, sent_at, telegram_message_id | Reminder and admin ping delivery log |
| Audit | id, at, actor_telegram_id, action, entity, entity_id, detail | Admin and system actions |
| ImportPaste | (setup helper) | One-off paste import; not everyday app data |

In the bound spreadsheet, a “Meteornek” menu can set up these tabs, import from ImportPaste, and run a few owner-only checks.

## How the files fit together

### Wrapper (`index.html`)

Hosted at https://ariadnewijnand.github.io/land-contribution/. It points at the current Apps Script `/exec` URL, shows a short cached skeleton so the home screen appears quickly, then swaps in the live app. Do not move or rename this file; GitHub Pages serves it from the site root.

### Apps Script (`apps-script/`)

| File | What it does |
| --- | --- |
| `appsscript.json` | Manifest: V8, Johannesburg timezone, spreadsheet / script store / URL fetch / trigger scopes, web app access |
| `Code.gs` | `doGet` serves the page. Every button comes back through `google.script.run` into a dispatcher that verifies Telegram `initData`, then routes to the service |
| `Index.html` | The UI: home, pay, late note, company lines, admin (confirm payments and names, months, instalments, settings, audit) |
| `Logic.gs` | Pure rules (no sheet, no network): month keys, totals, payment and late-note checks, Telegram signature check, import parsing, the original-sheet guard |
| `Service.gs` | What a member or the admin may do. Talks to the store (the sheet, or an in-memory store in tests) |
| `SheetStore.gs` | Reads and writes the bound sheet, with a short cache |
| `Features.gs` | Reminders, admin pings, monthly summary, default payment-details seed, and time-based triggers |

A typical request: `Index.html` calls `api…(initData, …)` → `Code.gs` verifies the user → `Service.gs` enforces permissions and updates data → `SheetStore.gs` writes the sheet → the page re-renders.

## Config placeholders

Nothing secret belongs in this repo. Fill these in on the Apps Script project and in your own copy of the source, not in a public commit.

### Script properties (Project Settings in Apps Script)

| Property | Purpose |
| --- | --- |
| `BOT_TOKEN` | Telegram bot token. Used to verify `initData` and to send notifications. Never put it in source or in this repository. |
| `ADMIN_TELEGRAM_ID` | Numeric Telegram user id of the admin. The app compares this to the verified user. A username is not enough. |

### Values in source that you must set for your own deploy

| Placeholder | File | Purpose |
| --- | --- | --- |
| `YOUR_ORIGINAL_LAND_SHEET_ID` | `apps-script/Logic.gs` (`FORBIDDEN_SPREADSHEET_ID`) | Spreadsheet id this script must never write to (for example a legacy sheet). The live project already has its own value; this public copy does not include it. |
| `your_google_account_email` | `apps-script/Features.gs` (`requireFeatureEditor_`) | Lowercase Google account email of the owner. A few setup functions can only be run from the Apps Script editor as that account. |
| `YOUR_WISE_PAYMENT_LINK`, `YOUR_WISE_IBAN`, `YOUR_WISE_BIC`, and the matching Revolut, Bunq and PayPal placeholders | `apps-script/Features.gs` (`DEFAULT_PAYMENT_DETAILS`) | Seed text for “how to pay”, copied into Settings the first time that seed runs. After that, edit payment details in the app. Do not commit real account numbers or payment links. |

The sheet is selected by being the bound spreadsheet, not by a sheet id in code. `START_MONTH` (`2026-08`) is the first month the app tracks.

Other settings live in the Settings tab (FX rate, reminder and summary switches, payment details, optional summary group chat id, and similar). Timed triggers (daily reminders around 8:57 am SAST, a monthly summary, and a keep-warm trigger) are installed from the editor or from admin, once the admin id is set.

## Deploying a copy

1. Create a new Google Sheet (not the original land spreadsheet).
2. Copy the files in `apps-script/` into an Apps Script project bound to that sheet, with the placeholders above filled in.
3. In the sheet, use the Meteornek menu to set up the tabs.
4. Save `BOT_TOKEN` and `ADMIN_TELEGRAM_ID` as script properties.
5. Deploy as a web app (execute as you, access anyone — Telegram opens it inside the wrapper).
6. Point a Telegram bot menu button at the GitHub Pages wrapper, or at the `/exec` URL. If you use the wrapper, update the `EXEC` constant in `index.html` only if your deployment URL is different.

This public tree does not include `.clasp.json`, tokens, backups, or data exports.

## Integrating this into another dashboard

You can reuse the rules in `Logic.gs` without Apps Script (the functions are plain JavaScript). The sheet tabs and columns above are the data model. Confirmed payments on the Payments tab are the source of month totals and coverage. Identity, confirmation, and notifications are Telegram- and admin-specific; a broader land dashboard can treat this sheet as a read-only contribution ledger, or call the same service methods if it shares the Apps Script project.

Do not put bot tokens, sheet ids, member lists, or payment data into a public fork.
