import contract from "../../assets/js/basket-contract.js";

export const { resolveBenchmarkConfig, validateSnapshot, FALLBACK_SP500_LABEL } = contract;

function isPositiveFinitePrice(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function validateWeights(weights) {
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new Error("Empty weights");
  }
  const seen = new Set();
  let sum = 0;
  for (const item of weights) {
    if (!item || typeof item.symbol !== "string" || item.symbol.trim().length === 0 || seen.has(item.symbol)) {
      throw new Error("Missing or duplicate symbol");
    }
    if (typeof item.weight !== "number" || !Number.isFinite(item.weight) || item.weight <= 0) {
      throw new Error("Invalid weight");
    }
    seen.add(item.symbol);
    sum += item.weight;
  }
  if (Math.abs(sum - 1) > 1e-10) {
    throw new Error("Weights must sum to one");
  }
  return weights;
}

export function weightsFromManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error("Invalid manifest");
  }
  const denominator = manifest.weight_units_denominator;
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new Error("Invalid denominator");
  }
  if (!Array.isArray(manifest.constituents) || manifest.constituents.length !== manifest.constituent_count) {
    throw new Error("Count mismatch");
  }
  let units = 0;
  const weights = manifest.constituents.map((item) => {
    if (!Number.isSafeInteger(item.initial_weight_units) || item.initial_weight_units <= 0) {
      throw new Error("Invalid units");
    }
    units += item.initial_weight_units;
    return {
      symbol: item.symbol,
      weight: item.initial_weight_units / denominator,
    };
  });
  if (units !== denominator) {
    throw new Error("Weight units must sum to denominator");
  }
  return validateWeights(weights);
}

export function mapCanonicalToProvider(canonicalSymbols, providerSymbolMap = {}) {
  if (!Array.isArray(canonicalSymbols) || canonicalSymbols.length === 0) {
    throw new Error("canonicalSymbols must be a non-empty array");
  }
  const seenCanonical = new Set();
  const seenProvider = new Set();
  const mapping = {};
  for (const sym of canonicalSymbols) {
    if (typeof sym !== "string" || sym.trim().length === 0 || seenCanonical.has(sym)) {
      throw new Error("Missing or duplicate canonical symbol");
    }
    seenCanonical.add(sym);
    const mapped = Object.prototype.hasOwnProperty.call(providerSymbolMap, sym) ? providerSymbolMap[sym] : sym;
    if (typeof mapped !== "string" || mapped.trim().length === 0) {
      throw new Error(`Invalid mapped provider symbol for ${sym}`);
    }
    if (seenProvider.has(mapped)) {
      throw new Error(`Duplicate provider symbol target '${mapped}'`);
    }
    seenProvider.add(mapped);
    mapping[sym] = mapped;
  }
  return mapping;
}

export function mapProviderQuotesToCanonical(providerQuotes, canonicalSymbols, providerSymbolMap = {}) {
  if (!providerQuotes || typeof providerQuotes !== "object") {
    throw new Error("providerQuotes must be an object");
  }
  const mapping = mapCanonicalToProvider(canonicalSymbols, providerSymbolMap);
  const canonicalQuotes = {};
  for (const sym of canonicalSymbols) {
    const providerSym = mapping[sym];
    const quote = providerQuotes[providerSym];
    if (quote == null) {
      continue;
    }
    if (typeof quote !== "object" || quote.currency !== "USD") {
      throw new Error(`Quote for ${sym} (${providerSym}) must declare currency 'USD'`);
    }
    canonicalQuotes[sym] = { ...quote };
  }
  return canonicalQuotes;
}

function positivePrice(prices, symbol) {
  if (!prices || typeof prices !== "object") {
    throw new Error(`Missing/invalid price map for ${symbol}`);
  }
  const price = prices[symbol];
  if (!isPositiveFinitePrice(price)) {
    throw new Error(`Missing/invalid price for ${symbol}`);
  }
  return price;
}

export function buyAndHoldLevel(weights, basePrices, currentPrices) {
  validateWeights(weights);
  return (
    100 *
    weights.reduce(
      (sum, item) => sum + item.weight * (positivePrice(currentPrices, item.symbol) / positivePrice(basePrices, item.symbol)),
      0
    )
  );
}

export function benchmarkLevel(basePrice, currentPrice) {
  if (!isPositiveFinitePrice(basePrice) || !isPositiveFinitePrice(currentPrice)) {
    throw new Error("Invalid benchmark price");
  }
  return (100 * currentPrice) / basePrice;
}

export function applySplitFactors(observations, splitEvents = [], baselineTimestamp) {
  if (!Array.isArray(observations) || observations.length === 0) {
    throw new Error("observations must be a non-empty array");
  }
  if (typeof baselineTimestamp !== "string" || baselineTimestamp.length === 0) {
    throw new Error("baselineTimestamp is required");
  }

  for (const ev of splitEvents) {
    if (
      !ev ||
      typeof ev.symbol !== "string" ||
      !ev.symbol ||
      typeof ev.ex_date !== "string" ||
      !ev.ex_date ||
      typeof ev.split_ratio !== "number" ||
      !Number.isFinite(ev.split_ratio) ||
      ev.split_ratio <= 0
    ) {
      throw new Error("Invalid split event");
    }
  }

  return observations.map((obs) => {
    if (!obs || typeof obs.timestamp !== "string") {
      throw new Error("Observation missing timestamp");
    }
    if (obs.adjustment_basis === "split_adjusted" || obs.adjustment_basis === "total_return_adjusted") {
      return {
        ...obs,
        prices: { ...obs.prices },
      };
    }
    if (obs.adjustment_basis !== "raw") {
      throw new Error(`Unsupported adjustment_basis '${obs.adjustment_basis}'`);
    }

    const adjustedPrices = {};
    for (const [symbol, rawPrice] of Object.entries(obs.prices || {})) {
      if (!isPositiveFinitePrice(rawPrice)) {
        adjustedPrices[symbol] = rawPrice;
        continue;
      }
      let cumulativeFactor = 1;
      for (const ev of splitEvents) {
        if (ev.symbol === symbol && ev.ex_date > baselineTimestamp && ev.ex_date <= obs.timestamp) {
          cumulativeFactor *= ev.split_ratio;
        }
      }
      adjustedPrices[symbol] = rawPrice * cumulativeFactor;
    }

    return {
      ...obs,
      adjustment_basis: "split_adjusted",
      prices: adjustedPrices,
    };
  });
}

export function totalReturnSeries({
  weights,
  baselineTimestamp,
  baselinePrices,
  observations,
  adjustmentBasis = "split_adjusted",
  dividends = [],
}) {
  validateWeights(weights);
  if (typeof baselineTimestamp !== "string" || !baselineTimestamp) {
    throw new Error("baselineTimestamp is required");
  }
  if (!Array.isArray(observations) || observations.length === 0) {
    throw new Error("observations must be a non-empty array");
  }
  if (observations[0].timestamp !== baselineTimestamp) {
    throw new Error("First observation must match baselineTimestamp");
  }

  for (const item of weights) {
    positivePrice(baselinePrices, item.symbol);
  }

  if (adjustmentBasis === "total_return_adjusted") {
    if (Array.isArray(dividends) && dividends.length > 0) {
      throw new Error("Dividends already embedded in total_return_adjusted series; do not double count");
    }
    let prevTs = null;
    return observations.map((obs) => {
      if (!obs || typeof obs.timestamp !== "string" || (prevTs !== null && obs.timestamp <= prevTs)) {
        throw new Error("Observations must be strictly ordered");
      }
      prevTs = obs.timestamp;
      return {
        timestamp: obs.timestamp,
        level: buyAndHoldLevel(weights, baselinePrices, obs.prices),
      };
    });
  }

  if (adjustmentBasis !== "split_adjusted") {
    throw new Error(`Unsupported adjustmentBasis '${adjustmentBasis}'`);
  }

  const obsByTimestamp = new Map();
  let prevTs = null;
  for (const obs of observations) {
    if (!obs || typeof obs.timestamp !== "string" || (prevTs !== null && obs.timestamp <= prevTs)) {
      throw new Error("Observations must be strictly ordered");
    }
    prevTs = obs.timestamp;
    obsByTimestamp.set(obs.timestamp, obs);
  }

  const validSymbols = new Set(weights.map((w) => w.symbol));
  const seenDividends = new Set();
  const postBaselineDividendsByDate = new Map();

  for (const div of dividends || []) {
    if (!div || typeof div.symbol !== "string" || !validSymbols.has(div.symbol)) {
      throw new Error("Invalid dividend symbol");
    }
    if (typeof div.ex_date !== "string" || !div.ex_date) {
      throw new Error("Invalid dividend ex_date");
    }
    if (typeof div.amount_per_share !== "number" || !Number.isFinite(div.amount_per_share) || div.amount_per_share <= 0) {
      throw new Error("Invalid dividend amount_per_share");
    }
    const key = `${div.symbol}@${div.ex_date}`;
    if (seenDividends.has(key)) {
      throw new Error(`Duplicate dividend event for ${key}`);
    }
    seenDividends.add(key);

    if (div.ex_date <= baselineTimestamp) {
      continue;
    }
    if (!obsByTimestamp.has(div.ex_date)) {
      throw new Error(`Missing ex_date observation for dividend ${key}`);
    }
    if (!postBaselineDividendsByDate.has(div.ex_date)) {
      postBaselineDividendsByDate.set(div.ex_date, []);
    }
    postBaselineDividendsByDate.get(div.ex_date).push(div);
  }

  const multipliers = Object.fromEntries(weights.map((w) => [w.symbol, 1]));
  return observations.map((obs) => {
    const todaysDividends = postBaselineDividendsByDate.get(obs.timestamp) || [];
    for (const div of todaysDividends) {
      const exClose = positivePrice(obs.prices, div.symbol);
      multipliers[div.symbol] *= 1 + div.amount_per_share / exClose;
    }

    const level =
      100 *
      weights.reduce((sum, item) => {
        const currentPrice = positivePrice(obs.prices, item.symbol);
        const basePrice = positivePrice(baselinePrices, item.symbol);
        return sum + item.weight * multipliers[item.symbol] * (currentPrice / basePrice);
      }, 0);

    return {
      timestamp: obs.timestamp,
      level,
      multipliers: { ...multipliers },
    };
  });
}

export function computeComparisonSeries({
  manifest,
  benchmarksManifest,
  baselineTimestamp,
  observations,
  returnBasis = "price_return",
  priceBasis = "market_price",
  sp500IndexSource = null,
  allowHypotheticalBacktest = false,
  allowCarryForward = false,
  maxStaleSteps = 0,
}) {
  const weights = weightsFromManifest(manifest);
  if (typeof baselineTimestamp !== "string" || !baselineTimestamp) {
    throw new Error("baselineTimestamp is required");
  }
  if (!allowHypotheticalBacktest && manifest.formation_date && baselineTimestamp < manifest.formation_date) {
    throw new Error(
      `baselineTimestamp (${baselineTimestamp}) precedes formation_date (${manifest.formation_date}); pass allowHypotheticalBacktest=true for hypothetical backtests`
    );
  }

  const benchConfig = resolveBenchmarkConfig(benchmarksManifest, {
    sp500IndexSource,
    returnBasis,
    priceBasis,
  });
  const sp500Symbol = benchConfig.sp500_source.symbol;
  const expectedAdjustment = returnBasis === "total_return" ? "total_return_adjusted" : "split_adjusted";

  if (!Array.isArray(observations) || observations.length === 0) {
    throw new Error("observations must be a non-empty array");
  }
  if (observations[0].timestamp !== baselineTimestamp) {
    throw new Error("First observation timestamp must equal baselineTimestamp");
  }

  const validateObservationMetadata = (obs) => {
    if (!obs || typeof obs.timestamp !== "string" || !obs.timestamp) {
      throw new Error("Observation missing timestamp");
    }
    if (obs.currency !== "USD") {
      throw new Error(`Observation at ${obs.timestamp} must use currency USD`);
    }
    if (obs.return_basis !== returnBasis) {
      throw new Error(`Observation return_basis '${obs.return_basis}' does not match '${returnBasis}'`);
    }
    if (obs.price_basis !== priceBasis) {
      throw new Error(`Observation price_basis '${obs.price_basis}' does not match '${priceBasis}'`);
    }
    if (obs.adjustment_basis !== expectedAdjustment) {
      throw new Error(
        `Observation adjustment_basis '${obs.adjustment_basis}' incompatible with '${expectedAdjustment}' (never mix raw and adjusted quotes)`
      );
    }
    if (obs.benchmark_return_basis && typeof obs.benchmark_return_basis === "object") {
      for (const [sym, basis] of Object.entries(obs.benchmark_return_basis)) {
        if (basis !== returnBasis) {
          throw new Error(`Cross-series return_basis mismatch for benchmark ${sym}: ${basis} !== ${returnBasis}`);
        }
      }
    }
    if (!obs.benchmarks || typeof obs.benchmarks !== "object") {
      throw new Error(`Missing aligned benchmark prices at ${obs.timestamp}`);
    }
    for (const reqBench of [sp500Symbol, "SPYX", "VEGN"]) {
      if (!isPositiveFinitePrice(obs.benchmarks[reqBench])) {
        throw new Error(`Missing or invalid benchmark price for ${reqBench} at ${obs.timestamp}`);
      }
    }
  };

  const baseObs = observations[0];
  validateObservationMetadata(baseObs);

  const basePrices = {};
  for (const item of weights) {
    basePrices[item.symbol] = positivePrice(baseObs.prices, item.symbol);
  }
  const baseBench = {
    sp500: baseObs.benchmarks[sp500Symbol],
    spyx: baseObs.benchmarks.SPYX,
    vegn: baseObs.benchmarks.VEGN,
  };

  const lastValidPrice = { ...basePrices };
  const staleSteps = Object.fromEntries(weights.map((w) => [w.symbol, 0]));
  let overallStatus = "ok";
  let prevTimestamp = null;

  const seriesObservations = observations.map((obs, index) => {
    validateObservationMetadata(obs);
    if (prevTimestamp !== null && obs.timestamp <= prevTimestamp) {
      throw new Error("Observations must be strictly ascending in timestamp");
    }
    prevTimestamp = obs.timestamp;

    const benchmarks = {
      sp500: benchmarkLevel(baseBench.sp500, obs.benchmarks[sp500Symbol]),
      spyx: benchmarkLevel(baseBench.spyx, obs.benchmarks.SPYX),
      vegn: benchmarkLevel(baseBench.vegn, obs.benchmarks.VEGN),
    };

    if (index === 0) {
      return {
        timestamp: obs.timestamp,
        status: "ok",
        basket_level: 100,
        benchmarks,
        missing_symbols: [],
        stale_symbols: [],
        completeness_ratio: 1,
      };
    }

    const effectivePrices = {};
    const missingSymbols = [];
    const staleSymbols = [];
    let freshValidCount = 0;

    for (const item of weights) {
      const sym = item.symbol;
      const candidate = obs.prices ? obs.prices[sym] : undefined;
      if (isPositiveFinitePrice(candidate)) {
        effectivePrices[sym] = candidate;
        lastValidPrice[sym] = candidate;
        staleSteps[sym] = 0;
        freshValidCount += 1;
      } else if (allowCarryForward && staleSteps[sym] < maxStaleSteps) {
        staleSteps[sym] += 1;
        effectivePrices[sym] = lastValidPrice[sym];
        staleSymbols.push(sym);
      } else {
        missingSymbols.push(sym);
      }
    }

    const completenessRatio = freshValidCount / weights.length;
    if (missingSymbols.length > 0) {
      overallStatus = "degraded";
      return {
        timestamp: obs.timestamp,
        status: "degraded",
        basket_level: null,
        benchmarks,
        missing_symbols: missingSymbols,
        stale_symbols: staleSymbols,
        completeness_ratio: completenessRatio,
      };
    }

    const obsStatus = staleSymbols.length > 0 ? "stale" : "ok";
    if (obsStatus === "stale" && overallStatus === "ok") {
      overallStatus = "stale";
    }

    return {
      timestamp: obs.timestamp,
      status: obsStatus,
      basket_level: buyAndHoldLevel(weights, basePrices, effectivePrices),
      benchmarks,
      missing_symbols: [],
      stale_symbols: staleSymbols,
      completeness_ratio: completenessRatio,
    };
  });

  return {
    basket_id: manifest.basket_id,
    hypothetical_backtest: Boolean(allowHypotheticalBacktest && baselineTimestamp < manifest.formation_date),
    return_basis: returnBasis,
    price_basis: priceBasis,
    currency: "USD",
    baseline_timestamp: baselineTimestamp,
    sp500_source: benchConfig.sp500_source,
    status: overallStatus,
    observations: seriesObservations,
  };
}
