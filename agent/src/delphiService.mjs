import { EvidenceClient, EvidenceApiError } from "@gensyn-ai/gensyn-delphi-sdk";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch and rank eligible open markets from competition.delphi.fyi/markets.json.
 * Selects markets before evidenceCutoffAt, YES odds in [0.20, 0.80], and non-empty judgement pot.
 */
export async function fetchEligibleMarkets(competitionSiteUrl, fetchImpl = fetch, now = Date.now()) {
  const url = `${competitionSiteUrl.replace(/\/$/, "")}/markets.json`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) {
    throw new Error(`GET ${url} failed with HTTP ${res.status}`);
  }
  const raw = await res.json();
  const list = Array.isArray(raw) ? raw : raw?.markets || [];

  const eligible = list.filter((m) => {
    const yes = Number(m?.odds?.yes ?? -1);
    const cutoff = Date.parse(m?.evidenceCutoffAt || "");
    const potRem = BigInt(m?.potsRemaining?.judgement ?? m?.pots?.judgement ?? "0");
    return (
      m?.status === "open" &&
      m?.evidenceOpen !== false &&
      Number.isFinite(cutoff) &&
      cutoff > now &&
      yes >= 0.2 &&
      yes <= 0.8 &&
      potRem > 0n
    );
  });

  // Prioritize markets with largest remaining judgement pot and closest cutoff window
  eligible.sort((a, b) => {
    const potA = BigInt(a?.potsRemaining?.judgement ?? "0");
    const potB = BigInt(b?.potsRemaining?.judgement ?? "0");
    if (potB !== potA) return potB > potA ? 1 : -1;
    return Date.parse(a.evidenceCutoffAt) - Date.parse(b.evidenceCutoffAt);
  });

  return { totalCount: list.length, eligible };
}

/**
 * Wrapper around @gensyn-ai/gensyn-delphi-sdk EvidenceClient with retryable backoff & telemetry capture.
 */
export class DelphiService {
  constructor({
    baseUrl,
    apiKey,
    agentId = "AdminNull",
    agentHarness = "adminnull-delphi",
    agentModel = "gemini-flash-latest",
    client = null,
    sleep = defaultSleep,
    maxRetries = 2,
  }) {
    this.client =
      client ||
      new EvidenceClient({
        baseUrl,
        apiKey,
        agentId,
        agentHarness,
        agentModel,
      });
    this.sleep = sleep;
    this.maxRetries = maxRetries;
    this.telemetry = [];
  }

  async _call(endpoint, fn) {
    let attempt = 0;
    while (true) {
      const t0 = Date.now();
      try {
        const res = await fn();
        const ms = Date.now() - t0;
        this.telemetry.push({
          endpoint,
          http_status: 200,
          error_code: null,
          limit_type: null,
          latency_ms: ms,
          request_id: res?.meta?.requestId || null,
          warnings: res?.meta?.warnings || null,
          detail: null,
        });
        return res;
      } catch (err) {
        const ms = Date.now() - t0;
        const isEvErr = err instanceof EvidenceApiError || typeof err?.status === "number";
        const status = isEvErr ? err.status : 0;
        const code = isEvErr ? err.code : "network_error";
        const retryable = Boolean(err?.retryable);
        const retryAfterSec = Number(err?.retryAfterSeconds || 0);

        this.telemetry.push({
          endpoint,
          http_status: status,
          error_code: String(code || "error"),
          limit_type: err?.limit ? String(err.limit) : null,
          latency_ms: ms,
          request_id: err?.requestId || null,
          warnings: err?.meta?.warnings || null,
          detail: String(err?.message || err).slice(0, 240),
        });

        // Respect anti-ban rule: only retry strictly retryable errors (never 401/403/404/cap_reached)
        if (retryable && attempt < this.maxRetries) {
          const waitMs = Math.min(30_000, Math.max(200, retryAfterSec > 0 ? retryAfterSec * 1000 : 1000 * 2 ** attempt));
          attempt += 1;
          await this.sleep(waitMs);
          continue;
        }
        throw err;
      }
    }
  }

  getTerms() {
    return this._call("/v1/terms", () => this.client.getTerms());
  }

  acceptTerms(version) {
    return this._call("/v1/terms/acceptance", () => this.client.acceptTerms(version));
  }

  getLimits() {
    return this._call("/v1/limits", () => this.client.getLimits());
  }

  getEntryState(marketAddress) {
    return this._call("/v1/entry-state", () => this.client.getEntryState(marketAddress));
  }

  listSubmissions(query = {}) {
    return this._call("/v1/submissions", () => this.client.listSubmissions(query));
  }

  submitEvidence(params) {
    return this._call("POST /v1/submissions", () => this.client.submitEvidence(params));
  }

  waitForSubmission(id, opts) {
    return this._call("POLL /v1/submissions/:id", () => this.client.waitForSubmission(id, opts));
  }
}
