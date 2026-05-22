#!/usr/bin/env node
// Minimal mock of the WLED JSON HTTP API for local development.
// Implements only the surface scripts/digitable-initiative-led.js calls:
//   POST /json    { on, bri, seg: { i: [[r,g,b], ...] } }
//   POST /json    { on: false }
//   GET  /json/info  (returns a static minimal info object)
//
// Logs each request as a single line plus a colorized ASCII strip
// preview so payload shape regressions show up immediately.

import http from "node:http";

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
}
const PORT = Number(arg("port", 8080));

const INFO = {
  ver: "0.14.0-mock",
  name: "wled-mock",
  leds: { count: 0, rgbw: false, pin: [2] },
  mac: "DE:AD:BE:EF:00:00",
};

function readBody(req) {
  return new Promise((resolve) => {
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", () => resolve(buf));
  });
}

// ANSI true-color background block for an [r,g,b] triple.
function block(rgb) {
  const [r, g, b] = rgb ?? [0, 0, 0];
  const dark = r + g + b < 24;
  if (dark) return "\x1b[48;2;30;30;30m  \x1b[0m";
  return `\x1b[48;2;${r};${g};${b}m  \x1b[0m`;
}

function describe(body) {
  if (!body || typeof body !== "object") return "(empty)";
  if (body.on === false) return "off";
  const segI = body?.seg?.i;
  const n = Array.isArray(segI) ? segI.length : 0;
  const on = body.on ?? "?";
  const bri = body.bri ?? "?";
  const strip = Array.isArray(segI) ? segI.map(block).join("") : "";
  return `on=${on} bri=${bri} leds=${n}  ${strip}`;
}

const server = http.createServer(async (req, res) => {
  const ts = new Date().toISOString().split("T")[1].replace("Z", "");
  if (req.method === "GET" && req.url === "/json/info") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(INFO));
    console.log(`[${ts}] GET /json/info -> 200`);
    return;
  }
  if (req.method === "POST" && req.url === "/json") {
    const raw = await readBody(req);
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid json" }));
      console.log(`[${ts}] POST /json -> 400 (invalid json)`);
      return;
    }
    console.log(`[${ts}] POST /json  ${describe(body)}`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true }));
    return;
  }
  // Unknown route — log and 200 so callers don't blow up.
  const raw = req.method === "POST" ? await readBody(req) : "";
  console.log(`[${ts}] ${req.method} ${req.url} (unhandled)${raw ? " body=" + raw : ""}`);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end("{}");
});

server.listen(PORT, () => {
  console.log(`wled-mock listening on http://0.0.0.0:${PORT}`);
  console.log(`set Foundry's WLED IP setting to: localhost:${PORT}`);
});
