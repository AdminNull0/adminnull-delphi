/**
 * Supabase REST persistence layer for AdminNull (service_role writes only).
 */
export class SupabaseStore {
  constructor({ url, serviceKey, fetchImpl = fetch }) {
    this.url = (url || "").replace(/\/$/, "");
    this.serviceKey = serviceKey || "";
    this.fetchImpl = fetchImpl;
    this.enabled = Boolean(this.url && this.serviceKey);
  }

  async _req(path, method = "GET", body = null, extraHeaders = {}) {
    if (!this.enabled) return null;
    const headers = {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...extraHeaders,
    };
    const res = await this.fetchImpl(`${this.url}/rest/v1/${path}`, {
      method,
      headers,
      signal: AbortSignal.timeout(10_000),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Supabase ${method} ${path} failed (${res.status}): ${txt.slice(0, 200)}`);
    }
    if (res.status === 204 || res.headers.get("content-length") === "0") {
      return null;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async getPriorSubmissions() {
    if (!this.enabled) return [];
    const rows = await this._req(
      "adminnull_submissions?select=delphi_submission_id,market_address,claim_hash,note,links,category,status,verdict,reason,bounty_amount&order=created_at.desc&limit=500",
      "GET"
    );
    return Array.isArray(rows) ? rows : [];
  }

  async insertRun(run) {
    if (!this.enabled) return null;
    const rows = await this._req("adminnull_runs", "POST", run);
    return Array.isArray(rows) ? rows[0] : rows;
  }

  async insertSubmissions(items) {
    if (!this.enabled || !items.length) return [];
    return this._req("adminnull_submissions", "POST", items);
  }

  async insertTelemetry(events) {
    if (!this.enabled || !events.length) return [];
    return this._req("adminnull_sdk_telemetry", "POST", events);
  }

  async updateSubmissionVerdict(delphiSubmissionId, fields) {
    if (!this.enabled || !delphiSubmissionId) return null;
    return this._req(
      `adminnull_submissions?delphi_submission_id=eq.${encodeURIComponent(delphiSubmissionId)}`,
      "PATCH",
      { ...fields, updated_at: new Date().toISOString() }
    );
  }

  async upsertMarketsCache(markets) {
    if (!this.enabled || !Array.isArray(markets) || !markets.length) return null;
    const syncedAt = new Date().toISOString();
    const rows = markets.map((m) => ({
      address: m.address,
      question: m.question,
      delphi_url: m.delphiUrl || null,
      category: m.category || null,
      category_label: m.categoryLabel || null,
      market_tier: m.marketTier || null,
      odds_yes: m.odds?.yes ?? null,
      odds_no: m.odds?.no ?? null,
      judgement_pot_remaining: String(m.potsRemaining?.judgement ?? "0"),
      settlement_pot_remaining: String(m.potsRemaining?.settlement ?? "0"),
      evidence_cutoff_at: m.evidenceCutoffAt || null,
      closes_at: m.closesAt || null,
      synced_at: syncedAt,
    }));
    return this._req("adminnull_markets_cache?on_conflict=address", "POST", rows, {
      Prefer: "resolution=merge-duplicates,return=minimal",
    });
  }
}
