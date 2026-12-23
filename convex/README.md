# convex/

Two things live here:

- **The Standby** (`standby/`, `crons.ts`): every 15 minutes it reads `meta.json` from R2
  and publishes the Snapshot only when the Cloudflare Worker has not done so for 45
  minutes. It touches no Convex table; `schema.ts` defines none.
- **Shared pure modules** (`lib/`, `sync/`), also used by `workers/`, the web app and the
  Netlify edge functions. They must stay free of Convex imports. The Snapshot's types are
  in `lib/snapshotContract.ts`, and the Station rules in `lib/stationRules.ts`.

The Standby needs `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and
`R2_BUCKET` set in the Convex dashboard, plus the KV and OneSignal vars listed in
`docs/standby-env.md`. It runs the same Publish Cycle as the Worker
(`workers/src/publishCycle.ts`).

Pushes to `main` that touch `convex/` deploy through GitHub Actions. To check the schema
and regenerate `_generated/` without an account:

```bash
CONVEX_AGENT_MODE=anonymous npx convex dev --once
```
