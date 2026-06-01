// Mounts the real built bundle in jsdom with a stubbed local server, and
// asserts the ledger renders + reacts to data. Run: node test/render-check.mjs
import { JSDOM } from "jsdom";
import fs from "fs";

const seed = JSON.parse(fs.readFileSync(new URL("../dist/ledger-data.json", import.meta.url), "utf8"));
const bundle = fs.readFileSync(new URL("../dist/app.js", import.meta.url), "utf8");

function mount({ serverUp }) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
    url: "http://127.0.0.1:7878/",
    pretendToBeVisual: true,
    runScripts: "outside-only",
  });
  const { window } = dom;
  window.MessageChannel = window.MessageChannel || globalThis.MessageChannel;
  window.fetch = async (url) => {
    if (serverUp && String(url).includes("api/data")) {
      return { ok: true, status: 200, json: async () => seed };
    }
    if (!serverUp) throw new Error("ECONNREFUSED (no server)");
    return { ok: false, status: 404, json: async () => null };
  };
  window.eval(bundle);
  return window;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function expect(cond, label) {
  console.log((cond ? "  ✓ " : "  ✗ ") + label);
  if (!cond) failures++;
}

// ── Case A: local server present (normal launch) ──
console.log("Case A — server present (folder sync ON):");
{
  const w = mount({ serverUp: true });
  await wait(400);
  const text = w.document.getElementById("root").textContent;
  expect(text.includes("Arcane Conclave"), "renders title");
  expect(text.includes("Gross MRR"), "renders MRR summary");
  expect(/BREAK-EVEN/i.test(text), "renders break-even panel");
  expect(text.includes("Founder"), "renders T3 Founder's Pact panel");
  expect(text.includes("Save to folder"), "shows 'Save to folder' (server mode)");
  expect(!text.includes("Folder sync is off"), "no offline banner when server is up");
  // seeded T1 count 30 + T2 count 10 => 40 paying GMs should appear
  expect(text.includes("40"), "computes paying GMs (T1 30 + T2 10 = 40)");
  expect(text.length > 1500, "substantial DOM rendered (" + text.length + " chars)");
}

// ── Case B: no server (opened as a bare file://) ──
console.log("Case B — no server (folder sync OFF / fallback):");
{
  const w = mount({ serverUp: false });
  await wait(400);
  const text = w.document.getElementById("root").textContent;
  expect(text.includes("Arcane Conclave"), "still renders title");
  expect(text.includes("Folder sync is off"), "shows offline banner");
  expect(text.includes("Save (download)"), "Save degrades to download");
}

console.log(failures === 0 ? "\nALL RENDER CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
