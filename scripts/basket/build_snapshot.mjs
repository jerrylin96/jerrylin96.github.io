#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  computeComparisonSeries,
  mapCanonicalToProvider,
  mapProviderQuotesToCanonical,
  resolveBenchmarkConfig,
  validateSnapshot,
  weightsFromManifest,
} from "./performance.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProtectedPublicPath(targetPath) {
  if (!targetPath) return false;
  const resolved = path.resolve(targetPath);
  const publicAssetsDir = path.join(REPO_ROOT, "assets") + path.sep;
  const builtSiteDir = path.join(REPO_ROOT, "_site") + path.sep;
  const dataDir = path.join(REPO_ROOT, "_data") + path.sep;
  return (
    resolved.startsWith(publicAssetsDir) ||
    resolved.startsWith(builtSiteDir) ||
    resolved.startsWith(dataDir)
  );
}

function buildUninitializedSnapshot(manifest, nowIso) {
  return {
    schema_version: 1,
    basket_id: manifest.basket_id,
    status: "not_initialized",
    synthetic: false,
    mode: "model",
    return_basis: "price_return",
    price_basis: "market_price",
    currency: "USD",
    baseline_timestamp: null,
    baseline_data_version: null,
    generated_at: nowIso,
    provider: null,
    feed: null,
    freshness: null,
    delay_seconds: null,
    session: null,
    sp500_source: null,
    quotes: {},
    missing_symbols: [],
    stale_symbols: [],
    completeness_ratio: null,
    observations: [],
  };
}

function buildDemoFixtureSnapshot(manifest, benchmarksManifest, nowIso) {
  const weights = weightsFromManifest(manifest);
  const benchCfg = resolveBenchmarkConfig(benchmarksManifest);
  const t0 = "2026-12-01T21:00:00Z";
  const t1 = "2026-12-02T21:00:00Z";
  const t2 = "2026-12-03T21:00:00Z";

  const basePrices = Object.fromEntries(weights.map((w) => [w.symbol, 100]));
  const day1Prices = Object.fromEntries(
    weights.map((w, idx) => [w.symbol, idx % 3 === 0 ? 102.5 : idx % 3 === 1 ? 100.5 : 99.5])
  );
  const day2Prices = Object.fromEntries(
    weights.map((w, idx) => [w.symbol, idx % 3 === 0 ? 104.0 : idx % 3 === 1 ? 101.2 : 100.1])
  );

  const series = computeComparisonSeries({
    manifest,
    benchmarksManifest,
    baselineTimestamp: t0,
    observations: [
      {
        timestamp: t0,
        return_basis: "price_return",
        price_basis: "market_price",
        adjustment_basis: "split_adjusted",
        currency: "USD",
        prices: basePrices,
        benchmarks: { IVV: 600, SPYX: 50, VEGN: 45 },
      },
      {
        timestamp: t1,
        return_basis: "price_return",
        price_basis: "market_price",
        adjustment_basis: "split_adjusted",
        currency: "USD",
        prices: day1Prices,
        benchmarks: { IVV: 604.2, SPYX: 50.45, VEGN: 45.54 },
      },
      {
        timestamp: t2,
        return_basis: "price_return",
        price_basis: "market_price",
        adjustment_basis: "split_adjusted",
        currency: "USD",
        prices: day2Prices,
        benchmarks: { IVV: 609.0, SPYX: 50.9, VEGN: 46.08 },
      },
    ],
  });

  const quotes = Object.fromEntries(
    weights.map((w) => [
      w.symbol,
      {
        price: day2Prices[w.symbol],
        currency: "USD",
        observed_at: t2,
        valid: true,
        stale: false,
      },
    ])
  );

  return {
    schema_version: 1,
    basket_id: manifest.basket_id,
    status: "ok",
    synthetic: true,
    mode: "model",
    return_basis: "price_return",
    price_basis: "market_price",
    currency: "USD",
    baseline_timestamp: t0,
    baseline_data_version: "synthetic-demo-fixture-v1",
    generated_at: nowIso,
    provider: "offline-demo-fixture",
    feed: "synthetic_test_only",
    freshness: "end_of_day",
    delay_seconds: 0,
    session: "closed",
    sp500_source: benchCfg.sp500_source,
    quotes,
    missing_symbols: [],
    stale_symbols: [],
    completeness_ratio: 1,
    observations: series.observations.map((o) => ({
      timestamp: o.timestamp,
      basket_level: o.basket_level,
      benchmarks: o.benchmarks,
    })),
  };
}

async function fetchBatchWithBoundedRetry({
  endpoint,
  apiKey,
  providerSymbols,
  fetchImpl,
  sleepImpl,
  maxRetries,
}) {
  const url = new URL(endpoint);
  url.searchParams.set("symbols", providerSymbols.join(","));

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    });

    if (res.ok) {
      const payload = await res.json();
      if (!payload || typeof payload.quotes !== "object") {
        throw new Error("Upstream provider payload missing quotes object");
      }
      return payload.quotes;
    }

    if (res.status === 429 && attempt < maxRetries) {
      const retryHeader = res.headers && typeof res.headers.get === "function" ? res.headers.get("retry-after") : null;
      const parsedSeconds = retryHeader !== null ? Number(retryHeader) : 1;
      const boundedSeconds = Number.isFinite(parsedSeconds) && parsedSeconds >= 0 ? Math.min(parsedSeconds, 60) : 1;
      await sleepImpl(boundedSeconds * 1000);
      continue;
    }

    throw new Error(`Upstream market-data HTTP error ${res.status}`);
  }

  throw new Error("Exhausted market-data retry budget");
}

function markPreviousSnapshotStale(previousSnapshot, nowIso, reason) {
  return {
    ...previousSnapshot,
    status: "stale",
    freshness: "stale",
    generated_at: nowIso,
    error_reason: reason,
  };
}

export async function buildSnapshot({
  manifest,
  benchmarksManifest,
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleepImpl = defaultSleep,
  previousSnapshot = null,
  outputPath = null,
  demoFixture = false,
  providerConfig = {},
}) {
  const nowIso = providerConfig.nowIso || new Date().toISOString();

  if (demoFixture) {
    if (isProtectedPublicPath(outputPath)) {
      throw new Error(
        `Refusing to write synthetic demo fixture snapshot to protected public path: ${outputPath}`
      );
    }
    const demo = validateSnapshot(buildDemoFixtureSnapshot(manifest, benchmarksManifest, nowIso), manifest);
    if (outputPath) {
      fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
      fs.writeFileSync(outputPath, JSON.stringify(demo, null, 2) + "\n", "utf8");
    }
    return demo;
  }

  const providerName = env.MARKET_DATA_PROVIDER;
  const apiKey = env.MARKET_DATA_API_KEY;
  const endpoint = env.MARKET_DATA_ENDPOINT;
  const publicEntitled = env.MARKET_DATA_PUBLIC_DISPLAY_ENTITLED === "true";

  if (!providerName || !apiKey || !endpoint || !publicEntitled) {
    const fallback =
      previousSnapshot && ["ok", "stale", "degraded"].includes(previousSnapshot.status)
        ? validateSnapshot(
            markPreviousSnapshotStale(
              previousSnapshot,
              nowIso,
              "Missing market-data credentials or public-display entitlement"
            ),
            manifest
          )
        : validateSnapshot(buildUninitializedSnapshot(manifest, nowIso), manifest);

    if (outputPath) {
      fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
      fs.writeFileSync(outputPath, JSON.stringify(fallback, null, 2) + "\n", "utf8");
    }
    return fallback;
  }

  const weights = weightsFromManifest(manifest);
  const returnBasis = providerConfig.returnBasis || "price_return";
  const priceBasis = providerConfig.priceBasis || "market_price";
  const benchCfg = resolveBenchmarkConfig(benchmarksManifest, {
    sp500IndexSource: providerConfig.sp500IndexSource || null,
    returnBasis,
    priceBasis,
  });

  const canonicalConstituents = weights.map((w) => w.symbol);
  const benchmarkSymbols = [benchCfg.sp500_source.symbol, "SPYX", "VEGN"];
  const allCanonical = [...canonicalConstituents, ...benchmarkSymbols];
  const providerSymbolMap = providerConfig.providerSymbolMap || {};
  const canonicalToProvider = mapCanonicalToProvider(allCanonical, providerSymbolMap);
  const allProviderSymbols = allCanonical.map((sym) => canonicalToProvider[sym]);

  const batchSize = Math.max(1, Number(providerConfig.batchSize) || 100);
  const maxRetries = providerConfig.maxRetries !== undefined ? Number(providerConfig.maxRetries) : 2;

  try {
    const aggregatedProviderQuotes = {};
    for (let i = 0; i < allProviderSymbols.length; i += batchSize) {
      const batch = allProviderSymbols.slice(i, i + batchSize);
      const batchQuotes = await fetchBatchWithBoundedRetry({
        endpoint,
        apiKey,
        providerSymbols: batch,
        fetchImpl,
        sleepImpl,
        maxRetries,
      });
      Object.assign(aggregatedProviderQuotes, batchQuotes);
    }

    const canonicalQuotes = mapProviderQuotesToCanonical(
      aggregatedProviderQuotes,
      allCanonical,
      providerSymbolMap
    );

    const baselineTimestamp = providerConfig.baselineTimestamp;
    const baselinePrices = providerConfig.baselinePrices;
    if (!baselineTimestamp || !baselinePrices) {
      const uninit = validateSnapshot(buildUninitializedSnapshot(manifest, nowIso), manifest);
      if (outputPath) {
        fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
        fs.writeFileSync(outputPath, JSON.stringify(uninit, null, 2) + "\n", "utf8");
      }
      return uninit;
    }

    const obsTimestamp = providerConfig.observationTimestamp || nowIso;
    const currentConstituentPrices = {};
    const standardizedQuotes = {};
    for (const sym of canonicalConstituents) {
      const q = canonicalQuotes[sym];
      const valid = Boolean(q && typeof q.price === "number" && Number.isFinite(q.price) && q.price > 0);
      if (valid) {
        currentConstituentPrices[sym] = q.price;
      }
      standardizedQuotes[sym] = {
        price: valid ? q.price : null,
        currency: "USD",
        observed_at: (q && q.observed_at) || obsTimestamp,
        valid,
        stale: false,
      };
    }

    const currentBenchmarks = {};
    for (const bSym of benchmarkSymbols) {
      const q = canonicalQuotes[bSym];
      if (q && typeof q.price === "number" && Number.isFinite(q.price) && q.price > 0) {
        currentBenchmarks[bSym] = q.price;
      }
    }

    const baseConstituents = Object.fromEntries(
      canonicalConstituents.map((sym) => [sym, baselinePrices[sym]])
    );
    const baseBenchmarks = Object.fromEntries(
      benchmarkSymbols.map((sym) => [sym, baselinePrices[sym]])
    );
    const expectedAdj = returnBasis === "total_return" ? "total_return_adjusted" : "split_adjusted";

    const computed = computeComparisonSeries({
      manifest,
      benchmarksManifest,
      baselineTimestamp,
      returnBasis,
      priceBasis,
      sp500IndexSource: providerConfig.sp500IndexSource || null,
      allowCarryForward: Boolean(providerConfig.allowCarryForward),
      maxStaleSteps: Number(providerConfig.maxStaleSteps) || 0,
      observations: [
        {
          timestamp: baselineTimestamp,
          return_basis: returnBasis,
          price_basis: priceBasis,
          adjustment_basis: expectedAdj,
          currency: "USD",
          prices: baseConstituents,
          benchmarks: baseBenchmarks,
        },
        {
          timestamp: obsTimestamp,
          return_basis: returnBasis,
          price_basis: priceBasis,
          adjustment_basis: expectedAdj,
          currency: "USD",
          prices: currentConstituentPrices,
          benchmarks: currentBenchmarks,
        },
      ],
    });

    const latestObs = computed.observations.at(-1);
    const snapshot = validateSnapshot(
      {
        schema_version: 1,
        basket_id: manifest.basket_id,
        status: computed.status,
        synthetic: false,
        mode: "model",
        return_basis: returnBasis,
        price_basis: priceBasis,
        currency: "USD",
        baseline_timestamp: baselineTimestamp,
        baseline_data_version: providerConfig.baselineDataVersion || "v1",
        generated_at: nowIso,
        provider: providerName,
        feed: providerConfig.feed || "default_feed",
        freshness: computed.status === "stale" ? "stale" : providerConfig.freshness || "delayed",
        delay_seconds: Number(providerConfig.delaySeconds) || 0,
        session: providerConfig.session || "closed",
        sp500_source: computed.sp500_source,
        quotes: standardizedQuotes,
        missing_symbols: latestObs.missing_symbols,
        stale_symbols: latestObs.stale_symbols,
        completeness_ratio: latestObs.completeness_ratio,
        observations: computed.observations.map((o) => ({
          timestamp: o.timestamp,
          basket_level: o.basket_level,
          benchmarks: o.benchmarks,
        })),
      },
      manifest
    );

    if (outputPath) {
      fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
      fs.writeFileSync(outputPath, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
    }
    return snapshot;
  } catch (err) {
    if (previousSnapshot && ["ok", "stale", "degraded"].includes(previousSnapshot.status)) {
      const stale = validateSnapshot(
        markPreviousSnapshotStale(previousSnapshot, nowIso, String(err.message || err)),
        manifest
      );
      if (outputPath) {
        fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
        fs.writeFileSync(outputPath, JSON.stringify(stale, null, 2) + "\n", "utf8");
      }
      return stale;
    }
    throw err;
  }
}

async function runCli() {
  const args = process.argv.slice(2);
  const demoFixture = args.includes("--demo-fixture");
  const outIdx = args.indexOf("--out");
  const outputPath =
    outIdx !== -1 && args[outIdx + 1]
      ? args[outIdx + 1]
      : path.join(REPO_ROOT, "assets/data/basket/snapshot.json");

  const manifest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "_data/basket/basket.json"), "utf8")
  );
  const benchmarksManifest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "_data/basket/benchmarks.json"), "utf8")
  );
  let previousSnapshot = null;
  if (fs.existsSync(outputPath)) {
    try {
      previousSnapshot = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    } catch {
      previousSnapshot = null;
    }
  }

  const snap = await buildSnapshot({
    manifest,
    benchmarksManifest,
    previousSnapshot,
    outputPath,
    demoFixture,
  });
  console.log(`Snapshot generated (${snap.status}) -> ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
