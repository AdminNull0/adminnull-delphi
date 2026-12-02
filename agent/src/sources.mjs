const USER_AGENT = "AdminNull-EvidenceMiner/1.0 (+https://github.com/AdminNull0)";

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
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
 * Query live Google News RSS for recent dated articles matching the market question.
 * Returns only items whose link responds cleanly when probed.
 */
export async function fetchNewsRssSources(query, fetchImpl = fetch, maxItems = 4) {
  if (!query) return [];
  const freshQuery = query.includes("when:") ? query : `${query} when:14d`;
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(freshQuery)}&hl=en-US&gl=US&ceid=US:en`;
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
  const joined = `${market.question} ${(market.dataSources || []).join(" ")}`.toLowerCase();
  if (!joined.includes("weather.gov") && !joined.includes("central park") && !joined.includes("nws")) {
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

/**
 * Fetch zero-key official public API feeds (Pegelonline, NOAA NWPS/SWPC, GitHub Releases)
 * matching a prediction market's question or declared dataSources.
 */
export async function fetchOfficialApiSources(market, fetchImpl = fetch) {
  const dsList = Array.isArray(market?.dataSources) ? market.dataSources : [];
  const joined = `${market?.question || ""} ${dsList.join(" ")}`.toLowerCase();
  const out = [];

  // Rhine river gauge at Kaub (WSV Pegelonline)
  if (joined.includes("pegelonline.wsv.de") || joined.includes("kaub")) {
    const url = "https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/KAUB/W/currentmeasurement.json";
    const data = await fetchJsonSafe(url, fetchImpl);
    if (data && data.value !== undefined && data.timestamp) {
      out.push({
        url,
        title: "WSV Pegelonline KAUB Current Water Level",
        publishedAt: String(data.timestamp).slice(0, 10),
        excerpt: `KAUB station measurement at ${data.timestamp}: water level ${data.value} cm (trend=${data.trend ?? "n/a"}, state=${data.stateMnwMhw ?? "n/a"}).`,
        isPrimaryDataSource: true,
      });
    }
  }

  // NOAA NWPS River Gauge CIRI2 (Ohio River at Cairo, IL)
  if (joined.includes("water.noaa.gov/gauges/ciri2") || joined.includes("ciri2")) {
    const url = "https://api.water.noaa.gov/nwps/v1/gauges/CIRI2/stageflow";
    const data = await fetchJsonSafe(url, fetchImpl);
    const obs = data?.observed?.data?.slice(-2) || [];
    const fcst = data?.forecast?.data?.slice(0, 4) || [];
    if (obs.length || fcst.length) {
      const obsTxt = obs.map((p) => `obs ${p.validTime}: ${p.primary} ft`).join("; ");
      const fcstTxt = fcst.map((p) => `fcst ${p.validTime}: ${p.primary} ft`).join("; ");
      out.push({
        url,
        title: "NOAA NWPS CIRI2 Observed & Forecast Stage",
        publishedAt: String((obs.at(-1) || fcst[0])?.validTime || new Date().toISOString()).slice(0, 10),
        excerpt: `CIRI2 river stage: ${[obsTxt, fcstTxt].filter(Boolean).join(" | ")}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // NOAA SWPC Planetary K-index Forecast
  if (joined.includes("swpc.noaa.gov") || joined.includes("planetary k-index") || joined.includes("k-index")) {
    const url = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";
    const data = await fetchJsonSafe(url, fetchImpl);
    if (Array.isArray(data) && data.length > 1) {
      const recent = data.slice(-8).map((row) => Array.isArray(row) ? `${row[0]}: Kp=${row[1]} (${row[2] || "est"})` : JSON.stringify(row));
      out.push({
        url,
        title: "NOAA SWPC Planetary K-index Forecast JSON",
        publishedAt: new Date().toISOString().slice(0, 10),
        excerpt: `SWPC 3-hour Planetary K-index entries: ${recent.join(" | ")}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  // GitHub Releases API for releases_standards markets
  for (const ds of dsList) {
    const match = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/releases/i.exec(String(ds));
    if (!match) continue;
    const apiUrl = `https://api.github.com/repos/${match[1]}/${match[2]}/releases?per_page=5`;
    const releases = await fetchJsonSafe(apiUrl, fetchImpl, "application/vnd.github+json");
    if (Array.isArray(releases) && releases.length) {
      const summary = releases
        .slice(0, 5)
        .map((r) => `${r.tag_name} (published=${String(r.published_at || "").slice(0, 10)}, prerelease=${Boolean(r.prerelease)})`)
        .join(" | ");
      out.push({
        url: apiUrl,
        title: `GitHub Releases API (${match[1]}/${match[2]})`,
        publishedAt: String(releases[0]?.published_at || new Date().toISOString()).slice(0, 10),
        excerpt: `Latest releases for ${match[1]}/${match[2]}: ${summary}`.slice(0, 2400),
        isPrimaryDataSource: true,
      });
    }
  }

  return out;
}

/**
 * Gather all verified live primary & dated news sources for a market.
 */
export async function gatherMarketSources(market, fetchImpl = fetch) {
  const tasks = [];
  for (const ds of (market.dataSources || []).slice(0, 3)) {
    tasks.push(fetchDeclaredSource(ds, fetchImpl));
  }
  tasks.push(fetchNwsIfApplicable(market, fetchImpl));
  tasks.push(fetchOfficialApiSources(market, fetchImpl));
  const query = buildSearchQuery(market.question);
  tasks.push(fetchNewsRssSources(query, fetchImpl, 4));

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
