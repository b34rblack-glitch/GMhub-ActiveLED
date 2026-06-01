import React, { useState, useEffect, useRef } from "react";

// ─────────────────────────────────────────────────────────────────────────
//  ARCANE CONCLAVE — Operating Expense Tracker  ("the Treasury Ledger")
//  Portable / offline build. Data lives in ledger-data.json in this folder
//  (the single source of truth). The local launcher serves the app and
//  reads/writes that file, so edits sync across devices via OneDrive/Drive.
//
//  Persistence:
//   - On open  -> GET  api/data   (pull fresh from the folder file)
//   - Save btn -> POST api/data   (write back to the folder file + backup)
//   - No server (opened as a bare file)? falls back to localStorage cache
//     + JSON download/upload so nothing is lost.
// ─────────────────────────────────────────────────────────────────────────

const STORAGE_KEY = "arcane-conclave-ledger-v2";
const TAX_RATE = 0.30;       // fed + AZ buffer (your default)
const DUNNING = 0.06;        // payment failure / dunning loss on recurring
const LS_PCT = 0.05;         // Lemon Squeezy %
const LS_FLAT = 0.50;        // Lemon Squeezy flat per transaction

// ── tier definitions (prices are settled; seats/features confirmed) ─────────
const DEFAULT_TIERS = {
  t1: { name: "Conclave (T1)", price: 5.99, playerSeats: 8, count: 30 },
  t2: { name: "Archmage (T2)", price: 9.99, playerSeats: 12, count: 10 },
};
// West Marches add-on: T2-only, sold in +12-seat blocks
const DEFAULT_WM = { price: 4.00, seatsPerBlock: 12, blocks: 0 };
// T3 Founder's Pact: one-time, capped run
const DEFAULT_T3 = { price: 500.00, capSeats: 10, sold: 0 };

// per-paying-GM monthly usage assumptions (ASSUMPTIONS — edit in-app)
const DEFAULT_USAGE = { emails: 18, ops: 2000, commands: 2000 };

// storage caps (ASSUMPTIONS — no real per-user data yet)
const DEFAULT_STORAGE = { t1CapMB: 250, t2CapMB: 1024, currentTotalGB: 0.1 };

// net of LS fee for a one-time / recurring charge of `price`
const netOfLS = (price) => price - (LS_PCT * price + LS_FLAT);

const DEFAULTS = {
  tiers: DEFAULT_TIERS,
  wm: DEFAULT_WM,
  t3: DEFAULT_T3,
  usage: DEFAULT_USAGE,
  storage: DEFAULT_STORAGE,

  startup: [
    { id: "s1", name: "AZ LLC filing fee", desc: "AZ standard — assumption", amount: 50.00 },
    { id: "s2", name: "Northwest Registered Agent (formation)", desc: "assumption", amount: 39.00 },
    { id: "s3", name: "AZ publication requirement", desc: "assumption (Maricopa/Pima exempt)", amount: 30.00 },
    { id: "s4", name: "Trademark filing (USPTO TEAS, 1 class)", desc: "assumption", amount: 350.00 },
    { id: "s5", name: "CPA initial consult", desc: "assumption — must review T3 deferred-revenue structure", amount: 300.00 },
  ],
  recurring: [
    { id: "r1", name: "Northwest statutory agent", desc: "$125/yr ÷ 12 — assumption", amount: 10.00 },
    { id: "r2", name: "Vercel Pro base", desc: "Image 4 — >5% of MRR until ~$400 MRR", amount: 20.00 },
    { id: "r9", name: "Claude Code (Max)", desc: "$200/mo flat — >5% of MRR until ~$4,000 MRR", amount: 200.00 },
    { id: "r3", name: "Resend base", desc: "free tier", amount: 0.00 },
    { id: "r4", name: "Upstash Redis base", desc: "free tier", amount: 0.00 },
    { id: "r5", name: "Prisma Postgres base", desc: "free tier", amount: 0.00 },
    { id: "r6", name: "Domain: arcaneconclave.com", desc: "Image 1 ($11.25/yr)", amount: 0.94 },
    { id: "r7", name: "Domain: gmhub.dev", desc: "Image 2 ($13/yr)", amount: 1.08 },
    { id: "r8", name: "Domain: gmhub.app", desc: "Image 3 ($15/yr)", amount: 1.25 },
  ],
  // metered scaling rows. freeAllow is the vendor free tier; usageKey maps to data.usage
  scaling: [
    { id: "c1", name: "Resend overage", desc: "Image 7 — free 3,000/mo", scaleType: "metered",
      usageKey: "emails", freeAllow: 3000, unit: 1000, rate: 0.90, usageNoun: "emails" },
    { id: "c2", name: "Prisma ops overage", desc: "Image 5 — free 100K/mo (first ceiling ~50 GMs)", scaleType: "metered",
      usageKey: "ops", freeAllow: 100000, unit: 1000, rate: 0.0080, usageNoun: "ops" },
    { id: "c3", name: "Upstash command overage", desc: "Image 6 — free 500K/mo, PAYG rate", scaleType: "metered",
      usageKey: "commands", freeAllow: 500000, unit: 100000, rate: 0.20, usageNoun: "commands" },
    { id: "c4", name: "Prisma storage overage", desc: "Image 5 — free 500 MB total", scaleType: "storage",
      freeGB: 0.5, rate: 2.00 },
  ],
};

const uid = () => Math.random().toString(36).slice(2, 9);
const fmt = (n) => (n < 0 ? `-$${Math.abs(n).toFixed(2)}` : `$${n.toFixed(2)}`);
const fmtK = (n) => n.toLocaleString();

// total paying GMs across recurring tiers (T3 is one-time, not counted in MRR)
function payingGMs(tiers) {
  return (tiers.t1.count || 0) + (tiers.t2.count || 0);
}

// monthly cost of a scaling row given total paying GMs + usage assumptions
function rowMonthlyCost(r, gms, usage, storage) {
  if (r.scaleType === "metered") {
    const perGM = usage[r.usageKey] || 0;
    const total = perGM * gms;
    const over = Math.max(0, total - r.freeAllow);
    return (over / r.unit) * r.rate;
  }
  if (r.scaleType === "storage") {
    const overGB = Math.max(0, (storage.currentTotalGB || 0) - r.freeGB);
    return overGB * r.rate;
  }
  return 0;
}

// gross + net recurring revenue per tier (after LS fee, after dunning)
function tierRevenue(tier) {
  const gross = (tier.price || 0) * (tier.count || 0);
  const netLS = netOfLS(tier.price || 0) * (tier.count || 0);
  const netDunning = netLS * (1 - DUNNING);
  return { gross, netLS, netDunning };
}

export default function App() {
  const [data, setData] = useState(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState("idle");   // idle | saving | saved | error
  const [serverMode, setServerMode] = useState(true);   // true once the local server answers
  const [savedSnapshot, setSavedSnapshot] = useState(null);
  const [amortMonths, setAmortMonths] = useState(0); // 0 = operating-only; 12/24 = include startup payback
  const fileInputRef = useRef(null);

  const snap = (d) => JSON.stringify(d);
  const dirty = loaded && savedSnapshot !== null && snap(data) !== savedSnapshot;

  // ── pull fresh data on open (single source of truth = ledger-data.json) ──
  useEffect(() => {
    (async () => {
      let next = DEFAULTS;
      let server = true;
      try {
        const res = await fetch("api/data", { cache: "no-store" });
        if (!res.ok) throw new Error("bad status " + res.status);
        const j = await res.json();
        if (j && typeof j === "object") next = { ...DEFAULTS, ...j };
      } catch (e) {
        server = false; // opened as a bare file:// — no local server reachable
        try {
          const v = localStorage.getItem(STORAGE_KEY);
          if (v) next = { ...DEFAULTS, ...JSON.parse(v) };
        } catch (_) { /* first run / no cache */ }
      }
      setData(next);
      setServerMode(server);
      setSavedSnapshot(snap(next));
      setLoaded(true);
    })();
  }, []);

  // ── crash-safety cache in this browser (the folder file remains the truth) ──
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(STORAGE_KEY, snap(data)); } catch (_) { /* quota / private mode */ }
  }, [data, loaded]);

  // ── warn before leaving with unsaved edits ──
  useEffect(() => {
    const onBeforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const patch = (p) => setData((d) => ({ ...d, ...p }));
  const patchTier = (key, field, val) =>
    setData((d) => ({ ...d, tiers: { ...d.tiers, [key]: { ...d.tiers[key], [field]: val } } }));
  const patchWM = (field, val) => setData((d) => ({ ...d, wm: { ...d.wm, [field]: val } }));
  const patchT3 = (field, val) => setData((d) => ({ ...d, t3: { ...d.t3, [field]: val } }));
  const patchUsage = (field, val) => setData((d) => ({ ...d, usage: { ...d.usage, [field]: val } }));
  const patchStorage = (field, val) => setData((d) => ({ ...d, storage: { ...d.storage, [field]: val } }));

  const editRow = (cat, id, field, value) =>
    setData((d) => ({ ...d, [cat]: d[cat].map((r) => (r.id === id ? { ...r, [field]: value } : r)) }));
  const deleteRow = (cat, id) =>
    setData((d) => ({ ...d, [cat]: d[cat].filter((r) => r.id !== id) }));
  const addRow = (cat) =>
    setData((d) => {
      const blank = cat === "scaling"
        ? { id: uid(), name: "New scaling item", desc: "", scaleType: "metered", usageKey: "ops", freeAllow: 0, unit: 1000, rate: 0, usageNoun: "units" }
        : { id: uid(), name: "New line", desc: "", amount: 0 };
      return { ...d, [cat]: [...d[cat], blank] };
    });

  const resetDefaults = () => {
    if (window.confirm("Reset all lines, tiers, and assumptions to defaults? Unsaved edits will be replaced (the saved folder file is untouched until you Save).")) {
      setData(DEFAULTS);
    }
  };

  // ── persistence actions ──
  const saveToFolder = async () => {
    if (!serverMode) { exportJSON(); return; } // no server -> download instead
    setSaveState("saving");
    try {
      const res = await fetch("api/data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data, null, 2),
      });
      if (!res.ok) throw new Error("save failed");
      setSavedSnapshot(snap(data));
      setSaveState("saved");
      setTimeout(() => setSaveState("idle"), 1600);
    } catch (e) {
      setSaveState("error");
    }
  };

  const reloadFromFolder = async () => {
    if (!serverMode) return;
    if (dirty && !window.confirm("Discard unsaved changes and pull the latest saved data from the folder?")) return;
    setSaveState("saving");
    try {
      const res = await fetch("api/data", { cache: "no-store" });
      const j = await res.json();
      const next = (j && typeof j === "object") ? { ...DEFAULTS, ...j } : DEFAULTS;
      setData(next);
      setSavedSnapshot(snap(next));
      setSaveState("saved");
      setTimeout(() => setSaveState("idle"), 1200);
    } catch (e) {
      setSaveState("error");
    }
  };

  const exportJSON = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "ledger-data.json"; a.click();
    URL.revokeObjectURL(url);
  };

  const importJSON = (file) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const j = JSON.parse(reader.result);
        if (!j || typeof j !== "object") throw new Error("not an object");
        setData({ ...DEFAULTS, ...j });
      } catch (_) {
        window.alert("That file isn't a valid ledger-data.json.");
      }
    };
    reader.readAsText(file);
  };

  // ── derived ──
  const gms = payingGMs(data.tiers);

  const t1rev = tierRevenue(data.tiers.t1);
  const t2rev = tierRevenue(data.tiers.t2);
  // West Marches: blocks × price, T2-only add-on (recurring)
  const wmGross = (data.wm.price || 0) * (data.wm.blocks || 0);
  const wmNet = netOfLS(data.wm.price || 0) * (data.wm.blocks || 0) * (1 - DUNNING);

  const grossMRR = t1rev.gross + t2rev.gross + wmGross;
  const netMRR = t1rev.netDunning + t2rev.netDunning + wmNet;

  // T3 one-time (NOT in MRR)
  const t3Gross = (data.t3.price || 0) * (data.t3.sold || 0);
  const t3Net = netOfLS(data.t3.price || 0) * (data.t3.sold || 0); // one-time: no dunning
  const t3NetAfterTax = t3Net * (1 - TAX_RATE);
  const t3BreakEvenMonths = (() => {
    const t2NetMo = netOfLS(data.tiers.t2.price) * (1 - DUNNING);
    return t2NetMo > 0 ? netOfLS(data.t3.price) / t2NetMo : null;
  })();

  const totalStartup = data.startup.reduce((a, r) => a + (+r.amount || 0), 0);
  const totalRecurring = data.recurring.reduce((a, r) => a + (+r.amount || 0), 0);
  const scalingCosts = data.scaling.map((r) => ({ ...r, cost: rowMonthlyCost(r, gms, data.usage, data.storage) }));
  const totalScaling = scalingCosts.reduce((a, r) => a + r.cost, 0);
  const totalBurn = totalRecurring + totalScaling;

  // net monthly uses NET revenue (after LS + dunning), burn is a cost
  const netPreTax = netMRR - totalBurn;
  const taxBuffer = netPreTax > 0 ? netPreTax * TAX_RATE : 0;
  const netAfterTax = netPreTax - taxBuffer;

  // ── break-even ──
  // Contribution margin per GM = net price per GM (after LS + dunning).
  // At break-even scale you're inside every free tier, so no per-GM infra cost to subtract.
  const t1Margin = netOfLS(data.tiers.t1.price) * (1 - DUNNING);
  const t2Margin = netOfLS(data.tiers.t2.price) * (1 - DUNNING);
  // Fixed cost = recurring; optionally + amortized startup over the chosen window.
  const amortStartup = amortMonths > 0 ? totalStartup / amortMonths : 0;
  const fixedForBE = totalRecurring + amortStartup;
  // Existing T2 + WM revenue offsets fixed cost before T1 must cover the rest.
  const t2Contribution = t2Margin * (data.tiers.t2.count || 0);
  const wmContribution = netOfLS(data.wm.price) * (1 - DUNNING) * (data.wm.blocks || 0);
  const remainingFixed = Math.max(0, fixedForBE - t2Contribution - wmContribution);
  const beT1Pure = t1Margin > 0 ? fixedForBE / t1Margin : null;          // T1 alone, no other tiers
  const beT1Net = t1Margin > 0 ? remainingFixed / t1Margin : null;        // T1 after T2/WM already help
  const beT1PureCeil = beT1Pure === null ? null : Math.ceil(beT1Pure);
  const beT1NetCeil = beT1Net === null ? null : Math.ceil(beT1Net);


  const exportCSV = () => {
    const rows = [];
    rows.push(["Arcane Conclave — Operating Expense Tracker (v2)"]);
    rows.push(["Generated", new Date().toISOString().slice(0, 10)]);
    rows.push([]);
    rows.push(["TIERS (recurring)", "Price/mo", "Player seats", "Count", "Gross MRR", "Net MRR (LS+dunning)"]);
    [data.tiers.t1, data.tiers.t2].forEach((t) => {
      const rv = tierRevenue(t);
      rows.push([t.name, t.price.toFixed(2), t.playerSeats, t.count, rv.gross.toFixed(2), rv.netDunning.toFixed(2)]);
    });
    rows.push(["West Marches add-on (T2-only)", data.wm.price.toFixed(2), `+${data.wm.seatsPerBlock}/block`, data.wm.blocks, wmGross.toFixed(2), wmNet.toFixed(2)]);
    rows.push(["", "", "", "TOTAL", grossMRR.toFixed(2), netMRR.toFixed(2)]);
    rows.push([]);
    rows.push(["T3 FOUNDER'S PACT (one-time, not in MRR)", "Price", "Cap", "Sold", "Gross", "Net (LS)"]);
    rows.push([data.t3.name || "Founder's Pact", data.t3.price.toFixed(2), data.t3.capSeats, data.t3.sold, t3Gross.toFixed(2), t3Net.toFixed(2)]);
    rows.push(["", "", "", "Net after 30% tax buffer", "", t3NetAfterTax.toFixed(2)]);
    rows.push(["", "", "", "Break-even vs T2 recurring (months)", "", t3BreakEvenMonths ? t3BreakEvenMonths.toFixed(1) : "n/a"]);
    rows.push([]);
    rows.push(["STARTUP (one-time)", "Description", "Amount"]);
    data.startup.forEach((r) => rows.push([r.name, r.desc, (+r.amount || 0).toFixed(2)]));
    rows.push(["", "Total startup", totalStartup.toFixed(2)]);
    rows.push([]);
    rows.push(["RECURRING (fixed monthly)", "Description", "Amount/mo"]);
    data.recurring.forEach((r) => rows.push([r.name, r.desc, (+r.amount || 0).toFixed(2)]));
    rows.push(["", "Total recurring/mo", totalRecurring.toFixed(2)]);
    rows.push([]);
    rows.push(["SCALING (variable)", "Description", "Cost/mo @ current"]);
    scalingCosts.forEach((r) => rows.push([r.name, r.desc, r.cost.toFixed(2)]));
    rows.push(["", "Total scaling/mo", totalScaling.toFixed(2)]);
    rows.push([]);
    rows.push(["SUMMARY (recurring model)", "Value"]);
    rows.push(["Gross MRR", grossMRR.toFixed(2)]);
    rows.push(["Net MRR (after LS + 6% dunning)", netMRR.toFixed(2)]);
    rows.push(["Total monthly burn", totalBurn.toFixed(2)]);
    rows.push(["Net pre-tax", netPreTax.toFixed(2)]);
    rows.push(["Tax buffer (30%)", taxBuffer.toFixed(2)]);
    rows.push(["Net after tax buffer", netAfterTax.toFixed(2)]);
    rows.push([]);
    rows.push(["BREAK-EVEN (T1 GMs)", "Value"]);
    rows.push(["T1 contribution margin / GM (after LS + dunning)", t1Margin.toFixed(2)]);
    rows.push(["Fixed cost basis", amortMonths > 0 ? `recurring + startup/${amortMonths}mo` : "recurring only"]);
    rows.push(["Fixed cost / mo used", fixedForBE.toFixed(2)]);
    rows.push(["Break-even T1 GMs (T1 only)", beT1PureCeil ?? "n/a"]);
    rows.push(["Break-even T1 GMs (after current T2/WM)", beT1NetCeil ?? "n/a"]);

    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "arcane-conclave-ledger.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  if (!loaded) {
    return (
      <div style={{ ...S.page, display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
        <FontInjector />
        <div style={{ fontFamily: serif, color: "var(--gold)", letterSpacing: "0.2em" }}>UNSEALING THE LEDGER…</div>
      </div>
    );
  }

  return (
    <div style={S.page}>
      <FontInjector />

      {!serverMode && (
        <div style={S.warnBanner}>
          ⚠ <b>Folder sync is off.</b> This page was opened directly as a file, so the browser won't let it write
          into the folder — your edits are cached in this browser only. To save into the shared folder and sync
          across devices, close this tab and start it with <b>Start-Windows.cmd</b> (or Start-Mac.command /
          Start-Linux.sh). Until then, “Save” downloads a <i>ledger-data.json</i> you can drop into the folder.
        </div>
      )}

      {/* ── header ── */}
      <header style={S.header}>
        <div>
          <div style={S.kicker}>◈ THE TREASURY OF ◈</div>
          <h1 style={S.h1}>Arcane Conclave</h1>
          <div style={S.subtitle}>Operating Ledger · per-tier monthly model</div>
        </div>
        <div style={S.headerActions}>
          <span style={S.saveBadge(saveState, dirty)}>
            {saveState === "saving" ? "writing…"
              : saveState === "error" ? "⚠ save failed"
              : saveState === "saved" ? "✓ sealed"
              : dirty ? "● unsaved changes" : "✓ all saved"}
          </span>
          <button style={S.saveBtn} onClick={saveToFolder} disabled={saveState === "saving"}>
            {serverMode ? "💾 Save to folder" : "⬇ Save (download)"}
          </button>
          {serverMode && <button style={S.ghostBtn} onClick={reloadFromFolder}>↻ Reload</button>}
          <button style={S.ghostBtn} onClick={exportCSV}>⬇ CSV</button>
          <button style={S.ghostBtn} onClick={exportJSON}>⬇ JSON</button>
          <button style={S.ghostBtn} onClick={() => fileInputRef.current && fileInputRef.current.click()}>⬆ Import</button>
          <button style={S.ghostBtnWarn} onClick={resetDefaults}>↺ Reset</button>
          <input ref={fileInputRef} type="file" accept="application/json,.json" style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) importJSON(f); e.target.value = ""; }} />
        </div>
      </header>

      {/* ── tier inputs ── */}
      <section style={S.tierGrid}>
        <TierCard t={data.tiers.t1} tierKey="t1" rev={t1rev} onEdit={patchTier}
          features={["1 GM + 8 player seats", "Core notes / maps / timeline"]} />
        <TierCard t={data.tiers.t2} tierKey="t2" rev={t2rev} onEdit={patchTier}
          features={["1 GM + 12 player seats", "Foundry integration (API key)", "Larger map / asset uploads (25 MB)", "Extended storage", "Export: JSON bulk + PDF handouts"]} />
        <WMCard wm={data.wm} gross={wmGross} net={wmNet} onEdit={patchWM} />
      </section>

      {/* ── MRR summary ── */}
      <section style={S.cardGrid}>
        <Card label="Paying GMs (T1+T2)" value={fmtK(gms)} tone="gold" />
        <Card label="Gross MRR" value={fmt(grossMRR)} tone="rev" />
        <Card label="Net MRR" value={fmt(netMRR)} tone="rev" sub="after LS 5%+$0.50 & 6% dunning" />
        <Card label="Recurring (fixed/mo)" value={fmt(totalRecurring)} tone="neutral" />
        <Card label="Scaling (@ current)" value={fmt(totalScaling)} tone="neutral" />
        <Card label="Total monthly burn" value={fmt(totalBurn)} tone="burn" />
        <Card label="Net (pre-tax)" value={fmt(netPreTax)} tone={netPreTax >= 0 ? "good" : "bad"} />
        <Card label="Tax buffer (30%)" value={fmt(taxBuffer)} tone="tax" sub={netPreTax > 0 ? "fed + AZ" : "no net → no buffer"} />
        <Card label="Net after tax buffer" value={fmt(netAfterTax)} tone={netAfterTax >= 0 ? "good" : "bad"} />
      </section>

      {/* ── per-tier contribution strip ── */}
      <div style={S.formula}>
        T1 net/GM = {fmt(netOfLS(data.tiers.t1.price) * (1 - DUNNING))} &nbsp;·&nbsp;
        T2 net/GM = {fmt(netOfLS(data.tiers.t2.price) * (1 - DUNNING))} &nbsp;·&nbsp;
        WM block net = {fmt(netOfLS(data.wm.price) * (1 - DUNNING))}/mo &nbsp;
        (net = price − (5%·price + $0.50), then ×0.94 dunning)
      </div>

      {/* ── break-even readout ── */}
      <section style={S.bePanel}>
        <div style={S.beHead}>
          <div style={S.kicker}>◈ T1 BREAK-EVEN ◈</div>
          <div style={S.beToggle}>
            <span style={S.cardLabel}>Include startup payback over</span>
            {[0, 12, 24].map((m) => (
              <button key={m} onClick={() => setAmortMonths(m)}
                style={amortMonths === m ? S.beTabActive : S.beTab}>
                {m === 0 ? "operating only" : `${m} mo`}
              </button>
            ))}
          </div>
        </div>
        <div style={S.beGrid}>
          <T3Stat label="T1 margin / GM" value={`${fmt(t1Margin)}/mo`} tone="emerald" />
          <T3Stat label="Fixed cost / mo" value={fmt(fixedForBE)}
            tone={amortMonths > 0 ? "tax" : undefined} />
          <T3Stat label="Break-even (T1 only)" value={beT1PureCeil === null ? "—" : `${beT1PureCeil} GMs`} tone="gold" />
          <T3Stat label="Break-even (after current T2/WM)" value={beT1NetCeil === null ? "—" : `${beT1NetCeil} GMs`} tone="gold" />
        </div>
        <div style={S.assumeNote}>
          T1 only = {fmt(fixedForBE)} fixed ÷ {fmt(t1Margin)} margin/GM ={" "}
          {beT1Pure === null ? "n/a" : `${beT1Pure.toFixed(1)} → ${beT1PureCeil}`} T1 GMs.
          {" "}After current T2/WM = your {data.tiers.t2.count || 0} T2 GMs + {data.wm.blocks || 0} WM blocks
          already cover {fmt(Math.min(fixedForBE, t2Contribution + wmContribution))} of fixed, leaving{" "}
          {beT1Net === null ? "n/a" : `${beT1Net.toFixed(1)} → ${beT1NetCeil}`} T1 GMs.
          {amortMonths > 0
            ? ` Includes ${fmt(totalStartup)} startup amortized over ${amortMonths} months (+${fmt(amortStartup)}/mo).`
            : " Operating costs only — startup spend excluded. Tax buffer doesn't affect break-even (net ≈ $0 there)."}
        </div>
      </section>

      {/* ── T3 one-time card ── */}
      <T3Panel t3={data.t3} gross={t3Gross} net={t3Net} netAfterTax={t3NetAfterTax}
        breakEvenMonths={t3BreakEvenMonths} t2Price={data.tiers.t2.price} onEdit={patchT3} />

      {/* ── usage assumptions ── */}
      <section style={S.assumeBox}>
        <div style={S.assumeTitle}>⚠ PER-GM MONTHLY USAGE — ASSUMPTIONS (drives scaling cost)</div>
        <div style={S.assumeRow}>
          <AssumeNum label="Emails / GM" val={data.usage.emails} step="1" onChange={(v) => patchUsage("emails", v)} />
          <AssumeNum label="DB ops / GM" val={data.usage.ops} step="100" onChange={(v) => patchUsage("ops", v)} />
          <AssumeNum label="Redis cmds / GM" val={data.usage.commands} step="100" onChange={(v) => patchUsage("commands", v)} />
        </div>
        <div style={S.assumeNote}>
          Based on your input: ~2 sessions/mo, “100s not 1000s” of hits per night, &lt;8 free players per GM.
          First free-tier ceiling hit is Prisma ops at ~50 paying GMs. Tune once real telemetry exists.
        </div>
      </section>

      {/* ── storage assumptions ── */}
      <section style={S.assumeBox}>
        <div style={S.assumeTitle}>⚠ STORAGE CAPS — ASSUMPTIONS (no real per-user data yet)</div>
        <div style={S.assumeRow}>
          <AssumeNum label="T1 cap (MB/GM)" val={data.storage.t1CapMB} step="50" onChange={(v) => patchStorage("t1CapMB", v)} />
          <AssumeNum label="T2 cap (MB/GM)" val={data.storage.t2CapMB} step="128" onChange={(v) => patchStorage("t2CapMB", v)} />
          <AssumeNum label="Current total stored (GB)" val={data.storage.currentTotalGB} step="0.1" onChange={(v) => patchStorage("currentTotalGB", v)} />
        </div>
        <div style={S.assumeNote}>
          Prisma free tier is 500 MB <em>total</em> (all users combined). Storage overage ($2.00/GB) is likely
          your first real infra cost — possibly before the ops ceiling. Caps are placeholders; verify against
          your first few paying accounts.
        </div>
      </section>

      {/* ── ledger tables ── */}
      <FixedTable title="STARTUP" subtitle="one-time costs" rows={data.startup} cat="startup"
        onEdit={editRow} onDelete={deleteRow} onAdd={() => addRow("startup")} total={totalStartup} totalLabel="Total startup" />
      <FixedTable title="RECURRING" subtitle="fixed monthly" rows={data.recurring} cat="recurring"
        onEdit={editRow} onDelete={deleteRow} onAdd={() => addRow("recurring")} total={totalRecurring} totalLabel="Total recurring / mo" />
      <ScalingTable rows={scalingCosts} gms={gms} onEdit={editRow} onDelete={deleteRow}
        onAdd={() => addRow("scaling")} total={totalScaling} />

      <footer style={S.footer}>
        Net MRR applies Lemon Squeezy (5% + $0.50/transaction) then a 6% dunning loss. T3 Founder's Pact is a
        one-time raise shown separately — it is deliberately excluded from MRR. Quarterly: verify each RECURRING
        and SCALING line against the actual Mercury bank statement. Before selling T3 seat #1, the CPA consult
        should review the deferred-revenue treatment of a life-of-service obligation.
      </footer>
    </div>
  );
}

// ── tier card ───────────────────────────────────────────────────────────────
function TierCard({ t, tierKey, rev, onEdit, features }) {
  return (
    <div style={S.tierCard}>
      <div style={S.tierHead}>
        <input style={S.tierName} value={t.name} onChange={(e) => onEdit(tierKey, "name", e.target.value)} />
        <div style={S.tierPrice}>
          <span style={S.dollar}>$</span>
          <input type="number" step="0.01" style={S.inpNum} value={t.price}
            onChange={(e) => onEdit(tierKey, "price", parseFloat(e.target.value) || 0)} />
          <span style={S.dim}>/mo</span>
        </div>
      </div>
      <ul style={S.featList}>
        {features.map((f, i) => <li key={i} style={S.featItem}>◦ {f}</li>)}
      </ul>
      <div style={S.tierCountRow}>
        <span style={S.sliderLabel}>PAYING GMs</span>
        <input type="number" step="1" style={S.inpNum} value={t.count}
          onChange={(e) => onEdit(tierKey, "count", parseInt(e.target.value) || 0)} />
      </div>
      <div style={S.tierRevRow}>
        <span style={S.dim}>Gross {fmt(rev.gross)}/mo</span>
        <span style={{ ...S.dim, color: "var(--emerald)" }}>Net {fmt(rev.netDunning)}/mo</span>
      </div>
    </div>
  );
}

function WMCard({ wm, gross, net, onEdit }) {
  return (
    <div style={{ ...S.tierCard, borderLeft: "3px solid var(--copper)" }}>
      <div style={S.tierHead}>
        <div style={{ ...S.tierName, padding: "4px 6px" }}>West Marches add-on</div>
        <div style={S.tierPrice}>
          <span style={S.dollar}>$</span>
          <input type="number" step="0.01" style={S.inpNum} value={wm.price}
            onChange={(e) => onEdit("price", parseFloat(e.target.value) || 0)} />
          <span style={S.dim}>/blk</span>
        </div>
      </div>
      <ul style={S.featList}>
        <li style={S.featItem}>◦ T2-only seat expansion</li>
        <li style={S.featItem}>◦ +{wm.seatsPerBlock} player seats per block</li>
        <li style={S.featItem}>◦ Margin guardrail for big tables</li>
      </ul>
      <div style={S.tierCountRow}>
        <span style={S.sliderLabel}>BLOCKS SOLD</span>
        <input type="number" step="1" style={S.inpNum} value={wm.blocks}
          onChange={(e) => onEdit("blocks", parseInt(e.target.value) || 0)} />
      </div>
      <div style={S.tierRevRow}>
        <span style={S.dim}>Gross {fmt(gross)}/mo</span>
        <span style={{ ...S.dim, color: "var(--emerald)" }}>Net {fmt(net)}/mo</span>
      </div>
    </div>
  );
}

// ── T3 one-time panel ─────────────────────────────────────────────────────
function T3Panel({ t3, gross, net, netAfterTax, breakEvenMonths, t2Price, onEdit }) {
  const soldOut = (t3.sold || 0) >= (t3.capSeats || 0);
  return (
    <section style={S.t3Panel}>
      <div style={S.t3Head}>
        <div>
          <div style={S.kicker}>◈ ONE-TIME RAISE · NOT IN MRR ◈</div>
          <input style={S.t3Name} value={t3.name || "Founder's Pact (T3)"} onChange={(e) => onEdit("name", e.target.value)} />
        </div>
        <div style={S.t3PriceWrap}>
          <span style={S.dollar}>$</span>
          <input type="number" step="1" style={{ ...S.inpNum, width: 110, fontSize: 20 }} value={t3.price}
            onChange={(e) => onEdit("price", parseFloat(e.target.value) || 0)} />
          <span style={S.dim}>one-time</span>
        </div>
      </div>
      <div style={S.t3Grid}>
        <T3Field label="Cap (seats)" >
          <input type="number" step="1" style={S.inpNumSm} value={t3.capSeats}
            onChange={(e) => onEdit("capSeats", parseInt(e.target.value) || 0)} />
        </T3Field>
        <T3Field label="Sold">
          <input type="number" step="1" style={{ ...S.inpNumSm, color: soldOut ? "var(--copper)" : "var(--gold-bright)" }}
            value={t3.sold} onChange={(e) => onEdit("sold", Math.min(parseInt(e.target.value) || 0, t3.capSeats))} />
        </T3Field>
        <T3Stat label="Gross raise" value={fmt(gross)} />
        <T3Stat label="Net (after LS)" value={fmt(net)} tone="emerald" />
        <T3Stat label="Net after 30% tax" value={fmt(netAfterTax)} tone="tax" />
        <T3Stat label="Break-even vs T2" value={breakEvenMonths ? `${breakEvenMonths.toFixed(1)} mo` : "—"} tone="gold" />
      </div>
      <div style={S.assumeNote}>
        Break-even = T3 net {fmt(netOfLS(t3.price))} ÷ T2 net/mo {fmt(netOfLS(t2Price) * (1 - 0.06))} ={" "}
        {breakEvenMonths ? `${breakEvenMonths.toFixed(1)} months` : "n/a"}. A lifetime buyer profits you only if
        they'd otherwise stay subscribed longer than that. At 5% monthly churn the average GM lasts ~20 months —
        so this is a deliberate cash-now-for-future-recurring trade, capped at {t3.capSeats} seats. Life-of-service
        terms; non-refundable, non-transferable; non-binding roadmap vote; seat overage bolts on above T2 base.
      </div>
    </section>
  );
}

function T3Field({ label, children }) {
  return <div style={S.t3Field}><span style={S.cardLabel}>{label}</span><div>{children}</div></div>;
}
function T3Stat({ label, value, tone }) {
  return (
    <div style={S.t3Field}>
      <span style={S.cardLabel}>{label}</span>
      <div style={{ fontFamily: mono, fontSize: 18, fontWeight: 600, color: tone ? `var(--${tone})` : "var(--ink)" }}>{value}</div>
    </div>
  );
}

function AssumeNum({ label, val, step, onChange }) {
  return (
    <label style={S.assumeField}>
      <span style={S.cardLabel}>{label}</span>
      <input type="number" step={step} style={S.inpNum} value={val}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)} />
    </label>
  );
}

// ── fixed (startup / recurring) table ───────────────────────────────────────
function FixedTable({ title, subtitle, rows, cat, onEdit, onDelete, onAdd, total, totalLabel }) {
  return (
    <section style={S.tableWrap}>
      <div style={S.tableHead}>
        <h2 style={S.tableTitle}>{title} <span style={S.tableSub}>· {subtitle}</span></h2>
        <button style={S.addBtn} onClick={onAdd}>+ Add line</button>
      </div>
      <div style={S.tableScroll}>
        <table style={S.table}>
          <thead><tr>
            <th style={S.th}>Line</th><th style={{ ...S.th, textAlign: "right" }}>Amount</th><th style={S.thMini}></th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} style={S.tr}>
                <td style={S.td}>
                  <input style={S.inp} value={r.name} onChange={(e) => onEdit(cat, r.id, "name", e.target.value)} />
                  <input style={S.inpDim} value={r.desc} placeholder="source / note" onChange={(e) => onEdit(cat, r.id, "desc", e.target.value)} />
                </td>
                <td style={S.tdNum}>
                  <span style={S.dollar}>$</span>
                  <input type="number" step="0.01" style={S.inpNum} value={r.amount}
                    onChange={(e) => onEdit(cat, r.id, "amount", parseFloat(e.target.value) || 0)} />
                </td>
                <td style={S.tdMini}><button style={S.del} onClick={() => onDelete(cat, r.id)}>✕</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr>
            <td style={S.tfoot}>{totalLabel}</td>
            <td style={{ ...S.tfoot, textAlign: "right", color: "var(--gold)" }}>{fmt(total)}</td>
            <td style={S.tfoot}></td>
          </tr></tfoot>
        </table>
      </div>
    </section>
  );
}

// ── scaling table ────────────────────────────────────────────────────────────
function ScalingTable({ rows, gms, onEdit, onDelete, onAdd, total }) {
  return (
    <section style={S.tableWrap}>
      <div style={S.tableHead}>
        <h2 style={S.tableTitle}>SCALING <span style={S.tableSub}>· variable with usage</span></h2>
        <button style={S.addBtn} onClick={onAdd}>+ Add line</button>
      </div>
      <div style={S.tableScroll}>
        <table style={S.table}>
          <thead><tr>
            <th style={S.th}>Line</th><th style={S.th}>Rate</th><th style={S.th}>Scales with</th>
            <th style={{ ...S.th, textAlign: "right" }}>Cost/mo</th><th style={S.thMini}></th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} style={S.tr}>
                <td style={S.td}>
                  <input style={S.inp} value={r.name} onChange={(e) => onEdit("scaling", r.id, "name", e.target.value)} />
                  <input style={S.inpDim} value={r.desc} placeholder="source" onChange={(e) => onEdit("scaling", r.id, "desc", e.target.value)} />
                </td>
                <td style={S.td}><RateEditor r={r} onEdit={onEdit} /></td>
                <td style={S.td}><ScaleInfo r={r} gms={gms} /></td>
                <td style={{ ...S.tdNum, color: r.cost > 0 ? "var(--copper)" : "var(--ink-dim)" }}>{fmt(r.cost)}</td>
                <td style={S.tdMini}><button style={S.del} onClick={() => onDelete("scaling", r.id)}>✕</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr>
            <td style={S.tfoot} colSpan={3}>Total scaling / mo @ {gms.toLocaleString()} GMs</td>
            <td style={{ ...S.tfoot, textAlign: "right", color: "var(--gold)" }}>{fmt(total)}</td>
            <td style={S.tfoot}></td>
          </tr></tfoot>
        </table>
      </div>
    </section>
  );
}

function RateEditor({ r, onEdit }) {
  const num = (field, step = "0.01", w = 70) => (
    <input type="number" step={step} style={{ ...S.inpNumSm, width: w }} value={r[field] ?? 0}
      onChange={(e) => onEdit("scaling", r.id, field, parseFloat(e.target.value) || 0)} />
  );
  if (r.scaleType === "metered")
    return <span style={S.rateBox}><span style={S.dim}>$</span>{num("rate", "0.0001")}<span style={S.dim}>/{r.unit.toLocaleString()} {r.usageNoun}</span></span>;
  if (r.scaleType === "storage")
    return <span style={S.rateBox}><span style={S.dim}>$</span>{num("rate")}<span style={S.dim}>/GB over {r.freeGB}GB</span></span>;
  return null;
}

function ScaleInfo({ r, gms }) {
  if (r.scaleType === "metered") {
    return <span style={S.dim}>per-GM usage × {gms} GMs · free {r.freeAllow.toLocaleString()}</span>;
  }
  if (r.scaleType === "storage")
    return <span style={S.dim}>total stored − {r.freeGB}GB free</span>;
  return null;
}

function Card({ label, value, tone = "neutral", sub }) {
  return (
    <div style={S.card(tone)}>
      <div style={S.cardLabel}>{label}</div>
      <div style={S.cardValue(tone)}>{value}</div>
      {sub && <div style={S.cardSub}>{sub}</div>}
    </div>
  );
}

function FontInjector() {
  return (
    <style>{`
      /* Fonts bundled locally for full offline fidelity (latin subset). */
      @font-face{font-family:'Cinzel';font-style:normal;font-weight:500;font-display:swap;src:url('fonts/cinzel-latin-500-normal.woff2') format('woff2');}
      @font-face{font-family:'Cinzel';font-style:normal;font-weight:600;font-display:swap;src:url('fonts/cinzel-latin-600-normal.woff2') format('woff2');}
      @font-face{font-family:'Cinzel';font-style:normal;font-weight:700;font-display:swap;src:url('fonts/cinzel-latin-700-normal.woff2') format('woff2');}
      @font-face{font-family:'Cormorant Garamond';font-style:normal;font-weight:400;font-display:swap;src:url('fonts/cormorant-garamond-latin-400-normal.woff2') format('woff2');}
      @font-face{font-family:'Cormorant Garamond';font-style:normal;font-weight:500;font-display:swap;src:url('fonts/cormorant-garamond-latin-500-normal.woff2') format('woff2');}
      @font-face{font-family:'Cormorant Garamond';font-style:italic;font-weight:400;font-display:swap;src:url('fonts/cormorant-garamond-latin-400-italic.woff2') format('woff2');}
      @font-face{font-family:'JetBrains Mono';font-style:normal;font-weight:400;font-display:swap;src:url('fonts/jetbrains-mono-latin-400-normal.woff2') format('woff2');}
      @font-face{font-family:'JetBrains Mono';font-style:normal;font-weight:500;font-display:swap;src:url('fonts/jetbrains-mono-latin-500-normal.woff2') format('woff2');}
      @font-face{font-family:'JetBrains Mono';font-style:normal;font-weight:600;font-display:swap;src:url('fonts/jetbrains-mono-latin-600-normal.woff2') format('woff2');}
      :root{
        --bg:#0e0b07; --bg2:#15110b; --panel:#1b160e; --panel2:#221b11;
        --line:#3a2f1c; --ink:#e8ddc7; --ink-dim:#9c8d70;
        --gold:#d4af6a; --gold-bright:#f0cf8a; --copper:#c9824f;
        --emerald:#7fae8a; --burn:#c97a6a; --rev:#8aa98a; --tax:#b59b6a;
      }
      *{box-sizing:border-box}
      input[type=number]{-moz-appearance:textfield}
      input:focus{outline:1px solid var(--gold)}
      ::selection{background:rgba(212,175,106,.3)}
    `}</style>
  );
}

// Font stacks include offline fallbacks so the ledger still reads well with no internet.
const mono = "'JetBrains Mono', 'Consolas', 'SFMono-Regular', 'Courier New', monospace";
const serif = "'Cinzel', 'Georgia', 'Times New Roman', serif";
const body = "'Cormorant Garamond', 'Georgia', 'Times New Roman', serif";

const S = {
  page: {
    background:
      "radial-gradient(1200px 600px at 20% -10%, #1a1409 0%, transparent 60%)," +
      "radial-gradient(900px 500px at 100% 10%, #16120a 0%, transparent 55%), var(--bg)",
    minHeight: "100vh", color: "var(--ink)", fontFamily: body, fontSize: 17,
    padding: "28px clamp(14px,4vw,48px)",
  },
  header: { display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 16,
    borderBottom: "1px solid var(--line)", paddingBottom: 18, marginBottom: 22 },
  kicker: { fontFamily: serif, color: "var(--gold)", fontSize: 11, letterSpacing: "0.4em", opacity: 0.8 },
  h1: { fontFamily: serif, fontWeight: 700, fontSize: "clamp(30px,5vw,46px)", margin: "4px 0 2px",
    color: "var(--gold-bright)", letterSpacing: "0.04em", textShadow: "0 0 24px rgba(212,175,106,.18)" },
  subtitle: { color: "var(--ink-dim)", fontStyle: "italic", fontSize: 16 },
  headerActions: { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" },
  saveBadge: (s, dirty) => ({ fontFamily: mono, fontSize: 11, padding: "4px 10px", borderRadius: 4, border: "1px solid var(--line)",
    color: s === "error" ? "var(--burn)" : s === "saved" ? "var(--emerald)" : dirty ? "var(--copper)" : "var(--ink-dim)" }),
  saveBtn: { fontFamily: serif, fontSize: 13, letterSpacing: "0.08em", color: "var(--bg)", fontWeight: 600,
    background: "var(--gold)", border: "1px solid var(--gold)", borderRadius: 5, padding: "8px 16px", cursor: "pointer" },
  ghostBtn: { fontFamily: serif, fontSize: 13, letterSpacing: "0.08em", color: "var(--gold)",
    background: "transparent", border: "1px solid var(--gold)", borderRadius: 5, padding: "8px 14px", cursor: "pointer" },
  ghostBtnWarn: { fontFamily: serif, fontSize: 13, letterSpacing: "0.08em", color: "var(--copper)",
    background: "transparent", border: "1px solid var(--copper)", borderRadius: 5, padding: "8px 14px", cursor: "pointer" },
  warnBanner: { fontFamily: body, fontSize: 14.5, color: "var(--ink)", background: "rgba(201,122,79,.12)",
    border: "1px solid var(--copper)", borderRadius: 8, padding: "11px 15px", marginBottom: 16, lineHeight: 1.55 },

  tierGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 14, marginBottom: 18 },
  tierCard: { background: "linear-gradient(160deg, var(--panel2), var(--panel))", border: "1px solid var(--line)",
    borderRadius: 10, padding: "16px 18px", borderLeft: "3px solid var(--gold)" },
  tierHead: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, marginBottom: 10 },
  tierName: { fontFamily: serif, fontSize: 16, color: "var(--gold-bright)", letterSpacing: "0.06em",
    background: "transparent", border: "1px solid transparent", borderRadius: 4, padding: "4px 0", width: "60%" },
  tierPrice: { display: "flex", alignItems: "baseline", whiteSpace: "nowrap" },
  featList: { listStyle: "none", padding: 0, margin: "0 0 12px", minHeight: 96 },
  featItem: { fontFamily: body, fontSize: 14.5, color: "var(--ink-dim)", lineHeight: 1.5 },
  tierCountRow: { display: "flex", justifyContent: "space-between", alignItems: "center",
    borderTop: "1px solid var(--line)", paddingTop: 10 },
  tierRevRow: { display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: mono, fontSize: 12 },

  cardGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 12, marginBottom: 14 },
  card: (tone) => ({ background: "linear-gradient(160deg, var(--panel2), var(--panel))", border: "1px solid var(--line)",
    borderRadius: 9, padding: "14px 16px", borderLeft: `3px solid ${toneColor(tone)}` }),
  cardLabel: { fontFamily: serif, fontSize: 11.5, letterSpacing: "0.1em", color: "var(--ink-dim)", textTransform: "uppercase" },
  cardValue: (tone) => ({ fontFamily: mono, fontSize: 24, fontWeight: 600, marginTop: 6, color: toneColor(tone) }),
  cardSub: { fontFamily: mono, fontSize: 10.5, color: "var(--ink-dim)", marginTop: 4 },

  formula: { fontFamily: mono, fontSize: 13, color: "var(--ink-dim)", background: "var(--bg2)",
    border: "1px dashed var(--line)", borderRadius: 8, padding: "10px 14px", marginBottom: 22,
    overflowX: "auto", whiteSpace: "nowrap" },

  t3Panel: { background: "linear-gradient(160deg, #241a0f, var(--panel))", border: "1px solid var(--gold)",
    borderRadius: 12, padding: "18px 20px", marginBottom: 22, boxShadow: "0 0 30px rgba(212,175,106,.08)" },
  t3Head: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12, marginBottom: 14 },
  t3Name: { fontFamily: serif, fontWeight: 700, fontSize: 24, color: "var(--gold-bright)", letterSpacing: "0.04em",
    background: "transparent", border: "1px solid transparent", borderRadius: 4, marginTop: 4, width: "100%" },
  t3PriceWrap: { display: "flex", alignItems: "baseline", whiteSpace: "nowrap" },
  t3Grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(110px,1fr))", gap: 14, marginBottom: 12 },
  t3Field: { display: "flex", flexDirection: "column", gap: 4 },

  bePanel: { background: "linear-gradient(160deg, var(--panel2), var(--panel))", border: "1px solid var(--line)",
    borderRadius: 12, padding: "18px 20px", marginBottom: 22, borderLeft: "3px solid var(--emerald)" },
  beHead: { display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 14 },
  beToggle: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  beTab: { fontFamily: mono, fontSize: 11, color: "var(--ink-dim)", background: "var(--bg2)",
    border: "1px solid var(--line)", borderRadius: 4, padding: "4px 10px", cursor: "pointer" },
  beTabActive: { fontFamily: mono, fontSize: 11, color: "var(--gold-bright)", background: "var(--panel2)",
    border: "1px solid var(--gold)", borderRadius: 4, padding: "4px 10px", cursor: "pointer" },
  beGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 14, marginBottom: 12 },

  assumeBox: { background: "var(--bg2)", border: "1px dashed var(--copper)", borderRadius: 8, padding: "12px 16px", marginBottom: 16 },
  assumeTitle: { fontFamily: serif, fontSize: 12, letterSpacing: "0.1em", color: "var(--copper)", marginBottom: 10 },
  assumeRow: { display: "flex", gap: 18, flexWrap: "wrap", marginBottom: 8 },
  assumeField: { display: "flex", flexDirection: "column", gap: 4 },
  assumeNote: { fontFamily: body, fontStyle: "italic", fontSize: 13.5, color: "var(--ink-dim)", lineHeight: 1.5 },

  tableWrap: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 10, padding: "16px 18px 6px", marginBottom: 22 },
  tableHead: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 },
  tableTitle: { fontFamily: serif, fontSize: 18, letterSpacing: "0.18em", color: "var(--gold)", margin: 0 },
  tableSub: { fontFamily: body, fontStyle: "italic", fontSize: 15, color: "var(--ink-dim)", letterSpacing: 0 },
  addBtn: { fontFamily: serif, fontSize: 12, letterSpacing: "0.06em", color: "var(--ink)",
    background: "var(--panel2)", border: "1px solid var(--line)", borderRadius: 5, padding: "6px 12px", cursor: "pointer" },
  tableScroll: { overflowX: "auto" },
  table: { width: "100%", borderCollapse: "collapse", minWidth: 560 },
  th: { textAlign: "left", fontFamily: serif, fontSize: 11, letterSpacing: "0.12em", color: "var(--ink-dim)",
    textTransform: "uppercase", padding: "8px 8px", borderBottom: "1px solid var(--line)" },
  thMini: { width: 34, borderBottom: "1px solid var(--line)" },
  tr: { borderBottom: "1px solid rgba(58,47,28,.5)" },
  td: { padding: "5px 8px", verticalAlign: "top" },
  tdNum: { padding: "5px 8px", textAlign: "right", fontFamily: mono, fontSize: 15, whiteSpace: "nowrap", verticalAlign: "top" },
  tdMini: { padding: "5px 4px", textAlign: "center", verticalAlign: "top" },
  tfoot: { padding: "10px 8px", fontFamily: serif, fontSize: 13, letterSpacing: "0.08em", color: "var(--ink)",
    borderTop: "1px solid var(--line)", textTransform: "uppercase" },

  inp: { width: "100%", background: "transparent", border: "1px solid transparent", borderRadius: 4,
    color: "var(--ink)", fontFamily: body, fontSize: 16, padding: "4px 6px" },
  inpDim: { width: "100%", background: "transparent", border: "1px solid transparent", borderRadius: 4,
    color: "var(--ink-dim)", fontFamily: body, fontSize: 14, fontStyle: "italic", padding: "2px 6px", marginTop: 2 },
  inpNum: { width: 90, background: "var(--bg2)", border: "1px solid var(--line)", borderRadius: 4,
    color: "var(--gold-bright)", fontFamily: mono, fontSize: 15, padding: "4px 6px", textAlign: "right" },
  inpNumSm: { width: 64, background: "var(--bg2)", border: "1px solid var(--line)", borderRadius: 4,
    color: "var(--gold-bright)", fontFamily: mono, fontSize: 13, padding: "3px 5px", textAlign: "right", margin: "0 3px" },
  dollar: { fontFamily: mono, color: "var(--ink-dim)", marginRight: 2 },
  dim: { color: "var(--ink-dim)", fontFamily: mono, fontSize: 12 },
  sliderLabel: { fontFamily: serif, fontSize: 12, letterSpacing: "0.12em", color: "var(--ink-dim)" },
  rateBox: { display: "inline-flex", alignItems: "center", flexWrap: "wrap", fontFamily: mono, fontSize: 12.5 },
  del: { background: "transparent", border: "none", color: "var(--copper)", cursor: "pointer", fontSize: 13, opacity: 0.6 },

  footer: { fontFamily: body, fontStyle: "italic", fontSize: 14, color: "var(--ink-dim)",
    borderTop: "1px solid var(--line)", paddingTop: 16, marginTop: 6, lineHeight: 1.6 },
};

function toneColor(tone) {
  return { neutral: "var(--ink)", burn: "var(--burn)", rev: "var(--rev)", good: "var(--emerald)",
    bad: "var(--burn)", tax: "var(--tax)", gold: "var(--gold-bright)", emerald: "var(--emerald)" }[tone] || "var(--ink)";
}
