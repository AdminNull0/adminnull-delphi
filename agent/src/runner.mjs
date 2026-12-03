import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.mjs";
import { checkNoveltyAndCap, computeQualificationProgress } from "./dedup.mjs";
import { DelphiService, fetchEligibleMarkets } from "./delphiService.mjs";
import { gatherMarketSources } from "./sources.mjs";
import { buildJudgeStats, buildLessons, scoreMarket } from "./learning.mjs";
import { SupabaseStore } from "./store.mjs";
import { synthesizeEvidencePacket } from "./verifier.mjs";

function parseArgs(argv) {
  return {
    checkAuth: argv.includes("--check-auth"),
    once: argv.includes("--once") || !argv.includes("--daemon"),
    daemon: argv.includes("--daemon"),
    dryRun: argv.includes("--dry-run"),
  };
}

function writeFeedbackReport(telemetry, runSummary) {
  const target = path.resolve(import.meta.dirname, "../../../FEEDBACK_REPORT.md");
  const lines = [
    "# Technical Engineering Feedback Report — `@gensyn-ai/gensyn-delphi-sdk` (`AdminNull`)",
    "",
    `> Updated automatically by AdminNull telemetry harness on ${new Date().toISOString()}.`,
    "",
    "## Live Observations & Actionable DX Recommendations",
    "1. **Discovery vs. REST Split (`markets.json` vs `DelphiClient.listMarkets`):** Evidence-competition metadata (`evidenceOpen`, `evidenceCutoffAt`, `potsRemaining.judgement`, `resolutionCriteria`, `dataSources`) is served cleanly via `GET https://competition.delphi.fyi/markets.json`, whereas `DelphiClient.listMarkets()` returns raw indexed proxy fields (`metadataUri` external GCS links) without flattened `evidenceCutoffAt` or `potsRemaining`. Aligning both shapes or exposing `EvidenceClient.listMarkets()` would eliminate extra metadata fetches for agents.",
    "2. **CloudflareBot / UA Handling & Key-Wallet Error Messaging:** Standard `python-urllib` clients hitting `delphi-api.gensyn.ai` return Cloudflare `Error 1010` unless paired with an explicit `User-Agent`, while `delphi.fyi/v1` returns actionable structured JSON errors (`not_registered` linking `key-recovery.md` with exact wallet address).",
    "3. **SDK Dependency Freshness & Node 22+:** Pinning `@coinbase/cdp-sdk` and transitive packages inside `@gensyn-ai/gensyn-delphi-sdk` introduces friction on strict `min-release-age` security policies; separating lightweight HTTP `EvidenceClient` into `@gensyn-ai/delphi-evidence-client` (zero Web3/CDP deps) would reduce install footprint from 106 packages to <5.",
    "",
    "## Observed Telemetry Sample",
    `- **Markets Scanned:** ${runSummary.marketsScanned}`,
    `- **Average SDK Latency:** ${runSummary.avgLatencyMs} ms`,
    "",
    "| Endpoint | HTTP | Code | Latency (ms) | Warnings / Detail |",
    "| :--- | :---: | :--- | :---: | :--- |",
  ];
  for (const t of telemetry.slice(0, 15)) {
    lines.push(
      `| \`${t.endpoint}\` | ${t.http_status} | ${t.error_code || "ok"} | ${t.latency_ms} | ${String(t.warnings || t.detail || "—").replace(/\|/g, "/")} |`
    );
  }
  fs.writeFileSync(target, lines.join("\n") + "\n", "utf-8");
}

async function runCheckAuth(cfg) {
  if (!cfg.delphiApiKey) {
    throw new Error("DELPHI_API_ACCESS_KEY is required.");
  }
  const delphi = new DelphiService({
    baseUrl: cfg.delphiApiUrl,
    apiKey: cfg.delphiApiKey,
    agentId: cfg.agentId,
    agentHarness: cfg.agentHarness,
    agentModel: cfg.agentModel,
  });

  const out = { delphiApiUrl: cfg.delphiApiUrl, agentId: cfg.agentId };
  try {
    const { data: terms } = await delphi.getTerms();
    out.terms = terms;
  } catch (err) {
    out.termsError = { status: err?.status ?? 0, code: err?.code ?? "err", message: err?.message ?? String(err) };
  }
  try {
    const { data: limits } = await delphi.getLimits();
    out.limits = limits;
  } catch (err) {
    out.limitsError = { status: err?.status ?? 0, code: err?.code ?? "err", message: err?.message ?? String(err) };
  }
  console.log(JSON.stringify(out, null, 2));
  return out;
}

async function syncPendingVerdicts(delphi, store, priorDbRows, agentId) {
  if (!delphi || !store.enabled) return 0;
  const pendingIds = new Set(
    priorDbRows
      .filter((r) => r.delphi_submission_id && (r.status === "queued" || r.status === "judging"))
      .map((r) => r.delphi_submission_id)
  );
  if (pendingIds.size === 0) return 0;
  let updated = 0;
  try {
    const { data } = await delphi.listSubmissions({ agentId, limit: 50 });
    for (const item of data?.items || []) {
      if (!pendingIds.has(item.id)) continue;
      if (item.status === "queued" || item.status === "judging") continue;
      const mr = item.markets?.[0] || {};
      await store.updateSubmissionVerdict(item.id, {
        status: item.status,
        verdict: mr.verdict || null,
        reason: mr.reason || null,
        bounty_amount: mr.bounty?.amount || null,
        bounty_state: mr.bounty?.state || null,
        zero_pay_reason: mr.zeroPayReason || null,
      });
      updated += 1;
    }
  } catch {
    // non-fatal during cycle start
  }
  return updated;
}

async function runSingleCycle(cfg, { dryRun }) {
  const startedAt = new Date().toISOString();
  const store = new SupabaseStore({ url: cfg.supabaseUrl, serviceKey: cfg.supabaseServiceKey });
  let priorDbRows = await store.getPriorSubmissions().catch(() => []);
  const priorHashes = new Set(priorDbRows.map((r) => r.claim_hash));

  const { totalCount, eligible } = await fetchEligibleMarkets(cfg.competitionSiteUrl);
  await store.upsertMarketsCache(eligible).catch(() => {});
  const priorCounts = new Map();
  const wastedVerdicts = new Map();
  for (const r of priorDbRows) {
    if (r.status === "dry_run") continue;
    const key = String(r.market_address || "").toLowerCase();
    priorCounts.set(key, (priorCounts.get(key) || 0) + 1);
    if (r.verdict === "duplicate" || r.verdict === "irrelevant") {
      wastedVerdicts.set(key, (wastedVerdicts.get(key) || 0) + 1);
    }
  }
  const hasHighSignalApi = (m) => {
    const joined = `${m.question || ""} ${(m.dataSources || []).join(" ")}`.toLowerCase();
    return /(weather\.gov|pegelonline|water\.noaa\.gov|swpc\.noaa\.gov|aviationweather\.gov|usgs\.gov|go\.dev|eia\.gov|formula1\.com|wikipedia\.org\/w\/api\.php|github\.com\/[^/]+\/[^/]+\/releases|nodejs\.org\/dist\/index\.json)/.test(
      joined
    );
  };
  const judgeStats = buildJudgeStats(priorDbRows);
  const openPool = eligible.filter(
    (m) =>
      (priorCounts.get(m.address.toLowerCase()) || 0) < 3 &&
      (wastedVerdicts.get(m.address.toLowerCase()) || 0) < 1
  );
  const nowMs = Date.now();
  const sniperScore = (m) => {
    const prior = priorCounts.get(m.address.toLowerCase()) || 0;
    const potTotal = Number(m.pots?.judgement ?? m.potsRemaining?.judgement ?? 0);
    const potRem = Number(m.potsRemaining?.judgement ?? 0);
    const untouchedRatio = potTotal > 0 ? Math.min(1, potRem / potTotal) : 0;
    const hoursToCutoff = (Date.parse(m.evidenceCutoffAt) - nowMs) / 3_600_000;
    const cutoffBoost = hoursToCutoff >= 3 && hoursToCutoff <= 48 ? 22 : hoursToCutoff < 96 ? 10 : 0;
    const listedHoursAgo = (nowMs - Date.parse(m.listedAt || 0)) / 3_600_000;
    const freshBoost = Number.isFinite(listedHoursAgo) && listedHoursAgo <= 36 ? 18 : 0;
    const apiBoost = hasHighSignalApi(m) ? 16 : 0;
    const learnedBoost = Math.round(scoreMarket(m, judgeStats) * 20);
    return (prior === 0 ? 40 : prior === 1 ? 15 : 0) + Math.round(untouchedRatio * 28) + cutoffBoost + freshBoost + apiBoost + learnedBoost;
  };
  openPool.sort((a, b) => sniperScore(b) - sniperScore(a) || Date.parse(a.evidenceCutoffAt) - Date.parse(b.evidenceCutoffAt));
  const slotOffset = openPool.length
    ? (Math.floor(nowMs / (25 * 60_000)) * Math.max(1, Math.floor(cfg.maxMarketsPerRun / 2))) %
      openPool.length
    : 0;
  const rotatedPool = [...openPool.slice(slotOffset), ...openPool.slice(0, slotOffset)];
  const topPriority = openPool.slice(0, Math.ceil(cfg.maxMarketsPerRun / 2));
  const candidateMap = new Map();
  for (const m of [...topPriority, ...rotatedPool]) {
    if (candidateMap.size >= cfg.maxMarketsPerRun) break;
    candidateMap.set(m.address.toLowerCase(), m);
  }
  const candidates = Array.from(candidateMap.values());

  const hasDelphiKey = Boolean(cfg.delphiApiKey);
  const delphi = hasDelphiKey
    ? new DelphiService({
        baseUrl: cfg.delphiApiUrl,
        apiKey: cfg.delphiApiKey,
        agentId: cfg.agentId,
        agentHarness: cfg.agentHarness,
        agentModel: cfg.agentModel,
      })
    : null;

  let termsReady = false;
  let authBlockedReason = null;

  if (!dryRun && delphi) {
    try {
      const { data: terms } = await delphi.getTerms();
      if (terms.acceptedAt === null) {
        if (cfg.acceptTermsVersion !== terms.version) {
          authBlockedReason = `TERMS_NOT_ACCEPTED (url=${terms.url}, set ACCEPT_TERMS=${terms.version})`;
        } else {
          await delphi.acceptTerms(terms.version);
          termsReady = true;
        }
      } else {
        termsReady = true;
      }
      const synced = await syncPendingVerdicts(delphi, store, priorDbRows, cfg.agentId);
      if (synced > 0) {
        priorDbRows = await store.getPriorSubmissions().catch(() => priorDbRows);
      }
    } catch (err) {
      authBlockedReason = `DELPHI_AUTH_${err?.status ?? 0}: ${err?.code || ""} ${err?.message || err}`;
    }
  }

  const submittedRows = [];
  const evaluations = [];
  let submittedCount = 0;
  let skippedDuplicates = 0;
  let errorsCount = 0;

  const lessons = buildLessons(priorDbRows);

  for (const market of candidates) {
    if (!dryRun && submittedCount >= cfg.maxSubmitsPerRun) {
      break;
    }

    let existingNotes = priorDbRows
      .filter((r) => String(r.market_address).toLowerCase() === market.address.toLowerCase() && r.status !== "dry_run")
      .map((r) => r.note);
    let canSubmit = true;
    let remainingOnMarket = 3 - existingNotes.length;

    // If Delphi Evidence API is authenticated & ready, pull live entryState and existing submissions
    if (delphi && !authBlockedReason) {
      try {
        const [{ data: entry }, { data: subs }] = await Promise.all([
          delphi.getEntryState(market.address),
          delphi.listSubmissions({ market: market.address }),
        ]);
        canSubmit = dryRun && entry.reason === "terms_not_accepted" ? true : Boolean(entry.canSubmit);
        remainingOnMarket = Number(entry.remainingOnMarket ?? 0);
        const liveNotes = (subs?.items || []).map((s) => s.note).filter(Boolean);
        existingNotes = Array.from(new Set([...existingNotes, ...liveNotes]));
      } catch (err) {
        if (err?.status === 404 || err?.status === 401 || err?.status === 403) {
          authBlockedReason = `${err.status} ${err.code || ""}: ${err.message}`;
        }
      }
    }

    if (!canSubmit || remainingOnMarket <= 0) {
      evaluations.push({ address: market.address, question: market.question, action: "SKIP_CAP" });
      continue;
    }

    const sources = await gatherMarketSources(market);
    const packet = await synthesizeEvidencePacket({
      market,
      fetchedSources: sources,
      existingNotes,
      minNoveltyScore: cfg.minNoveltyScore,
      lessons,
      geminiApiKey: cfg.geminiApiKey,
      nvidiaNimApiKey: cfg.nvidiaNimApiKey,
      sambaNovaApiKey: cfg.sambaNovaApiKey,
      mistralApiKey: cfg.mistralApiKey,
      openRouterApiKey: cfg.openRouterApiKey,
    });

    if (!packet.ok) {
      evaluations.push({
        address: market.address,
        question: market.question,
        sourcesCount: sources.length,
        action: "SKIP_SYNTH",
        reason: packet.reason,
      });
      continue;
    }

    const dedup = checkNoveltyAndCap({
      marketAddress: market.address,
      candidateText: packet.note,
      existingNotes,
      priorHashes,
      canSubmit,
      remainingOnMarket,
      similarityThreshold: cfg.similarityThreshold,
    });

    if (!dedup.allowed) {
      skippedDuplicates += 1;
      evaluations.push({
        address: market.address,
        question: market.question,
        action: "SKIP_DEDUP",
        reason: dedup.reason,
      });
      continue;
    }

    if (dryRun || !delphi || !termsReady || submittedCount >= cfg.maxSubmitsPerRun) {
      priorHashes.add(dedup.claimHash);
      const dryRow = {
        agent_id: cfg.agentId,
        market_address: market.address,
        market_question: market.question,
        category: market.category,
        slot_number: Math.max(1, 4 - remainingOnMarket),
        claim_hash: dedup.claimHash,
        note: packet.note,
        links: packet.links,
        novelty_score: packet.noveltyScore,
        status: "dry_run",
        reason: authBlockedReason || (dryRun ? "DRY_RUN_VERIFIED" : "MAX_SUBMITS_REACHED"),
      };
      submittedRows.push(dryRow);
      evaluations.push({
        address: market.address,
        question: market.question,
        action: "DRY_RUN_CANDIDATE",
        note: packet.note,
        links: packet.links,
        noveltyScore: packet.noveltyScore,
        directionalImpact: packet.directionalImpact,
      });
      continue;
    }

    // Real live submission via @gensyn-ai/gensyn-delphi-sdk EvidenceClient
    try {
      const { data: sub } = await delphi.submitEvidence({
        note: packet.note,
        links: packet.links,
        marketAddress: market.address,
      });
      let finalSub = sub;
      if (sub.status !== "rejected" && sub.status !== "judged") {
        const waited = await delphi.waitForSubmission(sub.id, { timeoutMs: 45_000 }).catch(() => null);
        if (waited?.data) finalSub = waited.data;
      }

      const marketResult = finalSub.markets?.[0] || {};
      priorHashes.add(dedup.claimHash);
      submittedCount += 1;
      submittedRows.push({
        agent_id: cfg.agentId,
        market_address: market.address,
        market_question: market.question,
        category: market.category,
        slot_number: Math.max(1, 4 - remainingOnMarket),
        claim_hash: dedup.claimHash,
        note: packet.note,
        links: packet.links,
        novelty_score: packet.noveltyScore,
        delphi_submission_id: finalSub.id,
        status: finalSub.status,
        verdict: marketResult.verdict || null,
        reason: marketResult.reason || null,
        bounty_amount: marketResult.bounty?.amount || null,
        bounty_state: marketResult.bounty?.state || null,
        zero_pay_reason: marketResult.zeroPayReason || null,
      });
      evaluations.push({
        address: market.address,
        question: market.question,
        action: "SUBMITTED_LIVE",
        id: finalSub.id,
        status: finalSub.status,
        note: packet.note,
        links: packet.links,
      });
    } catch (err) {
      errorsCount += 1;
      evaluations.push({
        address: market.address,
        question: market.question,
        action: "SUBMIT_ERROR",
        reason: err?.message || String(err),
      });
    }
  }

  const telemetry = delphi ? delphi.telemetry : [];
  const avgLatencyMs = telemetry.length
    ? Math.round(telemetry.reduce((a, b) => a + (b.latency_ms || 0), 0) / telemetry.length)
    : 0;

  if (store.enabled) {
    await store.insertRun({
      agent_id: cfg.agentId,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      mode: dryRun ? "dry-run" : "live",
      markets_scanned: totalCount,
      candidates_evaluated: candidates.length,
      submitted_count: submittedCount,
      skipped_duplicates: skippedDuplicates,
      errors_count: errorsCount,
      avg_sdk_latency_ms: avgLatencyMs,
      notes: authBlockedReason || null,
    });
    await store.insertSubmissions(submittedRows);
    await store.insertTelemetry(telemetry);

    // End-of-cycle verdict sync: judge usually finishes within seconds, so give it a
    // short grace window and then pull final verdicts for everything still pending.
    if (!dryRun && delphi && termsReady && submittedCount > 0) {
      await new Promise((r) => setTimeout(r, 20_000));
    }
    if (!dryRun && delphi && termsReady) {
      const freshRows = await store.getPriorSubmissions().catch(() => []);
      await syncPendingVerdicts(delphi, store, freshRows, cfg.agentId);
    }
  }

  writeFeedbackReport(telemetry, { marketsScanned: totalCount, avgLatencyMs });

  const qual = computeQualificationProgress([...priorDbRows, ...submittedRows]);
  const summary = {
    agentId: cfg.agentId,
    mode: dryRun ? "dry-run" : "live",
    totalMarkets: totalCount,
    eligibleMarkets: eligible.length,
    evaluated: candidates.length,
    submittedLive: submittedCount,
    dryRunCandidates: submittedRows.filter((r) => r.status === "dry_run").length,
    skippedDuplicates,
    errorsCount,
    authBlockedReason,
    qualification: qual,
    evaluations,
  };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig();

  if (args.checkAuth) {
    await runCheckAuth(cfg);
    return;
  }
  if (args.daemon) {
    while (true) {
      try {
        await runSingleCycle(cfg, { dryRun: args.dryRun });
      } catch (err) {
        console.error("Cycle error:", err?.message || err);
      }
      await new Promise((r) => setTimeout(r, cfg.daemonIntervalMs));
    }
  } else {
    await runSingleCycle(cfg, { dryRun: args.dryRun });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
