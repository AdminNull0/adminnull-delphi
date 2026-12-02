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

  async _req(path, method = "GET", body = null) {
    if (!this.enabled) return null;
    const headers = {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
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
    return res.json();
  }

  async getPriorSubmissions() {
    if (!this.enabled) return [];
    const rows = await this._req(
      "adminnull_submissions?select=market_address,claim_hash,note,status,bounty_amount&order=created_at.desc&limit=500",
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
}
