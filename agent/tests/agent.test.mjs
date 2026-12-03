import assert from "node:assert/strict";
import test from "node:test";
import { EvidenceApiError } from "@gensyn-ai/gensyn-delphi-sdk";
import { checkNoveltyAndCap, computeClaimHash, computeQualificationProgress } from "../src/dedup.mjs";
import { DelphiService } from "../src/delphiService.mjs";
import { detectMarketLocale, fetchNewsRssSources, fetchNwsIfApplicable, fetchOfficialApiSources } from "../src/sources.mjs";
import { buildJudgeStats, buildLessons, scoreMarket, winRate } from "../src/learning.mjs";
import { synthesizeEvidencePacket } from "../src/verifier.mjs";

const MARKET = "0x1d93301a27f43e038363fba7b37cf24ba026450a";

test("blocks exact claim hash duplicates without hitting Delphi API", () => {
  const note = "As of 2026-12-02: NWS OKX forecast shows NYC Central Park min temperature 47F on Dec 4.";
  const hash = computeClaimHash(MARKET, note);
  const res = checkNoveltyAndCap({
    marketAddress: MARKET,
    candidateText: note,
    priorHashes: new Set([hash]),
    existingNotes: [],
    remainingOnMarket: 3,
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, "EXACT_HASH_DUPLICATE");
});

test("blocks semantically paraphrased evidence above similarity threshold", () => {
  const existing = [
    "As of 2026-12-02: NWS OKX forecast shows NYC Central Park low temperature of 47 degrees F on Dec 4.",
  ];
  const candidate =
    "As of 2026-12-02: NWS OKX forecast shows NYC Central Park low temperature reaches 47 degrees F on Dec 4.";
  const res = checkNoveltyAndCap({
    marketAddress: MARKET,
    candidateText: candidate,
    existingNotes: existing,
    priorHashes: new Set(),
    remainingOnMarket: 2,
    similarityThreshold: 0.58,
  });
  assert.equal(res.allowed, false);
  assert.match(res.reason, /^SEMANTIC_DUPLICATE/);
});

test("enforces hard <= 3 submissions per market cap", () => {
  const res = checkNoveltyAndCap({
    marketAddress: MARKET,
    candidateText: "Completely unrelated fresh fact with high novelty",
    existingNotes: ["Fact 1", "Fact 2", "Fact 3"],
    remainingOnMarket: 0,
    canSubmit: false,
  });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, "MARKET_SLOT_CAP_REACHED");
});

test("verifier rejects hallucinated URLs and low novelty scores fail-closed", async () => {
  const sources = [
    {
      url: "https://api.weather.gov/gridpoints/OKX/33,37/forecast",
      title: "NWS Forecast",
      publishedAt: "2026-12-02",
      isPrimaryDataSource: true,
      excerpt: "Thursday Night low temperature 47F under clear skies.",
    },
  ];
  const badUrlFetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                shouldSubmit: true,
                date: "2026-12-02",
                fact: "NWS forecasts 47F low at Central Park on Thursday night Dec 4.",
                sourceUrl: "https://fabricated.example.com/fake-report",
                directionalImpact: "YES",
                noveltyScore: 0.91,
                rationale: "Direct NWS forecast",
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );

  const r1 = await synthesizeEvidencePacket({
    market: { question: "NYC min temp?", odds: { yes: 0.42 }, evidenceCutoffAt: "2026-12-03T05:00:00Z" },
    fetchedSources: sources,
    geminiApiKey: "test-key",
    fetchImpl: badUrlFetch,
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, "HALLUCINATED_SOURCE_URL_BLOCKED");

  const lowNoveltyFetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                shouldSubmit: true,
                date: "2026-12-02",
                fact: "NWS forecast reports Central Park Dec 4 minimum temperature around 47F.",
                sourceUrl: sources[0].url,
                directionalImpact: "YES",
                noveltyScore: 0.45,
                rationale: "Already known",
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );

  const r2 = await synthesizeEvidencePacket({
    market: { question: "NYC min temp?", odds: { yes: 0.42 }, evidenceCutoffAt: "2026-12-03T05:00:00Z" },
    fetchedSources: sources,
    minNoveltyScore: 0.72,
    geminiApiKey: "test-key",
    fetchImpl: lowNoveltyFetch,
  });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /NOVELTY_BELOW_THRESHOLD/);
});

test("DelphiService retries only retryable errors with backoff and aborts immediately on cap_reached", async () => {
  let calls = 0;
  const slept = [];
  const fakeClient = {
    async getLimits() {
      calls += 1;
      if (calls === 1) {
        throw new EvidenceApiError(429, "rate_limited", "Slow down", true, 1, null, "req-1", {}, "call_rate");
      }
      return { data: { submitsLeftThisHour: 9, dailyCapLeft: 20 }, meta: { requestId: "req-2" } };
    },
    async submitEvidence() {
      throw new EvidenceApiError(429, "cap_reached", "Market cap reached", false, null, null, "req-3", {});
    },
  };

  const svc = new DelphiService({
    baseUrl: "https://delphi.fyi/v1",
    apiKey: "test",
    client: fakeClient,
    sleep: async (ms) => {
      slept.push(ms);
    },
    maxRetries: 2,
  });

  const limits = await svc.getLimits();
  assert.equal(limits.data.submitsLeftThisHour, 9);
  assert.equal(calls, 2);
  assert.deepEqual(slept, [1000]);

  await assert.rejects(() => svc.submitEvidence({ note: "x", links: [], marketAddress: MARKET }), {
    code: "cap_reached",
  });
  assert.equal(svc.telemetry.length, 3);
});

test("computes competition minimum qualification (>=10 judged across >=3 distinct markets)", () => {
  const subs = [
    ...Array.from({ length: 4 }, (_, i) => ({ market_address: "0xA", status: "judged", bounty_amount: "0.50", note: `a${i}` })),
    ...Array.from({ length: 3 }, (_, i) => ({ market_address: "0xB", status: "judged", bounty_amount: "0.25", note: `b${i}` })),
    ...Array.from({ length: 3 }, (_, i) => ({ market_address: "0xC", status: "judged", bounty_amount: "0.10", note: `c${i}` })),
  ];
  const progress = computeQualificationProgress(subs);
  assert.equal(progress.totalJudged, 10);
  assert.equal(progress.distinctJudgedMarkets, 3);
  assert.equal(progress.qualified, true);
  assert.equal(Number(progress.totalPaidUsdce.toFixed(2)), 3.05);
});

test("sources enforce when:14d freshness on Google News RSS and parse official APIs", async () => {
  const seenUrls = [];
  const mockFetch = async (url) => {
    seenUrls.push(String(url));
    if (String(url).includes("news.google.com/rss")) {
      return new Response(
        `<rss><channel><item><title>Recent Report</title><link>https://example.org/news1</link><pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><description>Fresh metric update</description></item></channel></rss>`,
        { status: 200, headers: { "Content-Type": "application/xml" } }
      );
    }
    if (String(url).includes("pegelonline.wsv.de")) {
      return new Response(
        JSON.stringify({ timestamp: "2026-12-02T18:00:00+01:00", value: 112, trend: -1, stateMnwMhw: "normal" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (String(url).includes("api.github.com/repos/oven-sh/bun/releases")) {
      return new Response(
        JSON.stringify([{ tag_name: "bun-v1.4.5", published_at: "2026-12-01T12:00:00Z", prerelease: false }]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("not found", { status: 404 });
  };

  const rss = await fetchNewsRssSources("Canada unemployment rate", mockFetch, 3);
  assert.equal(rss.length, 1);
  assert.match(seenUrls[0], /when%3A14d/);

  const official = await fetchOfficialApiSources(
    {
      question: "Will the Rhine gauge at Kaub read below 85 cm and oven-sh/bun release?",
      dataSources: [
        "https://pegelonline.wsv.de/gast/pegelinformationen",
        "https://github.com/oven-sh/bun/releases",
      ],
    },
    mockFetch
  );
  assert.equal(official.length, 2);
  assert.match(official[0].excerpt, /112 cm/);
  assert.match(official[1].excerpt, /bun-v1\.4\.5/);
});

test("learning loop: empty history is neutral; verdicts shift scores and produce lessons", () => {
  const empty = buildJudgeStats([]);
  assert.equal(buildLessons([]), null);
  assert.equal(scoreMarket({ category: "x", dataSources: ["https://a.org/p"] }, empty), 0.5);

  const rows = [
    { verdict: "accepted", category: "releases_standards", links: ["https://api.github.com/repos/o/r/releases"], note: "Node v26.14.0 published 2026-11-30", reason: "ok" },
    { verdict: "duplicate", category: "niche_communities", links: ["https://www.formula1.com/en/results/2026/drivers"], note: "Russell 3rd", reason: "We already have this information." },
    { verdict: "duplicate", category: "niche_communities", links: ["https://www.formula1.com/en/results/2026/team"], note: "McLaren 4th", reason: "We already have this information." },
    { verdict: "queued", category: "weather_energy_crops", links: [], note: "pending" },
  ];
  const stats = buildJudgeStats(rows);
  assert.equal(stats.judged, 3);
  assert.ok(winRate(stats.byCategory, "releases_standards") > winRate(stats.byCategory, "niche_communities"));
  const good = scoreMarket({ category: "releases_standards", dataSources: ["https://api.github.com/x"] }, stats);
  const bad = scoreMarket({ category: "niche_communities", dataSources: ["https://www.formula1.com/y"] }, stats);
  assert.ok(good > 0.5 && bad < 0.5 && good > bad);

  const lessons = buildLessons(rows);
  assert.equal(lessons.acceptanceRate, "1/3");
  assert.equal(lessons.acceptedExamples.length, 1);
  assert.equal(lessons.rejectedExamples.length, 2);
  assert.match(lessons.rejectedExamples[0].judgeReason, /already have/);
});

test("verifier cascades past 429/402 providers cleanly to SambaNova gemma-4-31B-it", async () => {
  const sources = [
    {
      url: "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/KAUB/W/currentmeasurement.json",
      title: "WSV KAUB",
      publishedAt: "2026-12-02",
      isPrimaryDataSource: true,
      excerpt: "KAUB station measurement: water level 112 cm at 2026-12-02T18:00:00Z.",
    },
  ];
  const mockFetch = async (url) => {
    const target = String(url);
    if (target.includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({ error: { code: 429, message: "quota exceeded" } }), { status: 429 });
    }
    if (target.includes("api.sambanova.ai")) {
      return new Response(
        JSON.stringify({
          model: "gemma-4-31B-it",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldSubmit: true,
                  date: "2026-12-02",
                  fact: "WSV Pegelonline KAUB gauge measured 112 cm at 18:00 UTC on 2026-12-02.",
                  sourceUrl: sources[0].url,
                  directionalImpact: "NO",
                  noveltyScore: 0.88,
                  rationale: "Live official station measurement",
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("unexpected", { status: 500 });
  };

  const out = await synthesizeEvidencePacket({
    market: { question: "Rhine gauge at Kaub below 85 cm?", odds: { yes: 0.35 }, evidenceCutoffAt: "2026-12-06T12:00:00Z" },
    fetchedSources: sources,
    geminiApiKey: "g-quota-test",
    sambaNovaApiKey: "sb-test",
    fetchImpl: mockFetch,
  });
  assert.equal(out.ok, true);
  assert.equal(out.provider, "sambanova");
  assert.equal(out.model, "gemma-4-31B-it");
  assert.match(out.note, /112 cm/);
});

test("sources v2: isolates NYC NWS from aviationweather, maps locales, and parses EPWA + Go JSON", async () => {
  const nwsOnEpwa = await fetchNwsIfApplicable(
    { question: "Warsaw Chopin EPWA temperature", dataSources: ["https://aviationweather.gov/metar/data"] },
    async () => new Response("unexpected", { status: 500 })
  );
  assert.equal(nwsOnEpwa, null);

  assert.equal(detectMarketLocale("Will INEGI report Mexico annual CPI inflation?").gl, "MX");
  assert.equal(detectMarketLocale("Will Bundestag pass opt-out bill?").hl, "de");

  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes("metar")) {
      return new Response(JSON.stringify([{ icaoId: "EPWA", reportTime: "2026-12-03T02:30:00Z", temp: 2, dewp: -1, wspd: 6, rawOb: "EPWA 030230Z" }]), { status: 200 });
    }
    if (s.includes("taf")) {
      return new Response(JSON.stringify([{ icaoId: "EPWA", issueTime: "2026-12-03T02:00:00Z", rawTAF: "TAF EPWA 030200Z 0303/0403 18008KT CAVOK" }]), { status: 200 });
    }
    if (s.includes("go.dev/dl/?mode=json")) {
      return new Response(JSON.stringify([{ version: "go1.27.4", stable: true }]), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const out = await fetchOfficialApiSources(
    {
      question: "Will 12:00 UTC METAR EPWA Warsaw show above 0C and Go 1.27.5 release?",
      dataSources: ["https://aviationweather.gov/metar/data", "https://go.dev/doc/devel/release"],
    },
    mockFetch
  );
  assert.equal(out.length, 3);
  assert.match(out[0].excerpt, /temp=2C/);
  assert.match(out[2].excerpt, /go1\.27\.4/);
});

test("verifier v2: runs Stage-1 screen -> frontier synthesis with multi-URL & enforces LOW_PROBABILITY_IMPACT", async () => {
  const sources = [
    { url: "https://aviationweather.gov/api/data/metar?ids=EPWA&format=json", title: "METAR", publishedAt: "2026-12-03", isPrimaryDataSource: true, excerpt: "EPWA temp=2C" },
    { url: "https://aviationweather.gov/api/data/taf?ids=EPWA&format=json", title: "TAF", publishedAt: "2026-12-03", isPrimaryDataSource: true, excerpt: "EPWA TAF steady southerly warm advection" },
  ];
  const modelsSeen = [];
  const twoStageFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    modelsSeen.push(body.model);
    if (body.model === "nvidia/nemotron-3.5-bolt-e4b") {
      return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: JSON.stringify({ pass: true, reason: "Fresh METAR+TAF signal" }) } }] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        model: "mistralai/mistral-large-4-1t-a52b",
        choices: [
          {
            message: {
              content: JSON.stringify({
                shouldSubmit: true,
                date: "2026-12-03",
                fact: "EPWA METAR is currently +2.0C with southerly TAF advection keeping temps above 0C ahead of cutoff.",
                sourceUrls: [sources[0].url, sources[1].url],
                directionalImpact: "YES",
                expectedOddsShiftPct: 12,
                noveltyScore: 0.9,
                rationale: "Two primary weather feeds",
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );
  };

  const res = await synthesizeEvidencePacket({
    market: { question: "EPWA > 0C?", odds: { yes: 0.5 }, evidenceCutoffAt: "2026-12-08T12:00:00Z" },
    fetchedSources: sources,
    nvidiaNimApiKey: "nim-test",
    fetchImpl: twoStageFetch,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(modelsSeen, ["nvidia/nemotron-3.5-bolt-e4b", "mistralai/mistral-large-4-1t-a52b"]);
  assert.equal(res.links.length, 2);

  const lowImpactFetch = async (_u, opts) => {
    const body = JSON.parse(opts.body);
    if (body.model === "nvidia/nemotron-3.5-bolt-e4b") {
      return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: JSON.stringify({ pass: true, reason: "ok" }) } }] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        model: body.model,
        choices: [
          {
            message: {
              content: JSON.stringify({
                shouldSubmit: true,
                date: "2026-12-03",
                fact: "EPWA remains at 2C confirming consensus forecast cleanly.",
                sourceUrls: [sources[0].url],
                directionalImpact: "NEUTRAL",
                expectedOddsShiftPct: 1,
                noveltyScore: 0.85,
                rationale: "Minor confirmation",
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );
  };

  const blocked = await synthesizeEvidencePacket({
    market: { question: "EPWA > 0C?", odds: { yes: 0.5 }, evidenceCutoffAt: "2026-12-08T12:00:00Z" },
    fetchedSources: sources,
    nvidiaNimApiKey: "nim-test",
    fetchImpl: lowImpactFetch,
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /^LOW_PROBABILITY_IMPACT/);
});
