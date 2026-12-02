import crypto from "node:crypto";

export const MAX_SLOTS_PER_MARKET = 3;
export const REQUIRED_TOTAL_JUDGED = 10;
export const REQUIRED_DISTINCT_MARKETS = 3;

const STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "will", "report", "reports",
  "data", "official", "according", "released", "november", "december", "2026", "date",
]);

/**
 * Normalize text into lowercase alphanumeric tokens for hashing and similarity.
 */
export function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9.\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Compute deterministic SHA-256 hash scoped to a market and normalized claim text.
 */
export function computeClaimHash(marketAddress, text) {
  const cleanAddr = String(marketAddress || "").toLowerCase().trim();
  const cleanText = normalizeText(text);
  return crypto.createHash("sha256").update(`${cleanAddr}::${cleanText}`).digest("hex");
}

function extractFeatures(text) {
  const tokens = normalizeText(text)
    .split(" ")
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  const counts = new Map();
  for (let i = 0; i < tokens.length; i++) {
    const u = tokens[i];
    counts.set(u, (counts.get(u) || 0) + 1);
    if (i + 1 < tokens.length) {
      const b = `${tokens[i]}_${tokens[i + 1]}`;
      counts.set(b, (counts.get(b) || 0) + 1.5);
    }
  }
  return counts;
}

/**
 * Weighted unigram + bigram cosine similarity in [0, 1].
 */
export function ngramCosineSimilarity(a, b) {
  const fa = extractFeatures(a);
  const fb = extractFeatures(b);
  if (fa.size === 0 || fb.size === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [, v] of fa) normA += v * v;
  for (const [, v] of fb) normB += v * v;
  for (const [k, va] of fa) {
    const vb = fb.get(k);
    if (vb) dot += va * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return Number((dot / (Math.sqrt(normA) * Math.sqrt(normB))).toFixed(4));
}

/**
 * Enforce per-market submission cap, exact claim hash dedup, and semantic novelty threshold.
 */
export function checkNoveltyAndCap({
  marketAddress,
  candidateText,
  existingNotes = [],
  priorHashes = new Set(),
  canSubmit = true,
  remainingOnMarket = MAX_SLOTS_PER_MARKET,
  maxPerMarket = MAX_SLOTS_PER_MARKET,
  similarityThreshold = 0.58,
}) {
  const claimHash = computeClaimHash(marketAddress, candidateText);

  if (!canSubmit || remainingOnMarket <= 0 || existingNotes.length >= maxPerMarket) {
    return {
      allowed: false,
      reason: "MARKET_SLOT_CAP_REACHED",
      maxSimilarity: 1,
      claimHash,
    };
  }

  if (priorHashes instanceof Set ? priorHashes.has(claimHash) : priorHashes.includes(claimHash)) {
    return {
      allowed: false,
      reason: "EXACT_HASH_DUPLICATE",
      maxSimilarity: 1,
      claimHash,
    };
  }

  let maxSimilarity = 0;
  for (const prev of existingNotes) {
    const sim = ngramCosineSimilarity(candidateText, prev);
    if (sim > maxSimilarity) maxSimilarity = sim;
  }

  if (maxSimilarity >= similarityThreshold) {
    return {
      allowed: false,
      reason: `SEMANTIC_DUPLICATE (sim=${maxSimilarity})`,
      maxSimilarity,
      claimHash,
    };
  }

  return {
    allowed: true,
    reason: "NOVEL",
    maxSimilarity,
    claimHash,
  };
}

/**
 * Track Agent Arena minimum prize qualification (>= 10 judged across >= 3 distinct markets).
 */
export function computeQualificationProgress(submissions = []) {
  const validStatuses = new Set(["judged", "queued", "judging", "accepted"]);
  const active = submissions.filter((s) => validStatuses.has(String(s.status || "").toLowerCase()));
  const judged = submissions.filter((s) => String(s.status || "").toLowerCase() === "judged");
  const distinctActiveMarkets = new Set(
    active.map((s) => String(s.market_address || s.marketAddress || "").toLowerCase()).filter(Boolean)
  ).size;
  const distinctJudgedMarkets = new Set(
    judged.map((s) => String(s.market_address || s.marketAddress || "").toLowerCase()).filter(Boolean)
  ).size;

  const totalPaidUsdce = submissions.reduce((sum, s) => {
    const raw = Number(s.bounty_amount ?? s.bounty?.amount ?? 0);
    return Number.isFinite(raw) ? sum + raw : sum;
  }, 0);

  return {
    totalActive: active.length,
    totalJudged: judged.length,
    distinctActiveMarkets,
    distinctJudgedMarkets,
    qualified: judged.length >= REQUIRED_TOTAL_JUDGED && distinctJudgedMarkets >= REQUIRED_DISTINCT_MARKETS,
    totalPaidUsdce,
  };
}
