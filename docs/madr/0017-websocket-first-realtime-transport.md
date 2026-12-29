# MADR 0017: Use WebSocket First And Keep WebTransport As A Spike

Status: Accepted for planning
Date: 2026-05-03

## Context

The original architecture favored WebTransport. The user also wants Hono/Bun networking flexibility, Azure App Service Plan B1 compatibility, and Quest 3 performance. WebTransport is promising, but end-to-end HTTP/3 support across headset, TLS, proxy, Azure, and runtime path is not yet validated for the pilot.

## Decision

Use WebSocket first for the single-user pilot. Keep a `RealtimeTransport` interface so WebTransport can be added after support and performance are proven on the exact Quest 3 and Azure path.

## Consequences

Positive:

- Reduces pilot deployment risk on Azure B1.
- Aligns with Bun WebSocket support and voice-provider WebSocket patterns.
- Keeps real-time messages simple for a single-user exam.

Negative:

- May leave lower-latency datagram/stream options unused until a later spike.
- Requires disciplined transport abstraction to avoid WebSocket assumptions leaking into station logic.

## Reversal Trigger

Switch the default transport only after WebTransport works reliably on Quest 3, Azure/proxy supports the path, and measured WebSocket performance is insufficient for station needs.

## Dated note — 2026-12-29 (HOST1): the shared exam room runs in the API host

The shared exam room lives in the existing API host, `apps/api`. One process serves the API and the room's Colyseus matchmaking and WebSocket paths on the same HTTP server and port, under the `/exam-room` prefix; the Functions-style bundle remains the API-only form, and the Node server (`node dist/server.js`, listening on `PORT`) is the hosted form for Azure App Service on Linux. The room is off unless `OPENCLINXR_EXAM_ROOM=1`. One instance only while the room state lives in memory: do not scale out. On SIGTERM the room writes its checkpoint (`OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR`, kept across restarts) and closes before the API server. Hosted serving also requires `OPENCLINXR_CORS_ALLOWED_ORIGINS` (comma-separated browser origins; start refuses when empty) and the existing hosted secret settings.

### Entra set-up a person must enter

One tenant is used for both registrations. The server settings are `OPENCLINXR_ENTRA_TENANT_ID` and `OPENCLINXR_ENTRA_API_CLIENT_ID` (plus the existing hosted `OPENCLINXR_AUTH_SECRET`); the browser settings are `VITE_OPENCLINXR_ENTRA_TENANT_ID`, `VITE_OPENCLINXR_ENTRA_SPA_CLIENT_ID` and `VITE_OPENCLINXR_ENTRA_API_CLIENT_ID`, baked in at admin build time.

1. In Microsoft Entra ID, open your directory's Overview page and copy the Tenant ID (Directory (tenant) ID). This value goes into `OPENCLINXR_ENTRA_TENANT_ID` on the API and `VITE_OPENCLINXR_ENTRA_TENANT_ID` in the admin build.
2. Register a new application named, for example, "OpenClinXR API". Under Supported account types choose single tenant only (accounts in this organizational directory only).
3. On the API registration, do not add any redirect URIs; it is never opened in a browser.
4. On the API registration, open Expose an API. Leave the Application ID URI at its default `api://` followed by the API application (client) ID. Do not replace it with a custom URI: the API accepts an audience of exactly that client ID or `api://` plus that client ID, and refuses anything else.
5. Still under Expose an API, add a scope: name `access`, a display name such as "Access OpenClinXR as the signed-in faculty member", state Active. Who can consent may stay at the default.
5b. (added in review, REQUIRED) On the API registration, open Manifest and set `requestedAccessTokenVersion` to `2`, then Save. New registrations issue version 1 tokens by default, which this API refuses. Source: https://learn.microsoft.com/en-us/entra/identity-platform/reference-app-manifest
6. On the API registration, open App registrations → App roles and add two roles, both for Users/Groups: value `Faculty` and value `Admin` (exact capitalisation; this value is what arrives in the token's `roles` claim). Give each a description a faculty administrator can recognise.
7. Open Enterprise applications, find the service principal for "OpenClinXR API" (created automatically), open Users and groups, and assign each faculty account or group the Faculty role and each operator account or group the Admin role. Assignments must be on this API app: signing in at Microsoft without the assignment still gets the plain 403 line from the API.
8. Copy the API application's Application (client) ID. It goes into `OPENCLINXR_ENTRA_API_CLIENT_ID` on the API and `VITE_OPENCLINXR_ENTRA_API_CLIENT_ID` in the admin build.
9. Register a second application named, for example, "OpenClinXR Admin (browser)". Under Supported account types choose single tenant only.
10. On the browser registration, open Authentication, choose Add a platform → Single-page application, and add this exact redirect URI: `https://<admin-host>/` — your admin app's origin with a trailing slash and nothing after it. For local development also add the exact development origin you use, for example `http://localhost:5173/`. Leave both implicit-grant tick boxes (access tokens, ID tokens) unticked; this app uses the authorization code flow. Do not create a client secret.
11. On the browser registration, open API permissions → Add a permission → APIs my organization uses → "OpenClinXR API" → delegated permission `access` → Add permissions. If your tenant asks for admin consent, grant it from the same page (Grant admin consent) before first use.
12. Copy the browser application's Application (client) ID into `VITE_OPENCLINXR_ENTRA_SPA_CLIENT_ID` in the admin build, and rebuild the admin app with all three `VITE_OPENCLINXR_ENTRA_*` values set.
13. On the API server set `OPENCLINXR_ENTRA_TENANT_ID` and `OPENCLINXR_ENTRA_API_CLIENT_ID` (both, or the API refuses to start; neither means only the API's own tokens work) and restart it.
14. Check one faculty account end to end: sign in with Microsoft in the admin app, confirm the name shows, then make an exam code. An account that Microsoft signs in but that has no Faculty or Admin assignment (step 7) gets `This account does not have the Faculty or Admin role.` from the API — that is the intended refusal, not a fault.
15. Nothing else is needed: no certificates, no client secrets, no federation, and no per-user settings in this app. Roles follow the assignments in step 7; the person's email address and name never decide access.

## Sources

- `src-mdn-webtransport-2026`
- `src-azure-app-service-plan-docs-2026`
- `src-xai-voice-api-docs-2026`
