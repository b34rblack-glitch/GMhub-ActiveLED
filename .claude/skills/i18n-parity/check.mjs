#!/usr/bin/env node
// Compare key trees of lang/en.json and lang/de.json. Values are ignored;
// only structural parity is checked. Exit 1 if either side is missing a
// key the other has.

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function flatten(obj, prefix = "") {
  const out = new Set();
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const sub of flatten(v, key)) out.add(sub);
    } else {
      out.add(key);
    }
  }
  return out;
}

function load(p) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
}

const en = load("lang/en.json");
const de = load("lang/de.json");

const enKeys = flatten(en);
const deKeys = flatten(de);

const missingInDe = [...enKeys].filter((k) => !deKeys.has(k)).sort();
const missingInEn = [...deKeys].filter((k) => !enKeys.has(k)).sort();

if (missingInDe.length === 0 && missingInEn.length === 0) {
  console.log(`i18n parity ok (${enKeys.size} keys on each side)`);
  process.exit(0);
}

console.error("i18n parity FAILED:");
console.error("  missing in de.json:");
if (missingInDe.length === 0) console.error("    - (none)");
else for (const k of missingInDe) console.error(`    - ${k}`);
console.error("  missing in en.json:");
if (missingInEn.length === 0) console.error("    - (none)");
else for (const k of missingInEn) console.error(`    - ${k}`);
process.exit(1);
