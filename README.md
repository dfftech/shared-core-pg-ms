# shared-core-pg-ms

Bun + Elysia 2 + Drizzle (PostgreSQL) core stack, built on **[shared-lib-pg](https://www.npmjs.com/package/shared-lib-pg)** (application, multi-tenant database, request context, Kafka logs, JWT). Utils come from **dff-util** (`CallHbs`, `CallLangText`, `LangCountryCode`, mappers).

Layout: `src/main.ts` starts the `Application`; `src/config.ts` is the only file that reads env; `src/modules.ts` lists the modules; each module in `src/modules/{x}/` has `{x}.module.ts` → `{x}.controller.ts` → `{x}.service.ts` → `{x}.repository.ts` (+ `dto`, `mapper`, `entity`), following shared-lib-pg's `CODING_RULES.md`. Two more folders, `src/migrations/` and `src/resources/`, run the SQL migrations and serve the files of the migration repo (see [Migrations](#migrations) and [Resources](#resources)).

Typical cookie: `cookie: token:<jwt>`, `x-tenant-id: <tenant>`, optional `x-branch-id: <branch>` (read by shared-lib-pg's `appPlugin`, logged as `branch_id`, available via `branch_id()` from `shared-lib-pg`, forwarded by `AppHttp`).

Every successful response is a `ResponseType` from `dff-util` and carries `meta`: `{ requestId, timestamp, duration }` (`duration` in milliseconds). `appPlugin` adds it to every response (handlers do not build it); a `meta` value a handler sets itself, such as `requestId` in `query-report`, is kept. `ResponseType` is built only in controllers; services return plain data and throw `AppError(code)` for expected failures, which `appPlugin` turns into `{ data: null, error: code }`.

REST Client request files live under `docs/rest/` (one `.rest` file per module). Module conventions for people and coding agents are in `docs/skills.md`.

## Contents

[Prerequisites](#prerequisites) · [Run](#run) · [Docker](#docker) · [Environment variables](#environment-variables) · [Common conventions](#common-conventions) · [Health](#health) · [App settings](#app-settings) · [App constants](#app-constants) · [Query load / list / report](#query-load-constants-and-settings) · [Locale](#locale) · [Site content](#site-content) · [Translation](#translation) · [Templates and mail](#templates-and-mail) · [Auth](#auth-and-mail) · [OTP](#otp-verification) · [JWT](#jwt) · [Profile](#profile) · [Address](#address-and-profile-address) · [Enquiry](#enquiry) · [Menus](#menus-and-access) · [S3 / SSS](#s3--sss) · [Upload file](#upload-file) · [CSV SSE](#csv-sse) · [Mapping](#mapping) · [Authorization](#authorization) · [Migrations](#migrations) · [Resources](#resources) · [Known limitations](#known-limitations) · [REST Client requests](#rest-client-requests)

---

## Prerequisites

- [Bun](https://bun.sh) 1.3 or newer (the Docker image uses 1.4.5).
- PostgreSQL. The service reads its tables through the connection in `CORE_DB_URL` (one schema per tenant is possible through `search_path`, see below). This repository does **not** contain core or seed SQL; create the schema and seed rows (locales, templates, site content, query definitions, menu data) from your database project.
- Kafka, only for `/csv-sse` and optional request logs (`CORE_KAFKA_LOG_SEND=true`).
- An SMTP or Microsoft Graph account for mail, and an S3-compatible bucket for `/sss-url`, both optional.

---

## Run

```sh
export BASE_NAME=CORE
export CORE_DB_URL='postgresql://postgres:postgres@localhost:5432/public'
export CORE_API_JWT_SECRET='<long random string>'   # required in practice, see "Environment variables"
export CORE_ENCRYPT_KEY='<64 hex chars>'            # required in practice, see "Environment variables"
export CORE_LOG_MASK_KEYS='email,mobile,tel_code,telCode,phone,password,token,authorization,pic,secret'
echo $CORE_DB_URL
# SMTP / S3: fill app_settings rows (do not put secrets in git)
# integration_smtp, integration_s3_public, integration_s3_private
# Any field left empty there falls back to env("<KEY>") = ${BASE_NAME}_<KEY> (see "Env fallback" below), e.g.:
# export ${BASE_NAME}_MAIL_HOST='smtp.office365.com'
# export ${BASE_NAME}_MAIL_PORT=587
# export ${BASE_NAME}_MAIL_USER='noreply@example.com'
# export ${BASE_NAME}_MAIL_PASS='...'
# export ${BASE_NAME}_S3_ACCESS_KEY='...'
# export ${BASE_NAME}_S3_SECRET_KEY='...'
# export ${BASE_NAME}_S3_REGION='ca-central-1'
# export ${BASE_NAME}_S3_PUBLIC_BUCKET='my-public-bucket'
# export ${BASE_NAME}_S3_PRIVATE_BUCKET='my-private-bucket'
```

```sh
bun install
bun run dev      # watch mode
bun start        # production
bun run typecheck
```

Port: `PORT` (default 4000). Other settings: see [Environment variables](#environment-variables), `.env.example` and `src/config.ts`.

`bun run typecheck` runs `tsc --noEmit`. `bun test` is wired to a `tests/` folder, which does not exist yet, so there are no automated tests today.

---

## Docker

```sh
docker build -t shared-core-pg-ms .
docker run --rm -p 8080:8080 \
  -e BASE_NAME=CORE \
  -e CORE_DB_URL='postgresql://user:***@host:5432/db' \
  -e CORE_API_JWT_SECRET='...' \
  -e CORE_ENCRYPT_KEY='...' \
  shared-core-pg-ms
```

The image is a two-stage build on `oven/bun` (production dependencies in the first stage, distroless runtime, non-root user `65532`). It sets `PORT=8080`, so map port 8080 (the local default without Docker is 4000). `.dockerignore` excludes `.env*` and `docs`. Only `package.json` is copied for the install, so dependencies are resolved at build time (the lockfile is git-ignored).

---

## Environment variables

Every variable except `BASE_NAME`, `PORT`, `HOST` and `MIGRATION_DIR` is named `${BASE_NAME}_<KEY>` (with `BASE_NAME=CORE`, `DB_URL` becomes `CORE_DB_URL`). `src/config.ts` is the only file that reads the environment. `.env.example` lists the common ones.

| Variable | Default | Purpose |
| --- | --- | --- |
| `BASE_NAME` | `-` | Prefix for all other names (upper-cased) |
| `PORT` | `4000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `<P>_SERVICE_NAME` | `shared-migrations-pg-ms` | Service name in logs |
| `<P>_MODULES_DISABLED` | empty | Comma separated module names (as in `src/modules.ts`) to skip |
| `<P>_DB_URL` | empty | PostgreSQL URL; schema through `?options=-c%20search_path%3D<schema>` |
| `<P>_DB_POOL_SIZE` | `10` | Pool size |
| `<P>_DB_IDLE_TIMEOUT_MS` | `20000` | Idle connection timeout |
| `<P>_DB_CONNECT_TIMEOUT_MS` | `10000` | Connect timeout |
| `<P>_API_JWT_SECRET` | `API_JWT_SECRET` | JWT signing secret. **Always set your own.** |
| `<P>_API_JWT_KEY` | `API_JWT_KEY` | JWT key name |
| `<P>_API_JWT_EXPIRES_IN` | `900` | Token lifetime, seconds |
| `<P>_API_JWT_MAX_EXPIRES_IN` | `36000` | Longest period a token can be regenerated, seconds |
| `<P>_ENCRYPT_KEY` | built-in key | 32-byte hex key for password encryption (profile-hash). **Always set your own;** the built-in key is public in the source. |
| `<P>_LOG_LEVEL` | `info` | Log level |
| `<P>_LOG_RESPONSE` | `true` | Log response bodies |
| `<P>_LOG_MASK_KEYS` | empty | Extra keys to mask, added to the shared-lib-pg defaults |
| `<P>_KAFKA_BROKERS` | `192.168.1.2:29094` | Comma separated brokers. Set this explicitly. |
| `<P>_KAFKA_CLIENT_ID` | `shared-migrations-pg-ms` | Kafka client id |
| `<P>_KAFKA_SSL` | `false` | TLS to Kafka |
| `<P>_KAFKA_USERNAME` / `_PASSWORD` / `_SASL_MECHANISM` | empty / empty / `plain` | SASL login. Without a user the service logs an error at start and connects unauthenticated. |
| `<P>_KAFKA_TENANT_TRIGGER_TOPIC` | empty | Topic shared-lib-pg listens on for tenant pool reloads (message: a tenant id, `{"tenant":"acme"}`, or `"all"`); empty = off |
| `<P>_KAFKA_LOG_SEND` | `false` | Ship request logs to Kafka |
| `<P>_KAFKA_LOG_TOPIC` | `app-logs` | Log topic |
| `<P>_KAFKA_LOG_FLUSH_MS` / `_BATCH_SIZE` / `_QUEUE_MAX` | `500` / `200` / `10000` | Log batching |
| `<P>_API_BASE_URL` | empty | Base URL for calls to other services |
| `<P>_MAIL_*` | see [Env fallback](#env-fallback-smtp--s3) | SMTP fallbacks |
| `<P>_MAIL_GRAPH_TENANT_ID` / `_CLIENT_ID` / `_CLIENT_SECRET` / `_SENDER` | empty | Microsoft Graph mail fallbacks |
| `<P>_S3_*` | see [Env fallback](#env-fallback-smtp--s3) | S3 fallbacks |
| `<P>_REPO_URL` | empty | Git repo (HTTPS) of [migrations](#migrations) and [resources](#resources). Empty: no clone, both read `MIGRATION_DIR` as it is. |
| `<P>_REPO_TOKEN` | empty | Access token for `<P>_REPO_URL` (required when the URL is set) |
| `<P>_REPO_BRANCH` | `main` | Branch to clone |
| `MIGRATION_DIR` | `./.migration` | Clone dir (not prefixed). Must be writable; the Docker image sets `/app/.migration`. |

---

## Common conventions

- **Routes:** `POST /{module}-save`, `POST /{module}-search`, `GET /{module}-entity/:id`. Extra routes are listed per module below.
- **Search body** (shared by most `-search` routes): `limit`, `skip`, `orderBy`, `order`, `searchTerm`, `active`, `filters` (a JSON string). The menu modules take `page` instead of `skip`.
- **Errors:** an expected failure returns `{ data: null, error: "<CODE>" }`. Codes you may see include `INVALID_DATA`, `RECORD_NOT_EXISTS`, `MAIL_NOT_CONFIGURED`, `S3_NOT_CONFIGURED`, `INVALID_ROLES`, `INVALID_CONSTANT_ID`, `INVALID_SITE_CONTENT_MARKDOWN`, `INVALID_CSV_URL`, `INVALID_CSV_TOPIC`, `INVALID_BATCH_SIZE`, `CSV_DOWNLOAD_FAILED`, `CSV_FILE_TOO_LARGE`, `QUERY_BUILD_ERROR: ...`, `EXECUTION_ERROR: ...`.
- **Audit columns:** saves set `created_at/by` and `updated_at/by` from the session user (`System` when there is none).
- **Optimistic update check:** some saves (profile, profile-hash) accept `updatedAt`; a mismatch with the stored value is rejected.
- **Empty bodies:** a request with a JSON content type and no body is treated as `{}`, and `null` fields in a JSON object body are dropped before validation.
- **Disabling modules:** list names in `<P>_MODULES_DISABLED`.

---

## Health

`GET /health/:id` (`:id` is the tenant). Optional `?query=...` is echoed back. Returns `{ message, tenant, version, query }`.

```sh
curl -s http://localhost:4000/health/YOUR_TENANT_ID
```

---

## App settings

CRUD:

- `POST /app-setting-save`
- `POST /app-setting-search`
- `GET /app-setting-entity/:id`
- `GET /app-setting-type/:type` (all active rows of one type, ordered by code)

`id` is always `{type}_{code}` (e.g. `integration_smtp`). Fill `data` JSON; do not hardcode secrets in code.

## App constants

Lookup values (persona, language, order status, ...) stored in `app_constants`. Same shape as app settings, without `is_public`.

- `POST /app-constant-save`
- `POST /app-constant-search` (`filters`: `{"type":"persona"}`, `{"code":"admin"}`)
- `GET /app-constant-entity/:id`
- `GET /app-constant-type/:type` (all active rows of one type, ordered by code)

`id` is always `{type}_{code}` (e.g. `persona_admin`, `active_status_true`); a save with a different `id` returns `INVALID_CONSTANT_ID`. `data` holds the per-language labels, e.g. `{"en-US":"Admin"}`.

| Setting id | Used by |
| --- | --- |
| `integration_smtp` | `POST /mail-send` (Microsoft Graph credentials plus SMTP fields, see "Templates and mail") |
| `integration_s3_public` | `GET /sss-url?fileName=&type=` |
| `integration_s3_private` | `GET /sss-url?fileName=&private=true&type=` (`type` mandatory; `provider` from tenant/branch headers → kebab-case folders) |
| `branding_company` | Auth emails (`logo_url`, app/company name) |

### SMTP (`integration_smtp` `data`)

The `service` field chooses the transport: `graph` sends through Microsoft Graph, anything else (or empty) sends through SMTP with nodemailer. Nodemailer uses: `host`, `port`, `username`, `password`, `secure`, `service` (only if `host` is empty), `from_email`, `from_name`. `encryption` of `ssl` (or port `465`) sets `secure`. Stored but unused by the helper: `enabled`, `require_tls`, `reply_to`.

### S3 (`integration_s3_public` / `integration_s3_private` `data`)

`enabled`, `bucket`, `region`, `access_key`, `secret_key`, `endpoint`, `base_url`, `folder`, `expires` (seconds), `acl` (`public-read` vs `private`).

If `bucket` + `access_key` + `secret_key` are set, URLs are AWS SigV4. Otherwise `/sss-url` replies `{ data: null, error: "S3_NOT_CONFIGURED" }` (the Encore-managed `sss-files` buckets no longer exist). Empty `endpoint` / `base_url` is fine: public download falls back to virtual-hosted S3. For AWS Canada: `region` `ca-central-1`, `endpoint` `https://s3.ca-central-1.amazonaws.com`, `base_url` `https://{bucket}.s3.ca-central-1.amazonaws.com`.

### Env fallback (SMTP / S3)

Each field that is missing or empty in the app_settings row is read from env; a value in app_settings always wins. Names below are the keys passed to `env()`, which adds the `BASE_NAME` prefix (`env('MAIL_USER')` reads `${BASE_NAME}_MAIL_USER`).

| Setting key | SMTP env | S3 env (public / private) |
|---|---|---|
| `host` | `MAIL_HOST` | |
| `port` | `MAIL_PORT` | |
| `username` | `MAIL_USER` | |
| `password` | `MAIL_PASS` | |
| `service` | `MAIL_SERVICE` | |
| `secure` | `MAIL_SECURE` (`true`) | |
| `encryption` | `MAIL_ENCRYPTION` | |
| `from_email` | `MAIL_FROM_EMAIL` | |
| `from_name` | `MAIL_FROM_NAME` | |
| `bucket` | | `S3_PUBLIC_BUCKET` / `S3_PRIVATE_BUCKET` |
| `folder` | | `S3_FOLDER` |
| `base_url` | | `S3_BASE_URL` |
| `access_key` | | `S3_ACCESS_KEY` |
| `secret_key` | | `S3_SECRET_KEY` |
| `region` | | `S3_REGION` |
| `endpoint` | | `S3_ENDPOINT` |
| `expires` | | `S3_EXPIRES` |

Only `bucket` is per access level (`S3_PUBLIC_BUCKET` / `S3_PRIVATE_BUCKET`), so a private upload never lands in the public bucket by accident; every other S3 key is shared. `base_url` only affects public download links. A `folder` of exactly `<tenant>` (in app_settings or `S3_FOLDER`) is replaced by the request's `x-tenant-id`. `enabled: false` in the app_settings row still disables S3.

---

## Query load (constants and settings)

`GET /query-load/:id` uses `RequestByIdType` + `RequestQueryType`. `GET /query-list/:id` also uses `SearchType` (`limit`, `skip`, `orderBy`, `searchTerm`, `active`, `filters`). Response is always `ResponseType`. Any other query string (`type`, `persona`, …) is substituted as `{{params.key}}` in the saved SQL. Omit a key to skip that filter. Public query-loads are allowed when session id is `System`.

| Id | Access | Table | Query params |
| --- | --- | --- | --- |
| `CONSTANT_PUBLIC` | public | `app_constants` | `type`, `active` |
| `CONSTANT_PRIVATE` | auth | `app_constants` | `type`, `active` |
| `SETTING_PUBLIC` | public | `app_settings` | `type`, `active` (and `is_public = true`) |
| `SETTING_PRIVATE` | auth | `app_settings` | `type`, `active` (and `is_public = false`) |
| `LANG` | public | `locales` | — |
| `ROLE` | auth | `menu_roles` | — |
| `PROFILE` | auth | `profiles` | `persona`, `active` |

Examples:

```
GET /query-load/CONSTANT_PUBLIC?type=persona&active=true
GET /query-load/CONSTANT_PRIVATE?type=gender&active=true
GET /query-load/SETTING_PUBLIC?type=branding&active=true
GET /query-load/SETTING_PRIVATE?type=integration&active=true
GET /query-load/PROFILE?persona=admin&active=true
GET /query-load/LANG
```

Also: `GET /query-report/:id` (runs a saved query from `query_reports` and returns `{ data, queryId }`) and `GET /query-list/:id` (adds `ORDER BY` / `LIMIT` / `OFFSET`; returns `{ rows, col, limit, skip }`; `orderBy` accepts only plain column names with `asc` or `desc`). Each is its own module (`query-load`, `query-list`, `query-report`) with tables `query_loads`, `query_lists`, `query_reports`.

Parameters from the query string are always bound as SQL parameters (`$n::text`) and never concatenated into the SQL. Every executed query is written to the log with its values filled in, so keep personal data out of query parameters.

---

## Locale

Table `locales`. Save `{ "id": "en-US" }` and `LangCountryCode` fills name, country, dir, locale.

- `POST /locale-save`
- `POST /locale-search`
- `GET /locale-entity/:id`

Typical seed locales are `en-US`, `en-CA`, `ar-SA`, `hi-IN` (seeds are not in this repository). Any locale known to dff-util can be saved.

---
## Util
- `GET /company-details` returns the `data` of the `branding_company` app setting (no `id`, no audit fields), a `tenant` field (from `tenant_id()`, i.e. the `x-tenant-id` header), plus a `locales` array of active locales (`id`, `lang`, `country`, `name`, `dir`, `locale`, `active`; no audit fields). The two reads run in parallel with `Promise.all`. A missing or inactive setting gives only `locales`.
```json
{ "data": { "app_name": "...", "company_name": "...", "logo_url": "...", "tenant": "local", "locales": [{ "id": "en-US", "lang": "en", "country": "US", "name": "English (US)", "dir": "ltr", "locale": "English", "active": true }] } }
```

---
## Site content


Table `site_contents` (privacy policy, terms, about us, etc.). Content is **Markdown only**: `content` is a `TEXT` column holding the Markdown string (put the title in a `# Heading`). HTML tags are rejected with `INVALID_SITE_CONTENT_MARKDOWN`.

`type` is a free-form string (trimmed and upper-cased, max 64 characters), for example `PRIVACY_POLICIES`, `TERMS_CONDITIONS`, `ABOUT_US`, `DISCLAIMERS`, `RETURNS_REFUNDS_POLICY`, `CONTACT_US`. Each row is unique per `type` + `version` + `lang` (`lang` defaults to `en-US`). Default id is `{TYPE}_{VERSION}_{LANG}`, for example `PRIVACY_POLICIES_1_0_EN_US`.

- `POST /site-content-save`
- `POST /site-content-search` (active only; optional `lang`, `searchTerm`)
- `GET /site-content-entity/:id`
- `GET /site-content-get/:type` (for example `/site-content-get/PRIVACY_POLICIES`) returns the latest active version of that type (versions compared numerically, so `1.10` is newer than `1.9`). `lang` is an optional query param and defaults to `en-US`; if there is no row for the requested `lang`, it falls back to `en-US`. No active row for the type returns `data: null`.

Seeded in core `0000` and `core-0000` (`en-US`, version `1.0`).
Seed data is not part of this repository.

---

## Translation

Table `translations`: one row per **type + key**. `id` is `{type}_{key}` (e.g. `auth_signIn`). `key` must not contain `.`. `type` is free (user-defined: `app`, `auth`, `setting`, `common`, …). `data` is a language map:

```json
{
  "type": "auth",
  "key": "signIn",
  "data": { "en-US": "Sign in", "hi-IN": "साइन इन" }
}
```

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/translation-save` | Create/update; merges `data` |
| POST | `/translation-search` | Paginated list; optional `type`, `lang`, `searchTerm` |
| GET | `/translation-entity/:id` | One row, e.g. `auth_signIn` |
| POST | `/translation-data` | Matching **entities as stored**; filter `type` and/or `lang` |
| POST | `/translation-lang` | App copy map (no `type` in the response) |
| POST | `/translation-text` | `CallLangText` `{ text, source, target }` |
| POST | `/translation-fill` | Fill missing locales from `source` (default `en-US`) |
| GET | `/translation-map/:lang` | Same merge as `/translation-lang` for one locale |

`/translation-lang` loads `common` first, then other types **overwrite the same key**. Missing locale values fall back to `en-US`:

```json
{
  "en-US": { "signIn": "Sign in", "save": "Save" },
  "hi-IN": { "signIn": "साइन इन", "save": "Save" }
}
```

Pass `{ "lang": "en-US" }` to return only that locale.

---

## Templates and mail

Table `templates`: one row per **name + lang**. Render uses `CallHbs` with `{ data: payload }`. Lookup: id → `{name}_{lang}` → `{name}_en-US`. The rendered template content is treated as **Markdown** and converted to HTML with `marked` before being sent.

| Method | Path |
| --- | --- |
| POST | `/template-save` |
| POST | `/template-search` |
| GET | `/template-entity/:id` |
| POST | `/template-render` `{ templateId, lang?, data }` |
| POST | `/mail-send` `{ templateId, lang?, data, to, subject?, attachments }` |

`attachments` is an array of `{ path, cid?, filename? }`. `path` may be a local file path or an `http(s)://` URL (mapped to nodemailer's `href`). `cid` is optional and lets the attachment be referenced inline in the template via `<img src="cid:...">`. Attachments are only sent on the SMTP path; the Graph path ignores them.

**Transport.** `MailHelper.SendMail` picks the transport per request from `service`: the `service` field of the `integration_smtp` app setting, or `<BASE_NAME>_MAIL_SERVICE` when that field is empty.

| `service` value | Transport | Configuration |
| --- | --- | --- |
| `graph` | Microsoft Graph | `graph_tenant_id`, `graph_client_id`, `graph_client_secret`, `graph_sender` in `integration_smtp`, or env `<BASE_NAME>_MAIL_GRAPH_TENANT_ID`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_SENDER` |
| anything else or empty | SMTP (nodemailer) | `host`, `port`, `username`, `password`, ... as above. With no `host`, `service` is used as nodemailer's provider name (for example `outlook`); with no `service` either, `outlook` is assumed |

SMTP needs `username`, `password` and a from address, otherwise the call fails with `MAIL_NOT_CONFIGURED`. Note that `.env.example` sets `MAIL_SERVICE=outlook`, which selects SMTP; set it to `graph` to use Graph.

Expected templates (seeded in your database, not in this repository):

| Use | `templateId` | Row id |
| --- | --- | --- |
| Signup, send-otp, forgot-password | `otp-email` | `otp-email_en-US` |
| Reset password success | `reset-password-success` | `reset-password-success_en-US` |
| OTP SMS (render only) | `otp-sms` | `otp-sms_en-US` |

OTP email: optional `messageAbove` / `messageBelow` (or `smsStartMessage` / `smsEndMessage`); OTP is centered; `logoUrl` from branding when auth sends mail.

```json
{
  "templateId": "otp-email",
  "lang": "en-US",
  "to": "admin@example.com",
  "data": { "otp": "500827", "logoUrl": "https://www.w3.org/Icons/w3c_home.png" },
  "attachments": [{ "path": "https://www.w3.org/Icons/w3c_home.png", "cid": "logo.img" }]
}
```

---

## Auth (and mail)

Mail is sent when `userid` is an email. Mail errors are logged and do not fail the auth call.

| API | Template |
| --- | --- |
| `POST /auth-signup` | `otp-email` |
| `POST /auth-send-otp` | `otp-email` |
| `POST /auth-forgot-password` | `otp-email` |
| `POST /auth-reset-password` | `reset-password-success` |
| `POST /auth-signin` | — |
| `POST /auth-google-signin` | — |
| `POST /auth-verify-otp` | — |
| `POST /auth-verify-account` | — |

Also: `POST /auth-save`, `POST /auth-search`, `GET /auth-entity/:id`.

Passwords sent to `/auth-signin`, `/auth-signup` and `/auth-reset-password` are **Base64 encoded** by the client; the server decodes and encrypts them. Signup creates an inactive profile with role `DEFAULT_ROLE` and mails an OTP. `/auth-verify-otp` (with `navigate: true` it also returns a token) or `/auth-verify-account` activates it. Google sign-in (`POST /auth-google-signin`, or `/auth-signin` with `provider: "google"`) creates an active profile on first use.

---

## OTP verification

Table `otp_verifications`. An OTP is 6 digits and expires after 5 minutes.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/otp-verification-save` `{ id?, uid, otp?, isVerified? }` | Create or update a row (a code is generated when `otp` is omitted) |
| POST | `/otp-verification-search` | Paginated list |
| GET | `/otp-verification-entity/:id` | One row (public view) |
| POST | `/otp-verification-verify` `{ id, uid, otp }` | Verify a code. Fails for an unknown id, `uid` mismatch, already verified, expired, or wrong code |
| GET | `/otp-verify-check?id=` | `{ exists, expired, verified, message }` |

---

## JWT

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/jwt-generate` `{ id, roles, email?, mobile?, name?, tenant?, expiresIn?, ... }` | Returns timestamps and the invalid-token placeholder as `token`, by design for now (see "Known limitations") |
| POST | `/jwt-verify` `{ token }` | `{ valid, session, currentTime, createdAt, expiresAt, regenerationExpiresAt }`. An invalid token returns `valid: false` with whatever can be decoded |
| GET | `/jwt-regenerate` | Issues a new token from the bearer token, until `regenerationExpiresAt` (`API_JWT_MAX_EXPIRES_IN`) |

Tokens last `API_JWT_EXPIRES_IN` seconds (default 900). Sign-in tokens carry `id`, `email`, `mobile`, `name`, `roles`.

---

## Profile

Table `profiles`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/profile-save` `{ id?, name, persona, nameLang?, pic?, email?, mobile?, telCode?, roles?, active?, isEmailVerified?, isMobileVerified?, password?, provider?, updatedAt? }` | Create/update |
| POST | `/profile-search` | Paginated list |
| GET | `/profile-entity/:id` | One profile |
| POST | `/profile-role-search` `{ roleId }` | Profiles that have a role |
| POST | `/profile-role-add` `{ profileId, roleId }` | Add a role |
| POST | `/profile-role-delete` `{ profileId, roleId }` | Remove a role |

**Profile hash** (`profile_hashes`): `POST /profile-hash-save` `{ id, provider?, password?, updatedAt? }` (`id` is the profile id; `password` is Base64 and is stored encrypted), `POST /profile-hash-search`, `GET /profile-hash-entity/:id`.

---

## Address and profile address

- `address`: `POST /address-save` `{ id?, address, type, area?, city?, state?, country?, zipCode?, lat?, lng? }`, `POST /address-search` (also filters `type`, `zipCode`, `area`, `city`, `state`, `country`), `GET /address-entity/:id`.
- `profile-address` links a profile to an address: `POST /profile-address-save` `{ id?, profileId, addressId }`, `POST /profile-address-search` (also `profileId`, `addressId`), `GET /profile-address-entity/:id`.

---

## Enquiry

Contact-form style records (table `enquiries`).

- `POST /enquiry-save` `{ id?, name, email, phone?, summary?, type?, fileUrl?, data?, active? }`
- `POST /enquiry-search` (active only; optional `searchTerm` on name, email, phone; `filters` is a JSON string, for example `"{\"type\":\"contact_us\"}"`)
- `GET /enquiry-entity/:id`
- `GET /enquiry-get` returns the latest active enquiry; the optional `?type=` query narrows it to that `type`

`type` classifies the enquiry (for example `contact_us`). It is trimmed and lower-cased, with no length limit in the API (the column is `text`). When it is omitted or blank on save it defaults to `contact_us`; on update an omitted `type` keeps the stored value. `/enquiry-search` (`filters.type`) and `/enquiry-get` normalise `type` the same way, and `/enquiry-get` returns the latest active enquiry of any type when `type` is omitted. The column is `type text default 'contact_us'`. Add it with `ALTER TABLE enquiries ADD COLUMN type text DEFAULT 'contact_us'` and backfill existing rows (`UPDATE enquiries SET type = 'contact_us' WHERE type IS NULL`) so `type` filters find them.

---

## Menus and access

Four modules build the menu and permission model that `/authorization/:id` reads. Their search routes use `page` and `limit`.

| Module | Routes | Save body |
| --- | --- | --- |
| `menu-group` | `POST /menu-group-save`, `POST /menu-group-search`, `GET /menu-group-entity/:id`, `DELETE /menu-group-delete?id=` | `{ id?, icon, nameLang, priority, persona, name?, active? }` |
| `menu-link` | `POST /menu-link-save`, `POST /menu-link-search`, `GET /menu-link-entity/:id`, `DELETE /menu-link-delete?id=` | `{ id?, href, icon, nameLang, priority, menuGroupId?, persona?, name?, active? }` |
| `menu-role` | `POST /menu-role-save`, `POST /menu-role-search`, `GET /menu-role-entity/:id`, `DELETE /menu-role-delete?id=` | `{ id?, nameLang, persona, name?, active? }` |
| `menu-access` | `POST /menu-access-save`, `POST /menu-access-search`, `GET /menu-access-entity/:id`, `POST /menu-access-bulk-create`, `POST /menu-access-check-access`, `DELETE /menu-access-delete?id=` | `{ id?, menuRoleId, menuLinkId, read, create, update, delete, persona? }` |

`/menu-access-bulk-create` takes `{ menuRoleId, menuLinks: [{ menuLinkId, read, create, update, delete }] }`. `/menu-access-check-access` takes `{ menuRoleIds: [...], menuLinkId, action }`, where `action` is `read`, `create`, `update` or `delete`.

---

## S3 / SSS

`GET /sss-url?fileName=jwt.png&type=Assets` — public (`integration_s3_public`).
`GET /sss-url?fileName=jwt.png&private=true&type=Profile Photos` — private (`integration_s3_private`), key `{folder}/acme-main/profile-photos/jwt-{uuid}.png`. `type` is **mandatory**.

`provider` is not a query param: it is `{tenant}-{branch}` from the `x-tenant-id` / `x-branch-id` headers (`tenant_id()` / `branch_id()` from `shared-lib-pg`), each defaulting to `admin` — so no headers gives `admin-admin`. It is returned in the response so it can be posted to `/upload-file-save`.

| | Public | Private |
| --- | --- | --- |
| Upload | signed PUT | signed PUT |
| Download | `base_url` or the S3 object URL | signed GET (`expires`) |

Object key: `{folder}/{kebab-provider}/{kebab-type}/{name}-{uuid}{ext}`.

---

## Upload file

Table `upload_files` (`modules/upload-file`). Flow: `GET /sss-url` → PUT bytes to `data.upload` → `POST /upload-file-save` with the public `data.download` as `url` plus the `data.provider` / `data.type` returned by sss.

- `POST /upload-file-save` `{ id?, name, url, status?, type, provider, summary?, errorSummary?, active? }` — `type` and `provider` are **mandatory**; `id` defaults to `{provider}-{type}-{name}-{random}`. `summary` / `errorSummary` are optional free-text columns (`summary` / `error_summary`, nullable).
- `GET /upload-file-entity/:id`
- `POST /upload-file-search` `{ provider?, type?, status?, active?, limit, skip }`
- `POST /upload-file-status` `{ id, status }`
- `POST /upload-file-delete` `{ id }`

## CSV SSE

`POST /csv-sse` `{ uploadId, url, topic, key?, batchSize?, maxBatches?, batchNo? }` downloads a CSV from `url` in the background and publishes its rows to a Kafka topic in batches. The call returns at once with `{ message: "DOWNLOAD_STARTED", topic }`.

- `topic` must match `[a-zA-Z0-9._-]+`. `key` is the optional Kafka message key.
- `batchSize` defaults to 25 (maximum 1000). `maxBatches` stops after that many batches. `batchNo` publishes only that batch.
- Limits: 100,000 rows and 10 GiB per file. The URL must be `http(s)`, have no credentials, must not be `localhost` or a private IPv4 range, and redirects are rejected.
- Each Kafka message is `{ event, requestId, tenant, branch, limit, processed, data, error }`, where `requestId` is the `uploadId`. `event` is the processing value while rows are flowing, the completed value on the last message, and the failed value (with `error: [{ code }]`) if processing stops. Bad rows are reported in `error` as `{ record, rowNumber, message }`.
- Kafka must be reachable and should use SASL (see [Environment variables](#environment-variables)).

---

## Mapping

Table `mappings` (`modules/mapping`; create the table in your database project, this repository has no DDL) — per-`type` rules describing which entity field an uploaded file maps to, and whether it is mandatory.

- `POST /mapping-save` `{ id?, type, entityField, inputField?, isRequired?, compute?, aiSummary?, active? }` — `type` and `entityField` are **mandatory**; `inputField` is optional (nullable); `isRequired` is a flag on `entityField` itself (the mapped output), not on `inputField` — it defaults to `false` and, in `/mapping-entity-data`, is checked against `entityField`'s final resolved value regardless of whether that value came from `inputField`, `compute`, or `aiSummary`; `compute` is an optional text array (e.g. `["UPPER(value)", "TRIM(value)"]`), `aiSummary` is optional text; `id` defaults to `{type}_{entityField}_{inputField or "NA"}`.
- `POST /mapping-batch-save` `{ items: [...] }` — saves (creates or updates) a batch of rows in one call using the same validation as `/mapping-save` for each item; returns the saved rows and `total`.
- `GET /mapping-entity/:id`
- `POST /mapping-search` `{ type?, active?, searchTerm?, limit, skip }`
- `GET /mapping-type/:type` (all active rows of one type, ordered by `entityField`, `inputField`)
- `POST /mapping-entity-data` `{ type, data }` — maps raw `data` (**a single JSON object**) into an entity shape using the active mapping rows for `type`. Each row resolves its value in priority order: (1) `data[inputField]` (trimmed) if present; (2) else its `compute` JS expressions in order (first non-null/undefined result wins, `data` in scope), when the row has any; (3) else `aiSummary` — **not implemented yet**, `EvaluateAiSummary` is a TODO stub that always returns `null` until an AI integration is wired up. The result is written at the dot-path `entityField` (e.g. `variant.height`), building nested objects as needed, and any `entityField` with a dot always yields its top-level container (e.g. `variant: {}`) even when every nested value is empty. Step 1 always resolves the record's own `id` first (via the `entityField: "id"` mapping row, same priority order), falling back to `"unknown"` if it has no value; every error below is prefixed `[id: <resolved id>]`. On success returns `{ data: <mapped entity>, status: "MAPPED_SUCCESSFULLY" }`. On failure always returns `{ data: null, error: "[id: <id or unknown>] <message>" }` (never throws) for: missing/blank `type`, `data` not a JSON object, no active mapping rows for `type`, a `compute` expression that throws, or a required field (`isRequired: true`) with no resolvable value — the error message names the offending field(s).
- `POST /mapping-batch-entity-data` `{ type, items: [...] }` — a **separate API call** defined alongside `/mapping-entity-data` in `modules/mapping-entity/`, mapping several items of the same `type` in one call and reusing the same per-row resolution rules (`inputField` → `compute` → `aiSummary`) and `id`-first resolution (the shared `MapOne`/`LoadRows` helpers). **Request-level** failures throw once for the whole request and return `{ data: null, error: "[id: unknown or <first plain-object item's id>] <message>" }`: missing/blank `type`, `items` missing or not a non-empty array, or no active mapping rows for `type`. Otherwise returns `{ data: [{ id, data, error? }, ...], total: <items.length>, status: "MAPPED_SUCCESSFULLY" }` — one result per input item, in the same order. **Per-item** failures never fail the batch — each gets its own isolated `data: null` + `error` (without the `[id: ...]` prefix, since `id` is already a separate field) while every other item still maps normally: an item that isn't a JSON object (`id: "unknown"`, error `"Item must be a JSON object"`), a `compute` expression that throws, or a required field (`isRequired: true`) with no resolvable value.

---

## Authorization

`GET /authorization/:id?roles=ADMIN_ADMIN,SUPER_ADMIN` where `:id` is the persona and `roles` is a comma separated list of menu role ids. `modules/authorization` has its own `AuthorizationService`, which reads `menu_groups`, `menu_links` and `menu_access` directly. Missing or empty `roles` returns `INVALID_ROLES`.

Response `data` is a menu tree sorted by `priority`:
- Active links of the persona with no group (or group `ROOT`) are top-level `type: "link"` items.
- Active groups of the persona that have at least one link are `type: "group"` items, with their links in `children`.
- Each item has `read`, `create`, `update`, `delete`. Permissions of several roles are merged with OR. A link with no access row gets all `false`. When `roles` contains `SUPER_ADMIN` or `TENANT_ADMIN`, every link and group is always all `true`, whatever is stored in `menu_access`.
- A group has `read: true` when any child has a permission, and `create`, `update`, `delete` are `false` (all `true` for the full access roles above).

---

## Migrations

Folder `src/migrations/` (module `migrations`). Runs the SQL of the migration repo on the core database and on tenant databases with plain `pg` (no Drizzle), on shared-lib-pg's connection pools (`database.corePool()`, `database.tenantPool(id)`).

The repo (`<P>_REPO_URL`, branch `<P>_REPO_BRANCH`) is cloned into `MIGRATION_DIR` when the service starts, and pulled (reset to the remote branch) before every run. SQL lives in `pg/{folder}/{version}/{promote|rollback}/`, with a `z-order.yaml` list (`- 0001`) of the `.sql` files in order; `pg/{folder}/z-order.yaml` (else `pg/z-order.yaml`) lists the versions in order.

All routes are `GET`:

| Route | Runs |
| --- | --- |
| `/migration/catalog` | Pulls the repo, lists `{ track, versions, actions }` for `tenants` (with `list`: `all` + tenant ids), `core` and every tenant folder |
| `/migration/resync` | Deletes the clone and clones the repo again |
| `/migration/core/:version/promote` | `pg/core` on the core database |
| `/migration/tenants/:version/promote/:tenant` | `pg/tenants` on one tenant, or every tenant with `all` |
| `/migration-tenant?id=<tenant>` | `pg/tenants` `z-order` on one tenant (new tenant setup) |
| `/migration/:tenant/:version/promote` | `pg/{tenant}`, that tenant's own folder, on that tenant's database |
| same with `rollback` | the rollback folder; `z-order` runs the versions newest first |

`:version` is a version folder (`0001`) or `z-order` (every version of the folder's z-order). One run is **one transaction** per database: every version and file of the run commits together or rolls back together. The transaction creates the target schema when missing (the connection's `search_path`, i.e. the schema of the DB URL) and pins it with `SET LOCAL search_path`. Each `.sql` file is sent as one query, so it may hold many statements. The connection is closed after the run. A failure returns `500 { data: null, error: "unknown", message: "<PostgreSQL message>" }`; the log has the version, file and SQL text. Single-tenant (no `tenants` table): every target runs on the core database.

**New tenants:** not auto-detected. Promote the tenants `z-order` for a new tenant explicitly: `GET /migration-tenant?id=<tenant>` (or `GET /migration/tenants/z-order/promote/:tenant`).

```sh
curl -s http://localhost:4000/migration/catalog
curl -s http://localhost:4000/migration/core/z-order/promote
curl -s http://localhost:4000/migration/tenants/z-order/promote/all
curl -s http://localhost:4000/migration/local/0000/rollback
```

---

## Resources

Folder `src/resources/` (module `resources`). Serves files of the same repo clone; each request pulls first and keeps serving the local clone when the remote cannot be reached. No database.

- `GET /content-load?query=<dotted path>`: JSON under the clone root. `locales` merges every locale folder, `locales.en-US` every `*.json` of that folder, `locales.en-US.app` is `app.json`, `locales.en-US.app.name` a key inside it.
- `GET /media-load?query=<file name>`: the raw file with its MIME type, searched by exact name in `media/`, `assets/` and `public/` (top level first, then sub-folders). A path instead of a name is rejected.

Errors: `400 { error: "INVALID_DATA" }` for a missing or bad query, `404 { error: "NOT_FOUND" }` when nothing matches; `details.message` says why.

```sh
curl -s "http://localhost:4000/content-load?query=locales.en-US.app"
curl -s "http://localhost:4000/media-load?query=logo.png" -o logo.png
```

---

## Known limitations

These are current behaviours of the code, listed so nobody is surprised. They are tracked for fixing and should be reviewed before production use.

- `POST /jwt-generate` does not sign a token; it returns the invalid-token placeholder in `token`. This is intentional for now and will change later. Sign-in endpoints issue real tokens.
- Mail attachments are ignored when the transport is Graph.
- `POST /auth-google-signin` decodes the Google ID token but does not verify its signature, issuer or audience. Do not expose it publicly until verification is added.
- If `ENCRYPT_KEY` or `API_JWT_SECRET` is not set, the service falls back to built-in defaults that are public in the source.
- Passwords are stored with reversible AES-256-CBC encryption (not a one-way hash).
- OTPs are generated with `Math.random()` and failed attempts are not rate limited.
- Mapping `compute` expressions are evaluated as JavaScript on the server. Access to the mapping save routes is restricted at server level, so only trusted callers can write them.
- `aiSummary` mappings are a stub and always return `null`.
- The repository has no core, seed SQL, lockfile or automated tests.
- The migration and resource routes have no authentication (as in the former migrations service), and `GET /migration/...` runs DDL. Keep them reachable only from inside the network.
- `elysia` is pinned to a release candidate (`2.0.0-rc.3`) and `shared-lib-pg` to `0.0.1`.

---

## REST Client requests

One file per module in `docs/rest/` for the VS Code REST Client extension. Set `@hosturl`, `@authToken` and `@xTenantId` at the top of a file, then use "Send Request" above each `###` block.

Files, each as `docs/rest/<name>.rest`: `address`, `app-constant`, `app-setting`, `auth`, `authorization`, `csv-sse`, `enquiry`, `health`, `jwt`, `locale`, `mail`, `mapping`, `menu-access`, `menu-group`, `menu-link`, `menu-role`, `migration`, `otp-verification`, `profile`, `profile-address`, `profile-hash`, `query-list`, `query-load`, `query-report`, `resource`, `site-content`, `sss`, `template`, `translation`, `upload-file`.
