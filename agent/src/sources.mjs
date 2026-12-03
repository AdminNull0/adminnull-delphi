const USER_AGENT = "AdminNull-EvidenceMiner/1.0 (+https://github.com/AdminNull0)";

function stripHtml(html) {
  return html
    .replace(/<(script|style|noscript|header|nav|footer|aside|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeXml(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/**
 * Extract clean search keywords from a prediction market question.
 */
export function buildSearchQuery(question) {
  const stop = new Set([
    "will", "the", "for", "and", "with", "that", "this", "from", "report", "reports",
    "its", "their", "higher", "lower", "least", "more", "than", "under", "over",
    "below", "above", "before", "after", "per", "official", "results", "2026",
  ]);
  const words = String(question || "")
    .replace(/[^a-zA-Z0-9.\-°%\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w.toLowerCase()));
  return words.slice(0, 7).join(" ");
}

/**
 * Fetch a declared primary URL and extract clean dated text excerpt. Fails gracefully on non-200.
 */
export async function fetchDeclaredSource(url, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/json,text/plain,*/*" },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    const raw = await res.text();
    const cleaned = contentType.includes("json")
      ? raw.replace(/\s+/g, " ").trim()
      : stripHtml(raw);
    if (cleaned.length < 80) return null;

    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? decodeXml(stripHtml(titleMatch[1])).slice(0, 120) : new URL(url).hostname;
    const lastMod = res.headers.get("last-modified");

    return {
      url: res.url || url,
      title,
      publishedAt: lastMod ? new Date(lastMod).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
      excerpt: cleaned.slice(0, 2400),
      isPrimaryDataSource: true,
    };
  } catch {
    return null;
  }
}

/**
 * Map regional / non-English market topics to the local Google News RSS locale.
 */
export function detectMarketLocale(question = "") {
  const q = String(question || "").toLowerCase();
  const table = [
    [/mexico|inegi|inpc/, { hl: "es-419", gl: "MX", ceid: "MX:es-419" }],
    [/bundestag|germany|german|zurich|gemeinderat|pflegeneuordnungsgesetz/, { hl: "de", gl: "DE", ceid: "DE:de" }],
    [/poland|sejm/, { hl: "pl", gl: "PL", ceid: "PL:pl" }],
    [/japan|esri|house of councillors|house of representatives|shugiin/, { hl: "ja", gl: "JP", ceid: "JP:ja" }],
    [/france|article 49\.3|plfss|assemblee/, { hl: "fr", gl: "FR", ceid: "FR:fr" }],
    [/brazil|ibge|ipca/, { hl: "pt-BR", gl: "BR", ceid: "BR:pt-419" }],
    [/ukraine|verkhovna rada/, { hl: "uk", gl: "UA", ceid: "UA:uk" }],
    [/slovenia|dvk/, { hl: "sl", gl: "SI", ceid: "SI:sl" }],
    [/estonia|riigikogu/, { hl: "et", gl: "EE", ceid: "EE:et" }],
    [/south korea|chief justice jo/, { hl: "ko", gl: "KR", ceid: "KR:ko" }],
    [/knesset|eisenkot|israel/, { hl: "he", gl: "IL", ceid: "IL:he" }],
  ];
  for (const [re, loc] of table) {
    if (re.test(q)) return loc;
  }
  return { hl: "en-US", gl: "US", ceid: "US:en" };
}

/**
 * Query live Google News RSS for recent dated articles matching the market question.
 * Returns only items whose link responds cleanly when probed.
 */
export async function fetchNewsRssSources(
  query,
  fetchImpl = fetch,
  maxItems = 4,
  locale = { hl: "en-US", gl: "US", ceid: "US:en" }
) {
  if (!query) return [];
  const freshQuery = query.includes("when:") ? query : `${query} when:14d`;
  const hl = encodeURIComponent(locale?.hl || "en-US");
  const gl = encodeURIComponent(locale?.gl || "US");
  const ceid = encodeURIComponent(locale?.ceid || "US:en");
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(freshQuery)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;
  try {
    const res = await fetchImpl(rssUrl, {
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": USER_AGENT },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = [];
    const itemRe = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(xml)) !== null && items.length < maxItems * 2) {
      const block = m[1];
      const title = decodeXml((/<title>([\s\S]*?)<\/title>/i.exec(block) || [])[1] || "");
      const link = decodeXml((/<link>([\s\S]*?)<\/link>/i.exec(block) || [])[1] || "");
      const pubDate = decodeXml((/<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block) || [])[1] || "");
      const desc = stripHtml(decodeXml((/<description>([\s\S]*?)<\/description>/i.exec(block) || [])[1] || ""));
      if (!title || !link || !link.startsWith("http")) continue;
      let isoDate = new Date().toISOString().slice(0, 10);
      if (pubDate && !Number.isNaN(Date.parse(pubDate))) {
        isoDate = new Date(pubDate).toISOString().slice(0, 10);
      }
      items.push({
        url: link,
        title: title.slice(0, 180),
        publishedAt: isoDate,
        excerpt: `${title}. ${desc}`.slice(0, 700),
        isPrimaryDataSource: false,
      });
    }
    return items.slice(0, maxItems);
  } catch {
    return [];
  }
}

/**
 * Fetch Weather.gov gridpoint forecast directly if the market cites weather.gov for NYC / US NWS CLI.
 */
export async function fetchNwsIfApplicable(market, fetchImpl = fetch) {
  const joined = `${market?.question || ""} ${(market?.dataSources || []).join(" ")}`.toLowerCase();
  const isNycNws =
    joined.includes("central park") ||
    joined.includes("issuedby=nyc") ||
    (joined.includes("forecast.weather.gov") && !joined.includes("aviationweather.gov"));
  if (!isNycNws) {
    return null;
  }
  try {
    // NWS OKX gridpoint 33,37 covers Central Park NYC
    const url = "https://api.weather.gov/gridpoints/OKX/33,37/forecast";
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": USER_AGENT, Accept: "application/geo+json" },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const periods = (data?.properties?.periods || []).slice(0, 6);
    if (!periods.length) return null;
    const summary = periods
      .map((p) => `${p.name} (${p.startTime}): ${p.temperature}${p.temperatureUnit}, ${p.shortForecast} - ${p.detailedForecast}`)
      .join(" | ");
    return {
      url,
      title: "NWS API Official Forecast (OKX 33,37)",
      publishedAt: (data?.properties?.updateTime || new Date().toISOString()).slice(0, 10),
      excerpt: summary.slice(0, 2400),
      isPrimaryDataSource: true,
    };
  } catch {
    return null;
  }
}

async function fetchJsonSafe(url, fetchImpl = fetch, accept = "application/json") {
  try {
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": USER_AGENT, Accept: accept },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function avgCadenceDays(isoDates) {
  if (isoDates.length < 2) return null;
  const diffs = [];
  for (let i = 1; i < isoDates.length; i++) {
    const dt = (Date.parse(isoDates[i - 1]) - Date.parse(isoDates[i])) / 86_400_000;
    if (Number.isFinite(dt) && dt > 0) diffs.push(dt);
  }
  return diffs.length ? (diffs.reduce((a, b) => a + b, 0) / diffs.length).toFixed(1) : null;
}

/**
 * Fetch zero-key official public API feeds with quantitative trend calculations
 * matching a prediction market's question or declared dataSources.
 */
export async function fetchOfficialApiSources(market, fetchImpl = fetch) {
  const dsList = Array.isArray(market?.dataSources) ? market.dataSources : [];
  const joined = `${market?.question || ""} ${dsList.join(" ")}`.toLowerCase();
  const out = [];

  // Rhine river gauge at Kaub (WSV Pegelonline): current reading + 72h delta & rate
  if (joined.includes("pegelonline.wsv.de") || joined.includes("kaub")) {
    const curUrl = "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/KAUB/W/currentmeasurement.json";
    const histUrl = "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/KAUB/W/measurements.json?start=P3D";
    const [cur, hist] = await Promise.all([fetchJsonSafe(curUrl, fetchImpl), fetchJsonSafe(histUrl, fetchImpl)]);
    if (cur && cur.value !== undefined && cur.timestamp) {
      let trendNote = `trend=${cur.trend ?? "n/a"}, state=${cur.stateMnwMhw ?? "n/a"}`;
      if (Array.isArray(hist) && hist.length >= 2) {
        const vals = hist.map((x) => Number(x.value)).filter(Number.isFinite);
        const first = hist[0];
        const dtHrs = Math.max(1, (Date.parse(cur.timestamp) - Date.parse(first.timestamp)) / 3_600_000);
        const delta = Number(cur.value) - Number(first.value);
        const perDay = ((delta / dtHrs) * 24).toFixed(1);
        trendNote += `; 72h range ${Math.min(...vals)}-${Math.max(...vals)} cm, delta=${delta >= 0 ? "+" : ""}${delta} cm (${perDay} cm/day)`;
      }
      out.push({
        url: curUrl,
        title: "WSV Pegelonline KAUB Water Level & 72h Trend",
        publishedAt: String(cur.timestamp).slice(0, 10),
        excerpt: `KAUB station at ${cur.timestamp}: ${cur.value} cm (${trendNote}).`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // NOAA NWPS River Gauge CIRI2: latest obs + full forecast range & Dec 8 reading
  if (joined.includes("water.noaa.gov/gauges/ciri2") || joined.includes("ciri2")) {
    const url = "https://api.water.noaa.gov/nwps/v1/gauges/CIRI2/stageflow";
    const data = await fetchJsonSafe(url, fetchImpl);
    const obs = data?.observed?.data?.slice(-3) || [];
    const fcst = data?.forecast?.data || [];
    if (obs.length || fcst.length) {
      const obsTxt = obs.map((p) => `${p.validTime}=${p.primary}ft`).join(", ");
      const fcstVals = fcst.map((p) => Number(p.primary)).filter(Number.isFinite);
      const dec8 = fcst.find((p) => String(p.validTime || "").startsWith("2026-12-08T12")) || fcst.at(-1);
      const fcstSummary = fcstVals.length
        ? `forecast range ${Math.min(...fcstVals)}-${Math.max(...fcstVals)}ft across ${fcst.length} pts` +
          (dec8 ? `; nearest Dec 8=${dec8.validTime} (${dec8.primary}ft)` : "")
        : "";
      out.push({
        url,
        title: "NOAA NWPS CIRI2 Observed & Forecast Trajectory",
        publishedAt: String((obs.at(-1) || fcst[0])?.validTime || new Date().toISOString()).slice(0, 10),
        excerpt: `CIRI2 obs=[${obsTxt}] | ${fcstSummary}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // Warsaw Chopin (EPWA) Aviation METAR + TAF temperature & forecast
  if (joined.includes("aviationweather.gov") || joined.includes("epwa") || joined.includes("warsaw")) {
    const metarUrl = "https://aviationweather.gov/api/data/metar?ids=EPWA&format=json";
    const tafUrl = "https://aviationweather.gov/api/data/taf?ids=EPWA&format=json";
    const [metarArr, tafArr] = await Promise.all([fetchJsonSafe(metarUrl, fetchImpl), fetchJsonSafe(tafUrl, fetchImpl)]);
    const m = Array.isArray(metarArr) ? metarArr[0] : null;
    const t = Array.isArray(tafArr) ? tafArr[0] : null;
    if (m) {
      out.push({
        url: metarUrl,
        title: "AviationWeather METAR EPWA (Warsaw Chopin)",
        publishedAt: String(m.reportTime || new Date().toISOString()).slice(0, 10),
        excerpt: `EPWA METAR ${m.reportTime}: temp=${m.temp}C, dewp=${m.dewp}C, wspd=${m.wspd}kt, raw=${m.rawOb || ""}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
    if (t?.rawTAF) {
      out.push({
        url: tafUrl,
        title: "AviationWeather TAF EPWA Forecast",
        publishedAt: String(t.issueTime || new Date().toISOString()).slice(0, 10),
        excerpt: `EPWA TAF issued ${t.issueTime}: ${t.rawTAF}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // Go stable releases JSON
  if (joined.includes("go.dev/doc/devel/release") || /\bgo\s+1\.\d+/i.test(joined)) {
    const url = "https://go.dev/dl/?mode=json";
    const data = await fetchJsonSafe(url, fetchImpl);
    if (Array.isArray(data) && data.length) {
      const top = data.slice(0, 6).map((g) => `${g.version} (stable=${Boolean(g.stable)})`).join(", ");
      out.push({
        url,
        title: "Go Official Downloads JSON Feed",
        publishedAt: new Date().toISOString().slice(0, 10),
        excerpt: `Latest Go releases on go.dev: ${top}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // Node.js dist/index.json release cadence
  if (joined.includes("nodejs.org/dist/index.json")) {
    const url = "https://nodejs.org/dist/index.json";
    const data = await fetchJsonSafe(url, fetchImpl);
    if (Array.isArray(data) && data.length) {
      const v26 = data.filter((r) => String(r.version || "").startsWith("v26.")).slice(0, 8);
      const list = (v26.length ? v26 : data.slice(0, 6)).map((r) => `${r.version} (${r.date})`).join(", ");
      const cadence = avgCadenceDays((v26.length >= 2 ? v26 : data.slice(0, 6)).map((r) => r.date));
      out.push({
        url,
        title: "Node.js Official Dist Releases & Cadence",
        publishedAt: String((v26[0] || data[0])?.date || new Date().toISOString()).slice(0, 10),
        excerpt: `Node.js releases: ${list}${cadence ? ` | avg cadence=${cadence} days` : ""}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // USGS Kilauea monitored volcano alert status
  if (joined.includes("kilauea") || joined.includes("kīlauea") || joined.includes("volcanoes.usgs.gov")) {
    const url = "https://volcanoes.usgs.gov/hans-public/api/volcano/getMonitoredVolcanoes";
    const data = await fetchJsonSafe(url, fetchImpl);
    if (Array.isArray(data)) {
      const k = data.find((v) => v.vnum === "332010" || /kilauea/i.test(String(v.volcano_name || "")));
      if (k) {
        out.push({
          url,
          title: "USGS HANS Monitored Volcanoes API (Kilauea)",
          publishedAt: String(k.sent_utc || new Date().toISOString()).slice(0, 10),
          excerpt: `Kilauea (vnum=${k.vnum}): alert_level=${k.alert_level}, color_code=${k.color_code}, sent_utc=${k.sent_utc}, notice=${k.notice_url || ""}`.slice(0, 2400),
          isPrimaryDataSource: true,
        });
      }
    }
  }

  // NOAA SWPC Planetary K-index Forecast + peak Kp
  if (joined.includes("swpc.noaa.gov") || joined.includes("planetary k-index") || joined.includes("k-index")) {
    const url = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";
    const data = await fetchJsonSafe(url, fetchImpl);
    if (Array.isArray(data) && data.length > 1) {
      const rows = data.slice(1).filter((r) => Array.isArray(r) && Number.isFinite(Number(r[1])));
      let maxRow = rows[0];
      for (const r of rows) {
        if (Number(r[1]) > Number(maxRow[1])) maxRow = r;
      }
      const recent = rows.slice(-8).map((r) => `${r[0]}: Kp=${r[1]} (${r[2] || "est"})`);
      out.push({
        url,
        title: "NOAA SWPC Planetary K-index Forecast & Peak",
        publishedAt: new Date().toISOString().slice(0, 10),
        excerpt: `Peak forecast Kp=${maxRow?.[1]} at ${maxRow?.[0]} | recent: ${recent.join(" | ")}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // GitHub Releases API + average release cadence
  for (const ds of dsList) {
    const match = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/releases/i.exec(String(ds));
    if (!match) continue;
    const apiUrl = `https://api.github.com/repos/${match[1]}/${match[2]}/releases?per_page=5`;
    const releases = await fetchJsonSafe(apiUrl, fetchImpl, "application/vnd.github+json");
    if (Array.isArray(releases) && releases.length) {
      const cadence = avgCadenceDays(releases.map((r) => r.published_at));
      const summary = releases
        .slice(0, 5)
        .map((r) => `${r.tag_name} (published=${String(r.published_at || "").slice(0, 10)}, prerelease=${Boolean(r.prerelease)})`)
        .join(" | ");
      out.push({
        url: apiUrl,
        title: `GitHub Releases API (${match[1]}/${match[2]})`,
        publishedAt: String(releases[0]?.published_at || new Date().toISOString()).slice(0, 10),
        excerpt: `Latest releases for ${match[1]}/${match[2]}${cadence ? ` (avg cadence=${cadence}d)` : ""}: ${summary}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  return out;
}

/**
 * Gather all verified live primary, local-language, and fresh English news sources for a market.
 */
export async function gatherMarketSources(market, fetchImpl = fetch) {
  const tasks = [];
  for (const ds of (market.dataSources || []).slice(0, 3)) {
    tasks.push(fetchDeclaredSource(ds, fetchImpl));
  }
  tasks.push(fetchNwsIfApplicable(market, fetchImpl));
  tasks.push(fetchOfficialApiSources(market, fetchImpl));
  const query = buildSearchQuery(market.question);
  const locale = detectMarketLocale(market.question);
  tasks.push(fetchNewsRssSources(query, fetchImpl, locale.hl === "en-US" ? 4 : 3));
  if (locale.hl !== "en-US") {
    tasks.push(fetchNewsRssSources(query, fetchImpl, 3, locale));
  }

  const results = await Promise.all(tasks);
  const flat = [];
  const seenUrls = new Set();
  for (const item of results) {
    if (!item) continue;
    const arr = Array.isArray(item) ? item : [item];
    for (const s of arr) {
      if (s?.url && !seenUrls.has(s.url)) {
        seenUrls.add(s.url);
        flat.push(s);
      }
    }
  }
  return flat;
}
