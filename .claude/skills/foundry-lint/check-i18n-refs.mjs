#!/usr/bin/env node
// Walks scripts/ and templates/ for any reference to an i18n key under the
// gmhub-activeled.* namespace and reports keys that are
// referenced from source but don't exist in lang/en.json.
//
// Reference forms we recognize:
//   "gmhub-activeled.settings.foo.Bar"   (literal string)
//   `${this.I18N}.settings.foo.Bar`                          (template literal)
//   {{localize "gmhub-activeled.x.y"}}   (handlebars)
//   {{localize ../i18n.foo}}                                 (indirect — skipped)
//
// Exit 1 on any missing key so this can gate commits.

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const NS = "gmhub-activeled";

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function flatten(obj, prefix = "") {
  const out = new Set();
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") for (const sub of flatten(v, key)) out.add(sub);
    else out.add(key);
  }
  return out;
}

function walk(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(p);
  }
  return out;
}

const en = loadJson(path.join(ROOT, "lang/en.json"));
const known = flatten(en[NS] ?? {});

const refs = new Map(); // key -> [{file, line}, ...]
function record(key, file, line) {
  if (!refs.has(key)) refs.set(key, []);
  refs.get(key).push({ file, line });
}

const files = [
  ...walk(path.join(ROOT, "scripts"), [".js", ".mjs"]),
  ...walk(path.join(ROOT, "templates"), [".hbs"]),
];

// Match either a literal namespaced key, or a `${this.I18N}.suffix` form,
// or a Handlebars literal-string localize call. Keys must have at least two
// segments after the namespace — filename mentions like `gmhub-activeled.js`
// in comments would otherwise register as (missing) single-segment keys.
const reLiteral = new RegExp(`${NS}\\.([A-Za-z0-9_-]+\\.[A-Za-z0-9_.-]+)`, "g");
const reTplLit = /\$\{this\.I18N\}\.([A-Za-z0-9_\-]+\.[A-Za-z0-9_.\-]+)/g;

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let m;
    reLiteral.lastIndex = 0;
    while ((m = reLiteral.exec(line))) record(m[1], file, i + 1);
    reTplLit.lastIndex = 0;
    while ((m = reTplLit.exec(line))) record(m[1], file, i + 1);
  }
}

const missing = [];
for (const [key, sites] of refs) {
  if (!known.has(key)) missing.push({ key, sites });
}

if (missing.length === 0) {
  console.log(`i18n refs ok (${refs.size} unique keys referenced, all present in lang/en.json)`);
  process.exit(0);
}

console.error(`i18n: ${missing.length} key(s) referenced from source but missing in lang/en.json:`);
for (const { key, sites } of missing) {
  const where = sites.map((s) => `${path.relative(ROOT, s.file)}:${s.line}`).join(", ");
  console.error(`  - ${NS}.${key}  (${where})`);
}
process.exit(1);
