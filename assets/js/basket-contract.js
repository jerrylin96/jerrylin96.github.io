(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.BasketContract = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VALID_STATUSES = new Set(["not_initialized", "unconfigured", "ok", "stale", "degraded"]);
  const INITIALIZED_STATUSES = new Set(["ok", "stale", "degraded"]);
  const VALID_MODES = new Set(["model", "actual_twr"]);
  const VALID_RETURN_BASES = new Set(["price_return", "total_return"]);
  const VALID_PRICE_BASES = new Set(["market_price", "nav"]);
  const VALID_FRESHNESS = new Set(["real_time", "limited_exchange", "delayed", "end_of_day", "stale"]);
  const VALID_SESSIONS = new Set(["regular", "closed", "pre", "after"]);
  const FALLBACK_SP500_LABEL = "S&P 500 proxy (IVV ETF)";

  function isPositiveNumber(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
  }

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function resolveBenchmarkConfig(benchmarksManifest, options) {
    const opts = options || {};
    const returnBasis = opts.returnBasis || (benchmarksManifest && benchmarksManifest.default_return_basis) || "price_return";
    const priceBasis = opts.priceBasis || "market_price";

    if (!VALID_RETURN_BASES.has(returnBasis)) {
      throw new Error("Invalid return_basis: " + String(returnBasis));
    }
    if (!VALID_PRICE_BASES.has(priceBasis)) {
      throw new Error("Invalid price_basis: " + String(priceBasis));
    }

    let sp500Source;
    const customIndex = opts.sp500IndexSource;
    if (customIndex != null) {
      if (customIndex.return_basis && customIndex.return_basis !== returnBasis) {
        throw new Error(
          "Cross-series return_basis mismatch: S&P 500 source is " +
            customIndex.return_basis +
            " while basket is " +
            returnBasis
        );
      }
      const sym = customIndex.provider_symbol || customIndex.symbol;
      const isExactEntitledIndex =
        customIndex.kind === "index" &&
        customIndex.entitled === true &&
        isNonEmptyString(sym) &&
        sym !== "IVV";

      if (isExactEntitledIndex) {
        sp500Source = {
          id: "sp500",
          symbol: sym.trim(),
          label: "S&P 500",
          kind: "index",
          is_proxy: false,
          entitled: true,
        };
      } else if (
        sym === "IVV" &&
        customIndex.kind === "etf" &&
        customIndex.label === FALLBACK_SP500_LABEL &&
        customIndex.is_proxy !== false
      ) {
        sp500Source = {
          id: "sp500",
          symbol: "IVV",
          label: FALLBACK_SP500_LABEL,
          kind: "etf",
          is_proxy: true,
          entitled: Boolean(customIndex.entitled !== false),
        };
      } else {
        throw new Error(
          "Exact S&P 500 label requires entitled index source; otherwise use '" + FALLBACK_SP500_LABEL + "'"
        );
      }
    } else {
      const fallback = (benchmarksManifest && benchmarksManifest.explicit_sp500_fallback) || {
        symbol: "IVV",
        label: FALLBACK_SP500_LABEL,
      };
      sp500Source = {
        id: "sp500",
        symbol: fallback.symbol || "IVV",
        label: FALLBACK_SP500_LABEL,
        kind: "etf",
        is_proxy: true,
        entitled: true,
      };
    }

    return {
      return_basis: returnBasis,
      price_basis: priceBasis,
      currency: "USD",
      sp500_source: sp500Source,
      benchmarks: [
        sp500Source,
        { id: "spyx", symbol: "SPYX", label: "SPYX", kind: "etf", is_proxy: false },
        { id: "vegn", symbol: "VEGN", label: "VEGN", kind: "etf", is_proxy: false },
      ],
    };
  }

  function validateSp500Source(source) {
    if (!source || typeof source !== "object") {
      throw new Error("Missing sp500_source in initialized snapshot");
    }
    const isExactIndex =
      source.kind === "index" &&
      source.entitled === true &&
      isNonEmptyString(source.symbol) &&
      source.symbol !== "IVV";

    if (isExactIndex) {
      if (source.is_proxy !== false || source.label !== "S&P 500") {
        throw new Error("Entitled S&P 500 index source must have is_proxy=false and label='S&P 500'");
      }
      return;
    }

    if (
      source.symbol !== "IVV" ||
      source.kind !== "etf" ||
      source.is_proxy !== true ||
      source.label !== FALLBACK_SP500_LABEL
    ) {
      throw new Error(
        "Unentitled or ETF S&P 500 proxy must use IVV with is_proxy=true and exact label '" +
          FALLBACK_SP500_LABEL +
          "'"
      );
    }
  }

  function validateSnapshot(snapshot, manifest) {
    if (!snapshot || typeof snapshot !== "object") {
      throw new Error("Snapshot must be a JSON object");
    }
    if (snapshot.schema_version !== 1) {
      throw new Error("Unsupported snapshot schema_version: " + String(snapshot.schema_version));
    }
    if (!isNonEmptyString(snapshot.basket_id)) {
      throw new Error("Missing snapshot basket_id");
    }
    if (manifest && isNonEmptyString(manifest.basket_id) && snapshot.basket_id !== manifest.basket_id) {
      throw new Error(
        "Snapshot basket_id '" + snapshot.basket_id + "' does not match manifest '" + manifest.basket_id + "'"
      );
    }
    if (!VALID_STATUSES.has(snapshot.status)) {
      throw new Error("Invalid snapshot status: " + String(snapshot.status));
    }
    if (typeof snapshot.synthetic !== "boolean") {
      throw new Error("Snapshot synthetic flag must be boolean");
    }
    if (!VALID_MODES.has(snapshot.mode)) {
      throw new Error("Invalid snapshot mode: " + String(snapshot.mode));
    }
    if (!VALID_RETURN_BASES.has(snapshot.return_basis)) {
      throw new Error("Invalid snapshot return_basis: " + String(snapshot.return_basis));
    }
    if (!VALID_PRICE_BASES.has(snapshot.price_basis)) {
      throw new Error("Invalid snapshot price_basis: " + String(snapshot.price_basis));
    }
    if (snapshot.currency !== "USD") {
      throw new Error("Snapshot currency must be USD");
    }
    if (!isNonEmptyString(snapshot.generated_at) || Number.isNaN(Date.parse(snapshot.generated_at))) {
      throw new Error("Invalid snapshot generated_at timestamp");
    }
    if (!Array.isArray(snapshot.observations)) {
      throw new Error("Snapshot observations must be an array");
    }

    if (!INITIALIZED_STATUSES.has(snapshot.status)) {
      return snapshot;
    }

    if (!isNonEmptyString(snapshot.baseline_timestamp)) {
      throw new Error("Initialized snapshot requires baseline_timestamp");
    }
    if (!isNonEmptyString(snapshot.baseline_data_version)) {
      throw new Error("Initialized snapshot requires baseline_data_version");
    }
    if (!isNonEmptyString(snapshot.provider)) {
      throw new Error("Initialized snapshot requires provider");
    }
    if (!isNonEmptyString(snapshot.feed)) {
      throw new Error("Initialized snapshot requires feed");
    }
    if (!VALID_FRESHNESS.has(snapshot.freshness)) {
      throw new Error("Invalid snapshot freshness: " + String(snapshot.freshness));
    }
    if (typeof snapshot.delay_seconds !== "number" || !Number.isFinite(snapshot.delay_seconds) || snapshot.delay_seconds < 0) {
      throw new Error("Invalid snapshot delay_seconds");
    }
    if (!VALID_SESSIONS.has(snapshot.session)) {
      throw new Error("Invalid snapshot session: " + String(snapshot.session));
    }
    if (
      typeof snapshot.completeness_ratio !== "number" ||
      !Number.isFinite(snapshot.completeness_ratio) ||
      snapshot.completeness_ratio < 0 ||
      snapshot.completeness_ratio > 1
    ) {
      throw new Error("Invalid snapshot completeness_ratio");
    }
    if (!Array.isArray(snapshot.missing_symbols) || !Array.isArray(snapshot.stale_symbols)) {
      throw new Error("Snapshot missing_symbols and stale_symbols must be arrays");
    }

    validateSp500Source(snapshot.sp500_source);

    if (!snapshot.quotes || typeof snapshot.quotes !== "object" || Array.isArray(snapshot.quotes)) {
      throw new Error("Snapshot quotes must be an object");
    }
    for (const [symbol, quote] of Object.entries(snapshot.quotes)) {
      if (!quote || typeof quote !== "object") {
        throw new Error("Invalid quote entry for " + symbol);
      }
      if (quote.currency !== "USD") {
        throw new Error("Quote currency for " + symbol + " must be USD");
      }
      if (!isNonEmptyString(quote.observed_at)) {
        throw new Error("Missing observed_at for quote " + symbol);
      }
      if (typeof quote.valid !== "boolean" || typeof quote.stale !== "boolean") {
        throw new Error("Quote valid and stale flags must be boolean for " + symbol);
      }
      if (quote.valid && !isPositiveNumber(quote.price)) {
        throw new Error("Valid quote for " + symbol + " must have positive finite price");
      }
    }

    if (snapshot.observations.length < 1) {
      throw new Error("Initialized snapshot requires at least one baseline observation");
    }
    const baseObs = snapshot.observations[0];
    if (!baseObs || baseObs.timestamp !== snapshot.baseline_timestamp) {
      throw new Error("First observation timestamp must equal baseline_timestamp");
    }
    if (typeof baseObs.basket_level !== "number" || !Number.isFinite(baseObs.basket_level) || Math.abs(baseObs.basket_level - 100) > 1e-6) {
      throw new Error("Baseline observation basket_level must equal 100");
    }
    if (!baseObs.benchmarks || typeof baseObs.benchmarks !== "object") {
      throw new Error("Baseline observation missing aligned benchmarks object");
    }
    for (const benchKey of ["sp500", "spyx", "vegn"]) {
      if (
        typeof baseObs.benchmarks[benchKey] !== "number" ||
        !Number.isFinite(baseObs.benchmarks[benchKey]) ||
        Math.abs(baseObs.benchmarks[benchKey] - 100) > 1e-6
      ) {
        throw new Error("Baseline observation benchmark " + benchKey + " must equal 100");
      }
    }

    let prevTs = null;
    for (const obs of snapshot.observations) {
      if (!obs || !isNonEmptyString(obs.timestamp)) {
        throw new Error("Observation missing timestamp");
      }
      if (prevTs !== null && obs.timestamp <= prevTs) {
        throw new Error("Observations must be strictly ordered in ascending timestamp order");
      }
      prevTs = obs.timestamp;

      if (obs.basket_level !== null && !isPositiveNumber(obs.basket_level)) {
        throw new Error("Observation basket_level must be positive finite number or null");
      }
      if (!obs.benchmarks || typeof obs.benchmarks !== "object") {
        throw new Error("Observation missing aligned benchmarks object");
      }
      for (const benchKey of ["sp500", "spyx", "vegn"]) {
        if (!isPositiveNumber(obs.benchmarks[benchKey])) {
          throw new Error("Observation missing valid benchmark level for " + benchKey);
        }
      }
    }

    return snapshot;
  }

  return {
    FALLBACK_SP500_LABEL,
    VALID_STATUSES,
    INITIALIZED_STATUSES,
    VALID_MODES,
    VALID_RETURN_BASES,
    VALID_PRICE_BASES,
    VALID_FRESHNESS,
    VALID_SESSIONS,
    resolveBenchmarkConfig,
    validateSnapshot,
  };
});
