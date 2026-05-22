---
name: wled-mock
description: Run a local mock of the WLED JSON HTTP API so the module's payloads can be inspected without hardware. Use to validate refresh()/startCombat()/stopCombat() output, debug payload shape changes, or render a textual preview of the LED strip.
---

# wled-mock

Real verification of this module needs an ESP8266/ESP32 running WLED on
the LAN. This skill substitutes a small Node HTTP server that accepts
WLED's JSON-API requests, prints a colorized ASCII strip to the
terminal, and replies with realistic state JSON so Foundry's `fetch`
calls succeed.

## Run

```bash
node .claude/skills/wled-mock/server.mjs --port 8080
```

Then point Foundry's **WLED IP Address** setting at
`localhost:8080` (or whatever the dev machine is reachable as from the
browser running Foundry — `127.0.0.1` if same machine).

The server prints each received request as one line:

```
POST /json  on=true bri=255 segs=6  ░░██░░░░  (current=seat1 red, next=seat2 yellow)
```

`Ctrl+C` stops it.

## What it accepts

The mock implements only the surface the module actually uses, derived
from `scripts/digitable-initiative-led.js`:

- `POST /json` with body `{ on, bri, seg: { i: [[r,g,b], ...] } }`
- `POST /json` with body `{ on: false }`
- `GET /json/info` returning a fixed minimal `info` response (so the
  module's connectivity check, if any is added later, still works).

Anything else returns `200 OK` with `{}` and is logged so unhandled
payload shapes show up immediately.

## Use cases

- **Payload audit.** Make a change to `refresh()`, run a fake combat in
  Foundry, and confirm the emitted payloads still match what real WLED
  expects.
- **Color picker debugging.** When the "current" color isn't what the
  user picked, the ASCII strip line shows the byte triple the mock
  received — instantly tells you whether `hexToRgb` or the segment
  assembly is wrong.
- **CI smoke test (future).** The mock is dependency-free Node, so it
  can be started inside a GitHub Action that drives the module via a
  headless Foundry instance.

## Limitations

This is NOT a full WLED reimplementation. The mock doesn't simulate
segment math beyond `seg.i`, doesn't honor the `bri` field visually,
and ignores `transition`/`ps`/`pl`/effects. Add those only if the
module starts using them.
