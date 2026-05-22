---
name: foundry-lint
description: Static checks for this Foundry module — JS syntax, module.json schema, referenced i18n keys, template references. Use before committing changes to scripts/, templates/, or module.json.
---

# foundry-lint

This module ships no eslint/prettier/build step on purpose — it's a single
hand-written script loaded straight by Foundry. This skill replaces what a
linter would catch with a handful of cheap static checks that catch the
specific failure modes this project actually hits across Foundry v12/v13/v14.

## What to check

Run all of the following from the repo root. Treat any failure as a blocker
unless the user says otherwise. Report findings as a short bulleted list.

### 1. JavaScript syntax

```bash
node --check scripts/digitable-initiative-led.js
```

A clean exit (no output, status 0) means the file parses. Failures here
will break the module at load time in Foundry.

### 2. `module.json` is valid JSON and has the fields Foundry requires

```bash
node -e '
  const m = require("./module.json");
  const need = ["id","title","scripts","compatibility","version"];
  const missing = need.filter(k => m[k] == null);
  if (missing.length) { console.error("missing fields:", missing.join(", ")); process.exit(1); }
  if (m.id !== "foundryvtt-digitable-initiative-led") { console.error("id must stay foundryvtt-digitable-initiative-led; the install URL and templates path depend on it"); process.exit(1); }
  if (!/^\d+\.\d+\.\d+$/.test(m.version)) { console.error("version must be semver X.Y.Z, got:", m.version); process.exit(1); }
  console.log("module.json ok, version", m.version);
'
```

The `id` check matters because `templates/seat-config.hbs` is loaded by the
string `modules/foundryvtt-digitable-initiative-led/templates/seat-config.hbs`
in `scripts/digitable-initiative-led.js` — renaming the module breaks it.

### 3. Every i18n key referenced from JS/HBS exists in `lang/en.json`

```bash
node .claude/skills/foundry-lint/check-i18n-refs.mjs
```

This walks `scripts/` and `templates/` for any `FoundryVTT-digitable-initiative-led.*`
key and reports keys that are referenced but missing from `lang/en.json`.
For full en↔de parity use the `i18n-parity` skill instead.

### 4. Template path the JS loads actually exists

```bash
node -e '
  const fs = require("fs");
  const src = fs.readFileSync("scripts/digitable-initiative-led.js","utf8");
  const re = /modules\/foundryvtt-digitable-initiative-led\/([^"\x27`\s]+)/g;
  let m, bad = [];
  while ((m = re.exec(src))) {
    if (!fs.existsSync(m[1])) bad.push(m[1]);
  }
  if (bad.length) { console.error("missing files referenced by JS:", bad); process.exit(1); }
  console.log("all module-relative file refs resolve");
'
```

### 5. No accidental `console.log` left in

```bash
grep -nE "console\.log" scripts/digitable-initiative-led.js && echo "found console.log in source — replace with console.error/warn or remove" || echo "no stray console.log"
```

`console.error` for failures is fine; `console.log` is noise in a GM's
browser console and shouldn't ship.

## Reporting

When done, print a one-line PASS/FAIL summary followed by the failing
checks (if any). Example:

```
FAIL — 2 issue(s):
  - i18n: 1 missing key (settings.seat-config.NewLabel referenced in templates/seat-config.hbs:42)
  - lint: console.log on scripts/digitable-initiative-led.js:317
```

If everything passes, just say `PASS` and exit.
