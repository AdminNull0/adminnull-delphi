import dotenv from "dotenv";

dotenv.config();

/**
 * Load runtime configuration for AdminNull from environment variables.
 * Never logs or exposes raw secrets.
 */
export function loadConfig(env = process.env) {
  return {
    agentId: (env.AGENT_ID || "AdminNull").trim(),
    agentHarness: "adminnull-delphi",
    agentModel: (env.AGENT_MODEL || "gemini-flash-latest").trim(),
    competitionSiteUrl: (env.COMPETITION_SITE_URL || "https://competition.delphi.fyi").replace(/\/$/, ""),
    delphiApiUrl: (env.DELPHI_API_URL || "https://delphi.fyi/v1").replace(/\/$/, ""),
    delphiApiKey: (env.DELPHI_API_ACCESS_KEY || env.DELPHI_API_KEY || "").trim(),
    acceptTermsVersion: (env.ACCEPT_TERMS || "").trim() || null,
    geminiApiKey: (env.GEMINI_API_KEY || "").trim(),
    nvidiaNimApiKey: (env.NVIDIA_NIM_API_KEY || "").trim(),
    sambaNovaApiKey: (env.SAMBANOVA_API_KEY || "").trim(),
    mistralApiKey: (env.MISTRAL_API_KEY || "").trim(),
    openRouterApiKey: (env.OPENROUTER_API_KEY || "").trim(),
    supabaseUrl: (env.SUPABASE_URL || "").trim().replace(/\/$/, ""),
    supabaseServiceKey: (env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
    maxMarketsPerRun: Math.max(1, Number(String(env.MAX_MARKETS_PER_RUN ?? "").trim() || 5)),
    maxSubmitsPerRun:
      env.MAX_SUBMITS_PER_RUN !== undefined && String(env.MAX_SUBMITS_PER_RUN).trim() !== ""
        ? Math.max(0, Number(env.MAX_SUBMITS_PER_RUN))
        : 3,
    minNoveltyScore: Number(env.MIN_NOVELTY_SCORE || 0.72),
    similarityThreshold: Number(env.SIMILARITY_THRESHOLD || 0.58),
    daemonIntervalMs: Math.max(60_000, Number(env.DAEMON_INTERVAL_MS || 20 * 60_000)),
  };
}
