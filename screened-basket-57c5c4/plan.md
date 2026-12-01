# Implementation Plan: Custom Screened Basket Page & Performance Engine (`screened-basket-57c5c4`)

## Execution Strategy
- [x] Standard Single Agent (Fast, atomic tasks)
- [ ] Sequential Subagents (`Workspace: inherit`) — *Recommended for 5 or more complex multi-file slices or external plan handoffs*

## Environment, Module Sharing & Test Harness Setup
- **Isolated Worktree**: `/Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4` (branch `gemini/screened-basket-57c5c4` off `jerry`).
- **Isolated Test Env**: Initialize via `python3 ~/.gemini/scripts/setup_review_env.py /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4`.
- **Handoff Source Directory (Read-Only Copy Origin)**: `/Users/jerrylin/Desktop/polished_repos/jerrylin96.github.io/screened-sp500/index-dashboard-handoff` (never read by tests at runtime so worktrees and GitHub Actions CI run completely standalone; tests verify exact 64-char SHA-256 digests from `SHA256SUMS.txt`).
- **Cross-Environment Single Source of Truth (Zero Duplication, Zero `.mjs` Browser MIME Risk)**:
  - No `package.json` is added. Browser scripts in `assets/js/` (`assets/js/basket-contract.js` and `assets/js/basket-dashboard.js`) use classic `.js` UMD wrappers (`if (typeof module !== "undefined" && module.exports) module.exports = api; else globalThis.BasketContract = api;`), loaded in `_pages/basket.html` via `<script defer src="{{ '/assets/js/basket-contract.js' | relative_url }}"></script>` and `<script defer src="{{ '/assets/js/basket-dashboard.js' | relative_url }}"></script>`.
  - `scripts/basket/performance.mjs` imports `{ validateSnapshot, resolveBenchmarkConfig }` directly from `../../assets/js/basket-contract.js` (Node ESM seamlessly imports CommonJS `module.exports`), keeping `scripts/` excluded from `_site/` with zero browser 404s and zero validator duplication.
- **Collection-Safe RED Test Harness (`scripts/basket/test_basket.mjs` & `scripts/test_basket_suite.py`)**:
  - `scripts/basket/test_basket.mjs` uses dynamic `await loadModule(relPath)` helpers inside individual `test(...)` blocks (converting `ERR_MODULE_NOT_FOUND` / `ENOENT` into `assert.fail(...)` behavioral assertion failures rather than top-level static `import` crashes) so Phase 2 RED test runs collect and execute cleanly (`Adversarial Test Reviewer` gate) and per-task slice runs stay isolated before later task files exist.
  - `scripts/test_basket_suite.py` defines 4 isolated `unittest.TestCase` methods (`test_manifest_and_privacy`, `test_performance_and_contracts`, `test_ingestion_and_private_twr`, `test_dashboard_and_site`), each invoking `node --test --test-name-pattern <slice_regex> scripts/basket/test_basket.mjs`.
  - **Built-Site Verification (`BASKET_SITE_DIR` + `bundle check`)**: `test_dashboard_and_site` **unconditionally** asserts `_pages/basket.html` and `_data/navigation.yml` source files and markers (guaranteeing deterministic RED failure even without `_site/`). In addition, if `BASKET_SITE_DIR` is set in the environment, it **unconditionally** runs full rendered `basket/index.html`, `standard_site.py check --site <dir>`, and `_site/` privacy-leak assertions against `BASKET_SITE_DIR`; when `BASKET_SITE_DIR` is unset, it checks `bundle check` (`returncode == 0`), auto-builds Jekyll into `tempfile.TemporaryDirectory()`, and executes the exact same rendered assertions (avoiding exit-127 crashes on bare `ubuntu-24.04` runners before `actions/jekyll-build-pages@v1` while running full rendered verification locally).

---

## Atomic Task Breakdown (<= 5 files per task)

### Task 1: Privacy Exclusion Guardrails & Public Basket Manifests
- **Dependencies**: None
- **Files Touched (4)**:
  1. `.gitignore`
  2. `_config.yml`
  3. `_data/basket/basket.json`
  4. `_data/basket/screening.json`
- **RED Test Spec (`[slice-1]` in `scripts/basket/test_basket.mjs` & `test_manifest_and_privacy` in `scripts/test_basket_suite.py`)**:
  - Assert `.gitignore` contains `screened-sp500/` and `.private/`.
  - Assert `_config.yml` `exclude:` lists `screened-sp500`, `.private`, and `scripts`.
  - Assert `_data/basket/basket.json` exists with exact SHA-256 `251dd419c5303e15323c84d7f4d26a50dd1f3df3b9678fcfe67d52449c4fae8d` (`basket_id === "screened-us-large-cap-2026-11-30-v1"`, `constituent_count === 274`, `weight_units_denominator === 100000`, `baseline_status === "not_initialized"`).
  - Assert `_data/basket/screening.json` exists with exact SHA-256 `a7f9455e2126be08c1938e9e39cae85c614bf400990b9a840632b4683646447d` (`eligible_common_stock_lines === 399`, `selected_stock_lines === 274`, `106` exclusions including `HOLX` and `SKYD WS`, `125` `eligible_but_omitted` entries).
- **GREEN Implementation Target**:
  - Update `.gitignore` and `_config.yml` `exclude:` to block `screened-sp500` and `.private`.
  - Copy `/Users/jerrylin/Desktop/polished_repos/jerrylin96.github.io/screened-sp500/index-dashboard-handoff/public-data/basket.json` and `.../public-data/screening.json` verbatim into `_data/basket/`.
- **Verify Command**:
  ```bash
  python3 ~/.gemini/scripts/run_in_env.py /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4 pytest scripts/test_basket_suite.py -k test_manifest_and_privacy
  ```

---

### Task 2: Shared Contract, Buy-and-Hold Engine, Corporate Actions & Committed Snapshot
- **Dependencies**: Task 1
- **Files Touched (5)**:
  1. `_data/basket/benchmarks.json`
  2. `assets/data/basket/snapshot.json`
  3. `assets/js/basket-contract.js`
  4. `scripts/basket/fixtures/buy-and-hold.json`
  5. `scripts/basket/performance.mjs`
- **RED Test Spec (`[slice-2]` in `scripts/basket/test_basket.mjs` & `test_performance_and_contracts` in `scripts/test_basket_suite.py`)**:
  - Assert `_data/basket/benchmarks.json` matches SHA-256 `bfcc97bb0202c331c263d1ed4c7dcc3b4dc8d6ac60376593b79b10cc472449cb` and `scripts/basket/fixtures/buy-and-hold.json` matches SHA-256 `e0d24abbf42672d2949d747fdeb6257b1fb1b31165e45d9aa1e0d2ce780abc4a`.
  - **Weights & Symbol Mapping**: `weightsFromManifest` validates all 274 integer units summing to `100000` (`1.0`); `validateWeights` throws on empty, duplicate, missing, zero, negative, or non-unit-sum weights; `mapCanonicalToProvider` / `mapProviderQuotesToCanonical` translates provider tickers without mutating canonical manifest symbols and throws on duplicate targets or `currency !== "USD"`.
  - **Buy-and-Hold vs Rebalancing**: Flat prices equal `100.0`; `scripts/basket/fixtures/buy-and-hold.json` (`100 -> 150 -> 100`) matches expected levels within `1e-10` and differs from daily-rebalanced `112.5`.
  - **Series Alignment & Basis Parity**: `computeComparisonSeries` enforces `t0 >= formation_date` (unless `allowHypotheticalBacktest: true`), rejects mismatched `return_basis` (`"price_return"` vs `"total_return"`) or mismatched ETF `price_basis` (`"market_price"` vs `"nav"`), and rejects misaligned/missing benchmark timestamps.
  - **Splits & Total Return**: `applySplitFactors` proves `2:1` and `10:1` split invariance (`< 1e-10`) and throws when `adjustment_basis: "raw"` quotes are mixed with `"split_adjusted"` baseline without split events. `totalReturnSeries` Submode A throws when cash `dividends` are passed on `"total_return_adjusted"` series; Submode B applies deterministic `ex_date > t0` share-multiplier reinvestment `M_i <- M_i * (1 + div / P_i(ex_date))` once, ignores `ex_date <= t0`, and throws on duplicate `(symbol, ex_date)` events or invalid ex-date prices.
  - **Missing/Stale Quotes, Benchmark Fallback & Snapshot Validator**: Missing/zero/negative prices suppress basket level (`basket_level: null`, `status: "degraded"`) without renormalizing remaining weights; `allowCarryForward: true` carries forward last valid post-`t0` price bounded by `maxStaleSteps` with `stale_symbols`, `completeness_ratio`, and `status: "stale"`. `resolveBenchmarkConfig` & `validateSnapshot` (in UMD `assets/js/basket-contract.js`, re-exported by `scripts/basket/performance.mjs`) enforce exact `"S&P 500 proxy (IVV ETF)"` label when exact S&P 500 index entitlement is absent, validate committed `assets/data/basket/snapshot.json` (`status: "not_initialized"`, `synthetic: false`), and reject malformed/non-USD/mislabeled payloads.
- **GREEN Implementation Target**:
  - Copy `/Users/jerrylin/Desktop/polished_repos/jerrylin96.github.io/screened-sp500/index-dashboard-handoff/public-data/benchmarks.json` to `_data/basket/benchmarks.json` and `.../fixtures/buy-and-hold.json` to `scripts/basket/fixtures/buy-and-hold.json`.
  - Create `assets/data/basket/snapshot.json` (`status: "not_initialized"`, `synthetic: false`, `observations: []`).
  - Implement UMD `assets/js/basket-contract.js` (`validateSnapshot`, `resolveBenchmarkConfig`) and ES module `scripts/basket/performance.mjs`.
- **Verify Command**:
  ```bash
  python3 ~/.gemini/scripts/run_in_env.py /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4 pytest scripts/test_basket_suite.py -k test_performance_and_contracts
  ```

---

### Task 3: Offline Snapshot Ingestion CLI Boundary & Private Confirmed-Fill TWR Ledger
- **Dependencies**: Task 2
- **Files Touched (2)**:
  1. `scripts/basket/build_snapshot.mjs`
  2. `scripts/basket/private_fills.mjs`
- **RED Test Spec (`[slice-3]` in `scripts/basket/test_basket.mjs` & `test_ingestion_and_private_twr` in `scripts/test_basket_suite.py`)**:
  - **Ingestion & Cache Boundary (`build_snapshot.mjs`)**:
    - Missing credentials or missing `MARKET_DATA_PUBLIC_DISPLAY_ENTITLED=true` returns clean `status: "not_initialized"`, `synthetic: false` (or marks an existing initialized snapshot `"stale"`/`"degraded"` on upstream outage).
    - Batches 277 symbols according to `batchSize`, bounds retries, honors HTTP `429` `Retry-After` headers via injected `fetchImpl`, and never treats numeric prices (`429.00`, `500.00`) as error codes.
    - `--demo-fixture` generates `synthetic: true` test snapshots to a temp/scratch file and **unconditionally throws** if `--out` resolves to `assets/data/basket/snapshot.json` or anywhere inside `_site/`.
  - **Private TWR Ledger (`private_fills.mjs`)**:
    - Computes exact sub-period TWR (`V_{k+1,start} = V_{k,end} + CF_{ext,k}`, `TWR_level = 100 * prod_k(V_{k,end}/V_{k,start})`) invariant to external `deposit`/`withdrawal` amounts, retaining `dividend`/`interest`/`fee`/fills in tracked cash.
    - Rejects unconfirmed/queued orders (`status !== "filled"`), rejects static position snapshots lacking fill ledger, and sets `partial_cash_interval: true` when confirmed fills span multiple timestamps after initial funding.
    - Sanitized export contains normalized levels and timestamps only — zero share counts, dollar balances, cash amounts, account IDs, or order IDs.
- **GREEN Implementation Target**:
  - Implement `scripts/basket/build_snapshot.mjs` and `scripts/basket/private_fills.mjs` using Node standard library only.
- **Verify Command**:
  ```bash
  python3 ~/.gemini/scripts/run_in_env.py /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4 pytest scripts/test_basket_suite.py -k test_ingestion_and_private_twr
  ```

---

### Task 4: Public `/basket/` Page, Navigation, Accessible Styles & Conditional Dashboard JS
- **Dependencies**: Task 1, Task 2, Task 3
- **Files Touched (4)**:
  1. `_data/navigation.yml`
  2. `_pages/basket.html`
  3. `assets/css/main.css`
  4. `assets/js/basket-dashboard.js`
- **RED Test Spec (`[slice-4]` in `scripts/basket/test_basket.mjs` & `test_dashboard_and_site` in `scripts/test_basket_suite.py`)**:
  - **Palette & CSS Semantics**: Verify WCAG relative-luminance contrast `>= 4.5:1` for text and `>= 3.0:1` for all 4 SVG series strokes in both light (`rgb(255,255,255)`) and dark (`rgb(18,22,27)`) themes; verify `.prose .basket-table { display: table; width: 100%; }` and `[hidden] { display: none !important; }` in `assets/css/main.css`.
  - **Conditional Performance DOM & XSS Guard**: Using a lightweight DOM harness in `test_basket.mjs`, verify UMD `assets/js/basket-dashboard.js`:
    - Leaves `#basket-performance` strictly `hidden === true` with `0` child nodes when snapshot is missing, HTTP error, `"not_initialized"`, `"unconfigured"`, or `synthetic: true` (without `allowSyntheticForTest: true`).
    - When given a valid `synthetic: false` initialized snapshot (`"ok"` / `"stale"` / `"degraded"`), un-hides `#basket-performance`, renders `<svg role="img" aria-labelledby>` with `<title>`/`<desc>`, 4 distinct `stroke-dasharray` curves + markers, companion summary `<table>`, explicit mode/basis/currency/provider/session/freshness/`S&P 500 proxy (IVV ETF)` labels, and neutralizes XSS payloads (`<img onerror=...>`) via `textContent`.
  - **Holdings Search, Sector Filter & Sort**: Verify text search (`symbol` + `name`), sector filter buttons (`aria-pressed`), and sort options accurately filter/order all 274 rows and compute exact visible weight sum (`100.000%` unfiltered).
  - **Unconditional Source + Built-Site & Privacy Leak Scan**: Unconditionally assert `_data/navigation.yml` includes `/basket/` and `_pages/basket.html` includes `basket-performance` (`hidden`), `basket-contract.js`, `basket-dashboard.js`, and Liquid bindings; and via `BASKET_SITE_DIR` / `bundle check` auto-build, verify rendered `basket/index.html` contains all 274 symbols, `100.000%` total weight, 4 exclusion categories, `HOLX`/`SKYD WS` disclosure, 106 exclusions, 125 omitted tail stocks, active `Basket` nav link, passes `scripts/standard_site.py check --site <dir>`, and zero private files or brokerage identifiers exist in `<dir>` or `git ls-files`.
- **GREEN Implementation Target**:
  - Add `Basket` (`/basket/`) to `_data/navigation.yml`.
  - Create `_pages/basket.html` rendering build-time semantic HTML from `site.data.basket.*`.
  - Add minimal, accessible responsive styles to `assets/css/main.css`.
  - Implement dependency-free UMD `assets/js/basket-dashboard.js` (`createElement` / `createElementNS` / `textContent` only).
- **Verify Command**:
  ```bash
  bundle exec jekyll build --source /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4 --destination /tmp/jlin-basket-site
  BASKET_SITE_DIR=/tmp/jlin-basket-site python3 ~/.gemini/scripts/run_in_env.py /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4 pytest
  python3 /Users/jerrylin/.gemini/tmp/worktrees/screened-basket-57c5c4/scripts/standard_site.py check --site /tmp/jlin-basket-site
  ```
