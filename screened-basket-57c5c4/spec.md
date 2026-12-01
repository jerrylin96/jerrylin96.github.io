# Specification: Custom Screened Basket Page & Performance Engine (`screened-basket-57c5c4`)

## 1. Objectives
Add a public, responsive **Basket** tab (`/basket/`) to `jlin404.com` (static Jekyll 3.10 on GitHub Pages) displaying the versioned 274-stock custom screened U.S. large-cap basket (`screened-us-large-cap-2026-11-30-v1`), sector allocation summary, searchable/filterable/sortable holdings table, and concise screening/exclusions/provenance notes, backed by a verified buy-and-hold performance & snapshot ingestion module.

### Explicit User Spec Adjustment (Zero Unbacked UI Clutter)
- **Skip Robinhood MCP in this session**: At `2026-12-01 04:03 UTC` (`11:03 PM EST` on formation day `2026-11-30`), U.S. markets have not opened since order submission (`03:30:45 UTC` queued/unfilled), and Robinhood's read-only MCP exposes personal account/order endpoints rather than public-display-licensed historical/benchmark quotes.
- **Show nothing at all when performance/account data is unavailable**: With `$0` paid API budget and zero completed post-formation daily closes tonight, the public `/basket/` page **must render nothing at all** for the performance comparison chart, quote-status banners, Demo Fixture toggles, or personal-account performance when `snapshot.json` is missing, `"not_initialized"`, `"unconfigured"`, or `synthetic: true`. No fake/demo performance curves and no "API unconfigured / setup pending" placeholder boxes appear on the public page.
- **Turnkey future revisit**: Ship and test the complete calculation module, snapshot contract validator, offline ingestion/cache CLI boundary, private confirmed-fill TWR calculator, and conditional SVG chart renderer so dropping a real licensed `snapshot.json` (`synthetic: false`) automatically activates the normalized comparison chart and provenance badges in a future session without refactoring.

---

## 2. Scope & Architecture

### 2.1 Navigation, Page & Styling Integration
- **Navigation (`_data/navigation.yml`)**: Add `{ title: "Basket", url: /basket/ }` alongside `Publications`, `Writing`, and `CV`. Active state (`aria-current="page"`) works automatically via existing `_includes/header.html` (`page.url == link.url`).
- **Page (`_pages/basket.html`)**: Uses `layout: page`, `title: "Screened Basket"`, `permalink: /basket/`, `description` metadata for OpenGraph/SEO, `data-snapshot-url="{{ '/assets/data/basket/snapshot.json' | relative_url }}"`, and Standard.site publication discovery header (`_includes/standard-site.html`; non-collection page).
- **Stylesheet & Contrast (`assets/css/main.css`)**:
  - Extend `assets/css/main.css` using the site's 4-color `standard_site.theme` CSS custom properties (`--bg`, `--fg`, `--accent`, `--accent-fg`, `--muted`, `--rule`, `--surface`) across light (`rgb(255, 255, 255)` bg) and `@media (prefers-color-scheme: dark)` (`rgb(18, 22, 27)` bg).
  - Because `scripts/standard_site.py` only checks the 4 base manifest colors, `scripts/basket/test_basket.mjs` explicitly computes WCAG relative-luminance contrast ratios on all new UI text colors (`>= 4.5:1`) and 4 SVG series stroke colors (`>= 3.0:1`) in both light and dark modes.
  - Because `_layouts/page.html` wraps content inside `.prose` (where `assets/css/main.css` sets `.prose table { display: block }`), override `.prose .basket-table { display: table; width: 100%; }` inside `.basket-table-wrap { overflow-x: auto; }` to preserve full-width layout and native table accessibility semantics in Safari/VoiceOver, and enforce `[hidden] { display: none !important; }`.
  - Responsive layout adapts cleanly across mobile (`<= 32rem`) and desktop (`44rem` measure).

### 2.2 Public Static Data & Privacy Isolation
- **Committed Public Data**:
  - `_data/basket/basket.json`: Exact 274-constituent manifest (`screened-us-large-cap-2026-11-30-v1`, `weight_units_denominator: 100000`, `formation_date: "2026-11-30"`, `reference_holdings_date: "2026-11-27"`, `baseline_status: "not_initialized"`). Never silently replaced with the 399-line `screened-reference.json`, and canonical symbols are never mutated.
  - `_data/basket/screening.json`: Applied exclusion rules, subsidiary/business interpretation, construction method (`399` eligible common-stock lines -> `274` sampled stocks covering `96.33%` of eligible weight, `3.67%` active share), `106` excluded IVV holding lines (including `104` operating-company exclusions plus `1` acquisition residual `HOLX` and `1` warrant `SKYD WS`), and `125` eligible-but-omitted tail stocks.
  - `_data/basket/benchmarks.json`: Benchmark definitions (`S&P 500`, `SPYX`, `VEGN`) and explicit `S&P 500 proxy (IVV ETF)` fallback specification.
  - `assets/data/basket/snapshot.json`: Versioned public snapshot contract consumed by `/basket/`. Default committed state has `schema_version: 1`, `basket_id: "screened-us-large-cap-2026-11-30-v1"`, `status: "not_initialized"`, `synthetic: false`, `performance_baseline: null`, `observations: []`.
- **Leak Prevention**:
  - Add `screened-sp500` and `.private` to `.gitignore` and `exclude:` in `_config.yml` (retaining `scripts` in `_config.yml` `exclude:`).
  - Never copy `screened-sp500/trading-records/`, `index-dashboard-handoff.zip`, brokerage logs, account/order IDs, credentials, fill share counts, or dollar balances into repo-tracked or `_site/`-rendered files.

### 2.3 Progressive-Enhancement Page Structure (`/basket/`)
1. **Summary & Provenance Header**:
   - States basket ID (`screened-us-large-cap-2026-11-30-v1`), formation date (`2026-11-30`), IVV reference holdings date (`2026-11-27`), constituent count (`274`), and exact weight semantics ("Initial model target weights summing to 100.000%; weights drift with prices under buy-and-hold and do not represent live brokerage balances or historical pre-formation membership").
2. **Conditional Performance Section (`#basket-performance`, `hidden` by default, XSS-safe DOM)**:
   - Built strictly with `document.createElement`, `document.createElementNS`, and `textContent` (`innerHTML` interpolation of snapshot strings is prohibited).
   - **Browser Guard**: When `snapshot.json` is missing, unreadable, `status === "not_initialized"`, `status === "unconfigured"`, or `snapshot.synthetic === true` (unless `options.allowSyntheticForTest === true` is explicitly passed in unit tests, which also stamps a visible `SYNTHETIC DEMO` badge), `#basket-performance` stays `hidden` (`display: none`, empty inner DOM) — **shows nothing at all** on the public page.
   - When `snapshot.json` passes `validateSnapshot` with `synthetic === false` and `status` in `{"ok", "stale", "degraded"}`: un-hides and renders:
     - Accessible responsive inline `<svg role="img" aria-labelledby="...">` (`<title>` + `<desc>`) normalized to `100.0` at common `t0` comparing the 4 series (`Custom Screened Basket`, `S&P 500` or `S&P 500 proxy (IVV ETF)`, `SPYX`, `VEGN`) using **both** >= 3:1 contrast colors **and** non-color differentiation (4 distinct `stroke-dasharray` styles: solid, long-dash, short-dash, dash-dot, plus distinct SVG endpoint markers and an accessible companion summary `<table>` of latest levels and % change since `t0`).
     - Explicit provenance metadata strip: calculation mode (`Model buy-and-hold` vs `Actual confirmed-fill TWR`), return basis (`Price return` vs `Total return`), ETF price basis (`Market price` vs `NAV`), currency (`USD`), baseline `t0` (`baseline_data_version`), provider/feed name, `generated_at` and latest quote `observed_at` UTC timestamps, market session (`regular`, `closed`, `pre`, `after`), and feed freshness (`real_time`, `limited_exchange`, `delayed`, `end_of_day`, `stale`) with `delay_seconds`.
     - If an *already-initialized* feed becomes `"stale"` or `"degraded"`, renders an explicit stale/degraded alert listing `stale_symbols` / `missing_symbols` and `completeness_ratio` without fabricating fresh points or renormalizing available symbols.
3. **Sector Allocation Breakdown & Interactive Filter**:
   - Sector summary derived from exact integer `initial_weight_units` across all 274 constituents, with accessible filter buttons (`aria-pressed`) to filter holdings by sector.
4. **Searchable, Filterable, Sortable 274-Stock Holdings Table**:
   - Build-time Liquid renders all 274 rows (`Symbol`, `Company`, `Sector`, `Initial target weight` formatted as `X.XXX%`, footer total `100.000%`) so the full table works without JavaScript.
   - Vanilla JS (`assets/js/basket-dashboard.js`) enhances with text search (`symbol` + `name`), sector filter, sort selector (`Weight high-low`, `Weight low-high`, `Symbol A-Z`, `Sector A-Z`), and `aria-live="polite"` status (`Showing N of 274 constituents · Y.YYY% initial weight`).
5. **Methodology, Exclusions & Omitted Tail Disclosure**:
   - Concise prose summarizing the 4 requested exclusions (`Oil, coal and gas companies`, `Tax preparation software companies`, `Meat and dairy companies`, `Manufacturers of internal-combustion-engine vehicles`), applied direct/subsidiary/utility/restaurant/combustion-equipment interpretation, sampling approximation (`274` of `399` eligible common-stock lines covering `96.33%` weight, `3.67%` active share), and differences vs `S&P 500`, `SPYX`, and `VEGN`.
   - Explicitly notes that the `106` excluded IVV holding lines include an acquisition cash/residual holding (`HOLX`) and a warrant (`SKYD WS`), so `106` counts excluded IVV lines rather than distinct operating companies.
   - Collapsible `<details>` disclosures for (a) the 106 excluded IVV lines with per-line reason and text filter, and (b) the 125 eligible-but-omitted tail stocks.

---

## 3. Calculation, Data Contracts & Adapter Boundaries (`scripts/basket/`)

### 3.1 Core Calculation & Contract Module (`scripts/basket/performance.mjs`)
- **Weight Validation (`validateWeights`, `weightsFromManifest`)**:
  - Validates `initial_weight_units > 0` safe integers summing to `weight_units_denominator === 100000`, `constituent_count === 274`, unique non-empty symbols, and `|sum(w_i) - 1| <= 1e-10`.
- **Provider-Symbol Mapping (`mapCanonicalToProvider`, `mapProviderQuotesToCanonical`)**:
  - Translates canonical manifest symbols (e.g., `BRK.B` / dot-class tickers if ever present) to provider-specific symbols via an explicit `providerSymbolMap` dictionary without mutating canonical symbols in `basket.json`. Rejects duplicate mapped targets, missing mappings, or quotes whose `currency !== "USD"`.
- **Model Price-Return Series (`buyAndHoldLevel`, `benchmarkLevel`, `computeComparisonSeries`)**:
  - `model_level(t) = 100 * sum_i[w_i * P_i(t) / P_i(t0)]`
  - `benchmark_level(t) = 100 * B(t) / B(t0)`
  - Requires one common `baseline_timestamp` `t0` (`t0 >= formation_date` unless `allowHypotheticalBacktest: true` is explicitly passed) where all 274 constituents and all active benchmarks have finite positive `USD` prices.
  - **Cross-Series Basis Parity**: Rejects mixing `return_basis` (`"price_return"` vs `"total_return"`) across basket and benchmarks (e.g., S&P 500 price index paired with total-return basket/ETFs, or dividend-adjusted ETF series paired with price-return basket). Requires ETF benchmarks (`IVV`, `SPYX`, `VEGN`) to declare matching `price_basis` (`"market_price"` or `"nav"`) and never subtracts ETF expense ratios a second time.
  - **Timestamp Alignment**: Observations must share identical sorted timestamps across basket and all active benchmarks; missing or misaligned benchmark timestamps throw or suppress that observation rather than plotting staggered dates.
- **Deterministic Corporate-Action & Total-Return Math (`applySplitFactors`, `totalReturnSeries`)**:
  - **Splits**: Applying post-`t0` split ratios (`split_ratio = new_shares / old_shares`, e.g. `2` for a 2-for-1 split where raw price halves to `P / 2`, adjusted via `P_adj = P_raw * split_ratio` on `(ex_date <= t)`) yields identical `model_level(t)` to pre-adjusted historical series (`< 1e-10` tolerance). Rejects mixing `adjustment_basis: "raw"` quotes with `"split_adjusted"` baseline prices unless explicit post-`t0` split events are provided and applied.
  - **Total Return (`return_basis: "total_return"`)**:
    - Submode A (`adjustment_basis: "total_return_adjusted"`): computes `100 * sum_i[w_i * TR_i(t) / TR_i(t0)]` directly on verified split-and-dividend-adjusted series; **throws** if a non-empty `dividends` array is also supplied (`Dividends already embedded in total_return_adjusted series`).
    - Submode B (`adjustment_basis: "split_adjusted"` + explicit `dividends`): uses **deterministic ex-date share reinvestment** strictly for `ex_date > t0` (dividends with `ex_date <= t0` are ignored as pre-baseline): on each chronologically ordered observation `t_m`, for every unique dividend event `(symbol, ex_date, amount_per_share)` with `t_{m-1} < ex_date <= t_m`, `amount_per_share > 0`, and valid positive ex-date close `P_i(ex_date) > 0`, updates constituent share multiplier `M_i <- M_i * (1 + amount_per_share / P_i(ex_date))` (with `M_i(t0) = 1`), then evaluates `level(t_m) = 100 * sum_i[w_i * M_i(t_m) * P_i(t_m) / P_i(t0)]`. Throws on duplicate `(symbol, ex_date)` events, non-positive dividend amounts, or missing/non-positive `P_i(ex_date)`.
- **Missing Quotes, Carry-Forward & Error Handling**:
  - Never treats `null`, `undefined`, `0`, `NaN`, or negative prices as zero, and **never** drops unavailable symbols and renormalizes remaining holdings.
  - Default (`allowCarryForward: false`): any missing constituent/benchmark quote suppresses aggregate levels at `t` (`basket_level: null`, `status: "degraded"`, `missing_symbols` recorded).
  - Optional carry-forward (`allowCarryForward: true`, bounded by `maxStaleSteps`): carries forward last valid post-`t0` price for missing symbols with original `w_i`, recording `stale_symbols`, `completeness_ratio = valid_count / 274`, and `status: "stale"`.
- **Benchmark Label Enforcement (`resolveBenchmarkConfig`)**:
  - Exact `"S&P 500"` label is valid only when `sp500` series has `kind: "index"`, `entitled: true`, and non-empty `provider_symbol`. Otherwise `IVV` fallback MUST carry exact `label: "S&P 500 proxy (IVV ETF)"` and `is_proxy: true` (throws if `IVV` is labeled `"S&P 500"`).
- **Snapshot Schema Validator (`validateSnapshot`)**:
  - Validates `schema_version === 1`, `basket_id === manifest.basket_id`, `status` in `{"not_initialized", "unconfigured", "ok", "stale", "degraded"}`, boolean `synthetic`, `mode` in `{"model", "actual_twr"}`, `return_basis` in `{"price_return", "total_return"}`, `price_basis` in `{"market_price", "nav"}`, `currency === "USD"`, `generated_at` (UTC ISO-8601), and when initialized (`status` in `{"ok", "stale", "degraded"}`): `baseline_timestamp` (`t0`), `baseline_data_version`, `provider`, `feed`, `freshness` in `{"real_time", "limited_exchange", "delayed", "end_of_day", "stale"}`, non-negative `delay_seconds`, `session` in `{"regular", "closed", "pre", "after"}`, `sp500_source` (enforcing proxy label rule), per-quote `{ price, currency: "USD", observed_at, valid, stale }`, `missing_symbols`, `stale_symbols`, `completeness_ratio` in `[0, 1]`, and aligned `observations`.

### 3.2 Ingestion & Snapshot CLI (`scripts/basket/build_snapshot.mjs`)
- **Production / Unconfigured Adapter**: Reads `MARKET_DATA_PROVIDER`, `MARKET_DATA_API_KEY`, and `MARKET_DATA_PUBLIC_DISPLAY_ENTITLED=true`; batches up to provider symbol limits across the 277 symbols; bounds retries and honors HTTP `429` + `Retry-After` headers without inspecting numeric price values for error sentinels. When unconfigured, writes clean `status: "not_initialized"`, `synthetic: false`; on upstream failure after initialization, preserves last valid snapshot marked `status: "stale"` or `"degraded"`.
- **Offline Fixture Adapter (`--demo-fixture --out <path>`)**: Generates `synthetic: true` test snapshots ONLY to non-public paths; **unconditionally refuses** to write `synthetic: true` data to `assets/data/basket/snapshot.json` or `_site/`.

### 3.3 Private Actual-Portfolio TWR Ledger (`scripts/basket/private_fills.mjs`)
- Computes cash-flow-adjusted sub-period **Time-Weighted Return (TWR)** strictly from confirmed ledger events:
  - Rejects unconfirmed/queued orders (`status !== "filled"`) and rejects computing historical returns from a static position snapshot lacking fill/cash events.
  - **Income & Internal Event Rule**: Cash dividends (`dividend`), `interest`, `buy`/`sell` executions, and `fee` events are **retained/settled inside tracked portfolio cash** (`cash_t`) and holdings (`shares_{i,t}`) so portfolio market value is `V(t) = cash(t) + sum_i[shares_i(t) * P_i(t)]` (dividends are not auto-reinvested unless actual confirmed `buy` fill events exist).
  - **External Cash-Flow Sub-Period Equation**: External flows `CF_{ext,k}` (`deposit > 0`, `withdrawal < 0`) split valuation sub-periods: starting at common post-fill baseline `t0_actual` with `V_{0,start} = V(t0_actual) > 0`, for each sub-period `k`, `r_k = V_{k,end} / V_{k,start}` and `V_{k+1,start} = V_{k,end} + CF_{ext,k}` (throws if any `V_{k,start} <= 0`), yielding `TWR_level(t_n) = 100 * prod_{k=0..n-1} r_k`.
  - **Staged-Fill Disclosure**: If confirmed fills occur across multiple timestamps after initial funding (`first_fill_at < last_initial_fill_at`), sets `partial_cash_interval: true` (or starts at post-fill `t0_actual` when specified).
  - Sanitized aggregate export strips all share quantities, dollar balances, cash amounts, account IDs, and order IDs, keeping `mode: "actual_twr"` strictly separate from `mode: "model"`.

---

## 4. Boundaries & Non-Goals
- **Zero Trading Operations**: Never place, repeat, modify, cancel, sell, or rebalance any brokerage order.
- **Zero Runtime LLM / MCP Calls**: Live website serves static HTML/CSS/JS + static JSON only.
- **Zero Primary Workspace Mutation**: All edits stay in `/Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4` on branch `gemini/screened-basket-57c5c4`; `jerry` is never modified or pushed by the agent.
- **Zero Frontend Bloat**: Native Jekyll Liquid + semantic HTML + dependency-free ES modules (`Ponytail`).

---

## 5. Acceptance & Testing Strategy
1. `node --test scripts/basket/test_basket.mjs`:
   - 274 weights sum to `1` (`100000` units); duplicate/zero/missing weights throw.
   - Flat-market baseline equals `100.0`; `buy-and-hold.json` (`100 -> 150 -> 100`) passes and diverges from daily-rebalanced `112.5`.
   - Common baseline `t0`, `USD` currency check, `return_basis` / `price_basis` cross-series parity, and timestamp alignment enforced across basket + `S&P 500` / `IVV` + `SPYX` + `VEGN`.
   - Provider-symbol mapping translates tickers without mutating canonical manifest symbols.
   - Split invariance passes; mixing raw quotes with split-adjusted baseline throws.
   - Total-return Submode A rejects double-counted dividends; Submode B applies `ex_date > t0` share reinvestment once and throws on duplicate `(symbol, ex_date)` events.
   - Missing/zero/negative prices suppress aggregate without renormalizing remaining holdings; carry-forward marks `stale_symbols` and `status: "stale"`; HTTP `429` (`Retry-After`) handled cleanly.
   - `IVV` fallback enforces exact `"S&P 500 proxy (IVV ETF)"` label; `build_snapshot.mjs` refuses writing `synthetic: true` to `assets/data/basket/snapshot.json`.
   - Private TWR ledger verifies deposit/withdrawal invariance, staged-fill `partial_cash_interval: true`, rejection of queued/unfilled orders, and stripping of private balances/quantities.
   - Contrast & DOM check: WCAG `>= 4.5:1` text and `>= 3.0:1` 4-series SVG stroke contrast in both light and dark modes; non-color `stroke-dasharray` differentiation; XSS-safe DOM rendering; `#basket-performance` remains completely hidden for `"not_initialized"`, `"unconfigured"`, and public `synthetic: true` snapshots; search & sector filter narrow all 274 holdings accurately.
2. `bundle exec jekyll build` + `python3 scripts/standard_site.py check` + `python3 -m unittest discover -s scripts`:
   - Clean Jekyll 3 build, valid Standard.site verification, `/basket/index.html` contains all 274 holdings and screening disclosures, and automated `_site/` + `git ls-files` leak scan confirms zero private trading records or brokerage identifiers.
