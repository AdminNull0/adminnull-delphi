export interface DelphiMarket {
  address: string;
  question: string;
  delphiUrl: string;
  category: string;
  categoryLabel?: string;
  marketTier?: string;
  status: string;
  odds: { yes: number; no: number };
  closesAt: string;
  evidenceCutoffAt: string;
  potsRemaining?: { judgement?: string; settlement?: string };
  evidenceOpen?: boolean;
}

export interface AgentRunRow {
  id: string;
  agent_id: string;
  started_at: string;
  finished_at: string | null;
  mode: string;
  markets_scanned: number;
  candidates_evaluated: number;
  submitted_count: number;
  skipped_duplicates: number;
  errors_count: number;
  avg_sdk_latency_ms: number;
}

export interface AgentSubmissionRow {
  id: string;
  agent_id: string;
  market_address: string;
  market_question: string;
  category: string | null;
  slot_number: number;
  note: string;
  links: string[];
  novelty_score: number | null;
  delphi_submission_id: string | null;
  status: string;
  verdict: string | null;
  reason: string | null;
  bounty_amount: string | null;
  bounty_state: string | null;
  zero_pay_reason: string | null;
  created_at: string;
}

export interface TelemetryRow {
  id: string;
  endpoint: string;
  http_status: number | null;
  error_code: string | null;
  limit_type: string | null;
  latency_ms: number | null;
  warnings: string | null;
  detail: string | null;
  created_at: string;
}

export interface ConsoleSnapshot {
  eligibleMarkets: DelphiMarket[];
  totalMarketsCount: number;
  runs: AgentRunRow[];
  submissions: AgentSubmissionRow[];
  telemetry: TelemetryRow[];
  supabaseConfigured: boolean;
  fetchedAtIso: string;
  errors: string[];
}

export const COMPETITION_SITE_URL =
  import.meta.env.VITE_DELPHI_SITE_URL?.trim() || "https://competition.delphi.fyi";

export const BOUND_WALLET = "0x7e6dabeb6d367da1c61b97568361bb1bd5230ff7";

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 12) return addr || "—";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function formatBaseUsdce(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "0.00";
  const num = Number(raw) / 1_000_000;
  return Number.isFinite(num) ? num.toFixed(2) : "0.00";
}

export function formatTimeRemaining(iso: string): string {
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "Cutoff passed";
  const mins = Math.floor(diffMs / 60_000);
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `${days}d ${hrs % 24}h`;
  }
  return `${hrs}h ${remM}m`;
}

async function fetchSupabaseTable<T>(url: string, anonKey: string, query: string): Promise<T[]> {
  const res = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${query}`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) {
    throw new Error(`Supabase query HTTP ${res.status}`);
  }
  return (await res.json()) as T[];
}

interface MarketsCacheRow {
  address: string;
  question: string;
  delphi_url: string | null;
  category: string | null;
  category_label: string | null;
  market_tier: string | null;
  odds_yes: number | null;
  odds_no: number | null;
  judgement_pot_remaining: string | null;
  settlement_pot_remaining: string | null;
  evidence_cutoff_at: string | null;
  closes_at: string | null;
}

export async function fetchConsoleSnapshot(): Promise<ConsoleSnapshot> {
  const errors: string[] = [];
  let eligibleMarkets: DelphiMarket[] = [];
  let totalMarketsCount = 0;

  const supaUrl = import.meta.env.VITE_SUPABASE_URL?.trim() || "";
  const supaAnon = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || "";
  const supabaseConfigured = Boolean(supaUrl && supaAnon);

  let runs: AgentRunRow[] = [];
  let submissions: AgentSubmissionRow[] = [];
  let telemetry: TelemetryRow[] = [];
  let cachedRows: MarketsCacheRow[] = [];

  if (supabaseConfigured) {
    try {
      [runs, submissions, telemetry, cachedRows] = await Promise.all([
        fetchSupabaseTable<AgentRunRow>(supaUrl, supaAnon, "adminnull_runs?select=*&order=started_at.desc&limit=20"),
        fetchSupabaseTable<AgentSubmissionRow>(
          supaUrl,
          supaAnon,
          "adminnull_submissions?select=*&order=created_at.desc&limit=50"
        ),
        fetchSupabaseTable<TelemetryRow>(
          supaUrl,
          supaAnon,
          "adminnull_sdk_telemetry?select=*&order=created_at.desc&limit=30"
        ),
        fetchSupabaseTable<MarketsCacheRow>(
          supaUrl,
          supaAnon,
          "adminnull_markets_cache?select=*&order=evidence_cutoff_at.asc&limit=100"
        ),
      ]);

      const now = Date.now();
      eligibleMarkets = cachedRows
        .map((r): DelphiMarket => ({
          address: r.address,
          question: r.question,
          delphiUrl: r.delphi_url || `${COMPETITION_SITE_URL}/markets/${r.address}`,
          category: r.category || "general",
          categoryLabel: r.category_label || r.category || "General",
          marketTier: r.market_tier || "standard",
          status: "open",
          odds: { yes: Number(r.odds_yes ?? 0.5), no: Number(r.odds_no ?? 0.5) },
          closesAt: r.closes_at || "",
          evidenceCutoffAt: r.evidence_cutoff_at || "",
          potsRemaining: {
            judgement: r.judgement_pot_remaining || "0",
            settlement: r.settlement_pot_remaining || "0",
          },
          evidenceOpen: true,
        }))
        .filter((m) => {
          const cut = Date.parse(m.evidenceCutoffAt || "");
          return cut > now && m.odds.yes >= 0.2 && m.odds.yes <= 0.8;
        })
        .sort((a, b) => {
          const pa = BigInt(a?.potsRemaining?.judgement ?? "0");
          const pb = BigInt(b?.potsRemaining?.judgement ?? "0");
          return pb > pa ? 1 : pb < pa ? -1 : Date.parse(a.evidenceCutoffAt) - Date.parse(b.evidenceCutoffAt);
        });

      totalMarketsCount = runs[0]?.markets_scanned || eligibleMarkets.length;
    } catch (err) {
      errors.push(`Supabase console feed unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push("Supabase environment not configured.");
  }

  return {
    eligibleMarkets,
    totalMarketsCount,
    runs,
    submissions,
    telemetry,
    supabaseConfigured,
    fetchedAtIso: new Date().toISOString(),
    errors,
  };
}
