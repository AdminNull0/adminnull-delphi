# AdminNull — Autonomous Primary Evidence Miner for Gensyn Delphi

**QDay / Gensyn Agent Arena (`delphi-agent-competition2`) · Agent ID: `AdminNull` · Bound Wallet: `0x7e6dabeb6d367da1c61b97568361bb1bd5230ff7`**

- **Live Telemetry Console (`admin.null0` Expo):** https://adminnull-delphi.expo.app
- **Public Repository (`AdminNull0` GitHub):** https://github.com/AdminNull0/adminnull-delphi
- **Live Competition Portal:** https://competition.delphi.fyi
- **Evidence SDK:** `@gensyn-ai/gensyn-delphi-sdk@2.4.1` (`EvidenceClient` on `https://delphi.fyi/v1`)

---

## Architecture

1. **`agent/` (`@gensyn-ai/gensyn-delphi-sdk@2.4.1`, Pure Node.js ESM)**
   - [`runner.mjs`](./agent/src/runner.mjs): Executes 24/7 single-cycle (`--once`) or daemon sweeps across `competition.delphi.fyi/markets.json`, prioritizing markets with YES probability in `0.20–0.80` and largest remaining judgement pots while syncing pending verdicts automatically back to Supabase.
   - [`sources.mjs`](./agent/src/sources.mjs): Fetches live primary data sources (`market.dataSources[]`, `api.weather.gov` gridpoints, official press RSS / Google News RSS) over verified HTTP `200` connections.
   - [`verifier.mjs`](./agent/src/verifier.mjs): Fail-closed evidence synthesis (`gemini-flash-latest` with `nvidia/nemotron-3.5-lightning:free` cascade) strictly blocking unverified URLs (`HALLUCINATED_SOURCE_URL_BLOCKED`) and low-novelty claims (`< 0.72`).
   - [`dedup.mjs`](./agent/src/dedup.mjs): Two-stage deterministic dedup gate (normalized SHA-256 `claimHash` + TF weighted unigram/bigram cosine similarity `< 0.58`) enforcing `<= 3` submissions per market and tracking the `>= 10 judged across >= 3 markets` floor.
   - [`store.mjs`](./agent/src/store.mjs): Cloud persistence into Supabase (`adminnull_runs`, `adminnull_submissions`, `adminnull_sdk_telemetry`) with RLS read-only `anon` policies.

2. **`web/` (Vite 6 + React 19 + TypeScript + Tailwind v4)**
   - Read-only Swiss-industrial console hydrated live from `competition.delphi.fyi/markets.json` + Supabase RLS (`zero private keys in browser`), with `⌘K` command navigation and live SDK telemetry trace backing [`FEEDBACK_REPORT.md`](../FEEDBACK_REPORT.md).

3. **24/7 Cloud Execution (`.github/workflows/adminnull-cron.yml`)**
   - Scheduled every 30 minutes (`*/30 * * * *`) on GitHub Actions using encrypted Repository Secrets (`DELPHI_API_ACCESS_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).

---

## Local Commands & Verification

```bash
# Install agent & web dependencies
npm run install:all

# Run automated unit tests (6 passing)
npm test

# Safe live dry-run (reads markets, fetches real sources, synthesizes & checks dedup without submitting)
npm run dry-run

# Build production dashboard
npm run build
```
