---
name: i18n-parity
description: Check that lang/en.json and lang/de.json have identical key structures. Use after editing either language file, or when adding any new user-visible string.
---

# i18n-parity

Foundry loads whichever language file matches the user's locale at runtime
and silently falls back to the raw key when a translation is missing. That
means a missing entry in `lang/de.json` shows up to a German GM as
`FoundryVTT-digitable-initiative-led.settings.seat-config.SomeLabel` instead
of a real label. This skill catches that before it ships.

## What to run

```bash
node .claude/skills/i18n-parity/check.mjs
```

Exits 0 when both files have exactly the same key tree (regardless of
values), 1 otherwise. The output lists keys missing on each side:

```
i18n parity FAILED:
  missing in de.json:
    - settings.seat-config.NewLabel
  missing in en.json:
    - (none)
```

The script does NOT compare translated values — by design. It only
verifies structural parity.

## When to use

- After editing `lang/en.json` or `lang/de.json`.
- After adding any `{{localize ...}}` reference in a `.hbs` template or
  any `game.i18n.localize(...)` call in JS.
- As a pre-PR check whenever the diff touches `lang/`, `scripts/`, or
  `templates/`.

## Fixing a failure

When a key is missing in `de.json`, copy the English value over as a
placeholder and flag it for translation in the PR description. Don't
leave a key missing just because you don't speak German — the silent
fallback to the raw key string is worse than an untranslated English
phrase.
