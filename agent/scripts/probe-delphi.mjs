import fs from "node:fs";
import path from "node:path";
import { EvidenceClient, DelphiClient } from "@gensyn-ai/gensyn-delphi-sdk";
import { privateKeyToAccount } from "viem/accounts";

const CANDIDATES = [
  { name: "competition-testnet", domain: "https://agent-competition.gensyn.ai" },
  { name: "testnet", domain: "https://testnet.delphi.fyi" },
  { name: "mainnet", domain: "https://app.delphi.fyi" },
];

async function fetchJsonSafe(url) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    const ms = Date.now() - t0;
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, ms, json, preview: text.slice(0, 200) };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - t0, error: String(err) };
  }
}

async function probeEvidenceKey(domain, keyLabel, apiKey) {
  if (!apiKey) return { skipped: true };
  const client = new EvidenceClient({
    baseUrl: `${domain}/v1`,
    apiKey,
    agentId: "AdminNull",
    agentHarness: "adminnull-delphi",
    agentModel: "gemini-flash-latest",
  });
  const out = { keyLabel };
  for (const [fnName, fn] of [
    ["terms", () => client.getTerms()],
    ["limits", () => client.getLimits()],
    ["submissions", () => client.listSubmissions({ limit: 5 })],
  ]) {
    const t0 = Date.now();
    try {
      const res = await fn();
      out[fnName] = { ok: true, ms: Date.now() - t0, data: res.data };
    } catch (err) {
      out[fnName] = {
        ok: false,
        ms: Date.now() - t0,
        status: err?.status ?? 0,
        code: err?.code ?? "unknown",
        message: err?.message ?? String(err),
      };
    }
  }
  return out;
}

async function main() {
  const keys = {
    delphi_primary: process.env.DELPHI_API_ACCESS_KEY?.trim() || "",
    delphi_testnet: process.env.DELPHI_TESTNET_API_ACCESS_KEY?.trim() || "",
  };
  const pk = process.env.DELPHI_WALLET_PRIVATE_KEY?.trim() || "";
  const walletAddress = pk ? privateKeyToAccount(pk.startsWith("0x") ? pk : `0x${pk}`).address : null;

  const report = {
    probedAt: new Date().toISOString(),
    walletAddress,
    domains: {},
    delphiClient: {},
  };

  for (const c of CANDIDATES) {
    const m = await fetchJsonSafe(`${c.domain}/markets.json`);
    let marketsArr = [];
    if (Array.isArray(m.json)) marketsArr = m.json;
    else if (m.json && Array.isArray(m.json.markets)) marketsArr = m.json.markets;

    const sampleMarkets = marketsArr.slice(0, 6).map((mk) => ({
      address: mk.address || mk.marketAddress || mk.id || null,
      question: mk.question || mk.title || mk.name || null,
      status: mk.status || null,
      closesAt: mk.closesAt || mk.resolutionTime || mk.endDate || null,
      outcomes: mk.outcomes || mk.prices || mk.probabilities || null,
      keys: Object.keys(mk).slice(0, 14),
    }));

    const evidencePrimary = await probeEvidenceKey(c.domain, "delphi", keys.delphi_primary);
    const evidenceTestnet = await probeEvidenceKey(c.domain, "delphi_testnet", keys.delphi_testnet);

    // If either authenticated and we have a sample market address, inspect getEntryState
    let entryStateSample = null;
    const firstMarketAddr = sampleMarkets[0]?.address;
    if (firstMarketAddr) {
      for (const [lbl, k] of [
        ["delphi", keys.delphi_primary],
        ["delphi_testnet", keys.delphi_testnet],
      ]) {
        if (!k) continue;
        try {
          const ev = new EvidenceClient({ baseUrl: `${c.domain}/v1`, apiKey: k, agentId: "AdminNull" });
          const st = await ev.getEntryState(firstMarketAddr);
          entryStateSample = { keyLabel: lbl, marketAddress: firstMarketAddr, state: st.data };
          break;
        } catch {
          // continue checking next key
        }
      }
    }

    report.domains[c.name] = {
      domain: c.domain,
      marketsJson: { ok: m.ok, status: m.status, ms: m.ms, totalMarkets: marketsArr.length, topKeys: m.json && !Array.isArray(m.json) ? Object.keys(m.json) : "array", sampleMarkets },
      evidencePrimary,
      evidenceTestnet,
      entryStateSample,
    };

    // Also probe DelphiClient.listMarkets cleanly
    for (const [lbl, k] of [
      ["delphi", keys.delphi_primary],
      ["delphi_testnet", keys.delphi_testnet],
    ]) {
      if (!k || !pk) continue;
      try {
        const dc = new DelphiClient({
          network: c.name,
          apiKey: k,
          signerType: "private_key",
          privateKey: pk,
        });
        const list = await dc.listMarkets({ status: "open", limit: 5 });
        report.delphiClient[`${c.name}:${lbl}`] = {
          ok: true,
          openCount: list.markets?.length ?? 0,
          firstTitle: list.markets?.[0]?.question || list.markets?.[0]?.title || null,
          firstAddr: list.markets?.[0]?.address || null,
        };
      } catch (err) {
        report.delphiClient[`${c.name}:${lbl}`] = {
          ok: false,
          message: err?.message || String(err),
        };
      }
    }
  }

  const outPath = path.resolve(import.meta.dirname, "../probe-report.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
