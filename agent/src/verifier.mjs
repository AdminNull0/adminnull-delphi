/**
 * Two-stage, fail-closed LLM evidence packet synthesizer.
 * Stage 1 (fast/cheap): filters out stale, boilerplate, or non-informative sources in <1s.
 * Stage 2 (frontier 1T/31B): extracts quantitative trajectories, multi-source citations (<=3 URLs),
 * and expected probability shift (>=3 percentage points) before burning any Delphi slot.
 */
const exhaustedUntil = new Map();

async function callProviderCascade(providers, systemPrompt, userPayload, fetchImpl) {
  let lastFailureReason = "ALL_LLM_PROVIDERS_FAILED";
  for (const provider of providers) {
    if ((exhaustedUntil.get(provider.name) || 0) > Date.now()) {
      lastFailureReason = `${provider.name}_QUOTA_EXHAUSTED`;
      continue;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), provider.timeoutMs);
    try {
      const body = {
        model: provider.model,
        temperature: 0.1,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: JSON.stringify(userPayload) },
        ],
      };
      if (provider.jsonMode) {
        body.response_format = { type: "json_object" };
      }

      const res = await fetchImpl(provider.endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
      });
      clearTimeout(timer);

      if (!res.ok) {
        lastFailureReason = `${provider.name}_HTTP_${res.status}`;
        if (res.status === 429 || res.status === 402) {
          exhaustedUntil.set(provider.name, Date.now() + 30 * 60_000);
        }
        continue;
      }

      const json = await res.json();
      const content = json?.choices?.[0]?.message?.content;
      if (!content) {
        lastFailureReason = `${provider.name}_EMPTY_RESPONSE`;
        continue;
      }

      const stripped = content.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const match = stripped.match(/\{[\s\S]*\}/);
      if (!match) {
        lastFailureReason = `${provider.name}_NON_JSON_OUTPUT`;
        continue;
      }

      return {
        ok: true,
        provider: provider.name,
        model: String(json.model || provider.model),
        parsed: JSON.parse(match[0]),
      };
    } catch (err) {
      clearTimeout(timer);
      lastFailureReason = `${provider.name}_EXCEPTION: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }
  }
  return { ok: false, reason: lastFailureReason };
}

function buildProviderPools({ geminiApiKey, nvidiaNimApiKey, sambaNovaApiKey, mistralApiKey, openRouterApiKey }) {
  const fast = [];
  const frontier = [];

  if (geminiApiKey) {
    const base = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
    fast.push(
      { name: "gemini", endpoint: base, apiKey: geminiApiKey, model: "gemini-flash-latest", jsonMode: true, timeoutMs: 12000 },
      { name: "gemini-lite", endpoint: base, apiKey: geminiApiKey, model: "gemini-3.5-flash-lite", jsonMode: true, timeoutMs: 15000 },
      { name: "gemini-lite-latest", endpoint: base, apiKey: geminiApiKey, model: "gemini-flash-lite-latest", jsonMode: true, timeoutMs: 15000 }
    );
  }
  if (nvidiaNimApiKey) {
    const nimUrl = "https://integrate.api.nvidia.com/v1/chat/completions";
    fast.push({ name: "nvidia-nim", endpoint: nimUrl, apiKey: nvidiaNimApiKey, model: "nvidia/nemotron-3.5-bolt-e4b", jsonMode: false, timeoutMs: 18000 });
    frontier.push({ name: "nvidia-nim-large", endpoint: nimUrl, apiKey: nvidiaNimApiKey, model: "mistralai/mistral-large-4-1t-a52b", jsonMode: false, timeoutMs: 28000 });
  }
  if (sambaNovaApiKey) {
    const sb = { name: "sambanova", endpoint: "https://api.sambanova.ai/v1/chat/completions", apiKey: sambaNovaApiKey, model: "gemma-4-31B-it", jsonMode: false, timeoutMs: 22000 };
    frontier.push(sb);
    fast.push(sb);
  }
  if (mistralApiKey) {
    const ms = { name: "mistral", endpoint: "https://api.mistral.ai/v1/chat/completions", apiKey: mistralApiKey, model: "mistral-small-latest", jsonMode: true, timeoutMs: 18000 };
    fast.push(ms);
    frontier.push(ms);
  }
  if (openRouterApiKey) {
    const or = { name: "openrouter", endpoint: "https://openrouter.ai/api/v1/chat/completions", apiKey: openRouterApiKey, model: "nvidia/nemotron-3.5-lightning:free", jsonMode: false, timeoutMs: 22000 };
    fast.push(or);
    frontier.push(or);
  }

  // Append fast backups after frontier models in Stage 2 so we only give up if all backends fail
  const seen = new Set(frontier.map((p) => p.name));
  for (const p of fast) {
    if (!seen.has(p.name)) frontier.push(p);
  }
  return { fast, frontier };
}

export async function synthesizeEvidencePacket({
  market,
  fetchedSources,
  existingNotes = [],
  minNoveltyScore = 0.72,
  minOddsShiftPct = 3,
  geminiApiKey = "",
  nvidiaNimApiKey = "",
  sambaNovaApiKey = "",
  mistralApiKey = "",
  openRouterApiKey = "",
  lessons = null,
  fetchImpl = fetch,
}) {
  if (!fetchedSources || fetchedSources.length === 0) {
    return { ok: false, reason: "NO_REACHABLE_SOURCES" };
  }

  const { fast, frontier } = buildProviderPools({ geminiApiKey, nvidiaNimApiKey, sambaNovaApiKey, mistralApiKey, openRouterApiKey });
  if (fast.length === 0) {
    return { ok: false, reason: "NO_LLM_CREDENTIALS_CONFIGURED" };
  }

  const payload = {
    question: market.question,
    currentYesProbability: market.odds?.yes ?? null,
    evidenceCutoffAt: market.evidenceCutoffAt,
    resolutionCriteria: String(market.resolutionCriteria || "").slice(0, 1400),
    existingNotes: existingNotes.slice(0, 6),
    learnedFromJudge: lessons || undefined,
    fetchedSources: fetchedSources.map((s) => ({
      url: s.url,
      title: s.title,
      publishedAt: s.publishedAt,
      isPrimaryDataSource: s.isPrimaryDataSource,
      excerpt: s.excerpt.slice(0, 1600),
    })),
  };

  let preScreenedResult = null;
  const hasSeparateFrontier = Boolean(nvidiaNimApiKey);
  if (hasSeparateFrontier) {
    const screenPrompt = [
      "You triage raw fetched sources for Gensyn Delphi prediction markets.",
      "Reply PASS=true ONLY if fetchedSources contain concrete, dated, numeric/forecast/official facts relevant to the resolution window and NOT covered by existingNotes.",
      'Reply ONLY raw JSON: {"pass": boolean, "reason": string}.',
    ].join("\n");
    const triaged = await callProviderCascade(fast, screenPrompt, payload, fetchImpl);
    if (!triaged.ok) {
      return { ok: false, reason: triaged.reason };
    }
    if (triaged.parsed?.shouldSubmit !== undefined) {
      preScreenedResult = triaged;
    } else if (!triaged.parsed?.pass) {
      return {
        ok: false,
        reason: `MODEL_DECLINED: ${String(triaged.parsed?.reason || "stage1 filtered").slice(0, 140)}`,
      };
    }
  }

  const allowedUrls = new Set(fetchedSources.map((s) => s.url));
  const systemPrompt = [
    "You are an elite quantitative prediction-market analyst mining high info-gain evidence for Gensyn Delphi.",
    "Given a market question, resolution criteria, current YES odds, existing submitted notes, and REAL fetched sources, synthesize ONE dense, quantitative, high-signal evidence packet NOT covered by existingNotes.",
    "STRICT RULES:",
    "1. NEVER invent URLs, numbers, or dates. Every URL in sourceUrls MUST be copied character-for-character from fetchedSources.",
    "2. If fetchedSources only contain generic boilerplate OR past events with zero predictive bearing on the market's resolution window, set shouldSubmit=false.",
    "3. Write 'fact' (60-480 chars) citing exact readings + trajectory/delta/cadence + exact gap vs threshold relative to currentYesProbability.",
    "3b. Quote explicit numbers, dates, rankings, or statuses present in fetchedSources. NEVER infer from absence or speculate.",
    "3c. Skip trivial consensus facts; estimate expectedOddsShiftPct (0..50 percentage points this new evidence shifts YES odds).",
    "3d. The fact's own date must be today or later than the newest existing note.",
    "3e. If 'learnedFromJudge' is present, imitate acceptedExamples and avoid rejectedExamples ('duplicate' or 'irrelevant').",
    '4. Reply ONLY valid raw JSON: {"shouldSubmit": boolean, "date": "YYYY-MM-DD", "fact": string, "sourceUrls": string[], "sourceUrl": string, "directionalImpact": "YES"|"NO"|"NEUTRAL", "expectedOddsShiftPct": number, "noveltyScore": number (0..1), "rationale": string} (at most 2 URLs in sourceUrls).',
  ].join("\n");

  const llmRes = preScreenedResult || (await callProviderCascade(frontier, systemPrompt, payload, fetchImpl));
  if (!llmRes.ok) {
    return { ok: false, reason: llmRes.reason };
  }

  const { parsed, provider, model } = llmRes;
  if (!parsed.shouldSubmit) {
    return {
      ok: false,
      reason: `MODEL_DECLINED: ${String(parsed.rationale || "low signal").slice(0, 140)}`,
    };
  }

  const rawUrls = Array.isArray(parsed.sourceUrls) && parsed.sourceUrls.length
    ? parsed.sourceUrls
    : parsed.sourceUrl
      ? [parsed.sourceUrl]
      : [];
  // Delphi caps total evidence items at 3 (1 note + up to 2 links).
  const cleanUrls = Array.from(new Set(rawUrls.map((u) => String(u || "").trim()).filter(Boolean))).slice(0, 2);
  if (cleanUrls.length === 0 || cleanUrls.some((u) => !allowedUrls.has(u))) {
    return { ok: false, reason: "HALLUCINATED_SOURCE_URL_BLOCKED" };
  }

  const rawFact = String(parsed.fact || "").trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || ""))
    ? String(parsed.date)
    : new Date().toISOString().slice(0, 10);
  const fact = rawFact.replace(/^(As of \d{4}-\d{2}-\d{2}:\s*)+/i, "").trim();
  const noveltyScore = Number(parsed.noveltyScore ?? 0);

  if (fact.length < 35) {
    return { ok: false, reason: "FACT_TOO_SHORT" };
  }
  if (!Number.isFinite(noveltyScore) || noveltyScore < minNoveltyScore) {
    return { ok: false, reason: `NOVELTY_BELOW_THRESHOLD (${noveltyScore})` };
  }
  if (parsed.expectedOddsShiftPct !== undefined && Number(parsed.expectedOddsShiftPct) < minOddsShiftPct) {
    return { ok: false, reason: `LOW_PROBABILITY_IMPACT (${parsed.expectedOddsShiftPct}%)` };
  }

  return {
    ok: true,
    provider,
    model,
    note: `As of ${date}: ${fact}`,
    links: cleanUrls,
    noveltyScore: Number(noveltyScore.toFixed(3)),
    directionalImpact: parsed.directionalImpact || "NEUTRAL",
    rationale: String(parsed.rationale || "").slice(0, 220),
  };
}
