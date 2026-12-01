import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const EXPECTED_HASHES = {
  basket: "251dd419c5303e15323c84d7f4d26a50dd1f3df3b9678fcfe67d52449c4fae8d",
  screening: "a7f9455e2126be08c1938e9e39cae85c614bf400990b9a840632b4683646447d",
  benchmarks: "bfcc97bb0202c331c263d1ed4c7dcc3b4dc8d6ac60376593b79b10cc472449cb",
  buyAndHoldFixture: "e0d24abbf42672d2949d747fdeb6257b1fb1b31165e45d9aa1e0d2ce780abc4a",
};

function resolveWorktreeFile(relPath) {
  const absPath = path.join(ROOT, relPath);
  if (!fs.existsSync(absPath)) {
    assert.fail(`Missing expected repository file: ${relPath}`);
  }
  return absPath;
}

function readTextRequired(relPath) {
  return fs.readFileSync(resolveWorktreeFile(relPath), "utf8");
}

function readJsonRequired(relPath) {
  return JSON.parse(readTextRequired(relPath));
}

function sha256Required(relPath) {
  const buf = fs.readFileSync(resolveWorktreeFile(relPath));
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function loadModule(relPath) {
  const absPath = resolveWorktreeFile(relPath);
  const mod = await import(pathToFileURL(absPath).href);
  return mod.default ?? mod;
}

function relativeLuminance([r, g, b]) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixSrgb(fg, percentageFg, bg) {
  const w = percentageFg / 100;
  return [
    Math.round(fg[0] * w + bg[0] * (1 - w)),
    Math.round(fg[1] * w + bg[1] * (1 - w)),
    Math.round(fg[2] * w + bg[2] * (1 - w)),
  ];
}

function parseRgbTuple(cssValue) {
  const m = cssValue.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
  assert.ok(m, `Expected rgb(r, g, b) value, got: ${cssValue}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parseConfigThemeRgb(configYml, key) {
  const m = configYml.match(new RegExp(`^\\s*${key}\\s*:\\s*\\[\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\]`, "m"));
  assert.ok(m, `Expected theme.${key} RGB array in _config.yml`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

// --- Minimal Deterministic DOM Harness for Unit Tests -----------------------

class MockElement {
  constructor(tagName, namespaceURI = null) {
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
    this.attributes = new Map();
    this.dataset = {};
    this.children = [];
    this.parentNode = null;
    this._textContent = "";
    this.hidden = false;
    this.value = "";
    this.listeners = new Map();
    this.classList = new Set();
  }

  set id(val) {
    this.setAttribute("id", val);
  }

  get id() {
    return this.getAttribute("id") || "";
  }

  set className(val) {
    this.setAttribute("class", val);
    this.classList = new Set(String(val).split(/\s+/).filter(Boolean));
  }

  get className() {
    return this.getAttribute("class") || "";
  }

  set textContent(val) {
    this._textContent = String(val ?? "");
    this.children = [];
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join("");
  }

  set innerHTML(_val) {
    throw new Error("innerHTML assignment is prohibited by XSS-safe DOM spec");
  }

  setAttribute(name, value) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "hidden") this.hidden = true;
    if (name === "class") {
      this.classList = new Set(str.split(/\s+/).filter(Boolean));
    }
    if (name.startsWith("data-")) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
  }

  appendChild(child) {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx !== -1) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes) {
    this.children = [];
    this._textContent = "";
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  dispatch(type, eventInit = {}) {
    const handlers = this.listeners.get(type) || [];
    const event = { target: this, currentTarget: this, preventDefault() {}, ...eventInit };
    for (const fn of handlers) fn(event);
  }

  matches(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return this.classList.has(selector.slice(1));
    const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, attr, expected] = attrMatch;
      if (!this.attributes.has(attr)) return false;
      return expected === undefined ? true : this.getAttribute(attr) === expected;
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

class MockDocument {
  constructor() {
    this.body = new MockElement("body");
  }

  createElement(tag) {
    return new MockElement(tag);
  }

  createElementNS(ns, tag) {
    return new MockElement(tag, ns);
  }

  querySelector(sel) {
    return this.body.querySelector(sel);
  }

  querySelectorAll(sel) {
    return this.body.querySelectorAll(sel);
  }
}

function buildDashboardDom(
  constituents,
  exclusions = [],
  snapshotUrl = "/assets/data/basket/snapshot.json",
  basketId = "screened-us-large-cap-2026-11-30-v1"
) {
  const doc = new MockDocument();
  const root = doc.createElement("div");
  root.setAttribute("data-basket-root", "true");
  root.setAttribute("data-basket-id", basketId);
  root.setAttribute("data-snapshot-url", snapshotUrl);
  doc.body.appendChild(root);

  const perf = doc.createElement("section");
  perf.id = "basket-performance";
  perf.setAttribute("hidden", "");
  perf.hidden = true;
  root.appendChild(perf);

  const searchInput = doc.createElement("input");
  searchInput.setAttribute("data-basket-search", "true");
  root.appendChild(searchInput);

  const sortSelect = doc.createElement("select");
  sortSelect.setAttribute("data-basket-sort", "true");
  sortSelect.value = "weight-desc";
  root.appendChild(sortSelect);

  const sectorWrap = doc.createElement("div");
  sectorWrap.setAttribute("data-basket-sectors", "true");
  const sectors = ["All", ...Array.from(new Set(constituents.map((c) => c.sector))).sort()];
  for (const sector of sectors) {
    const btn = doc.createElement("button");
    btn.setAttribute("data-sector-filter", sector);
    btn.setAttribute("aria-pressed", sector === "All" ? "true" : "false");
    btn.textContent = sector;
    sectorWrap.appendChild(btn);
  }
  root.appendChild(sectorWrap);

  const statusEl = doc.createElement("p");
  statusEl.setAttribute("data-basket-count", "true");
  root.appendChild(statusEl);

  const tbody = doc.createElement("tbody");
  tbody.setAttribute("data-basket-tbody", "true");
  constituents.forEach((item, index) => {
    const tr = doc.createElement("tr");
    tr.setAttribute("data-symbol", item.symbol);
    tr.setAttribute("data-name", item.name);
    tr.setAttribute("data-sector", item.sector);
    tr.setAttribute("data-weight-units", String(item.initial_weight_units));
    tr.setAttribute("data-rank", String(index));
    const tdSym = doc.createElement("td");
    tdSym.textContent = item.symbol;
    const tdName = doc.createElement("td");
    tdName.textContent = item.name;
    const tdSec = doc.createElement("td");
    tdSec.textContent = item.sector;
    const tdWt = doc.createElement("td");
    tdWt.textContent = `${(item.initial_weight_units / 1000).toFixed(3)}%`;
    tr.appendChild(tdSym);
    tr.appendChild(tdName);
    tr.appendChild(tdSec);
    tr.appendChild(tdWt);
    tbody.appendChild(tr);
  });
  root.appendChild(tbody);

  const exclSearch = doc.createElement("input");
  exclSearch.setAttribute("data-exclusions-search", "true");
  root.appendChild(exclSearch);

  const exclCount = doc.createElement("p");
  exclCount.setAttribute("data-exclusions-count", "true");
  root.appendChild(exclCount);

  const exclTbody = doc.createElement("tbody");
  exclTbody.setAttribute("data-exclusions-tbody", "true");
  exclusions.forEach((ex) => {
    const tr = doc.createElement("tr");
    tr.setAttribute("data-excl-symbol", ex.symbol);
    tr.setAttribute("data-excl-name", ex.name);
    tr.setAttribute("data-excl-reason", ex.reason);
    exclTbody.appendChild(tr);
  });
  root.appendChild(exclTbody);

  return { doc, root, perf, searchInput, sortSelect, sectorWrap, statusEl, tbody, exclSearch, exclCount, exclTbody };
}

// ============================================================================
// SLICE 1: Privacy Exclusion Guardrails & Public Basket Manifests
// ============================================================================

test("[slice-1] .gitignore and _config.yml exclude private screened-sp500 and .private directories", () => {
  const gitignore = readTextRequired(".gitignore");
  const gitignoreLines = gitignore.split(/\r?\n/).map((s) => s.trim());
  assert.ok(
    gitignoreLines.includes("screened-sp500/") || gitignoreLines.includes("screened-sp500"),
    "Expected .gitignore to ignore screened-sp500/"
  );
  assert.ok(
    gitignoreLines.includes(".private/") || gitignoreLines.includes(".private"),
    "Expected .gitignore to ignore .private/"
  );

  const configYml = readTextRequired("_config.yml");
  const excludeBlockMatch = configYml.match(/^exclude:\s*\n((?:[ \t]+-[ \t]+.+\n?)+)/m);
  assert.ok(excludeBlockMatch, "Expected exclude: list in _config.yml");
  const excludedEntries = excludeBlockMatch[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*-\s*/, "").replace(/#.*$/, "").trim())
    .filter(Boolean);

  for (const required of ["screened-sp500", ".private", "scripts"]) {
    assert.ok(
      excludedEntries.includes(required),
      `Expected _config.yml exclude list to contain '${required}', got: ${excludedEntries.join(", ")}`
    );
  }

  const tracked = execFileSync("git", ["-C", ROOT, "ls-files"], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean);
  for (const file of tracked) {
    assert.ok(!file.startsWith("screened-sp500/"), `Forbidden tracked path under screened-sp500/: ${file}`);
    assert.ok(!file.startsWith(".private/"), `Forbidden tracked path under .private/: ${file}`);
    assert.ok(!file.includes("trading-records"), `Forbidden trading-records file tracked: ${file}`);
    assert.ok(!file.endsWith(".zip"), `Unexpected archive tracked in repo: ${file}`);
  }
});

test("[slice-1] _data/basket/basket.json matches canonical SHA-256 and 274-stock schema", () => {
  assert.equal(sha256Required("_data/basket/basket.json"), EXPECTED_HASHES.basket);
  const basket = readJsonRequired("_data/basket/basket.json");
  assert.equal(basket.schema_version, 1);
  assert.equal(basket.basket_id, "screened-us-large-cap-2026-11-30-v1");
  assert.equal(basket.formation_date, "2026-11-30");
  assert.equal(basket.reference_holdings_date, "2026-11-27");
  assert.equal(basket.constituent_count, 274);
  assert.equal(basket.constituents.length, 274);
  assert.equal(basket.weight_units_denominator, 100000);
  assert.equal(basket.baseline_status, "not_initialized");
  assert.equal(basket.performance_baseline, null);

  const unitSum = basket.constituents.reduce((acc, item) => acc + item.initial_weight_units, 0);
  assert.equal(unitSum, 100000);
});

test("[slice-1] _data/basket/screening.json matches canonical SHA-256, exclusions, and HOLX/SKYD WS lines", () => {
  assert.equal(sha256Required("_data/basket/screening.json"), EXPECTED_HASHES.screening);
  const screening = readJsonRequired("_data/basket/screening.json");
  assert.equal(screening.basket_id, "screened-us-large-cap-2026-11-30-v1");
  assert.equal(screening.requested_exclusions.length, 4);
  assert.equal(screening.eligible_common_stock_lines, 399);
  assert.equal(screening.selected_stock_lines, 274);
  assert.equal(screening.exclusions.length, 106);
  assert.equal(screening.eligible_but_omitted.length, 125);

  const excludedSymbols = new Set(screening.exclusions.map((x) => x.symbol));
  assert.ok(excludedSymbols.has("HOLX"), "Expected HOLX residual line in exclusions");
  assert.ok(excludedSymbols.has("SKYD WS"), "Expected SKYD WS warrant line in exclusions");
});

// ============================================================================
// SLICE 2: Shared Contract, Buy-and-Hold Engine, Corporate Actions & Snapshot
// ============================================================================

test("[slice-2] benchmarks.json and buy-and-hold.json match canonical SHA-256 digests", () => {
  assert.equal(sha256Required("_data/basket/benchmarks.json"), EXPECTED_HASHES.benchmarks);
  assert.equal(
    sha256Required("scripts/basket/fixtures/buy-and-hold.json"),
    EXPECTED_HASHES.buyAndHoldFixture
  );
});

test("[slice-2] weightsFromManifest and validateWeights enforce exact unit sum and reject invalid inputs", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const basket = readJsonRequired("_data/basket/basket.json");
  const weights = perf.weightsFromManifest(basket);
  assert.equal(weights.length, 274);
  const sum = weights.reduce((acc, w) => acc + w.weight, 0);
  assert.ok(Math.abs(sum - 1) <= 1e-12);

  // Manifest-level integer & count guards
  assert.throws(
    () =>
      perf.weightsFromManifest({
        ...basket,
        weight_units_denominator: 0,
      }),
    /denominator/i
  );
  assert.throws(
    () =>
      perf.weightsFromManifest({
        ...basket,
        constituent_count: 273,
      }),
    /Count mismatch/i
  );
  assert.throws(
    () =>
      perf.weightsFromManifest({
        ...basket,
        constituents: [
          { ...basket.constituents[0], initial_weight_units: 9876.5 },
          { ...basket.constituents[1], initial_weight_units: 6909.5 },
          ...basket.constituents.slice(2),
        ],
      }),
    /Invalid units|integer/i
  );
  assert.throws(
    () =>
      perf.weightsFromManifest({
        ...basket,
        constituents: [
          { ...basket.constituents[0], initial_weight_units: 9876 },
          ...basket.constituents.slice(1),
        ],
      }),
    /sum to denominator/i
  );

  assert.throws(() => perf.validateWeights([]), /Empty/i);
  assert.throws(
    () => perf.validateWeights([{ symbol: "A", weight: 0.5 }, { symbol: "A", weight: 0.5 }]),
    /duplicate/i
  );
  assert.throws(() => perf.validateWeights([{ symbol: "", weight: 1 }]), /Missing/i);
  assert.throws(() => perf.validateWeights([{ symbol: "A", weight: 0 }]), /Invalid weight/i);
  assert.throws(() => perf.validateWeights([{ symbol: "A", weight: -0.2 }, { symbol: "B", weight: 1.2 }]), /Invalid weight/i);
  assert.throws(() => perf.validateWeights([{ symbol: "A", weight: Number.NaN }]), /Invalid weight/i);
  assert.throws(() => perf.validateWeights([{ symbol: "A", weight: 0.99 }]), /sum to one/i);
});

test("[slice-2] providerSymbolMap translates canonical symbols without mutating manifest and enforces USD", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const canonical = ["AAPL", "BRK.B", "GOOGL"];
  const snapshotCopy = [...canonical];
  const mapped = perf.mapCanonicalToProvider(canonical, { "BRK.B": "BRK-B" });
  assert.deepEqual(canonical, snapshotCopy, "Canonical symbol list must not be mutated");
  assert.deepEqual(mapped, { AAPL: "AAPL", "BRK.B": "BRK-B", GOOGL: "GOOGL" });

  assert.throws(
    () => perf.mapCanonicalToProvider(["GOOGL", "GOOG"], { GOOGL: "GOOG" }),
    /duplicate/i
  );

  const canonicalQuotes = perf.mapProviderQuotesToCanonical(
    {
      AAPL: { price: 230.5, currency: "USD", observed_at: "2026-12-01T21:00:00Z" },
      "BRK-B": { price: 480.25, currency: "USD", observed_at: "2026-12-01T21:00:00Z" },
      GOOGL: { price: 185.0, currency: "USD", observed_at: "2026-12-01T21:00:00Z" },
    },
    canonical,
    { "BRK.B": "BRK-B" }
  );
  assert.equal(canonicalQuotes["BRK.B"].price, 480.25);

  assert.throws(
    () =>
      perf.mapProviderQuotesToCanonical(
        { AAPL: { price: 230.5, currency: "EUR", observed_at: "2026-12-01T21:00:00Z" } },
        ["AAPL"],
        {}
      ),
    /USD|currency/i
  );
});

test("[slice-2] buyAndHoldLevel and benchmarkLevel match flat baseline and diverge from daily rebalancing", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const basket = readJsonRequired("_data/basket/basket.json");
  const weights = perf.weightsFromManifest(basket);
  const flatPrices = Object.fromEntries(weights.map((x) => [x.symbol, 100]));
  assert.ok(Math.abs(perf.buyAndHoldLevel(weights, flatPrices, flatPrices) - 100) < 1e-10);

  const fixture = readJsonRequired("scripts/basket/fixtures/buy-and-hold.json");
  const levels = fixture.observations.map((obs) =>
    perf.buyAndHoldLevel(fixture.weights, fixture.base_prices, obs.prices)
  );
  assert.deepEqual(
    levels.map((v) => Number(v.toFixed(10))),
    [100, 150, 100]
  );
  assert.notEqual(levels.at(-1), fixture.incorrect_daily_rebalanced_final_level);

  assert.throws(() => perf.buyAndHoldLevel(fixture.weights, fixture.base_prices, { A: 100 }), /Missing/i);
  assert.throws(() => perf.buyAndHoldLevel(fixture.weights, fixture.base_prices, { A: 0, B: 100 }), /invalid/i);
  assert.throws(() => perf.buyAndHoldLevel(fixture.weights, fixture.base_prices, { A: -5, B: 100 }), /invalid/i);
  assert.throws(() => perf.buyAndHoldLevel(fixture.weights, fixture.base_prices, { A: null, B: 100 }), /invalid/i);
  assert.throws(() => perf.buyAndHoldLevel(fixture.weights, fixture.base_prices, { A: Number.NaN, B: 100 }), /invalid/i);
  assert.throws(() => perf.buyAndHoldLevel(fixture.weights, { A: 0, B: 100 }, { A: 100, B: 100 }), /invalid/i);
  assert.ok(Math.abs(perf.benchmarkLevel(200, 220) - 110) < 1e-10);
  assert.throws(() => perf.benchmarkLevel(200, 0), /Invalid benchmark price/i);
});

test("[slice-2] computeComparisonSeries enforces t0 >= formation_date, basis parity, and aligned timestamps", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const basket = readJsonRequired("_data/basket/basket.json");
  const benchmarks = readJsonRequired("_data/basket/benchmarks.json");

  const makePrices = (mult) =>
    Object.fromEntries(basket.constituents.map((c, idx) => [c.symbol, 100 * (idx === 0 ? mult : 1)]));

  const validObs = [
    {
      timestamp: "2026-12-01",
      return_basis: "price_return",
      price_basis: "market_price",
      adjustment_basis: "split_adjusted",
      currency: "USD",
      prices: makePrices(1.0),
      benchmarks: { IVV: 600, SPYX: 50, VEGN: 45 },
    },
    {
      timestamp: "2026-12-02",
      return_basis: "price_return",
      price_basis: "market_price",
      adjustment_basis: "split_adjusted",
      currency: "USD",
      prices: makePrices(1.1),
      benchmarks: { IVV: 606, SPYX: 50.5, VEGN: 45.9 },
    },
  ];

  // Reject pre-formation baseline unless hypothetical backtest is explicitly requested
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-11-25",
        observations: [{ ...validObs[0], timestamp: "2026-11-25" }, validObs[1]],
      }),
    /formation_date|hypothetical/i
  );

  // Reject mixing return_basis across timestamps
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-12-01",
        observations: [validObs[0], { ...validObs[1], return_basis: "total_return" }],
      }),
    /return_basis/i
  );

  // Reject cross-series return_basis mismatch at the same timestamp (e.g. price-return S&P 500 index paired with total-return basket/ETFs)
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-12-01",
        returnBasis: "total_return",
        sp500IndexSource: {
          kind: "index",
          entitled: true,
          provider_symbol: "^GSPC",
          label: "S&P 500",
          return_basis: "price_return",
        },
        observations: validObs.map((o) => ({
          ...o,
          return_basis: "total_return",
          adjustment_basis: "total_return_adjusted",
          benchmarks: { "^GSPC": 6000, SPYX: 50, VEGN: 45 },
        })),
      }),
    /return_basis/i
  );

  // Reject per-benchmark return_basis mismatch at the same timestamp (e.g. dividend-adjusted ETF paired with price-return basket)
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-12-01",
        observations: [
          validObs[0],
          {
            ...validObs[1],
            benchmark_return_basis: { IVV: "total_return", SPYX: "price_return", VEGN: "price_return" },
          },
        ],
      }),
    /return_basis/i
  );

  // Reject mixing ETF price_basis (market_price vs nav)
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-12-01",
        observations: [validObs[0], { ...validObs[1], price_basis: "nav" }],
      }),
    /price_basis/i
  );

  // Reject missing/misaligned benchmark price at timestamp
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-12-01",
        observations: [validObs[0], { ...validObs[1], benchmarks: { IVV: 606, SPYX: 50.5 } }],
      }),
    /VEGN|benchmark/i
  );

  const result = perf.computeComparisonSeries({
    manifest: basket,
    benchmarksManifest: benchmarks,
    baselineTimestamp: "2026-12-01",
    observations: validObs,
  });
  assert.equal(result.sp500_source.label, "S&P 500 proxy (IVV ETF)");
  assert.equal(result.sp500_source.is_proxy, true);
  assert.equal(result.observations[0].basket_level, 100);
  assert.equal(result.observations[0].benchmarks.sp500, 100);
  assert.equal(result.observations[0].benchmarks.spyx, 100);
  assert.equal(result.observations[0].benchmarks.vegn, 100);
  assert.ok(Math.abs(result.observations[1].basket_level - 100.9877) < 1e-10);
  assert.ok(Math.abs(result.observations[1].benchmarks.sp500 - 101) < 1e-10);
  assert.ok(Math.abs(result.observations[1].benchmarks.spyx - 101) < 1e-10);
  assert.ok(Math.abs(result.observations[1].benchmarks.vegn - 102) < 1e-10);
});

test("[slice-2] applySplitFactors guarantees split invariance and blocks raw/split-adjusted mixing", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const weights = [
    { symbol: "A", weight: 0.5 },
    { symbol: "B", weight: 0.5 },
  ];
  const basePrices = { A: 100, B: 100 };

  const rawObs = [
    { timestamp: "2026-12-01", adjustment_basis: "split_adjusted", prices: { A: 100, B: 100 } },
    { timestamp: "2026-12-02", adjustment_basis: "raw", prices: { A: 50, B: 15 } },
  ];
  const splits = [
    { symbol: "A", ex_date: "2026-12-02", split_ratio: 2 },
    { symbol: "B", ex_date: "2026-12-02", split_ratio: 10 },
  ];

  const adjusted = perf.applySplitFactors(rawObs, splits, "2026-12-01");
  assert.equal(adjusted[1].adjustment_basis, "split_adjusted");
  const levelFromRawAdjusted = perf.buyAndHoldLevel(weights, basePrices, adjusted[1].prices);
  const levelFromPreAdjusted = perf.buyAndHoldLevel(weights, basePrices, { A: 100, B: 150 });
  assert.ok(Math.abs(levelFromRawAdjusted - 125) < 1e-10);
  assert.ok(Math.abs(levelFromRawAdjusted - levelFromPreAdjusted) < 1e-10);

  const basket = readJsonRequired("_data/basket/basket.json");
  const benchmarks = readJsonRequired("_data/basket/benchmarks.json");
  const all100 = Object.fromEntries(basket.constituents.map((c) => [c.symbol, 100]));
  assert.throws(
    () =>
      perf.computeComparisonSeries({
        manifest: basket,
        benchmarksManifest: benchmarks,
        baselineTimestamp: "2026-12-01",
        observations: [
          {
            timestamp: "2026-12-01",
            return_basis: "price_return",
            price_basis: "market_price",
            adjustment_basis: "split_adjusted",
            currency: "USD",
            prices: all100,
            benchmarks: { IVV: 500, SPYX: 50, VEGN: 40 },
          },
          {
            timestamp: "2026-12-02",
            return_basis: "price_return",
            price_basis: "market_price",
            adjustment_basis: "raw",
            currency: "USD",
            prices: all100,
            benchmarks: { IVV: 500, SPYX: 50, VEGN: 40 },
          },
        ],
      }),
    /adjustment_basis|raw/i
  );
});

test("[slice-2] totalReturnSeries enforces single-dividend accounting across Submode A and Submode B", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const weights = [
    { symbol: "A", weight: 0.5 },
    { symbol: "B", weight: 0.5 },
  ];

  // Submode A positive path: verified total_return_adjusted series with no extra dividends
  const submodeA = perf.totalReturnSeries({
    weights,
    baselineTimestamp: "2026-12-01",
    baselinePrices: { A: 100, B: 100 },
    adjustmentBasis: "total_return_adjusted",
    observations: [
      { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
      { timestamp: "2026-12-02", prices: { A: 108, B: 103 } },
    ],
    dividends: [],
  });
  assert.ok(Math.abs(submodeA[0].level - 100) < 1e-10);
  assert.ok(Math.abs(submodeA[1].level - 105.5) < 1e-10);

  // Submode A negative path: rejects explicit cash dividends on top of total_return_adjusted
  assert.throws(
    () =>
      perf.totalReturnSeries({
        weights,
        baselineTimestamp: "2026-12-01",
        baselinePrices: { A: 100, B: 100 },
        adjustmentBasis: "total_return_adjusted",
        observations: [
          { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
          { timestamp: "2026-12-02", prices: { A: 102, B: 100 } },
        ],
        dividends: [{ symbol: "A", ex_date: "2026-12-02", amount_per_share: 2 }],
      }),
    /already embedded|double/i
  );

  // Submode B positive path: ex_date <= t0 ignored; ex_date > t0 share-reinvested once: M_A = 1 + 2/100 = 1.02
  const series = perf.totalReturnSeries({
    weights,
    baselineTimestamp: "2026-12-01",
    baselinePrices: { A: 100, B: 100 },
    adjustmentBasis: "split_adjusted",
    observations: [
      { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
      { timestamp: "2026-12-02", prices: { A: 100, B: 100 } },
      { timestamp: "2026-12-03", prices: { A: 110, B: 100 } },
    ],
    dividends: [
      { symbol: "A", ex_date: "2026-12-01", amount_per_share: 5 },
      { symbol: "A", ex_date: "2026-12-02", amount_per_share: 2 },
    ],
  });
  assert.ok(Math.abs(series[0].level - 100) < 1e-10);
  assert.ok(Math.abs(series[1].level - 101) < 1e-10);
  assert.ok(Math.abs(series[2].level - 106.1) < 1e-10);

  // Submode B negative guards: duplicate (symbol, ex_date), non-positive dividend, missing ex_date close, non-positive ex_date close
  assert.throws(
    () =>
      perf.totalReturnSeries({
        weights,
        baselineTimestamp: "2026-12-01",
        baselinePrices: { A: 100, B: 100 },
        adjustmentBasis: "split_adjusted",
        observations: [
          { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
          { timestamp: "2026-12-02", prices: { A: 100, B: 100 } },
        ],
        dividends: [
          { symbol: "A", ex_date: "2026-12-02", amount_per_share: 2 },
          { symbol: "A", ex_date: "2026-12-02", amount_per_share: 2 },
        ],
      }),
    /duplicate/i
  );

  for (const badAmount of [0, -1]) {
    assert.throws(
      () =>
        perf.totalReturnSeries({
          weights,
          baselineTimestamp: "2026-12-01",
          baselinePrices: { A: 100, B: 100 },
          adjustmentBasis: "split_adjusted",
          observations: [
            { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
            { timestamp: "2026-12-02", prices: { A: 100, B: 100 } },
          ],
          dividends: [{ symbol: "A", ex_date: "2026-12-02", amount_per_share: badAmount }],
        }),
      /amount_per_share|dividend/i
    );
  }

  assert.throws(
    () =>
      perf.totalReturnSeries({
        weights,
        baselineTimestamp: "2026-12-01",
        baselinePrices: { A: 100, B: 100 },
        adjustmentBasis: "split_adjusted",
        observations: [
          { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
          { timestamp: "2026-12-03", prices: { A: 105, B: 100 } },
        ],
        dividends: [{ symbol: "A", ex_date: "2026-12-02", amount_per_share: 2 }],
      }),
    /ex_date|observation|price/i
  );

  assert.throws(
    () =>
      perf.totalReturnSeries({
        weights,
        baselineTimestamp: "2026-12-01",
        baselinePrices: { A: 100, B: 100 },
        adjustmentBasis: "split_adjusted",
        observations: [
          { timestamp: "2026-12-01", prices: { A: 100, B: 100 } },
          { timestamp: "2026-12-02", prices: { A: 0, B: 100 } },
        ],
        dividends: [{ symbol: "A", ex_date: "2026-12-02", amount_per_share: 2 }],
      }),
    /invalid|price/i
  );
});

test("[slice-2] missing, 0, negative, null, and NaN quotes suppress total without renormalizing; carry-forward marks stale boundedly", async () => {
  const perf = await loadModule("scripts/basket/performance.mjs");
  const basket = readJsonRequired("_data/basket/basket.json");
  const benchmarks = readJsonRequired("_data/basket/benchmarks.json");
  const base = Object.fromEntries(basket.constituents.map((c) => [c.symbol, 100]));
  const allDoubled = Object.fromEntries(basket.constituents.map((c) => [c.symbol, 200]));

  // Every invalid/missing quote representation (undefined, 0, -5, null, NaN) MUST suppress basket_level (null), never coerce to 0 or renormalize to 200!
  const invalidVariants = [
    (() => {
      const p = { ...allDoubled };
      delete p.OMC;
      return p;
    })(),
    { ...allDoubled, OMC: 0 },
    { ...allDoubled, OMC: -5 },
    { ...allDoubled, OMC: null },
    { ...allDoubled, OMC: Number.NaN },
  ];

  for (const badPrices of invalidVariants) {
    const degraded = perf.computeComparisonSeries({
      manifest: basket,
      benchmarksManifest: benchmarks,
      baselineTimestamp: "2026-12-01",
      allowCarryForward: false,
      observations: [
        {
          timestamp: "2026-12-01",
          return_basis: "price_return",
          price_basis: "market_price",
          adjustment_basis: "split_adjusted",
          currency: "USD",
          prices: base,
          benchmarks: { IVV: 500, SPYX: 50, VEGN: 40 },
        },
        {
          timestamp: "2026-12-02",
          return_basis: "price_return",
          price_basis: "market_price",
          adjustment_basis: "split_adjusted",
          currency: "USD",
          prices: badPrices,
          benchmarks: { IVV: 510, SPYX: 51, VEGN: 41 },
        },
      ],
    });
    assert.equal(degraded.status, "degraded");
    assert.equal(degraded.observations[1].basket_level, null);
    assert.deepEqual(degraded.observations[1].missing_symbols, ["OMC"]);
  }

  // Bounded carry-forward (maxStaleSteps: 1): t=2026-12-02 carries OMC=100 (weight 0.001) -> 199.9, NOT 200.0; t=2026-12-03 exceeds maxStaleSteps -> null
  const doubledExceptMissing = invalidVariants[0];
  const carried = perf.computeComparisonSeries({
    manifest: basket,
    benchmarksManifest: benchmarks,
    baselineTimestamp: "2026-12-01",
    allowCarryForward: true,
    maxStaleSteps: 1,
    observations: [
      {
        timestamp: "2026-12-01",
        return_basis: "price_return",
        price_basis: "market_price",
        adjustment_basis: "split_adjusted",
        currency: "USD",
        prices: base,
        benchmarks: { IVV: 500, SPYX: 50, VEGN: 40 },
      },
      {
        timestamp: "2026-12-02",
        return_basis: "price_return",
        price_basis: "market_price",
        adjustment_basis: "split_adjusted",
        currency: "USD",
        prices: doubledExceptMissing,
        benchmarks: { IVV: 510, SPYX: 51, VEGN: 41 },
      },
      {
        timestamp: "2026-12-03",
        return_basis: "price_return",
        price_basis: "market_price",
        adjustment_basis: "split_adjusted",
        currency: "USD",
        prices: doubledExceptMissing,
        benchmarks: { IVV: 515, SPYX: 51.5, VEGN: 41.5 },
      },
    ],
  });
  assert.equal(carried.observations[1].status, "stale");
  assert.deepEqual(carried.observations[1].stale_symbols, ["OMC"]);
  assert.ok(Math.abs(carried.observations[1].completeness_ratio - 273 / 274) < 1e-12);
  assert.ok(Math.abs(carried.observations[1].basket_level - 199.9) < 1e-10);
  assert.equal(carried.observations[2].basket_level, null);
  assert.equal(carried.observations[2].status, "degraded");
});

test("[slice-2] resolveBenchmarkConfig and validateSnapshot enforce full schema, currency, IVV proxy label, and initialized fields", async () => {
  const contract = await loadModule("assets/js/basket-contract.js");
  const perf = await loadModule("scripts/basket/performance.mjs");
  assert.equal(perf.validateSnapshot, contract.validateSnapshot);
  assert.equal(perf.resolveBenchmarkConfig, contract.resolveBenchmarkConfig);

  const benchmarks = readJsonRequired("_data/basket/benchmarks.json");
  const basket = readJsonRequired("_data/basket/basket.json");

  const fallbackCfg = contract.resolveBenchmarkConfig(benchmarks);
  assert.equal(fallbackCfg.sp500_source.symbol, "IVV");
  assert.equal(fallbackCfg.sp500_source.label, "S&P 500 proxy (IVV ETF)");
  assert.equal(fallbackCfg.sp500_source.is_proxy, true);

  assert.throws(
    () =>
      contract.resolveBenchmarkConfig(benchmarks, {
        sp500IndexSource: { symbol: "IVV", label: "S&P 500", kind: "etf", entitled: true },
      }),
    /proxy|entitled/i
  );

  const committedSnapshot = readJsonRequired("assets/data/basket/snapshot.json");
  assert.equal(committedSnapshot.status, "not_initialized");
  assert.equal(committedSnapshot.synthetic, false);
  assert.equal(contract.validateSnapshot(committedSnapshot, basket), committedSnapshot);

  // Build a complete valid initialized snapshot, then assert every contract violation throws
  const validInitialized = {
    schema_version: 1,
    basket_id: basket.basket_id,
    status: "ok",
    synthetic: false,
    mode: "model",
    return_basis: "price_return",
    price_basis: "market_price",
    currency: "USD",
    baseline_timestamp: "2026-12-01T21:00:00Z",
    baseline_data_version: "close-2026-12-01-v1",
    generated_at: "2026-12-02T21:05:00Z",
    provider: "licensed-feed",
    feed: "sip_eod",
    freshness: "end_of_day",
    delay_seconds: 0,
    session: "closed",
    sp500_source: {
      id: "sp500",
      symbol: "IVV",
      label: "S&P 500 proxy (IVV ETF)",
      kind: "etf",
      is_proxy: true,
      entitled: true,
    },
    quotes: {
      AAPL: {
        price: 240,
        currency: "USD",
        observed_at: "2026-12-02T21:00:00Z",
        valid: true,
        stale: false,
      },
    },
    missing_symbols: [],
    stale_symbols: [],
    completeness_ratio: 1,
    observations: [
      {
        timestamp: "2026-12-01T21:00:00Z",
        basket_level: 100,
        benchmarks: { sp500: 100, spyx: 100, vegn: 100 },
      },
      {
        timestamp: "2026-12-02T21:00:00Z",
        basket_level: 101.2,
        benchmarks: { sp500: 100.8, spyx: 101.0, vegn: 101.5 },
      },
    ],
  };
  assert.equal(contract.validateSnapshot(validInitialized, basket), validInitialized);

  const invalidSnapshots = [
    [{ ...validInitialized, basket_id: "wrong-id" }, /basket_id/i],
    [{ ...validInitialized, synthetic: "no" }, /synthetic/i],
    [{ ...validInitialized, currency: "EUR" }, /currency|USD/i],
    [
      {
        ...validInitialized,
        quotes: {
          AAPL: { price: 240, currency: "CAD", observed_at: "2026-12-02T21:00:00Z", valid: true, stale: false },
        },
      },
      /currency|USD/i,
    ],
    [
      {
        ...validInitialized,
        sp500_source: { ...validInitialized.sp500_source, label: "S&P 500" },
      },
      /proxy/i,
    ],
    [
      {
        ...validInitialized,
        sp500_source: { ...validInitialized.sp500_source, is_proxy: false },
      },
      /proxy/i,
    ],
    [{ ...validInitialized, status: "unknown_state" }, /status/i],
    [{ ...validInitialized, mode: "blended" }, /mode/i],
    [{ ...validInitialized, return_basis: "gross" }, /return_basis/i],
    [{ ...validInitialized, price_basis: "mid" }, /price_basis/i],
    [{ ...validInitialized, freshness: "instant" }, /freshness/i],
    [{ ...validInitialized, session: "weekend" }, /session/i],
    [{ ...validInitialized, delay_seconds: -10 }, /delay_seconds/i],
    [{ ...validInitialized, completeness_ratio: 1.2 }, /completeness_ratio/i],
    [{ ...validInitialized, completeness_ratio: -0.1 }, /completeness_ratio/i],
    [{ ...validInitialized, baseline_data_version: "" }, /baseline_data_version/i],
    [{ ...validInitialized, baseline_timestamp: "" }, /baseline_timestamp/i],
    [{ ...validInitialized, provider: "" }, /provider/i],
    [
      {
        ...validInitialized,
        observations: [
          { ...validInitialized.observations[0], basket_level: null },
          validInitialized.observations[1],
        ],
      },
      /Baseline observation basket_level/i,
    ],
    [
      {
        ...validInitialized,
        observations: [
          { ...validInitialized.observations[0], basket_level: 600 },
          validInitialized.observations[1],
        ],
      },
      /Baseline observation basket_level/i,
    ],
    [
      {
        ...validInitialized,
        observations: [
          { ...validInitialized.observations[0], benchmarks: { sp500: 600, spyx: 100, vegn: 100 } },
          validInitialized.observations[1],
        ],
      },
      /Baseline observation benchmark/i,
    ],
    [
      {
        ...validInitialized,
        observations: [
          validInitialized.observations[0],
          { timestamp: "2026-12-02T21:00:00Z", basket_level: 101.2, benchmarks: { sp500: 100.8, spyx: 101.0 } },
        ],
      },
      /vegn|benchmark/i,
    ],
  ];

  for (const [badSnap, regex] of invalidSnapshots) {
    assert.throws(() => contract.validateSnapshot(badSnap, basket), regex);
  }
});

// ============================================================================
// SLICE 3: Offline Snapshot Ingestion CLI Boundary & Private TWR Ledger
// ============================================================================

test("[slice-3] build_snapshot unconfigured/outage modes, batching, HTTP 429 Retry-After, and numeric price safety", async () => {
  const builder = await loadModule("scripts/basket/build_snapshot.mjs");
  const contract = await loadModule("assets/js/basket-contract.js");
  const basket = readJsonRequired("_data/basket/basket.json");
  const benchmarks = readJsonRequired("_data/basket/benchmarks.json");

  const unconf = await builder.buildSnapshot({
    manifest: basket,
    benchmarksManifest: benchmarks,
    env: {},
  });
  assert.equal(unconf.status, "not_initialized");
  assert.equal(unconf.synthetic, false);
  contract.validateSnapshot(unconf, basket);

  const batchSizes = [];
  let hit429 = false;
  const baselinePrices = Object.fromEntries(
    [...basket.constituents.map((c) => c.symbol), "IVV", "SPYX", "VEGN"].map((sym) => [sym, 100])
  );
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    const symbols = parsed.searchParams.get("symbols").split(",");
    if (!hit429) {
      hit429 = true;
      return {
        ok: false,
        status: 429,
        headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) },
        async json() {
          return { error: "rate_limited" };
        },
      };
    }
    batchSizes.push(symbols.length);
    const quotes = {};
    for (const sym of symbols) {
      const price = sym === "MSFT" ? 429.0 : sym === "LLY" ? 500.0 : 105.0;
      quotes[sym] = {
        price,
        currency: "USD",
        observed_at: "2026-12-02T21:00:00Z",
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      async json() {
        return { quotes };
      },
    };
  };

  const liveSnap = await builder.buildSnapshot({
    manifest: basket,
    benchmarksManifest: benchmarks,
    env: {
      MARKET_DATA_PROVIDER: "licensed-test-feed",
      MARKET_DATA_API_KEY: "test-key-not-real",
      MARKET_DATA_PUBLIC_DISPLAY_ENTITLED: "true",
      MARKET_DATA_ENDPOINT: "https://api.example.test/v1/quotes",
    },
    providerConfig: {
      batchSize: 100,
      baselineTimestamp: "2026-12-01T21:00:00Z",
      baselineDataVersion: "v1-close-2026-12-01",
      baselinePrices,
      observationTimestamp: "2026-12-02T21:00:00Z",
      feed: "sip_delayed_15m",
      freshness: "delayed",
      delaySeconds: 900,
      session: "closed",
    },
    fetchImpl,
    sleepImpl: async () => {},
  });

  assert.deepEqual(batchSizes, [100, 100, 77]);
  assert.equal(liveSnap.status, "ok");
  assert.equal(liveSnap.synthetic, false);
  assert.equal(liveSnap.quotes.MSFT.price, 429.0);
  assert.equal(liveSnap.quotes.LLY.price, 500.0);
  contract.validateSnapshot(liveSnap, basket);

  let outageFetchCalls = 0;
  const staleAfterOutage = await builder.buildSnapshot({
    manifest: basket,
    benchmarksManifest: benchmarks,
    env: {
      MARKET_DATA_PROVIDER: "licensed-test-feed",
      MARKET_DATA_API_KEY: "test-key-not-real",
      MARKET_DATA_PUBLIC_DISPLAY_ENTITLED: "true",
      MARKET_DATA_ENDPOINT: "https://api.example.test/v1/quotes",
    },
    previousSnapshot: liveSnap,
    providerConfig: {
      maxRetries: 0,
      baselineTimestamp: "2026-12-01T21:00:00Z",
      baselinePrices,
    },
    fetchImpl: async () => {
      outageFetchCalls += 1;
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        async json() {
          return { error: "upstream_down" };
        },
      };
    },
    sleepImpl: async () => {},
  });
  assert.equal(outageFetchCalls, 1);
  assert.equal(staleAfterOutage.status, "stale");
  assert.equal(staleAfterOutage.freshness, "stale");
  assert.equal(staleAfterOutage.observations.length, liveSnap.observations.length);
  contract.validateSnapshot(staleAfterOutage, basket);

  // Missing baselineConfig must NOT fire live HTTP requests and must preserve initialized previousSnapshot as stale
  let unconfiguredBaselineFetches = 0;
  const staleWithoutBaseline = await builder.buildSnapshot({
    manifest: basket,
    benchmarksManifest: benchmarks,
    env: {
      MARKET_DATA_PROVIDER: "licensed-test-feed",
      MARKET_DATA_API_KEY: "test-key-not-real",
      MARKET_DATA_PUBLIC_DISPLAY_ENTITLED: "true",
      MARKET_DATA_ENDPOINT: "https://api.example.test/v1/quotes",
    },
    previousSnapshot: liveSnap,
    providerConfig: {},
    fetchImpl: async () => {
      unconfiguredBaselineFetches += 1;
      throw new Error("Should not fetch without baseline");
    },
  });
  assert.equal(unconfiguredBaselineFetches, 0);
  assert.equal(staleWithoutBaseline.status, "stale");

  // Baseline-day initialization (observationTimestamp === baselineTimestamp) & carried-forward per-quote stale flag
  const t0Snap = await builder.buildSnapshot({
    manifest: basket,
    benchmarksManifest: benchmarks,
    env: {
      MARKET_DATA_PROVIDER: "licensed-test-feed",
      MARKET_DATA_API_KEY: "test-key-not-real",
      MARKET_DATA_PUBLIC_DISPLAY_ENTITLED: "true",
      MARKET_DATA_ENDPOINT: "https://api.example.test/v1/quotes",
    },
    providerConfig: {
      batchSize: 300,
      baselineTimestamp: "2026-12-01T21:00:00Z",
      observationTimestamp: "2026-12-01T21:00:00Z",
      baselinePrices,
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      async json() {
        const quotes = Object.fromEntries(
          Object.entries(baselinePrices).map(([sym, price]) => [
            sym,
            { price, currency: "USD", observed_at: "2026-12-01T21:00:00Z" },
          ])
        );
        return { quotes };
      },
    }),
  });
  assert.equal(t0Snap.status, "ok");
  assert.equal(t0Snap.observations.length, 1);
  assert.equal(t0Snap.observations[0].basket_level, 100);

  const carriedSnap = await builder.buildSnapshot({
    manifest: basket,
    benchmarksManifest: benchmarks,
    env: {
      MARKET_DATA_PROVIDER: "licensed-test-feed",
      MARKET_DATA_API_KEY: "test-key-not-real",
      MARKET_DATA_PUBLIC_DISPLAY_ENTITLED: "true",
      MARKET_DATA_ENDPOINT: "https://api.example.test/v1/quotes",
    },
    previousSnapshot: liveSnap,
    providerConfig: {
      batchSize: 300,
      baselineTimestamp: "2026-12-01T21:00:00Z",
      observationTimestamp: "2026-12-03T21:00:00Z",
      baselinePrices,
      allowCarryForward: true,
      maxStaleSteps: 1,
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      async json() {
        const quotes = {};
        for (const [sym, price] of Object.entries(baselinePrices)) {
          if (sym === "OMC") continue;
          quotes[sym] = { price: price * 1.08, currency: "USD", observed_at: "2026-12-03T21:00:00Z" };
        }
        return { quotes };
      },
    }),
  });
  assert.equal(carriedSnap.status, "stale");
  assert.equal(carriedSnap.quotes.OMC.stale, true);
  assert.equal(carriedSnap.quotes.AAPL.stale, false);
  assert.equal(carriedSnap.observations.length, 3);
});

test("[slice-3] build_snapshot --demo-fixture writes synthetic test data only to non-public paths", async () => {
  const builder = await loadModule("scripts/basket/build_snapshot.mjs");
  const basket = readJsonRequired("_data/basket/basket.json");
  const benchmarks = readJsonRequired("_data/basket/benchmarks.json");

  await assert.rejects(
    () =>
      builder.buildSnapshot({
        manifest: basket,
        benchmarksManifest: benchmarks,
        demoFixture: true,
        outputPath: path.join(ROOT, "assets/data/basket/snapshot.json"),
      }),
    /Refusing to write synthetic/i
  );

  await assert.rejects(
    () =>
      builder.buildSnapshot({
        manifest: basket,
        benchmarksManifest: benchmarks,
        demoFixture: true,
        outputPath: path.join(ROOT, "_site/assets/data/basket/snapshot.json"),
      }),
    /Refusing to write synthetic/i
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "basket-demo-"));
  try {
    const outFile = path.join(tmpDir, "demo-snapshot.json");
    const demoSnap = await builder.buildSnapshot({
      manifest: basket,
      benchmarksManifest: benchmarks,
      demoFixture: true,
      outputPath: outFile,
    });
    assert.equal(demoSnap.synthetic, true);
    assert.ok(fs.existsSync(outFile));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("[slice-3] private_fills computes exact TWR across deposits, withdrawals, sells/fees/interest, staged fills, and V<=0 guard", async () => {
  const priv = await loadModule("scripts/basket/private_fills.mjs");

  assert.throws(
    () =>
      priv.computeActualPortfolioTwr({
        basketId: "screened-us-large-cap-2026-11-30-v1",
        ledgerEvents: [
          { timestamp: "2026-12-01T14:30:00Z", type: "deposit", amount: 1000 },
          {
            timestamp: "2026-12-01T14:31:00Z",
            type: "buy",
            symbol: "AAPL",
            quantity: 5,
            price: 200,
            fees: 0,
            status: "queued",
          },
        ],
        valuations: [{ timestamp: "2026-12-01T21:00:00Z", prices: { AAPL: 200 } }],
      }),
    /queued|confirmed|filled/i
  );

  assert.throws(
    () =>
      priv.computeActualPortfolioTwr({
        basketId: "screened-us-large-cap-2026-11-30-v1",
        ledgerEvents: [],
        valuations: [{ timestamp: "2026-12-01T21:00:00Z", prices: { AAPL: 200 } }],
      }),
    /ledger/i
  );

  // Full sub-period lifecycle:
  // Subperiod 1: Deposit $1,000 -> staged buys 5 AAPL @ $100 + 5 MSFT @ $100 -> EOD1 @ $110 => V_1,end = $1,100 (r1 = 1.10)
  // Subperiod 2: External deposit +$9,900 => V_2,start = $11,000 -> buy 90 AAPL @ $110 -> dividend +$55 -> EOD2 @ $104.50 => V_2,end = $10,505 (r2 = 0.955, level = 105.05)
  // Subperiod 3: Sell 5 MSFT @ $104.50 with $2.50 fee (cash = 55 + 522.50 - 2.50 = $575) + external withdrawal -$505 at 2026-12-03T14:30:00Z (where AAPL=104.50 -> V_pre = 95*104.5 + 575 = $10,502.50, so r3a = 10502.50 / 10505)
  //              After -$505 withdrawal => V_start_after_wd = $9,997.50 (95 AAPL @ 104.50 = 9927.50 + $70 cash) -> +$2.50 interest -> EOD3 AAPL=110 => V_end = 95*110 + 72.50 = $10,522.50 (r3b = 10522.50 / 9997.50 = 1.0525131282820705)
  const twr = priv.computeActualPortfolioTwr({
    basketId: "screened-us-large-cap-2026-11-30-v1",
    ledgerEvents: [
      { timestamp: "2026-12-01T14:00:00Z", type: "deposit", amount: 1000, account_id: "RH-SECRET-999" },
      {
        timestamp: "2026-12-01T14:31:00Z",
        type: "buy",
        symbol: "AAPL",
        quantity: 5,
        price: 100,
        fees: 0,
        status: "filled",
        order_id: "ORD-SECRET-1",
      },
      {
        timestamp: "2026-12-01T15:10:00Z",
        type: "buy",
        symbol: "MSFT",
        quantity: 5,
        price: 100,
        fees: 0,
        status: "filled",
        order_id: "ORD-SECRET-2",
      },
      { timestamp: "2026-12-02T14:30:00Z", type: "deposit", amount: 9900, account_id: "RH-SECRET-999" },
      {
        timestamp: "2026-12-02T14:31:00Z",
        type: "buy",
        symbol: "AAPL",
        quantity: 90,
        price: 110,
        fees: 0,
        status: "filled",
        order_id: "ORD-SECRET-3",
      },
      { timestamp: "2026-12-02T18:00:00Z", type: "dividend", symbol: "AAPL", amount: 55 },
      {
        timestamp: "2026-12-03T14:00:00Z",
        type: "sell",
        symbol: "MSFT",
        quantity: 5,
        price: 104.5,
        fees: 2.5,
        status: "filled",
        order_id: "ORD-SECRET-4",
      },
      { timestamp: "2026-12-03T14:30:00Z", type: "withdrawal", amount: 505, account_id: "RH-SECRET-999" },
      { timestamp: "2026-12-03T18:00:00Z", type: "interest", amount: 2.5 },
    ],
    valuations: [
      { timestamp: "2026-12-01T14:31:00Z", prices: { AAPL: 100, MSFT: 100 } },
      { timestamp: "2026-12-01T21:00:00Z", prices: { AAPL: 110, MSFT: 110 } },
      { timestamp: "2026-12-02T14:30:00Z", prices: { AAPL: 110, MSFT: 110 } },
      { timestamp: "2026-12-02T21:00:00Z", prices: { AAPL: 104.5, MSFT: 104.5 } },
      { timestamp: "2026-12-03T14:30:00Z", prices: { AAPL: 104.5, MSFT: 104.5 } },
      { timestamp: "2026-12-03T21:00:00Z", prices: { AAPL: 110, MSFT: 110 } },
    ],
  });

  const expectedFinal =
    100 *
    (1100 / 1000) *
    (10505 / 11000) *
    (10502.5 / 10505) *
    (10522.5 / 9997.5);

  assert.equal(twr.mode, "actual_twr");
  assert.equal(twr.income_treatment, "retained_in_cash");
  assert.equal(twr.partial_cash_interval, true);
  assert.ok(Math.abs(twr.observations[0].level - 100) < 1e-10);
  assert.ok(Math.abs(twr.observations[3].level - 105.05) < 1e-9);
  assert.ok(Math.abs(twr.observations.at(-1).level - expectedFinal) < 1e-9);

  // Excessive withdrawal driving V_{k,start} <= 0 MUST throw
  assert.throws(
    () =>
      priv.computeActualPortfolioTwr({
        basketId: "screened-us-large-cap-2026-11-30-v1",
        ledgerEvents: [
          { timestamp: "2026-12-01T14:00:00Z", type: "deposit", amount: 1000 },
          { timestamp: "2026-12-01T14:31:00Z", type: "buy", symbol: "AAPL", quantity: 5, price: 100, fees: 0, status: "filled" },
          { timestamp: "2026-12-02T14:30:00Z", type: "withdrawal", amount: 1000 },
        ],
        valuations: [
          { timestamp: "2026-12-01T14:31:00Z", prices: { AAPL: 100 } },
          { timestamp: "2026-12-02T14:30:00Z", prices: { AAPL: 100 } },
          { timestamp: "2026-12-02T21:00:00Z", prices: { AAPL: 105 } },
        ],
      }),
    /V.*<= 0|positive|withdrawal/i
  );

  const serialized = JSON.stringify(twr);
  for (const secret of ["RH-SECRET-999", "ORD-SECRET", '"quantity":', '"shares":', '"cash":', '"balance":', "9900", "10505"]) {
    assert.ok(!serialized.includes(secret), `Sanitized TWR leaked sensitive token '${secret}'`);
  }
});

// ============================================================================
// SLICE 4: Public /basket/ Page, Styles, Contrast & Conditional Dashboard JS
// ============================================================================

test("[slice-4] main.css parsed palette contrast (>= 4.5:1 text, >= 3.0:1 4-series strokes) and .prose table overrides", () => {
  const configYml = readTextRequired("_config.yml");
  const css = readTextRequired("assets/css/main.css");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(css, /\.prose\s+\.basket-table\s*\{[^}]*display:\s*table;/s);
  assert.match(css, /\.prose\s+\.basket-table\s*\{[^}]*width:\s*100%;/s);

  // Parse light theme RGBs dynamically from _config.yml standard_site.theme
  const lightBg = parseConfigThemeRgb(configYml, "background");
  const lightFg = parseConfigThemeRgb(configYml, "foreground");
  const lightAccent = parseConfigThemeRgb(configYml, "accent");

  // Collect ALL @media (prefers-color-scheme: dark) blocks from main.css
  const darkMatches = [...css.matchAll(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\n\}/g)];
  assert.ok(darkMatches.length >= 1, "Expected at least one dark-mode media block in main.css");
  const darkCombined = darkMatches.map((m) => m[1]).join("\n");
  let lightBlock = css;
  for (const m of darkMatches) {
    lightBlock = lightBlock.replace(m[0], "");
  }

  // Parse muted percentage from main.css and dark --bg/--fg/--accent from dark :root
  const mutedMixMatch = lightBlock.match(/--muted:\s*color-mix\(in\s+srgb,\s*var\(--fg\)\s*(\d+)%,\s*var\(--bg\)\)/);
  assert.ok(mutedMixMatch, "Expected --muted color-mix definition in main.css");
  const mutedPct = Number(mutedMixMatch[1]);

  const darkBg = parseRgbTuple(darkCombined.match(/--bg:\s*(rgb\([^)]+\))/)?.[1] || "");
  const darkFg = parseRgbTuple(darkCombined.match(/--fg:\s*(rgb\([^)]+\))/)?.[1] || "");
  const darkAccent = parseRgbTuple(darkCombined.match(/--accent:\s*(rgb\([^)]+\))/)?.[1] || "");

  const lightMuted = mixSrgb(lightFg, mutedPct, lightBg);
  const darkMuted = mixSrgb(darkFg, mutedPct, darkBg);

  assert.ok(contrastRatio(lightFg, lightBg) >= 4.5);
  assert.ok(contrastRatio(lightAccent, lightBg) >= 4.5);
  assert.ok(contrastRatio(lightMuted, lightBg) >= 4.5);
  assert.ok(contrastRatio(darkFg, darkBg) >= 4.5);
  assert.ok(contrastRatio(darkAccent, darkBg) >= 4.5);
  assert.ok(contrastRatio(darkMuted, darkBg) >= 4.5);

  for (const token of ["--series-basket", "--series-sp500", "--series-spyx", "--series-vegn"]) {
    const lightTokenMatch = lightBlock.match(new RegExp(`${token}:\\s*(rgb\\([^)]+\\))`));
    const darkTokenMatch = darkCombined.match(new RegExp(`${token}:\\s*(rgb\\([^)]+\\))`));
    assert.ok(lightTokenMatch, `Missing ${token} rgb(...) in light palette`);
    assert.ok(darkTokenMatch, `Missing ${token} rgb(...) in dark palette`);

    const lightStroke = parseRgbTuple(lightTokenMatch[1]);
    const darkStroke = parseRgbTuple(darkTokenMatch[1]);
    assert.ok(
      contrastRatio(lightStroke, lightBg) >= 3.0,
      `${token} light contrast ${contrastRatio(lightStroke, lightBg).toFixed(2)} < 3.0`
    );
    assert.ok(
      contrastRatio(darkStroke, darkBg) >= 3.0,
      `${token} dark contrast ${contrastRatio(darkStroke, darkBg).toFixed(2)} < 3.0`
    );
  }
});

test("[slice-4] basket-dashboard.js hides #basket-performance when uninitialized, error, or public synthetic, and badges test-only synthetic", async () => {
  const contract = await loadModule("assets/js/basket-contract.js");
  const dashboard = await loadModule("assets/js/basket-dashboard.js");
  const basket = readJsonRequired("_data/basket/basket.json");
  const committedSnapshot = readJsonRequired("assets/data/basket/snapshot.json");

  const syntheticSnapshot = {
    schema_version: 1,
    basket_id: basket.basket_id,
    status: "ok",
    synthetic: true,
    mode: "model",
    return_basis: "price_return",
    price_basis: "market_price",
    currency: "USD",
    baseline_timestamp: "2026-12-01T21:00:00Z",
    baseline_data_version: "demo-v1",
    generated_at: "2026-12-02T21:05:00Z",
    provider: "offline-fixture",
    feed: "synthetic",
    freshness: "end_of_day",
    delay_seconds: 0,
    session: "closed",
    sp500_source: {
      id: "sp500",
      symbol: "IVV",
      label: "S&P 500 proxy (IVV ETF)",
      kind: "etf",
      is_proxy: true,
      entitled: true,
    },
    quotes: {},
    missing_symbols: [],
    stale_symbols: [],
    completeness_ratio: 1,
    observations: [
      {
        timestamp: "2026-12-01T21:00:00Z",
        basket_level: 100,
        benchmarks: { sp500: 100, spyx: 100, vegn: 100 },
      },
      {
        timestamp: "2026-12-02T21:00:00Z",
        basket_level: 102,
        benchmarks: { sp500: 101, spyx: 101.5, vegn: 102.5 },
      },
    ],
  };

  const hiddenScenarios = [
    async () => ({ ok: false, status: 404, async json() { return {}; } }),
    async () => ({ ok: true, status: 200, async json() { return committedSnapshot; } }),
    async () => ({
      ok: true,
      status: 200,
      async json() {
        return { ...committedSnapshot, status: "unconfigured" };
      },
    }),
    // Public mode (allowSyntheticForTest omitted/false) MUST hide synthetic snapshot
    async () => ({ ok: true, status: 200, async json() { return syntheticSnapshot; } }),
  ];

  for (const fetchImpl of hiddenScenarios) {
    const { doc, root, perf } = buildDashboardDom(basket.constituents);
    await dashboard.initBasketDashboard({
      root,
      document: doc,
      contract,
      fetchImpl,
    });
    assert.equal(perf.hidden, true);
    assert.equal(perf.children.length, 0);
  }

  // Test-only opt-in (allowSyntheticForTest: true) un-hides and stamps visible SYNTHETIC DEMO badge
  const { doc: testDoc, root: testRoot, perf: testPerf } = buildDashboardDom(basket.constituents);
  await dashboard.initBasketDashboard({
    root: testRoot,
    document: testDoc,
    contract,
    allowSyntheticForTest: true,
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return syntheticSnapshot; } }),
  });
  assert.equal(testPerf.hidden, false);
  assert.ok(testPerf.textContent.includes("SYNTHETIC DEMO"));
});

test("[slice-4] basket-dashboard.js renders accessible 4-curve SVG, IVV proxy label, stale alert, and escapes XSS", async () => {
  const contract = await loadModule("assets/js/basket-contract.js");
  const dashboard = await loadModule("assets/js/basket-dashboard.js");
  const basket = readJsonRequired("_data/basket/basket.json");

  const validRealSnapshot = {
    schema_version: 1,
    basket_id: basket.basket_id,
    status: "stale",
    synthetic: false,
    mode: "model",
    return_basis: "price_return",
    price_basis: "market_price",
    currency: "USD",
    baseline_timestamp: "2026-12-01T21:00:00Z",
    baseline_data_version: "close-2026-12-01-v1",
    generated_at: "2026-12-02T21:05:00Z",
    provider: "<img src=x onerror=alert(1)>LicensedFeed",
    feed: "iex_delayed",
    freshness: "stale",
    delay_seconds: 900,
    session: "closed",
    sp500_source: {
      id: "sp500",
      symbol: "IVV",
      label: "S&P 500 proxy (IVV ETF)",
      kind: "etf",
      is_proxy: true,
      entitled: true,
    },
    quotes: {
      AAPL: {
        price: 240.0,
        currency: "USD",
        observed_at: "2026-12-02T21:00:00Z",
        valid: true,
        stale: false,
      },
    },
    missing_symbols: [],
    stale_symbols: ["OMC"],
    completeness_ratio: 273 / 274,
    observations: [
      {
        timestamp: "2026-12-01T21:00:00Z",
        basket_level: 100,
        benchmarks: { sp500: 100, spyx: 100, vegn: 100 },
      },
      {
        timestamp: "2026-12-02T21:00:00Z",
        basket_level: 103.25,
        benchmarks: { sp500: 101.5, spyx: 102.1, vegn: 103.8 },
      },
    ],
  };

  contract.validateSnapshot(validRealSnapshot, basket);

  const { doc, root, perf } = buildDashboardDom(basket.constituents);
  await dashboard.initBasketDashboard({
    root,
    document: doc,
    contract,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return validRealSnapshot;
      },
    }),
  });

  assert.equal(perf.hidden, false);
  const svg = perf.querySelector("svg");
  assert.ok(svg, "Expected rendered <svg> comparison chart");
  assert.equal(svg.getAttribute("role"), "img");
  assert.ok(svg.getAttribute("aria-labelledby"), "Expected aria-labelledby on <svg>");
  assert.ok(svg.querySelector("title"), "Expected <title> inside <svg>");
  assert.ok(svg.querySelector("desc"), "Expected <desc> inside <svg>");

  const seriesPaths = svg.querySelectorAll("[data-series-id]");
  assert.equal(seriesPaths.length, 4);
  const dashArrays = new Set(seriesPaths.map((p) => p.getAttribute("stroke-dasharray") || "none"));
  assert.equal(dashArrays.size, 4, "Expected 4 distinct stroke-dasharray styles for non-color accessibility");

  const markers = svg.querySelectorAll("[data-series-marker]");
  assert.equal(markers.length, 4, "Expected endpoint markers for all 4 series");

  const summaryTable = perf.querySelector("table");
  assert.ok(summaryTable, "Expected accessible companion summary <table>");
  assert.ok(perf.textContent.includes("S&P 500 proxy (IVV ETF)"));
  assert.ok(perf.textContent.includes("Model buy-and-hold"));
  assert.ok(perf.textContent.includes("Price return"));
  assert.ok(perf.textContent.includes("USD"));
  assert.ok(perf.textContent.includes("2026-12-02T21:00:00Z"), "Expected latest quote observed_at UTC timestamp");
  assert.ok(perf.textContent.includes("2026-12-02T21:05:00Z"), "Expected snapshot generated_at UTC timestamp");
  assert.ok(perf.textContent.includes("OMC"), "Expected stale symbol OMC disclosed in alert");
  assert.ok(perf.textContent.includes("<img src=x onerror=alert(1)>LicensedFeed"));
  assert.equal(perf.querySelectorAll("img").length, 0, "XSS payload must never instantiate an <img> element");

  // Browser data-basket-id mismatch MUST keep #basket-performance hidden
  const { doc: mismatchDoc, root: mismatchRoot, perf: mismatchPerf } = buildDashboardDom(
    basket.constituents,
    [],
    "/assets/data/basket/snapshot.json",
    "mismatched-basket-version"
  );
  await dashboard.initBasketDashboard({
    root: mismatchRoot,
    document: mismatchDoc,
    contract,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return validRealSnapshot;
      },
    }),
  });
  assert.equal(mismatchPerf.hidden, true);
  assert.equal(mismatchPerf.children.length, 0);
});

test("[slice-4] basket-dashboard.js filters, searches, and sorts all 274 holdings with exact weight subtotals", async () => {
  const contract = await loadModule("assets/js/basket-contract.js");
  const dashboard = await loadModule("assets/js/basket-dashboard.js");
  const basket = readJsonRequired("_data/basket/basket.json");
  const screening = readJsonRequired("_data/basket/screening.json");

  const { doc, root, searchInput, sortSelect, sectorWrap, statusEl, tbody, exclSearch, exclCount } =
    buildDashboardDom(basket.constituents, screening.exclusions);

  await dashboard.initBasketDashboard({
    root,
    document: doc,
    contract,
    fetchImpl: async () => ({ ok: false, status: 404, async json() { return {}; } }),
  });

  assert.ok(statusEl.textContent.includes("274 of 274"));
  assert.ok(statusEl.textContent.includes("100.000%"));

  searchInput.value = "nvidia";
  searchInput.dispatch("input");
  const visibleNvidia = tbody.children.filter((tr) => !tr.hidden);
  assert.equal(visibleNvidia.length, 1);
  assert.equal(visibleNvidia[0].getAttribute("data-symbol"), "NVDA");
  assert.ok(statusEl.textContent.includes("6.875%"));

  searchInput.value = "";
  searchInput.dispatch("input");
  const realEstateBtn = sectorWrap.children.find((b) => b.getAttribute("data-sector-filter") === "Real Estate");
  realEstateBtn.dispatch("click");
  assert.equal(realEstateBtn.getAttribute("aria-pressed"), "true");

  const expectedRealEstate = basket.constituents.filter((c) => c.sector === "Real Estate");
  const visibleRE = tbody.children.filter((tr) => !tr.hidden);
  assert.equal(visibleRE.length, expectedRealEstate.length);
  const expectedREUnits = expectedRealEstate.reduce((s, c) => s + c.initial_weight_units, 0);
  assert.ok(statusEl.textContent.includes(`${(expectedREUnits / 1000).toFixed(3)}%`));

  const allBtn = sectorWrap.children.find((b) => b.getAttribute("data-sector-filter") === "All");
  allBtn.dispatch("click");
  sortSelect.value = "symbol-asc";
  sortSelect.dispatch("change");
  assert.equal(tbody.children[0].getAttribute("data-symbol"), "A");
  assert.equal(tbody.children.at(-1).getAttribute("data-symbol"), "ZTS");

  sortSelect.value = "weight-asc";
  sortSelect.dispatch("change");
  assert.equal(tbody.children[0].getAttribute("data-weight-units"), "100");
  assert.equal(tbody.children.at(-1).getAttribute("data-symbol"), "AAPL");

  exclSearch.value = "turbotax";
  exclSearch.dispatch("input");
  assert.ok(exclCount.textContent.includes("1 of 106"));
});

test("[slice-4] _data/navigation.yml and _pages/basket.html define route, last-tab order, front matter, hidden chart container, and disclosures", () => {
  const navYml = readTextRequired("_data/navigation.yml");
  assert.match(navYml, /title:\s*["']?Agentic Investing Experiment["']?/);
  assert.match(navYml, /url:\s*\/agentic-investing-experiment\//);
  const navTitles = [...navYml.matchAll(/^\s*-\s*title:\s*["']?([^"'\r\n]+)["']?/gm)].map((m) => m[1].trim());
  assert.equal(navTitles.at(-1), "Agentic Investing Experiment", "Expected Agentic Investing Experiment to be the very last tab");

  const pageHtml = readTextRequired("_pages/basket.html");
  assert.match(pageHtml, /^---\s*\n[\s\S]*?^title:\s*["']?Agentic Investing Experiment["']?/m);
  assert.match(pageHtml, /^---\s*\n[\s\S]*?^description:\s*\S+/m);
  assert.match(pageHtml, /^---\s*\n[\s\S]*?^permalink:\s*\/agentic-investing-experiment\//m);
  assert.match(pageHtml, /id="basket-performance"[^>]*hidden/);
  assert.match(pageHtml, /data-snapshot-url=/);
  assert.match(pageHtml, /basket-contract\.js/);
  assert.match(pageHtml, /basket-dashboard\.js/);
  assert.match(pageHtml, /site\.data\.basket\.basket/);
  assert.match(pageHtml, /site\.data\.basket\.screening/);
});
