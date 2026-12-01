(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./basket-contract.js"));
  } else {
    root.BasketDashboard = factory(root.BasketContract);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (defaultContract) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  function formatUnitsPercent(units) {
    const safe = Number(units) || 0;
    const whole = Math.floor(safe / 1000);
    const rem = String(Math.abs(safe % 1000)).padStart(3, "0");
    return whole + "." + rem + "%";
  }

  function hidePerformance(perfEl) {
    if (!perfEl) return;
    perfEl.replaceChildren();
    perfEl.setAttribute("hidden", "");
    perfEl.hidden = true;
  }

  function createMetaItem(doc, label, value) {
    const wrap = doc.createElement("div");
    const dt = doc.createElement("span");
    dt.className = "basket-meta__label";
    dt.textContent = label;
    const dd = doc.createElement("span");
    dd.className = "basket-meta__value";
    dd.textContent = value;
    wrap.appendChild(dt);
    wrap.appendChild(dd);
    return wrap;
  }

  function appendMarker(doc, svg, markerKind, cx, cy, strokeColor, seriesId) {
    let el;
    if (markerKind === "circle") {
      el = doc.createElementNS(SVG_NS, "circle");
      el.setAttribute("cx", cx.toFixed(2));
      el.setAttribute("cy", cy.toFixed(2));
      el.setAttribute("r", "3.5");
    } else if (markerKind === "rect") {
      el = doc.createElementNS(SVG_NS, "rect");
      el.setAttribute("x", (cx - 3.2).toFixed(2));
      el.setAttribute("y", (cy - 3.2).toFixed(2));
      el.setAttribute("width", "6.4");
      el.setAttribute("height", "6.4");
    } else if (markerKind === "diamond") {
      el = doc.createElementNS(SVG_NS, "polygon");
      const pts = [
        cx.toFixed(2) + "," + (cy - 4.2).toFixed(2),
        (cx + 4.2).toFixed(2) + "," + cy.toFixed(2),
        cx.toFixed(2) + "," + (cy + 4.2).toFixed(2),
        (cx - 4.2).toFixed(2) + "," + cy.toFixed(2),
      ].join(" ");
      el.setAttribute("points", pts);
    } else {
      el = doc.createElementNS(SVG_NS, "polygon");
      const pts = [
        cx.toFixed(2) + "," + (cy - 4.2).toFixed(2),
        (cx + 4.0).toFixed(2) + "," + (cy + 3.4).toFixed(2),
        (cx - 4.0).toFixed(2) + "," + (cy + 3.4).toFixed(2),
      ].join(" ");
      el.setAttribute("points", pts);
    }
    el.setAttribute("fill", strokeColor);
    el.setAttribute("data-series-marker", seriesId);
    svg.appendChild(el);
  }

  function renderPerformanceSection(doc, perfEl, snapshot, showSyntheticBadge) {
    perfEl.replaceChildren();

    const heading = doc.createElement("h2");
    heading.textContent = "Performance vs. Benchmarks (Base = 100)";
    if (showSyntheticBadge) {
      const badge = doc.createElement("span");
      badge.className = "basket-badge";
      badge.textContent = "SYNTHETIC DEMO";
      heading.appendChild(badge);
    }
    perfEl.appendChild(heading);

    const modeLabel =
      snapshot.mode === "actual_twr" ? "Actual confirmed-fill TWR" : "Model buy-and-hold";
    const basisLabel =
      snapshot.return_basis === "total_return" ? "Total return" : "Price return";
    const priceBasisLabel =
      snapshot.price_basis === "nav" ? "NAV" : "Market price";
    const delaySuffix =
      snapshot.delay_seconds > 0 ? " (" + snapshot.delay_seconds + "s delay)" : "";

    let latestObservedAt = null;
    for (const quote of Object.values(snapshot.quotes || {})) {
      if (quote && typeof quote.observed_at === "string" && quote.observed_at) {
        if (latestObservedAt === null || quote.observed_at > latestObservedAt) {
          latestObservedAt = quote.observed_at;
        }
      }
    }
    if (!latestObservedAt && snapshot.observations.length > 0) {
      latestObservedAt = snapshot.observations[snapshot.observations.length - 1].timestamp;
    }

    const metaGrid = doc.createElement("div");
    metaGrid.className = "basket-meta";
    metaGrid.appendChild(createMetaItem(doc, "Calculation mode", modeLabel));
    metaGrid.appendChild(
      createMetaItem(doc, "Return & quote basis", basisLabel + " · " + priceBasisLabel + " · " + snapshot.currency)
    );
    metaGrid.appendChild(
      createMetaItem(
        doc,
        "Common baseline (t0)",
        snapshot.baseline_timestamp + " (" + snapshot.baseline_data_version + ")"
      )
    );
    metaGrid.appendChild(
      createMetaItem(doc, "Provider & feed", snapshot.provider + " (" + snapshot.feed + ")")
    );
    metaGrid.appendChild(
      createMetaItem(
        doc,
        "Market session & freshness",
        snapshot.session + " · " + snapshot.freshness + delaySuffix
      )
    );
    metaGrid.appendChild(createMetaItem(doc, "Latest quote UTC", latestObservedAt || snapshot.generated_at));
    metaGrid.appendChild(createMetaItem(doc, "Snapshot UTC", snapshot.generated_at));
    perfEl.appendChild(metaGrid);

    if (
      snapshot.status === "stale" ||
      snapshot.status === "degraded" ||
      snapshot.stale_symbols.length > 0 ||
      snapshot.missing_symbols.length > 0
    ) {
      const alert = doc.createElement("div");
      alert.className = "basket-alert";
      alert.setAttribute("role", "status");
      const parts = [
        "Data status: " + snapshot.status + ".",
        "Fresh quote coverage: " + (snapshot.completeness_ratio * 100).toFixed(1) + "%.",
      ];
      if (snapshot.stale_symbols.length > 0) {
        parts.push("Carried-forward stale symbols: " + snapshot.stale_symbols.join(", ") + ".");
      }
      if (snapshot.missing_symbols.length > 0) {
        parts.push("Missing symbols (total suppressed, never reweighted): " + snapshot.missing_symbols.join(", ") + ".");
      }
      if (snapshot.error_reason) {
        parts.push("Reason: " + snapshot.error_reason + ".");
      }
      alert.textContent = parts.join(" ");
      perfEl.appendChild(alert);
    }

    const seriesDefs = [
      {
        id: "basket",
        label: "Custom Screened Basket (274 stocks)",
        stroke: "var(--series-basket)",
        dash: null,
        marker: "circle",
        getValue: (o) => o.basket_level,
      },
      {
        id: "sp500",
        label: snapshot.sp500_source.label,
        stroke: "var(--series-sp500)",
        dash: "8 4",
        marker: "rect",
        getValue: (o) => o.benchmarks.sp500,
      },
      {
        id: "spyx",
        label: "SPYX",
        stroke: "var(--series-spyx)",
        dash: "3 3",
        marker: "diamond",
        getValue: (o) => o.benchmarks.spyx,
      },
      {
        id: "vegn",
        label: "VEGN",
        stroke: "var(--series-vegn)",
        dash: "9 3 2 3",
        marker: "triangle",
        getValue: (o) => o.benchmarks.vegn,
      },
    ];

    const observations = snapshot.observations;
    const allNumeric = [];
    for (const obs of observations) {
      for (const s of seriesDefs) {
        const val = s.getValue(obs);
        if (typeof val === "number" && Number.isFinite(val)) {
          allNumeric.push(val);
        }
      }
    }
    const minVal = Math.min(98, ...allNumeric);
    const maxVal = Math.max(102, ...allNumeric);
    const pad = Math.max(1, (maxVal - minVal) * 0.12);
    const yMin = minVal - pad;
    const yMax = maxVal + pad;

    const width = 680;
    const height = 280;
    const margin = { top: 20, right: 24, bottom: 34, left: 48 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const xAt = (idx) =>
      observations.length === 1
        ? margin.left + plotW / 2
        : margin.left + (idx / (observations.length - 1)) * plotW;
    const yAt = (val) => margin.top + (1 - (val - yMin) / (yMax - yMin)) * plotH;

    const chartFrame = doc.createElement("div");
    chartFrame.className = "basket-chart-frame";

    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "basket-chart-svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-labelledby", "basket-chart-title basket-chart-desc");

    const svgTitle = doc.createElementNS(SVG_NS, "title");
    svgTitle.setAttribute("id", "basket-chart-title");
    svgTitle.textContent = "Normalized performance comparison from baseline 100";
    svg.appendChild(svgTitle);

    const svgDesc = doc.createElementNS(SVG_NS, "desc");
    svgDesc.setAttribute("id", "basket-chart-desc");
    svgDesc.textContent =
      modeLabel +
      " (" +
      basisLabel +
      ", USD) from " +
      snapshot.baseline_timestamp +
      " comparing Custom Screened Basket against " +
      snapshot.sp500_source.label +
      ", SPYX, and VEGN.";
    svg.appendChild(svgDesc);

    const baseLine = doc.createElementNS(SVG_NS, "line");
    baseLine.setAttribute("x1", String(margin.left));
    baseLine.setAttribute("x2", String(width - margin.right));
    baseLine.setAttribute("y1", yAt(100).toFixed(2));
    baseLine.setAttribute("y2", yAt(100).toFixed(2));
    baseLine.setAttribute("stroke", "var(--rule)");
    baseLine.setAttribute("stroke-width", "1");
    svg.appendChild(baseLine);

    for (const s of seriesDefs) {
      const segments = [];
      let currentSeg = [];
      let lastValidPoint = null;

      observations.forEach((obs, idx) => {
        const val = s.getValue(obs);
        if (typeof val === "number" && Number.isFinite(val)) {
          const pt = { x: xAt(idx), y: yAt(val) };
          currentSeg.push(pt);
          lastValidPoint = pt;
        } else if (currentSeg.length > 0) {
          segments.push(currentSeg);
          currentSeg = [];
        }
      });
      if (currentSeg.length > 0) {
        segments.push(currentSeg);
      }

      const dParts = [];
      for (const seg of segments) {
        seg.forEach((pt, idx) => {
          dParts.push((idx === 0 ? "M" : "L") + pt.x.toFixed(2) + " " + pt.y.toFixed(2));
        });
      }

      const pathEl = doc.createElementNS(SVG_NS, "path");
      pathEl.setAttribute("d", dParts.join(" ") || "M0 0");
      pathEl.setAttribute("fill", "none");
      pathEl.setAttribute("stroke", s.stroke);
      pathEl.setAttribute("stroke-width", s.id === "basket" ? "2.6" : "2.0");
      if (s.dash) {
        pathEl.setAttribute("stroke-dasharray", s.dash);
      }
      pathEl.setAttribute("data-series-id", s.id);
      svg.appendChild(pathEl);

      if (lastValidPoint) {
        appendMarker(doc, svg, s.marker, lastValidPoint.x, lastValidPoint.y, s.stroke, s.id);
      }
    }

    chartFrame.appendChild(svg);
    perfEl.appendChild(chartFrame);

    // Accessible companion summary table
    const tableWrap = doc.createElement("div");
    tableWrap.className = "basket-table-wrap";
    const table = doc.createElement("table");
    table.className = "basket-table";

    const thead = doc.createElement("thead");
    const headRow = doc.createElement("tr");
    ["Series", "Baseline", "Latest level", "Change vs. t0"].forEach((col, i) => {
      const th = doc.createElement("th");
      th.setAttribute("scope", "col");
      if (i > 0) th.className = "basket-num";
      th.textContent = col;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = doc.createElement("tbody");
    const latestObs = observations[observations.length - 1];
    for (const s of seriesDefs) {
      const tr = doc.createElement("tr");
      const tdName = doc.createElement("td");
      tdName.textContent = s.label;

      const tdBase = doc.createElement("td");
      tdBase.className = "basket-num";
      tdBase.textContent = "100.00";

      const latestVal = s.getValue(latestObs);
      const tdLatest = doc.createElement("td");
      tdLatest.className = "basket-num";
      const tdDelta = doc.createElement("td");
      tdDelta.className = "basket-num";

      if (typeof latestVal === "number" && Number.isFinite(latestVal)) {
        tdLatest.textContent = latestVal.toFixed(2);
        const pct = latestVal - 100;
        tdDelta.textContent = (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%";
      } else {
        tdLatest.textContent = "Suppressed";
        tdDelta.textContent = "Unavailable";
      }

      tr.appendChild(tdName);
      tr.appendChild(tdBase);
      tr.appendChild(tdLatest);
      tr.appendChild(tdDelta);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    perfEl.appendChild(tableWrap);

    perfEl.removeAttribute("hidden");
    perfEl.hidden = false;
  }

  function wireHoldingsControls(root) {
    const searchInput = root.querySelector('[data-basket-search="true"]');
    const sortSelect = root.querySelector('[data-basket-sort="true"]');
    const sectorWrap = root.querySelector('[data-basket-sectors="true"]');
    const statusEl = root.querySelector('[data-basket-count="true"]');
    const tbody = root.querySelector('[data-basket-tbody="true"]');

    if (!tbody) return;

    const allRows = Array.from(tbody.children);
    const totalCount = allRows.length;
    let activeSector = "All";

    const applyFilterAndSort = () => {
      const query = searchInput ? searchInput.value.trim().toLowerCase() : "";
      const sortMode = sortSelect ? sortSelect.value : "weight-desc";

      const sorted = [...allRows].sort((a, b) => {
        const unitsA = Number(a.getAttribute("data-weight-units")) || 0;
        const unitsB = Number(b.getAttribute("data-weight-units")) || 0;
        const symA = a.getAttribute("data-symbol") || "";
        const symB = b.getAttribute("data-symbol") || "";
        const secA = a.getAttribute("data-sector") || "";
        const secB = b.getAttribute("data-sector") || "";
        const rankA = Number(a.getAttribute("data-rank")) || 0;
        const rankB = Number(b.getAttribute("data-rank")) || 0;

        if (sortMode === "weight-asc") {
          return unitsA !== unitsB ? unitsA - unitsB : symA.localeCompare(symB);
        }
        if (sortMode === "symbol-asc") {
          return symA.localeCompare(symB);
        }
        if (sortMode === "sector-asc") {
          const c = secA.localeCompare(secB);
          return c !== 0 ? c : unitsB - unitsA;
        }
        return unitsB !== unitsA ? unitsB - unitsA : rankA - rankB;
      });

      tbody.replaceChildren(...sorted);

      let visibleCount = 0;
      let visibleUnits = 0;

      for (const row of sorted) {
        const sym = (row.getAttribute("data-symbol") || "").toLowerCase();
        const name = (row.getAttribute("data-name") || "").toLowerCase();
        const sec = row.getAttribute("data-sector") || "";
        const units = Number(row.getAttribute("data-weight-units")) || 0;

        const matchesSector = activeSector === "All" || sec === activeSector;
        const matchesQuery = !query || sym.includes(query) || name.includes(query);

        if (matchesSector && matchesQuery) {
          row.removeAttribute("hidden");
          row.hidden = false;
          visibleCount += 1;
          visibleUnits += units;
        } else {
          row.setAttribute("hidden", "");
          row.hidden = true;
        }
      }

      if (statusEl) {
        statusEl.textContent =
          "Showing " +
          visibleCount +
          " of " +
          totalCount +
          " constituents · " +
          formatUnitsPercent(visibleUnits) +
          " initial target weight";
      }
    };

    if (searchInput) {
      searchInput.addEventListener("input", applyFilterAndSort);
    }
    if (sortSelect) {
      sortSelect.addEventListener("change", applyFilterAndSort);
    }
    if (sectorWrap) {
      const buttons = Array.from(sectorWrap.children);
      for (const btn of buttons) {
        btn.addEventListener("click", () => {
          activeSector = btn.getAttribute("data-sector-filter") || "All";
          for (const b of buttons) {
            b.setAttribute("aria-pressed", b === btn ? "true" : "false");
          }
          applyFilterAndSort();
        });
      }
    }

    applyFilterAndSort();
  }

  function wireExclusionsFilter(root) {
    const exclSearch = root.querySelector('[data-exclusions-search="true"]');
    const exclCount = root.querySelector('[data-exclusions-count="true"]');
    const exclTbody = root.querySelector('[data-exclusions-tbody="true"]');

    if (!exclTbody) return;
    const rows = Array.from(exclTbody.children);
    const total = rows.length;

    const update = () => {
      const q = exclSearch ? exclSearch.value.trim().toLowerCase() : "";
      let shown = 0;
      for (const row of rows) {
        const sym = (row.getAttribute("data-excl-symbol") || "").toLowerCase();
        const name = (row.getAttribute("data-excl-name") || "").toLowerCase();
        const reason = (row.getAttribute("data-excl-reason") || "").toLowerCase();
        if (!q || sym.includes(q) || name.includes(q) || reason.includes(q)) {
          row.removeAttribute("hidden");
          row.hidden = false;
          shown += 1;
        } else {
          row.setAttribute("hidden", "");
          row.hidden = true;
        }
      }
      if (exclCount) {
        exclCount.textContent = "Showing " + shown + " of " + total + " excluded IVV holding lines";
      }
    };

    if (exclSearch) {
      exclSearch.addEventListener("input", update);
    }
    update();
  }

  async function initBasketDashboard(options) {
    const opts = options || {};
    const doc = opts.document || (typeof document !== "undefined" ? document : null);
    if (!doc) return;

    const root = opts.root || doc.querySelector('[data-basket-root="true"]');
    if (!root) return;

    wireHoldingsControls(root);
    wireExclusionsFilter(root);

    const perfEl = root.querySelector("#basket-performance");
    if (!perfEl) return;

    const contract = opts.contract || defaultContract;
    const fetchFn = opts.fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    const snapshotUrl = root.getAttribute("data-snapshot-url");
    const expectedBasketId = root.getAttribute("data-basket-id");

    if (!contract || !fetchFn || !snapshotUrl) {
      hidePerformance(perfEl);
      return;
    }

    try {
      const res = await fetchFn(snapshotUrl, { cache: "no-store" });
      if (!res || !res.ok) {
        hidePerformance(perfEl);
        return;
      }
      const snapshot = await res.json();
      contract.validateSnapshot(snapshot, expectedBasketId ? { basket_id: expectedBasketId } : null);

      if (!contract.INITIALIZED_STATUSES.has(snapshot.status)) {
        hidePerformance(perfEl);
        return;
      }
      if (snapshot.synthetic === true && opts.allowSyntheticForTest !== true) {
        hidePerformance(perfEl);
        return;
      }

      renderPerformanceSection(doc, perfEl, snapshot, Boolean(snapshot.synthetic && opts.allowSyntheticForTest));
    } catch (_err) {
      hidePerformance(perfEl);
    }
  }

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () {
        initBasketDashboard();
      });
    } else {
      initBasketDashboard();
    }
  }

  return {
    formatUnitsPercent,
    initBasketDashboard,
  };
});
