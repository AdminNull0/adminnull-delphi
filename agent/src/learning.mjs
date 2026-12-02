/**
 * Judge-feedback learning loop for AdminNull.
 *
 * Every verdict Delphi's judge returns is stored in Supabase (verdict + reason + note + links).
 * At the start of each cycle we turn that history into:
 *   1. few-shot "lessons" for the LLM (what got accepted vs. what was duplicate/irrelevant), and
 *   2. smoothed win-rates per category and per source host, used to rank markets.
 * Nothing here is hardcoded: with an empty history it degrades to neutral scores and no lessons.
 */

const JUDGED_VERDICTS = new Set(["accepted", "duplicate", "irrelevant", "rejected", "not_accepted"]);

export function hostOf(url) {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function bump(map, key, accepted) {
  if (!key) return;
  const cur = map.get(key) || { judged: 0, accepted: 0 };
  cur.judged += 1;
  if (accepted) cur.accepted += 1;
  map.set(key, cur);
}

/**
 * Build smoothed (Laplace) win-rate tables from judged history rows.
 * Rows need: verdict, category, links (array) — extra fields are ignored.
 */
export function buildJudgeStats(rows = []) {
  const byCategory = new Map();
  const byHost = new Map();
  let judged = 0;
  let accepted = 0;
  for (const r of rows) {
    if (!r?.verdict || !JUDGED_VERDICTS.has(r.verdict)) continue;
    const ok = r.verdict === "accepted";
    judged += 1;
    if (ok) accepted += 1;
    bump(byCategory, r.category, ok);
    const links = Array.isArray(r.links) ? r.links : [];
    bump(byHost, hostOf(links[0]), ok);
  }
  return { byCategory, byHost, judged, accepted };
}

/** Smoothed acceptance rate in (0,1); unseen keys return the neutral prior 0.5. */
export function winRate(table, key) {
  const cur = table.get(key);
  if (!cur) return 0.5;
  return (cur.accepted + 1) / (cur.judged + 2);
}

/** Score a market: higher means historically more likely to be accepted. */
export function scoreMarket(market, stats) {
  const host = hostOf((market?.dataSources || [])[0]);
  const c = winRate(stats.byCategory, market?.category);
  const h = winRate(stats.byHost, host);
  return 0.5 * c + 0.5 * h;
}

const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

/**
 * Compact lessons block for the LLM prompt, built only from real judge outcomes.
 * Returns null when there is no judged history yet.
 */
export function buildLessons(rows = [], { maxAccepted = 3, maxRejected = 4 } = {}) {
  const judged = rows.filter((r) => r?.verdict && JUDGED_VERDICTS.has(r.verdict));
  if (!judged.length) return null;
  const accepted = judged.filter((r) => r.verdict === "accepted").slice(0, maxAccepted);
  const rejected = judged.filter((r) => r.verdict !== "accepted").slice(0, maxRejected);
  return {
    acceptedExamples: accepted.map((r) => clip(r.note, 220)),
    rejectedExamples: rejected.map((r) => ({
      verdict: r.verdict,
      judgeReason: clip(r.reason, 220),
      note: clip(r.note, 160),
    })),
    acceptanceRate: `${judged.filter((r) => r.verdict === "accepted").length}/${judged.length}`,
  };
}
