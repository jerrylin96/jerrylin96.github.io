// Offline actual-portfolio Time-Weighted Return (TWR) calculator for private fill ledgers.
// Never place trades, never accept unconfirmed/queued orders, and never emit PII/balances.

function isPositiveFinite(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function computeActualPortfolioTwr({
  basketId,
  ledgerEvents,
  valuations,
  baselineTimestamp = null,
}) {
  if (typeof basketId !== "string" || !basketId.trim()) {
    throw new Error("basketId is required");
  }
  if (!Array.isArray(ledgerEvents) || ledgerEvents.length === 0) {
    throw new Error(
      "Confirmed fill and cash-flow event ledger is required; static position snapshots cannot reconstruct historical TWR"
    );
  }
  if (!Array.isArray(valuations) || valuations.length === 0) {
    throw new Error("Valuation price history is required");
  }

  const sortedValuations = [...valuations].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const valuationByTs = new Map();
  let prevValTs = null;
  for (const val of sortedValuations) {
    if (!val || typeof val.timestamp !== "string" || !val.timestamp) {
      throw new Error("Valuation missing timestamp");
    }
    if (prevValTs !== null && val.timestamp <= prevValTs) {
      throw new Error("Valuations must have strictly ascending timestamps");
    }
    prevValTs = val.timestamp;
    valuationByTs.set(val.timestamp, val.prices || {});
  }

  // Validate and sort ledger events stably (internal events before external flows at identical timestamp unless deposit precedes buy)
  const typePriority = {
    deposit: 0,
    buy: 1,
    sell: 2,
    dividend: 3,
    interest: 4,
    fee: 5,
    withdrawal: 6,
  };

  const normalizedEvents = ledgerEvents.map((ev, index) => {
    if (!ev || typeof ev.timestamp !== "string" || !ev.timestamp) {
      throw new Error("Ledger event missing timestamp");
    }
    if (!Object.prototype.hasOwnProperty.call(typePriority, ev.type)) {
      throw new Error(`Unsupported ledger event type '${ev.type}'`);
    }
    if (ev.type === "buy" || ev.type === "sell") {
      if (ev.status !== "filled") {
        throw new Error(
          `Cannot include unconfirmed or '${ev.status || "missing"}' order in actual-portfolio TWR; only status='filled' is permitted`
        );
      }
      if (typeof ev.symbol !== "string" || !ev.symbol.trim()) {
        throw new Error("Trade fill missing symbol");
      }
      if (!isPositiveFinite(ev.quantity) || !isPositiveFinite(ev.price) || !isNonNegativeFinite(ev.fees ?? 0)) {
        throw new Error(`Invalid fill quantity/price/fees for ${ev.symbol}`);
      }
    } else if (ev.type === "deposit" || ev.type === "withdrawal" || ev.type === "dividend") {
      if (!isPositiveFinite(ev.amount)) {
        throw new Error(`${ev.type} event requires positive amount`);
      }
    } else if (ev.type === "interest" || ev.type === "fee") {
      if (!isNonNegativeFinite(ev.amount)) {
        throw new Error(`${ev.type} event requires non-negative amount`);
      }
    }
    return { ...ev, _idx: index };
  });

  normalizedEvents.sort((a, b) => {
    const cmp = a.timestamp.localeCompare(b.timestamp);
    if (cmp !== 0) return cmp;
    const pCmp = typePriority[a.type] - typePriority[b.type];
    return pCmp !== 0 ? pCmp : a._idx - b._idx;
  });

  const t0 = baselineTimestamp || sortedValuations[0].timestamp;
  if (!valuationByTs.has(t0)) {
    throw new Error(`Missing valuation prices at baseline timestamp ${t0}`);
  }

  // Detect staged-fill cash drag interval (confirmed buys across multiple timestamps on/after initial funding)
  const firstDeposit = normalizedEvents.find((e) => e.type === "deposit");
  const initialWindowDate = (firstDeposit ? firstDeposit.timestamp : t0).slice(0, 10);
  const initialBuyTimestamps = new Set(
    normalizedEvents
      .filter((e) => e.type === "buy" && e.timestamp.slice(0, 10) === initialWindowDate)
      .map((e) => e.timestamp)
  );
  const partialCashInterval =
    initialBuyTimestamps.size > 1 ||
    Boolean(firstDeposit && normalizedEvents.some((e) => e.type === "buy" && e.timestamp > t0));

  let cash = 0;
  const shares = new Map();

  const applyInternalEvent = (ev) => {
    if (ev.type === "buy") {
      const cost = ev.quantity * ev.price + (ev.fees ?? 0);
      cash -= cost;
      shares.set(ev.symbol, (shares.get(ev.symbol) || 0) + ev.quantity);
    } else if (ev.type === "sell") {
      const currentQty = shares.get(ev.symbol) || 0;
      if (currentQty + 1e-12 < ev.quantity) {
        throw new Error(`Sell quantity exceeds held shares for ${ev.symbol}`);
      }
      const proceeds = ev.quantity * ev.price - (ev.fees ?? 0);
      cash += proceeds;
      const nextQty = currentQty - ev.quantity;
      if (nextQty <= 1e-12) {
        shares.delete(ev.symbol);
      } else {
        shares.set(ev.symbol, nextQty);
      }
    } else if (ev.type === "dividend" || ev.type === "interest") {
      cash += ev.amount;
    } else if (ev.type === "fee") {
      cash -= ev.amount;
    }
  };

  const computePortfolioValue = (prices, tsLabel) => {
    let total = cash;
    for (const [sym, qty] of shares.entries()) {
      if (qty <= 0) continue;
      const p = prices ? prices[sym] : undefined;
      if (!isPositiveFinite(p)) {
        throw new Error(`Missing positive valuation price for held symbol ${sym} at ${tsLabel}`);
      }
      total += qty * p;
    }
    return total;
  };

  // Apply all events up to and including t0
  let eventCursor = 0;
  let sawFilledPosition = false;
  while (eventCursor < normalizedEvents.length && normalizedEvents[eventCursor].timestamp <= t0) {
    const ev = normalizedEvents[eventCursor];
    if (ev.type === "deposit") {
      cash += ev.amount;
    } else if (ev.type === "withdrawal") {
      cash -= ev.amount;
    } else {
      if (ev.type === "buy") sawFilledPosition = true;
      applyInternalEvent(ev);
    }
    eventCursor += 1;
  }

  if (!sawFilledPosition) {
    throw new Error("Actual-portfolio TWR baseline requires at least one confirmed filled position at or before t0");
  }

  let subperiodStartValue = computePortfolioValue(valuationByTs.get(t0), t0);
  if (!(subperiodStartValue > 0)) {
    throw new Error("Initial portfolio value V_{0,start} must be strictly positive");
  }

  let cumulativeFactor = 1.0;
  const sanitizedObservations = [];

  for (const val of sortedValuations) {
    if (val.timestamp < t0) {
      continue;
    }
    if (val.timestamp === t0) {
      sanitizedObservations.push({
        timestamp: t0,
        level: 100,
      });
      continue;
    }

    // Advance events strictly up to val.timestamp, splitting sub-periods on external deposits/withdrawals
    while (eventCursor < normalizedEvents.length && normalizedEvents[eventCursor].timestamp <= val.timestamp) {
      const ev = normalizedEvents[eventCursor];
      if (ev.type === "deposit" || ev.type === "withdrawal") {
        const flowPrices = valuationByTs.get(ev.timestamp);
        if (!flowPrices) {
          throw new Error(
            `External ${ev.type} at ${ev.timestamp} requires a matching valuation snapshot to split sub-period TWR accurately`
          );
        }
        const preFlowValue = computePortfolioValue(flowPrices, ev.timestamp);
        if (!(preFlowValue > 0)) {
          throw new Error(`Portfolio value before external ${ev.type} at ${ev.timestamp} must be positive`);
        }
        cumulativeFactor *= preFlowValue / subperiodStartValue;

        const signedFlow = ev.type === "deposit" ? ev.amount : -ev.amount;
        cash += signedFlow;
        subperiodStartValue = preFlowValue + signedFlow;
        if (!(subperiodStartValue > 0)) {
          throw new Error(`Portfolio start value V_{k,start} <= 0 after ${ev.type} at ${ev.timestamp}`);
        }
      } else {
        applyInternalEvent(ev);
      }
      eventCursor += 1;
    }

    const endValue = computePortfolioValue(val.prices, val.timestamp);
    if (!(endValue > 0)) {
      throw new Error(`Portfolio valuation <= 0 at ${val.timestamp}`);
    }
    const currentLevel = 100 * cumulativeFactor * (endValue / subperiodStartValue);
    sanitizedObservations.push({
      timestamp: val.timestamp,
      level: currentLevel,
    });
  }

  return {
    schema_version: 1,
    basket_id: basketId,
    mode: "actual_twr",
    income_treatment: "retained_in_cash",
    partial_cash_interval: partialCashInterval,
    baseline_timestamp: t0,
    observations: sanitizedObservations,
  };
}
