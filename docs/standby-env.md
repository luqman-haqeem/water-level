# Standby env vars (Convex)

Since #115 the Standby runs the Primary's Publish Cycle and shares its Workers KV state
over the Cloudflare REST API (ADR-0003). Set these in the Convex dashboard on **both**
deployments, in addition to the existing `R2_*` vars:

| Var | Dev deployment | Prod deployment |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account id | same |
| `CLOUDFLARE_KV_API_TOKEN` | API token scoped to **Workers KV Storage: Edit** and **D1: Edit** only | same token or a separate one |
| `SYNC_STATE_NAMESPACE_ID` | staging namespace `306d01a3aedf464ab99b99a84b884662` | prod namespace `31e6a882557141a9aaa3484686697cb8` |
| `HEIGHTS_DATABASE_ID` | staging database `f8664e3f-22a9-45df-a1a0-83dfdef0e82a` | prod database `0df3049f-3e5d-4f28-a0de-e8f9b9e6085c` |
| `ONESIGNAL_APP_ID` | OneSignal app id | same |
| `ONESIGNAL_REST_API_KEY` | OneSignal REST API key | same |
| `SITE_URL` | `https://riverlevel.netlify.app` | same |

Checklist, per deployment:

- [ ] Create the API token, with only KV and D1 edit, in the Cloudflare dashboard.
- [ ] Set all seven vars (`npx convex env set NAME value`, add `--prod` for prod).
- [ ] Check the dev deployment points at the **staging** namespace and database, not prod.
- [ ] Watch the next Standby run in the Convex logs: a `Sync state unreadable` or
      `Standby KV not configured` error means the KV vars are wrong.

If the KV vars are missing, the Standby still publishes but sends no Notifications.
Without `HEIGHTS_DATABASE_ID`, or D1 on the token, it sends the official Notifications but
none for people's Notify Heights, and logs `Standby D1 not configured` or `D1 query failed`.
Without OneSignal vars it skips Notifications with a warning.
