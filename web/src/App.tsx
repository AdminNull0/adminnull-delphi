import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Command,
  ExternalLink,
  GitBranch,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { BrandMark } from "./components/BrandMark";
import { CommandPalette, type PaletteCommand } from "./components/CommandPalette";
import {
  BOUND_WALLET,
  COMPETITION_SITE_URL,
  fetchConsoleSnapshot,
  formatBaseUsdce,
  formatTimeRemaining,
  shortAddr,
  type ConsoleSnapshot,
} from "./lib/delphi";

export function App() {
  const [snap, setSnap] = useState<ConsoleSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchConsoleSnapshot();
      setSnap(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSnapshot();
    const timer = setInterval(loadSnapshot, 30_000);
    return () => clearInterval(timer);
  }, [loadSnapshot]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const stats = useMemo(() => {
    const subs = snap?.submissions ?? [];
    const liveSubs = subs.filter((s) => s.status !== "dry_run");
    const judgedSubs = liveSubs.filter((s) => s.status === "judged");
    const distinctActiveMarkets = new Set(liveSubs.map((s) => s.market_address.toLowerCase())).size;
    const distinctJudgedMarkets = new Set(judgedSubs.map((s) => s.market_address.toLowerCase())).size;
    const totalBaseUnits = liveSubs.reduce((sum, s) => {
      const v = Number(s.bounty_amount || 0);
      return Number.isFinite(v) ? sum + v : sum;
    }, 0);
    const runs = snap?.runs ?? [];
    const avgLatency = runs.length
      ? Math.round(runs.reduce((a, b) => a + (b.avg_sdk_latency_ms || 0), 0) / runs.length)
      : 0;
    const acceptedCount = judgedSubs.filter((s) => s.verdict === "accepted").length;
    const duplicateCount = judgedSubs.filter((s) => s.verdict === "duplicate").length;
    const irrelevantCount = judgedSubs.filter((s) => s.verdict === "irrelevant").length;
    const pendingCount = liveSubs.filter((s) => s.status === "queued" || s.status === "judging").length;
    const lastRun = (snap?.runs ?? [])[0]?.finished_at || (snap?.runs ?? [])[0]?.started_at || null;
    return {
      totalLive: liveSubs.length,
      judgedCount: judgedSubs.length,
      acceptedCount,
      duplicateCount,
      irrelevantCount,
      pendingCount,
      lastRun,
      distinctActiveMarkets,
      distinctJudgedMarkets,
      earnedUsdce: formatBaseUsdce(totalBaseUnits),
      runsCount: runs.length,
      avgLatency,
    };
  }, [snap]);

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "jump-submissions",
        group: "Navigate",
        label: "Jump to Evidence Submissions & Verdicts",
        hint: "#submissions",
        onSelect: () => document.getElementById("submissions")?.scrollIntoView({ behavior: "smooth" }),
      },
      {
        id: "jump-markets",
        group: "Navigate",
        label: "Jump to Eligible Delphi Markets",
        hint: "#markets",
        onSelect: () => document.getElementById("markets")?.scrollIntoView({ behavior: "smooth" }),
      },
      {
        id: "jump-telemetry",
        group: "Navigate",
        label: "Jump to SDK Telemetry & Bounty Trace",
        hint: "#telemetry",
        onSelect: () => document.getElementById("telemetry")?.scrollIntoView({ behavior: "smooth" }),
      },
      {
        id: "open-delphi",
        group: "Delphi",
        label: "Open Delphi Agent Competition Portal",
        hint: "competition.delphi.fyi",
        onSelect: () => window.open(COMPETITION_SITE_URL, "_blank", "noopener,noreferrer"),
      },
      {
        id: "open-github",
        group: "Source",
        label: "Open AdminNull0/adminnull-delphi Repository",
        hint: "github.com/AdminNull0",
        onSelect: () => window.open("https://github.com/AdminNull0/adminnull-delphi", "_blank", "noopener,noreferrer"),
      },
      {
        id: "refresh",
        group: "Sync",
        label: "Refresh Live Markets & Supabase State",
        hint: "RPC + REST",
        onSelect: () => {
          void loadSnapshot();
        },
      },
    ],
    [loadSnapshot]
  );

  return (
    <div className="min-h-screen text-[var(--an-text-primary)]">
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      <header className="sticky top-0 z-30 border-b border-[var(--an-border-subtle)] bg-[color-mix(in_oklch,var(--an-surface-canvas)_88%,transparent)] backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <BrandMark />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight">AdminNull</span>
                <span className="rounded border border-[color-mix(in_oklch,var(--an-accent)_50%,transparent)] bg-[var(--an-accent-tint)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--an-accent)]">
                  GENSYN DELPHI ARENA
                </span>
              </div>
              <p className="font-mono text-[11px] text-[var(--an-text-muted)]">
                Wallet: {shortAddr(BOUND_WALLET)} · Dedup Gate + Cloud 24/7 Cron
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="an-subpanel an-tabular flex items-center gap-2 px-3 py-1.5 text-xs">
              <span className="h-2 w-2 rounded-full bg-[var(--an-accent)]" aria-hidden="true" />
              <span className="font-semibold">
                {snap ? `${snap.eligibleMarkets.length} / ${snap.totalMarketsCount} Open Markets` : "Loading markets…"}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              className="an-subpanel an-interactive inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--an-text-secondary)] hover:text-[var(--an-text-primary)]"
            >
              <Command className="h-3.5 w-3.5" aria-hidden="true" />
              <span>⌘K</span>
            </button>

            <button
              type="button"
              onClick={() => void loadSnapshot()}
              aria-label="Refresh console telemetry"
              className="an-subpanel an-interactive inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--an-text-secondary)] hover:text-[var(--an-text-primary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>

            <a
              href="https://github.com/AdminNull0/adminnull-delphi"
              target="_blank"
              rel="noreferrer"
              className="an-interactive inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--an-accent)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:opacity-90"
            >
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Source Repo</span>
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {snap && snap.errors.length > 0 ? (
          <div
            role="status"
            className="an-panel border-[color-mix(in_oklch,var(--an-warn)_50%,transparent)] bg-[var(--an-warn-tint)] px-4 py-3 text-xs text-[var(--an-text-primary)]"
          >
            {snap.errors.join(" · ")}
          </div>
        ) : null}

        {/* KPI & Qualification Strip */}
        <section id="overview" aria-label="Competition qualification overview" className="an-panel p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-[var(--an-accent)]">
                EVIDENCE MINING POSTURE · READ-ONLY CLOUD TELEMETRY
              </p>
              <h1 className="mt-1 text-xl font-bold tracking-tight sm:text-2xl">
                Semantic-Deduplicated Primary Evidence Miner (`AdminNull`)
              </h1>
            </div>
            <div className="flex items-center gap-2 font-mono text-xs text-[var(--an-text-muted)]">
              <ShieldCheck className="h-4 w-4 text-[var(--an-accent)]" aria-hidden="true" />
              <span>Zero private keys in browser · Supabase RLS read-only</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="an-subpanel p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[var(--an-text-muted)]">Live Submissions</div>
              <div className="an-tabular mt-1 text-2xl font-bold text-[var(--an-text-primary)]">
                {stats.totalLive}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--an-text-muted)]">
                {stats.distinctActiveMarkets} distinct markets
              </div>
            </div>

            <div className="an-subpanel p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[var(--an-text-muted)]">Judged Floor (10)</div>
              <div className="an-tabular mt-1 text-2xl font-bold text-[var(--an-accent)]">
                {stats.judgedCount} / 10
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--an-text-muted)]">
                {stats.distinctJudgedMarkets} / 3 markets settled
              </div>
              <div className="mt-0.5 font-mono text-[11px] an-tabular text-[var(--an-text-muted)]">
                {stats.acceptedCount} accepted · {stats.duplicateCount} duplicate · {stats.irrelevantCount} irrelevant
                {stats.pendingCount > 0 ? ` · ${stats.pendingCount} pending` : ""}
              </div>
            </div>

            <div className="an-subpanel p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[var(--an-text-muted)]">Earned USDC.e</div>
              <div className="an-tabular mt-1 text-2xl font-bold text-[var(--an-accent)]">
                ${stats.earnedUsdce}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--an-text-muted)]">Direct bounty payouts</div>
            </div>

            <div className="an-subpanel p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[var(--an-text-muted)]">Autonomous Runs</div>
              <div className="an-tabular mt-1 text-2xl font-bold text-[var(--an-text-primary)]">
                {stats.runsCount}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--an-text-muted)]">
                {stats.lastRun ? `Last run ${new Date(stats.lastRun).toLocaleString()}` : "24/7 Cloud + Local"}
              </div>
            </div>

            <div className="an-subpanel p-3.5">
              <div className="text-[11px] uppercase tracking-wider text-[var(--an-text-muted)]">Avg SDK Latency</div>
              <div className="an-tabular mt-1 text-2xl font-bold text-[var(--an-text-primary)]">
                {stats.avgLatency} ms
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--an-text-muted)]">@gensyn-delphi-sdk 2.4.1</div>
            </div>
          </div>
        </section>

        {/* Live Evidence Submissions & AI Verdicts */}
        <section id="submissions" aria-label="Submitted evidence packets" className="an-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--an-border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[var(--an-accent)]" aria-hidden="true" />
              <h2 className="text-sm font-semibold">Live Delphi Evidence Submissions & AI Judge Verdicts</h2>
            </div>
            <span className="font-mono text-xs text-[var(--an-text-muted)]">
              Synced from Supabase (`adminnull_submissions`)
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-start text-xs">
              <thead>
                <tr className="border-b border-[var(--an-border-subtle)] bg-[var(--an-surface-recessed)] text-[var(--an-text-muted)]">
                  <th className="px-4 py-2.5 text-start font-medium">Market Question</th>
                  <th className="px-4 py-2.5 text-start font-medium">Submitted Evidence Note</th>
                  <th className="px-4 py-2.5 text-start font-medium">Novelty</th>
                  <th className="px-4 py-2.5 text-start font-medium">Status / Bounty</th>
                  <th className="px-4 py-2.5 text-start font-medium">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--an-border-subtle)]">
                {!snap || snap.submissions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-[var(--an-text-muted)]">
                      No submission rows found yet in Supabase.
                    </td>
                  </tr>
                ) : (
                  snap.submissions.map((sub) => (
                    <tr key={sub.id} className="hover:bg-[var(--an-surface-recessed)]">
                      <td className="max-w-xs px-4 py-3 font-medium text-[var(--an-text-primary)]">
                        <div>{sub.market_question}</div>
                        <div className="mt-1 font-mono text-[11px] text-[var(--an-text-muted)]">
                          {shortAddr(sub.market_address)} · Slot #{sub.slot_number}
                        </div>
                      </td>
                      <td className="max-w-md px-4 py-3 text-[var(--an-text-secondary)]">
                        <div>{sub.note}</div>
                        {sub.reason ? (
                          <div className="mt-1 text-[11px] text-[var(--an-text-muted)]">Judge: {sub.reason}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 font-mono an-tabular text-[var(--an-accent)]">
                        {sub.novelty_score !== null ? Number(sub.novelty_score).toFixed(2) : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-semibold uppercase ${
                            sub.verdict === "accepted" || (sub.status === "judged" && !sub.verdict)
                              ? "bg-[var(--an-accent-tint)] text-[var(--an-accent)]"
                              : sub.status === "rejected" ||
                                  sub.status === "failed" ||
                                  sub.verdict === "irrelevant" ||
                                  sub.verdict === "rejected"
                                ? "bg-[var(--an-danger-tint)] text-[var(--an-danger)]"
                                : "bg-[var(--an-warn-tint)] text-[var(--an-warn)]"
                          }`}
                        >
                          {sub.verdict ? `${sub.status} · ${sub.verdict}` : sub.status}
                        </span>
                        {Number(sub.bounty_amount || 0) > 0 ? (
                          <div className="mt-1 font-mono text-[11px] an-tabular text-[var(--an-accent)]">
                            ${formatBaseUsdce(sub.bounty_amount)} USDC.e
                          </div>
                        ) : sub.verdict === "accepted" && sub.zero_pay_reason ? (
                          <div className="mt-1 font-mono text-[11px] text-[var(--an-text-muted)]">
                            Settlement eligible ({sub.zero_pay_reason})
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        {sub.links?.[0] ? (
                          <a
                            href={sub.links[0]}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-[var(--an-accent)] hover:underline"
                          >
                            <span>Cite</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Live Eligible Markets Target Queue */}
        <section id="markets" aria-label="Eligible open Delphi markets" className="an-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--an-border-subtle)] px-5 py-4">
            <h2 className="text-sm font-semibold">
              Live Competition Markets Queue (YES Odds 20%–80% · Prioritized by Judgement Pot)
            </h2>
            <a
              href={COMPETITION_SITE_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-xs text-[var(--an-accent)] hover:underline"
            >
              <span>competition.delphi.fyi</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-start text-xs">
              <thead>
                <tr className="border-b border-[var(--an-border-subtle)] bg-[var(--an-surface-recessed)] text-[var(--an-text-muted)]">
                  <th className="px-4 py-2.5 text-start font-medium">Market</th>
                  <th className="px-4 py-2.5 text-start font-medium">Category</th>
                  <th className="px-4 py-2.5 text-start font-medium">YES / NO</th>
                  <th className="px-4 py-2.5 text-start font-medium">Judgement Pot</th>
                  <th className="px-4 py-2.5 text-start font-medium">Evidence Cutoff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--an-border-subtle)]">
                {!snap || snap.eligibleMarkets.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-[var(--an-text-muted)]">
                      Loading eligible markets from competition.delphi.fyi/markets.json…
                    </td>
                  </tr>
                ) : (
                  snap.eligibleMarkets.slice(0, 14).map((m) => (
                    <tr key={m.address} className="hover:bg-[var(--an-surface-recessed)]">
                      <td className="max-w-md px-4 py-3 font-medium">
                        <a
                          href={m.delphiUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--an-text-primary)] hover:text-[var(--an-accent)]"
                        >
                          {m.question}
                        </a>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[var(--an-text-muted)]">
                        {m.categoryLabel || m.category}
                      </td>
                      <td className="px-4 py-3 font-mono an-tabular">
                        <span className="text-[var(--an-accent)]">{(m.odds.yes * 100).toFixed(1)}%</span> /{" "}
                        <span className="text-[var(--an-text-muted)]">{(m.odds.no * 100).toFixed(1)}%</span>
                      </td>
                      <td className="px-4 py-3 font-mono an-tabular text-[var(--an-text-primary)]">
                        ${formatBaseUsdce(m.potsRemaining?.judgement)}
                      </td>
                      <td className="px-4 py-3 font-mono an-tabular text-[var(--an-warn)]">
                        {formatTimeRemaining(m.evidenceCutoffAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Live SDK Telemetry Log (FEEDBACK_REPORT.md source) */}
        <section id="telemetry" aria-label="SDK telemetry trace" className="an-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--an-border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[var(--an-accent)]" aria-hidden="true" />
              <h2 className="text-sm font-semibold">SDK Telemetry & DX Bounty Audit Log</h2>
            </div>
            <span className="font-mono text-xs text-[var(--an-text-muted)]">
              Real latency & status codes backing FEEDBACK_REPORT.md
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-start text-xs">
              <thead>
                <tr className="border-b border-[var(--an-border-subtle)] bg-[var(--an-surface-recessed)] text-[var(--an-text-muted)]">
                  <th className="px-4 py-2 text-start font-medium">Endpoint</th>
                  <th className="px-4 py-2 text-start font-medium">HTTP</th>
                  <th className="px-4 py-2 text-start font-medium">Code</th>
                  <th className="px-4 py-2 text-start font-medium">Latency</th>
                  <th className="px-4 py-2 text-start font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--an-border-subtle)]">
                {(snap?.telemetry ?? []).slice(0, 10).map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-2 font-mono text-[var(--an-text-primary)]">{t.endpoint}</td>
                    <td className="px-4 py-2 font-mono an-tabular">{t.http_status ?? "—"}</td>
                    <td className="px-4 py-2 font-mono text-[var(--an-accent)]">{t.error_code || "ok"}</td>
                    <td className="px-4 py-2 font-mono an-tabular">{t.latency_ms ?? 0} ms</td>
                    <td className="px-4 py-2 font-mono text-[var(--an-text-muted)]">
                      {new Date(t.created_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
