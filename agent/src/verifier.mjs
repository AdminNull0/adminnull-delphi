/**
 * Fail-closed LLM evidence packet synthesizer.
 * Cascades across configured providers (Gemini -> Gemini Lite -> OpenRouter free tier) and strictly blocks unverified URLs.
 */
const exhaustedUntil = new Map();

export async function synthesizeEvidencePacket({
  market,
  fetchedSources,
  existingNotes = [],
  minNoveltyScore = 0.72,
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

  const providers = [];
  if (geminiApiKey) {
    providers.push({
      name: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: geminiApiKey,
      model: "gemini-flash-latest",
      jsonMode: true,
      timeoutMs: 12000,
    });
    // Separate free-tier quota buckets: keep mining when gemini-flash-latest hits its daily limit.
    providers.push({
      name: "gemini-lite",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: geminiApiKey,
      model: "gemini-3.5-flash-lite",
      jsonMode: true,
      timeoutMs: 15000,
    });
    providers.push({
      name: "gemini-lite-latest",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: geminiApiKey,
      model: "gemini-flash-lite-latest",
      jsonMode: true,
      timeoutMs: 15000,
    });
  }
  if (nvidiaNimApiKey) {
    providers.push({
      name: "nvidia-nim",
      endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
      apiKey: nvidiaNimApiKey,
      model: "nvidia/nemotron-3.5-bolt-e4b",
      jsonMode: false,
      timeoutMs: 18000,
    });
    providers.push({
      name: "nvidia-nim-large",
      endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
      apiKey: nvidiaNimApiKey,
      model: "mistralai/mistral-large-4-1t-a52b",
      jsonMode: false,
      timeoutMs: 25000,
    });
  }
  if (sambaNovaApiKey) {
    providers.push({
      name: "sambanova",
      endpoint: "https://api.sambanova.ai/v1/chat/completions",
      apiKey: sambaNovaApiKey,
      model: "gemma-4-31B-it",
      jsonMode: false,
      timeoutMs: 20000,
    });
  }
  if (mistralApiKey) {
    providers.push({
      name: "mistral",
      endpoint: "https://api.mistral.ai/v1/chat/completions",
      apiKey: mistralApiKey,
      model: "mistral-small-latest",
      jsonMode: true,
      timeoutMs: 18000,
    });
  }
  if (openRouterApiKey) {
    providers.push({
      name: "openrouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: openRouterApiKey,
      model: "nvidia/nemotron-3.5-lightning:free",
      jsonMode: false,
      timeoutMs: 22000,
    });
  }

  if (providers.length === 0) {
    return { ok: false, reason: "NO_LLM_CREDENTIALS_CONFIGURED" };
  }

  const allowedUrls = new Set(fetchedSources.map((s) => s.url));
  const systemPrompt = [
    "You are an objective prediction-market evidence researcher for Gensyn Delphi.",
    "Given a market question, resolution criteria, current YES odds, existing submitted notes, and REAL fetched source excerpts, extract ONE concrete, dated, decision-relevant fact that is NOT already covered by existing notes.",
    "STRICT RULES:",
    "1. NEVER invent URLs, numbers, or dates. sourceUrl MUST be copied character-for-character from fetchedSources.",
    "2. If fetchedSources only contain generic index boilerplate, OR only discuss events from a past timeframe with zero direct predictive bearing on the market's exact resolution window, set shouldSubmit=false. Prefer current official standings, active forecasts, schedules, or forward-looking primary data.",
    "3. Keep 'fact' factual, concise (60-260 chars), directly tying the evidence to YES or NO probability movement.",
    "3b. The fact MUST quote an explicit number, ranking, date, or status that literally appears in the cited excerpt. NEVER infer from absence (e.g. 'X is not listed') and never speculate.",
    "3c. Prefer facts that a typical forum participant would NOT already know: precise values, timestamps, thresholds vs. current level, or scheduled-release details. Skip obvious headline facts.",
    "3d. The fact's own date must be today or later than the newest existing note; do not restate older data.",
    "3e. If 'learnedFromJudge' is present, it holds REAL past judge outcomes for this agent. Imitate the style of acceptedExamples (precise, directly tied to the resolution criteria). Avoid the patterns in rejectedExamples: 'duplicate' means the judge already had that information, so skip facts that merely restate widely available headline data; 'irrelevant' means the fact did not bear on the resolution window.",
    '4. Reply ONLY valid raw JSON with keys: {"shouldSubmit": boolean, "date": "YYYY-MM-DD", "fact": string, "sourceUrl": string, "directionalImpact": "YES"|"NO"|"NEUTRAL", "noveltyScore": number (0..1), "rationale": string}.',
  ].join("\n");

  const userPayload = {
    question: market.question,
    currentYesProbability: market.odds?.yes ?? null,
    evidenceCutoffAt: market.evidenceCutoffAt,
    resolutionCriteria: String(market.resolutionCriteria || "").slice(0, 1200),
    existingNotes: existingNotes.slice(0, 6),
    learnedFromJudge: lessons || undefined,
    fetchedSources: fetchedSources.map((s) => ({
      url: s.url,
      title: s.title,
      publishedAt: s.publishedAt,
      isPrimaryDataSource: s.isPrimaryDataSource,
      excerpt: s.excerpt.slice(0, 1400),
    })),
  };

  let lastFailureReason = "ALL_LLM_PROVIDERS_FAILED";

  for (const provider of providers) {
    // Circuit breaker: a provider that returned 429 is skipped for 30 min so we stop burning
    // quota/time on calls that are guaranteed to fail.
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

      const parsed = JSON.parse(match[0]);
      if (!parsed.shouldSubmit) {
        return {
          ok: false,
          reason: `MODEL_DECLINED: ${String(parsed.rationale || "low signal").slice(0, 140)}`,
        };
      }

      const sourceUrl = String(parsed.sourceUrl || "").trim();
      if (!allowedUrls.has(sourceUrl)) {
        return { ok: false, reason: "HALLUCINATED_SOURCE_URL_BLOCKED" };
      }

      const fact = String(parsed.fact || "").trim();
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || ""))
        ? String(parsed.date)
        : new Date().toISOString().slice(0, 10);
      const noveltyScore = Number(parsed.noveltyScore ?? 0);

      if (fact.length < 35) {
        return { ok: false, reason: "FACT_TOO_SHORT" };
      }
      if (!Number.isFinite(noveltyScore) || noveltyScore < minNoveltyScore) {
        return { ok: false, reason: `NOVELTY_BELOW_THRESHOLD (${noveltyScore})` };
      }

      return {
        ok: true,
        provider: provider.name,
        model: String(json.model || provider.model),
        note: `As of ${date}: ${fact}`,
        links: [sourceUrl],
        noveltyScore: Number(noveltyScore.toFixed(3)),
        directionalImpact: parsed.directionalImpact || "NEUTRAL",
        rationale: String(parsed.rationale || "").slice(0, 220),
      };
    } catch (err) {
      clearTimeout(timer);
      lastFailureReason = `${provider.name}_EXCEPTION: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }
  }

  return { ok: false, reason: lastFailureReason };
}
