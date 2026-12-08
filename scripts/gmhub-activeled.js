/**
 * ===========================================================================
 * File: scripts/gmhub-activeled.js
 * ---------------------------------------------------------------------------
 * Foundry VTT module entry point for the "GMhub ActiveLED" module.
 *
 * Purpose:
 *   Translates Foundry combat-tracker events (combat start/turn change/end)
 *   into HTTP POST requests sent to a WLED-flashed microcontroller. Each
 *   physical "seat" at the gaming table is mapped to an explicit, inclusive
 *   range of LED indices on the attached addressable LED strip. When combat
 *   is active, the seat belonging to the current combatant is illuminated
 *   in one configurable color, and the seat belonging to the on-deck
 *   combatant is illuminated in another. All other LEDs stay dark.
 *
 * Contents:
 *   - class GMhubActiveLED — module state, settings, WLED I/O,
 *     seat math, rendering, actor-seat assignment dialog, sidebar UI hook.
 *   - class SeatConfigApp          — GM-facing configuration form that
 *     exposes seat ranges and the current/next colors. Uses ApplicationV2
 *     on Foundry v12+ and falls back to FormApplication on v11.
 *   - class SeatSetupWizard        — first-run guided onboarding (verify the
 *     WLED controller, map LEDs to named seats with a live identify light,
 *     assign player characters). ApplicationV2-only; writes the same
 *     seat-config the SeatConfigApp does.
 *   - Bottom-of-file `Hooks` block — wires class methods to Foundry's
 *     init/ready/render/combat lifecycle events.
 * ===========================================================================
 */

// Primary module class: holds module-wide constants and exposes static
// methods for every behavior (settings registration, WLED I/O, rendering).
// All members are static because a Foundry module has no useful instance
// — there is exactly one module loaded per world.
class GMhubActiveLED {
  // Module identifier as it appears in `game.settings` namespaces and the
  // Foundry module registry. Must match the `id` field in module.json.
  static ID = 'gmhub-activeled';
  // Top-level i18n namespace prefix for every translation key. Matches
  // `ID` so the settings namespace and translation files stay in sync.
  static I18N = 'gmhub-activeled';

  // Default seat layout used on fresh installs (and by "Reset to defaults"
  // in the SeatConfigApp). Six seats, one LED each, packed at indices 0–5.
  // Matches the original 6-LED hardware behavior so existing physical
  // setups light up sensibly without any configuration.
  static DEFAULT_SEATS = [
    // Seat 0 owns only LED index 0.
    { name: '', start: 0, end: 0 },
    // Seat 1 owns only LED index 1.
    { name: '', start: 1, end: 1 },
    // Seat 2 owns only LED index 2.
    { name: '', start: 2, end: 2 },
    // Seat 3 owns only LED index 3.
    { name: '', start: 3, end: 3 },
    // Seat 4 owns only LED index 4.
    { name: '', start: 4, end: 4 },
    // Seat 5 owns only LED index 5.
    { name: '', start: 5, end: 5 }
  ];

  // Default color (red) used to light the seat of the *current* combatant.
  static DEFAULT_COLOR_CURRENT = '#ff0000';
  // Default color (yellow) used to light the seat of the *next* combatant.
  static DEFAULT_COLOR_NEXT = '#ffff00';
  // Default color for seats lit manually through the public API (e.g. a
  // Stream Deck key) when the caller doesn't pass one. Violet, not white,
  // so it reads against the table's mood lighting.
  static DEFAULT_COLOR_SEAT = '#9b5cff';

  // Called once from the Foundry `init` hook. Currently only needs to
  // register settings, but kept as a separate method so future init-time
  // setup (keybindings, sockets, etc.) has a single canonical entry point.
  static initialize() {
    // Register every world-scoped setting and the seat-config menu entry.
    this.registerSettings();
    // Publish the public API (see the "Manual seats" section and README) so
    // other modules — GMhub Stream Deck first — can light seats.
    const mod = game.modules.get(this.ID);
    if (mod) mod.api = this.buildApi();
  }

  // ---- Settings ---------------------------------------------------------
  // All settings live under the module ID namespace and are world-scoped
  // so every connected client sees the same values; only the GM can write.

  static registerSettings() {
    // The WLED controller's IP address (or hostname). Shown in the
    // standard module settings panel; empty means "module is dormant".
    game.settings.register(this.ID, 'wled-ip', {
      // Localized human-readable setting name (label in the settings UI).
      name: `${this.I18N}.settings.wled-ip.Name`,
      // Localized help text shown under the input field.
      hint: `${this.I18N}.settings.wled-ip.Hint`,
      // "world" = stored on the server, shared by every connected client.
      scope: 'world',
      // `true` makes the setting appear in the standard settings dialog.
      config: true,
      // Stored value type — Foundry uses this for input rendering.
      type: String,
      // Empty default forces the GM to enter their controller's address.
      default: ''
    });

    // Transport mode: how the module reaches the WLED controller. WLED
    // itself has no native TLS, so the `https` scheme targets a GM-run
    // reverse proxy in front of WLED (see README). `auto` derives the
    // scheme from the Foundry page protocol, so plain-HTTP worlds behave
    // exactly as before with no configuration. The scheme is applied to
    // the single shared `wled-ip` host field (this selector only chooses
    // http vs https); the value is read fresh at call time, so a change
    // takes effect on the next combat frame with no reload.
    game.settings.register(this.ID, 'transport-mode', {
      // Localized display name for the transport-mode dropdown.
      name: `${this.I18N}.settings.transport-mode.Name`,
      // Localized help text shown under the dropdown.
      hint: `${this.I18N}.settings.transport-mode.Hint`,
      // World-scoped: every client agrees on the transport scheme.
      scope: 'world',
      // `true` renders it in the standard settings dialog.
      config: true,
      // `choices` requires a String setting; Foundry renders a <select>
      // and localizes each label through the i18n keys below.
      type: String,
      // The selectable options. Keys are the stored values; the string
      // values are i18n keys Foundry localizes into the dropdown labels.
      choices: {
        auto: `${this.I18N}.settings.transport-mode.Choices.auto`,
        http: `${this.I18N}.settings.transport-mode.Choices.http`,
        https: `${this.I18N}.settings.transport-mode.Choices.https`
      },
      // Default to `auto` (a valid choice key) — matches the page scheme,
      // so plain-HTTP installs are unchanged.
      default: 'auto'
    });

    // Legacy DM seat ID setting. Retained for backwards compatibility
    // with the original module. Not consulted by the current render logic
    // but still surfaced in the settings UI so old configurations remain
    // visible to the GM.
    game.settings.register(this.ID, 'dm-seat', {
      // Localized display name for the DM-seat field.
      name: `${this.I18N}.settings.dm-seat.Name`,
      // Localized help text.
      hint: `${this.I18N}.settings.dm-seat.Hint`,
      // World-scoped: same value for every client.
      scope: 'world',
      // Visible in the standard settings dialog.
      config: true,
      // Stored as a number (seat index).
      type: Number,
      // Default to seat 0.
      default: 0
    });

    // Mapping of `actorId → seatIndex (number)` or the sentinel string
    // 'none' for "this actor has no seat". Edited via the per-actor
    // dialog opened from the Actor Directory.
    game.settings.register(this.ID, 'actor-seats', {
      // World-scoped: every client sees the same actor→seat assignments.
      scope: 'world',
      // `false` = hidden from the standard settings UI; only edited via
      // the dedicated per-actor dialog.
      config: false,
      // Stored as a plain object (`{ [actorId]: seatNumberOrNone }`).
      type: Object,
      // Empty mapping by default — no actors are assigned to seats.
      default: {}
    });

    // The seat layout itself: `{ seats: [{ name, start, end }, ...] }`.
    // Hidden from the default settings UI; edited through SeatConfigApp.
    game.settings.register(this.ID, 'seat-config', {
      // World-scoped: all clients agree on the seat layout.
      scope: 'world',
      // Hidden from the default settings panel.
      config: false,
      // Persisted as an object (the form serializer produces JSON).
      type: Object,
      // Default to the 6×1 layout defined above.
      default: { seats: this.DEFAULT_SEATS }
    });

    // Color used to highlight the *current* combatant's seat.
    game.settings.register(this.ID, 'color-current', {
      // World-scoped, shared between clients.
      scope: 'world',
      // Hidden from the standard settings panel (edited in SeatConfigApp).
      config: false,
      // Stored as a "#rrggbb" hex string.
      type: String,
      // Defaults to red.
      default: this.DEFAULT_COLOR_CURRENT
    });

    // Color used to highlight the *next* combatant's seat.
    game.settings.register(this.ID, 'color-next', {
      // World-scoped, shared between clients.
      scope: 'world',
      // Hidden from the standard settings panel (edited in SeatConfigApp).
      config: false,
      // Stored as a "#rrggbb" hex string.
      type: String,
      // Defaults to yellow.
      default: this.DEFAULT_COLOR_NEXT
    });

    // Seats lit manually through the public API (Stream Deck keys etc.),
    // plus the WLED state captured just before the first one was lit so
    // clearSeats() can put the mood lighting back. World-scoped so every
    // client's combat refresh() composes the same frame.
    //   { seats: { "<seatIdx>": "#rrggbb" }, snapshot: <WLED state>|null }
    game.settings.register(this.ID, 'manual-seats', {
      scope: 'world',
      config: false,
      type: Object,
      default: { seats: {}, snapshot: null },
      // Let other modules (on every client) react, e.g. to update key art.
      onChange: () => Hooks.callAll(`${this.ID}.seatsChanged`, this.getSeats())
    });

    // Register the menu entry that opens the seat-configuration form.
    // `registerMenu` creates a button in the standard settings dialog.
    game.settings.registerMenu(this.ID, 'seat-config-menu', {
      // Localized name shown on the menu entry.
      name: `${this.I18N}.settings.seat-config.Name`,
      // Localized label on the button itself.
      label: `${this.I18N}.settings.seat-config.Label`,
      // Localized hint shown next to the menu entry.
      hint: `${this.I18N}.settings.seat-config.Hint`,
      // Font Awesome icon shown next to the button.
      icon: 'fa-solid fa-sliders',
      // The Application class to instantiate when the button is clicked.
      type: SeatConfigApp,
      // `true` hides the menu from non-GM users.
      restricted: true
    });

    // First-run bookkeeping flag for the guided setup wizard. Once the wizard
    // is finished OR simply dismissed, this flips to `true` so it never
    // auto-opens again on `ready` (the wizard stays re-openable via the menu
    // below). Not a user-facing knob — hidden from the settings UI.
    game.settings.register(this.ID, 'setup-complete', {
      // World-scoped: "first run is done" is a shared fact, not per-client.
      scope: 'world',
      // Hidden from the standard settings dialog.
      config: false,
      // Simple boolean flag.
      type: Boolean,
      // Fresh installs start incomplete so the wizard auto-opens once.
      default: false
    });

    // Menu entry that (re)opens the guided seat-setup wizard at any time — the
    // counterpart to the first-run auto-open. Restricted to GMs, like the
    // seat-config menu above.
    game.settings.registerMenu(this.ID, 'seat-wizard-menu', {
      // Localized name shown on the menu entry.
      name: `${this.I18N}.settings.seat-wizard.Name`,
      // Localized label on the button itself.
      label: `${this.I18N}.settings.seat-wizard.Label`,
      // Localized hint shown next to the menu entry.
      hint: `${this.I18N}.settings.seat-wizard.Hint`,
      // Wand icon — visually distinct from the sliders "Configure seats" entry.
      icon: 'fa-solid fa-wand-magic-sparkles',
      // The wizard Application class to instantiate when the button is clicked.
      type: SeatSetupWizard,
      // `true` hides the menu from non-GM users.
      restricted: true
    });
  }

  // ---- WLED helpers -----------------------------------------------------
  // Pure I/O helpers that talk to the WLED HTTP JSON API.

  // How long (ms) to suppress a repeat of the same notification. Combat
  // turn changes fire often, so a downed controller must not spam the GM.
  static NOTIFY_THROTTLE_MS = 10000;
  // Content-keyed throttle state: i18n key → last-shown timestamp (ms).
  // Distinct messages throttle independently; the map is pruned on every
  // call so it can never grow unbounded.
  static _notifyTimes = new Map();

  // Surface a transport problem to the GM as a throttled, GM-only toast.
  //
  // GM-only: the WLED write path currently runs on EVERY connected client
  // (the combat hooks have no GM guard — see the README note), so an
  // unguarded notification would pop on every player's screen. We gate on
  // the active-GM check the migration already uses. NOTE for the operator:
  // the deeper issue is that the write itself runs on all clients; gating
  // the whole write GM-only is a behavior change beyond this task's scope,
  // so ONLY the notifications are gated here.
  //
  // Throttled + non-throwing: LED failures must never break combat, so any
  // error from the notification layer is swallowed.
  static notify(level, i18nKey) {
    // Only the canonical GM client ever shows LED-transport notifications.
    if (game.user !== game.users?.activeGM) return;
    // UI may not be ready in every context; bail rather than throw.
    const notifications = ui?.notifications;
    if (!notifications) return;
    // Current time for the content-keyed throttle window.
    const now = Date.now();
    // Last time this exact message was shown (undefined = never).
    const last = this._notifyTimes.get(i18nKey);
    // Within the window → suppress the repeat.
    if (last !== undefined && now - last < this.NOTIFY_THROTTLE_MS) return;
    // Record this showing so repeats inside the window are suppressed.
    this._notifyTimes.set(i18nKey, now);
    // Prune expired entries so the throttle map stays bounded.
    for (const [key, ts] of this._notifyTimes) {
      if (now - ts >= this.NOTIFY_THROTTLE_MS) this._notifyTimes.delete(key);
    }
    // Emit the toast. Pass the i18n KEY with `{ localize: true }` so Foundry
    // localizes it, and `console: false` because the caller already logs the
    // raw error detail. Wrapped so a UI-layer error can never break combat.
    try {
      // `.warn` for advisory messages (missing config), `.error` otherwise.
      const fn = level === 'warn' ? notifications.warn : notifications.error;
      // `.call` preserves the `notifications` receiver.
      fn.call(notifications, i18nKey, { localize: true, console: false });
    } catch (err) {
      // Last-resort: log and swallow — never propagate to the combat hook.
      console.error(`${this.ID} |`, err?.message ?? err);
    }
  }

  // Resolve the WLED JSON API endpoint from the stored host + transport mode.
  // Both settings are read fresh on every call so a settings change takes
  // effect on the next combat frame with no reload (no caching).
  //
  // Returns a descriptor `{ url, scheme, host }`:
  //   - `scheme` is the effective scheme ('http' | 'https') — explicit when
  //     the mode is forced, otherwise derived from the Foundry page protocol
  //     ('auto' → https when the page is HTTPS, else http). It is computed
  //     even when the host is empty so callers can decide whether an empty
  //     field should warn (https) or stay a silent no-op (http).
  //   - `host` is the normalized host (may include a port).
  //   - `url` is the built `<scheme>://<host>/json`, or `null` when the host
  //     field is empty so callers can short-circuit.
  //
  // Host normalization trims whitespace and strips any scheme prefix and
  // trailing slashes the GM may have pasted, then the chosen scheme is
  // reapplied — so a pasted `http://1.2.3.4` never becomes
  // `https://http://1.2.3.4/json`. A port (`host:8080`) is preserved. For a
  // bare `host[:port]` value on a plain-HTTP page in Auto mode, the result is
  // byte-identical to the previous hardcoded `http://<ip>/json`.
  static getWledUri() {
    // Read the stored host/IP and the transport mode fresh (no caching).
    const raw = game.settings.get(this.ID, 'wled-ip');
    // Missing setting (very old worlds) defaults to 'auto'.
    const mode = game.settings.get(this.ID, 'transport-mode') ?? 'auto';
    // Effective scheme: explicit override, else derive from the page. On a
    // plain-HTTP page Auto yields 'http', matching the pre-transport behavior.
    const scheme = mode === 'http' || mode === 'https'
      ? mode
      : (window.location?.protocol === 'https:' ? 'https' : 'http');
    // Normalize the host: trim, strip any pasted `scheme://` prefix, then
    // strip trailing slashes. A bare host[:port] passes through unchanged.
    const host = String(raw ?? '')
      .trim()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/\/+$/, '');
    // Empty host → no URL; the effective scheme still travels back so the
    // caller can warn (https) or no-op silently (http).
    const url = host ? `${scheme}://${host}/json` : null;
    return { url, scheme, host };
  }

  // Send a JSON payload to the WLED controller. All WLED commands the
  // module issues — power on/off, brightness, per-LED color — go through
  // this single function so error handling and missing-config behavior
  // live in one place.
  static async httpPost(payload) {
    // Resolve the WLED JSON endpoint. `url` is null when the host field is
    // empty; `scheme` is the effective scheme even in that empty case.
    const { url, scheme } = this.getWledUri();
    // Empty host field: decide by effective scheme.
    if (!url) {
      // https means the GM is behind TLS and almost certainly wants the
      // strip — but hasn't configured the endpoint. Nudge them (throttled,
      // GM-only). On plain http, stay silent and no-op exactly as before so
      // we never nag a GM who simply has no LED strip.
      if (scheme === 'https') {
        this.notify('warn', `${this.I18N}.Notifications.ConfigureEndpoint`);
      }
      // Nothing to send in either case.
      return;
    }
    // Wrap the network call so a downed controller doesn't break Foundry.
    try {
      // Issue the POST with a JSON body. WLED's API is plain JSON-over-HTTP.
      const response = await fetch(url, {
        // WLED expects a POST for state changes.
        method: 'POST',
        // Required content type for WLED's JSON parser.
        headers: { 'Content-Type': 'application/json' },
        // Serialize the caller's payload into the request body.
        body: JSON.stringify(payload)
      });
      // Treat any non-2xx response as a failure.
      if (!response.ok) {
        // Surface the status text so logs are easier to triage.
        throw new Error(`Error during POST request: ${response.statusText}`);
      }
    } catch (error) {
      // Log the raw failure detail — never throw, combat must continue even
      // if the LED hardware is offline (or a mixed-content / TLS block hit).
      console.error(`${this.ID} |`, error.message);
      // Also surface a throttled, GM-only toast so a silent HTTPS/mixed-content
      // failure isn't invisible to the operator.
      this.notify('error', `${this.I18N}.Notifications.TransportFailed`);
    }
  }

  /**
   * Convert a "#rrggbb" string to a [r, g, b] triple where each channel
   * is an integer in the range 0–255. Used to translate color-picker
   * values into the byte arrays WLED expects in its segment payloads.
   */
  static hexToRgb(hex) {
    // Prefer Foundry's built-in color parser when present — it handles
    // edge cases (named colors, alpha, etc.) more robustly than the
    // hand-rolled fallback below.
    const ColorCls = foundry?.utils?.Color;
    // Use the Foundry parser only when its `fromString` factory exists.
    if (ColorCls?.fromString) {
      // Parse the string into a Color instance.
      const c = ColorCls.fromString(hex);
      // `Color#rgb` is 0..1 floats; scale to 0..255 integers for WLED.
      if (c?.rgb) return c.rgb.map((v) => Math.round(v * 255));
    }
    // Fallback regex parser for "#rrggbb" (with or without the hash).
    const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
    // Unparseable input → produce black so the strip stays dark.
    if (!m) return [0, 0, 0];
    // Parse the captured six hex digits into one 24-bit integer.
    const n = parseInt(m[1], 16);
    // Split that integer into R, G, B bytes via shifts and masks.
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  }

  /**
   * Normalize a single seat record from settings into the canonical
   * `{ name, start, end }` shape. `end` is inclusive. Supports the
   * legacy `{ ledCount }` shape by mapping it to an empty range — the
   * proper migration runs at `ready`; this only acts as a safety net
   * for code paths that might run before the migration completes.
   */
  static normalizeSeat(raw, fallbackIndex = 0) {
    // Pull the optional seat name, defaulting to an empty string.
    const name = typeof raw?.name === 'string' ? raw.name : '';
    // Current-shape record: at least one of start/end is present.
    if (raw?.start !== undefined || raw?.end !== undefined) {
      // Clamp start to >= 0 and coerce to integer (`| 0` truncates).
      const start = Math.max(0, Number(raw?.start ?? 0) | 0);
      // `end` may be -1 to denote an empty range (start..end inclusive).
      const end = Math.max(-1, Number(raw?.end ?? start - 1) | 0);
      // Canonical shape, ready for downstream math.
      return { name, start, end };
    }
    // Legacy `ledCount` record — give it a single placeholder slot so
    // any caller still sees a valid range until migration runs.
    return { name, start: fallbackIndex, end: fallbackIndex };
  }

  /**
   * Return `{ total, ranges }` where `ranges[i]` is the inclusive
   * `{ start, end }` range owned by seat `i`, and `total` is the
   * minimum LED-strip length required to address every LED any seat
   * claims (i.e. `max(end) + 1` across all non-empty seats).
   */
  static buildSeatRanges() {
    // Pull the persisted seat configuration; `??` guards against a
    // missing setting (very old worlds).
    const cfg = game.settings.get(this.ID, 'seat-config') ?? {};
    // Defensive check — older shapes might have a non-array `seats`.
    const seats = Array.isArray(cfg.seats) ? cfg.seats : [];
    // Per-seat inclusive ranges, parallel to `seats`.
    const ranges = [];
    // Strip length needed to address the highest claimed LED + 1.
    let total = 0;
    // Walk every configured seat and accumulate ranges + max length.
    seats.forEach((seat, i) => {
      // Normalize before consuming so legacy entries don't break math.
      const { start, end } = this.normalizeSeat(seat, i);
      // Record the seat's range at the same index as in the settings.
      ranges.push({ start, end });
      // Only widen `total` for *non-empty* ranges (end >= start).
      if (end >= start) total = Math.max(total, end + 1);
    });
    // Hand back both pieces; callers consume them together.
    return { total, ranges };
  }

  /**
   * One-shot migration from the prior `{ledCount}` shape to explicit
   * `{name, start, end}` ranges, computed via the old prefix-sum rule
   * so the visual layout stays identical until the GM edits it.
   * Idempotent: returns `false` and does nothing when the stored shape
   * is already current.
   */
  static migrateSeatConfig() {
    // Read the existing config; may be missing entirely on fresh installs.
    const cfg = game.settings.get(this.ID, 'seat-config');
    // Nothing to migrate if the config or its seats array is missing/empty.
    if (!cfg || !Array.isArray(cfg.seats) || !cfg.seats.length) return false;
    // Peek at the first seat to detect the stored shape.
    const first = cfg.seats[0];
    // Already in the current shape → migration is a no-op.
    if (first && (first.start !== undefined || first.end !== undefined)) return false;

    // Running LED index for the prefix-sum translation. Each legacy seat
    // claims `ledCount` consecutive LEDs starting at `cursor`.
    let cursor = 0;
    // Walk the legacy array and produce a current-shape replacement.
    const migrated = cfg.seats.map((s) => {
      // Coerce to a non-negative integer; missing fields → 0.
      const count = Math.max(0, Number(s?.ledCount ?? 0) | 0);
      // Build the canonical record for this seat.
      const seat = {
        // Preserve the original name; default to empty when missing.
        name: typeof s?.name === 'string' ? s.name : '',
        // First LED owned by this seat.
        start: cursor,
        // Last LED owned by this seat (inclusive). count=0 yields end < start.
        end: cursor + count - 1
      };
      // Advance the cursor by however many LEDs this seat consumed.
      cursor += count;
      // Return the canonical seat for the `map`.
      return seat;
    });

    // Persist the migrated array and let the caller await the write.
    return game.settings.set(this.ID, 'seat-config', { seats: migrated });
  }

  /**
   * Locate the seat index assigned to a given actor, or null if the
   * actor has no seat (or "none" was selected). The seat number is
   * stored as either a numeric string or the literal string 'none'.
   */
  static seatForActor(actorId) {
    // No actor ID → no seat assignment possible.
    if (!actorId) return null;
    // Pull the actor→seat mapping; default to empty when unset.
    const seats = game.settings.get(this.ID, 'actor-seats') ?? {};
    // Look up the raw value for this actor.
    const raw = seats[actorId];
    // Treat unset / null / explicit 'none' as "no seat".
    if (raw === undefined || raw === null || raw === 'none') return null;
    // Coerce to a number — settings are persisted as strings.
    const idx = Number(raw);
    // Only accept non-negative integers; anything else → no seat.
    return Number.isInteger(idx) && idx >= 0 ? idx : null;
  }

  /**
   * Resolve the "next" combatant, skipping the current one and any
   * defeated combatants. Falls back to scanning `combat.turns` when
   * `Combat#nextCombatant` is unavailable (very old core, or unusual
   * combat states).
   */
  static resolveNextCombatant(combat) {
    // Defensive: no combat → no next combatant.
    if (!combat) return null;
    // Prefer the engine-supplied accessor when available.
    if (combat.nextCombatant) return combat.nextCombatant;

    // Manual scan fallback. Start from `turn + 1` (mod length).
    const turns = combat.turns ?? [];
    // Empty combat (no participants) → nothing to highlight.
    if (!turns.length) return null;
    // Index just after the current turn; -1 + 1 = 0 if `turn` is unset.
    const start = (combat.turn ?? -1) + 1;
    // Walk forward, wrapping around at the end of the array.
    for (let i = 0; i < turns.length; i += 1) {
      // Pick the candidate at the wrapped index.
      const c = turns[(start + i) % turns.length];
      // Accept the first non-defeated, non-current combatant we see.
      if (c && !c.isDefeated && c !== combat.combatant) return c;
    }
    // Every other combatant is defeated/the current one → no "next".
    return null;
  }

  // ---- Rendering --------------------------------------------------------
  // Build and dispatch the WLED payload that represents the current
  // combat state.

  /**
   * Compute and send the current LED frame for an in-progress combat.
   * Called whenever a combat-turn or round change is observed.
   */
  static refresh(combat) {
    // Resolve seat ranges + the smallest strip length we need to address.
    const { total, ranges } = this.buildSeatRanges();
    // No seats configured (or all empty) → tell WLED to clear the strip
    // and bail out before the per-LED math.
    if (total <= 0) {
      // `seg.i = []` clears any per-LED overrides on the active segment.
      this.httpPost({ on: true, bri: 255, seg: { i: [] } });
      return;
    }

    // Build a black canvas the size of the addressable region. Each
    // entry is an [r,g,b] triple that WLED interprets in order.
    const ledArray = Array.from({ length: total }, () => [0, 0, 0]);

    // Find which seat (if any) the active combatant occupies.
    const currentSeat = this.seatForActor(combat?.combatant?.actorId);
    // Find which seat (if any) the on-deck combatant occupies.
    const nextSeat = this.seatForActor(this.resolveNextCombatant(combat)?.actorId);
    // Resolve the user-chosen "current" color as a byte triple.
    const currentColor = this.hexToRgb(game.settings.get(this.ID, 'color-current'));
    // Resolve the user-chosen "next" color as a byte triple.
    const nextColor = this.hexToRgb(game.settings.get(this.ID, 'color-next'));

    // Helper that paints a seat's range with a color, inclusive on
    // both ends. Guards against out-of-range indices and empty seats.
    const paint = (seatIdx, color) => {
      // Skip invalid seat references (null, negative, beyond the array).
      if (seatIdx === null || seatIdx < 0 || seatIdx >= ranges.length) return;
      // Pull the inclusive range owned by this seat.
      const { start, end } = ranges[seatIdx];
      // Walk every LED in the range and stamp the chosen color. When
      // `end < start` the loop body never executes (empty seat).
      for (let i = start; i <= end && i < total; i += 1) ledArray[i] = color;
    };

    // Manually lit seats go underneath, so combat colors always win on a
    // seat that is both manually lit and current/next.
    this.paintManualSeats(ledArray, ranges, total);
    // Paint "next" first so that if a single seat is both the current
    // and the next (e.g. one-combatant combat), "current" overwrites it.
    paint(nextSeat, nextColor);
    // Now paint "current" on top.
    paint(currentSeat, currentColor);

    // Push the assembled frame to WLED at full brightness.
    this.httpPost({ on: true, bri: 255, seg: { i: ledArray } });
  }

  // Called on `createCombat`. Power the strip on and force every LED to
  // black so the visual state matches "combat just started, nobody's
  // turn yet".
  static startCombat() {
    // Determine how many LEDs to clear.
    const { total, ranges } = this.buildSeatRanges();
    // Build a black frame of the addressable length.
    const off = Array.from({ length: total }, () => [0, 0, 0]);
    // Keep any manually lit seats visible through combat start.
    this.paintManualSeats(off, ranges, total);
    // Push the all-black frame to WLED.
    this.httpPost({ on: true, bri: 255, seg: { i: off } });
  }

  // Called on `deleteCombat`. Power the strip off entirely so the table
  // returns to its pre-combat appearance.
  static stopCombat() {
    // Manually lit seats outlive combat: show just those instead of going dark.
    if (this.hasManualSeats()) {
      this.renderManualSeats();
      return;
    }
    // WLED accepts `{ on: false }` to cut output without changing config.
    this.httpPost({ on: false });
  }

  // ---- Manual seats (public API) -----------------------------------------
  // Lets other modules light seats on demand (GMhub Stream Deck "Seat
  // Light" keys). Each seat is an independent toggle; any mix can be lit.
  // While seats are lit the rest of the strip is dark (same as combat).
  // clearSeats() restores the WLED state captured before the first seat
  // was lit, i.e. whatever mood preset/effect was running.

  /** Build the object exposed as `game.modules.get('gmhub-activeled').api`. */
  static buildApi() {
    return {
      apiVersion: 1,
      getSeats: () => this.getSeats(),
      setSeat: (index, opts) => this.setSeat(index, opts),
      toggleSeat: (index, color) => this.toggleSeat(index, color),
      clearSeats: () => this.clearSeats()
    };
  }

  /** Current manual-seat record (never null). */
  static getManualState() {
    const raw = game.settings.get(this.ID, 'manual-seats') ?? {};
    const seats = raw.seats && typeof raw.seats === 'object' ? raw.seats : {};
    return { seats: { ...seats }, snapshot: raw.snapshot ?? null };
  }

  /** True when at least one seat is lit manually. */
  static hasManualSeats() {
    return Object.keys(this.getManualState().seats).length > 0;
  }

  /**
   * Every configured seat with its manual state:
   * `[{ index, name, start, end, lit, color }]` (`color` null when unlit).
   */
  static getSeats() {
    const cfg = game.settings.get(this.ID, 'seat-config') ?? {};
    const seats = Array.isArray(cfg.seats) ? cfg.seats : [];
    const lit = this.getManualState().seats;
    return seats.map((raw, index) => {
      const { name, start, end } = this.normalizeSeat(raw, index);
      const color = lit[index] ?? null;
      return { index, name, start, end, lit: color !== null, color };
    });
  }

  /** Paint manually lit seats into an LED frame in place. */
  static paintManualSeats(ledArray, ranges, total) {
    const { seats } = this.getManualState();
    for (const [key, hex] of Object.entries(seats)) {
      const range = ranges[Number(key)];
      if (!range) continue;
      const rgb = this.hexToRgb(hex);
      for (let i = range.start; i <= range.end && i < total; i += 1) ledArray[i] = rgb;
    }
  }

  /** Push the frame for "manual seats only" (no combat running). */
  static renderManualSeats() {
    const { total, ranges } = this.buildSeatRanges();
    const ledArray = Array.from({ length: total }, () => [0, 0, 0]);
    this.paintManualSeats(ledArray, ranges, total);
    this.httpPost({ on: true, bri: 255, seg: { i: ledArray } });
  }

  /** Re-draw whatever should be on the strip right now. */
  static renderCurrent() {
    if (game.combat?.started) this.refresh(game.combat);
    else if (game.combat) this.startCombat();
    else if (this.hasManualSeats()) this.renderManualSeats();
  }

  /**
   * Read WLED's full state (`/json/state`) so it can be restored later.
   * Non-throwing: returns null on any failure (restore then falls back to
   * the module's own frame / strip off).
   */
  static async fetchWledState() {
    const { url } = this.getWledUri();
    if (!url) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${url}/state`, { method: 'GET', signal: controller.signal });
      return res.ok ? await res.json() : null;
    } catch (err) {
      console.warn(`${this.ID} | could not read WLED state for restore:`, err?.message ?? err);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Turn a captured `/json/state` back into a POST body. Drops read-only /
   * one-shot keys and unfreezes segments so the saved effect animates again
   * (per-LED `seg.i` writes leave the segment frozen on newer WLED).
   */
  static restorePayload(snapshot) {
    const { ps, pl, nl, udpn, lor, ...rest } = snapshot ?? {};
    if (Array.isArray(rest.seg)) rest.seg = rest.seg.map((seg) => ({ ...seg, frz: false }));
    return rest;
  }

  /** Throw unless the caller may write world settings. */
  static assertGM() {
    if (!game.user?.isGM) throw new Error(`${this.ID} | only a GM can change seat lights`);
  }

  /** Validate a seat index against the seat config; returns the integer. */
  static assertSeat(index) {
    const n = Number(index);
    const count = (game.settings.get(this.ID, 'seat-config')?.seats ?? []).length;
    if (!Number.isInteger(n) || n < 0 || n >= count) {
      throw new Error(`${this.ID} | seat ${index} does not exist (configured seats: 0–${count - 1})`);
    }
    return n;
  }

  /**
   * Light or unlight one seat.
   * @param {number} index  seat index as in the seat config (0-based).
   * @param {{on?: boolean, color?: string}} [opts]  `on` defaults to true;
   *   `color` "#rrggbb", defaults to the seat's current color or violet.
   * @returns {Promise<object[]>} getSeats() after the change.
   */
  static async setSeat(index, { on = true, color } = {}) {
    this.assertGM();
    const seat = this.assertSeat(index);
    const state = this.getManualState();
    const wasEmpty = Object.keys(state.seats).length === 0;
    if (on) state.seats[seat] = color || state.seats[seat] || this.DEFAULT_COLOR_SEAT;
    else delete state.seats[seat];
    const isEmpty = Object.keys(state.seats).length === 0;
    if (wasEmpty && !isEmpty) state.snapshot = await this.fetchWledState();
    if (isEmpty) return this.clearSeats();
    await game.settings.set(this.ID, 'manual-seats', state);
    this.renderCurrent();
    return this.getSeats();
  }

  /**
   * Flip one seat. When turning on, uses `color` (or violet); when a lit
   * seat is toggled with a *different* color it is recolored, not cleared.
   * @returns {Promise<object[]>} getSeats() after the change.
   */
  static async toggleSeat(index, color) {
    const seat = this.assertSeat(index);
    const current = this.getManualState().seats[seat];
    const turnOff = current && (!color || current.toLowerCase() === String(color).toLowerCase());
    return this.setSeat(seat, { on: !turnOff, color });
  }

  /**
   * Unlight every manual seat and put the strip back: the combat frame if
   * combat is running, else the WLED state captured before the first seat
   * was lit (the mood lighting), else strip off.
   * @returns {Promise<object[]>} getSeats() after the change.
   */
  static async clearSeats() {
    this.assertGM();
    const { snapshot } = this.getManualState();
    await game.settings.set(this.ID, 'manual-seats', { seats: {}, snapshot: null });
    if (game.combat) this.renderCurrent();
    else if (snapshot) this.httpPost(this.restorePayload(snapshot));
    else this.httpPost({ on: false });
    return this.getSeats();
  }

  // ---- Wizard WLED I/O (identify / test-blink / verify / restore) -------
  // Hardware-in-the-loop primitives used by the guided seat-setup wizard.
  // Kept on this class (not the wizard) so the WLED write path lives in one
  // place, all writes share the active-GM gate below, and each primitive is
  // headlessly verifiable against wled-mock. None of these are wired into the
  // combat hooks — they run only from the wizard.

  // Handle for the whole-strip test-blink hold timer (see startTestBlink).
  // Stored on the class so cancelBlink()/the wizard's _onClose can clear an
  // in-flight blink and never fire a stray restore after teardown.
  static _blinkTimer = null;

  // The dedicated "identify" color: solid white. Deliberately distinct from
  // combat's red "current" / yellow "next" so a seat being identified is
  // unmistakable on the real strip.
  static IDENTIFY_RGB = [255, 255, 255];

  /**
   * Pure builder — the LED frame that lights exactly one seat's inclusive
   * range and leaves every other LED dark. Mirrors refresh()'s `paint`
   * closure but takes its `ranges` and `total` from the caller so the wizard
   * can size the frame from its UNSAVED working edits (buildSeatRanges reads
   * the persisted config and would truncate a just-typed seat).
   *
   *   - `ranges`  parallel array of `{ start, end }` (inclusive) per seat.
   *   - `total`   length of the produced array (the addressable strip length).
   *   - `seatIdx` which seat in `ranges` to light.
   *   - `rgb`     the color triple (defaults to solid white).
   *
   * An empty seat (`end < start`), an out-of-range index, or a missing range
   * yields an all-black array — never throws.
   */
  static identifyLedArray(ranges, total, seatIdx, rgb = this.IDENTIFY_RGB) {
    // Clamp the requested length to a non-negative integer.
    const n = Math.max(0, Number(total) | 0);
    // Black canvas of distinct triples (Array.fill would share one reference).
    const arr = Array.from({ length: n }, () => [0, 0, 0]);
    // Pull the seat's range; bail (all black) if it's missing.
    const range = Array.isArray(ranges) ? ranges[seatIdx] : undefined;
    if (!range) return arr;
    // Coerce the inclusive bounds; non-finite input → all black.
    const start = Number(range.start);
    const end = Number(range.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return arr;
    // Stamp the color across [start..end], guarding both array ends. When
    // `end < start` the loop body never runs, so an empty seat stays black.
    for (let i = Math.max(0, start); i <= end && i < n; i += 1) {
      // Clone so callers can't alias a single triple across LEDs.
      arr[i] = Array.isArray(rgb) ? rgb.slice() : [255, 255, 255];
    }
    return arr;
  }

  /**
   * Light a single seat solid on the real strip (the per-seat "identify"
   * action). Active-GM-gated: a non-active GM issues zero I/O. Builds the
   * frame via identifyLedArray and POSTs it through the shared httpPost.
   */
  static identifySeat(ranges, total, seatIdx, rgb = this.IDENTIFY_RGB) {
    // Only the canonical LED driver may write, so two connected GMs can't
    // fire conflicting frames.
    if (game.user !== game.users?.activeGM) return;
    // Assemble the one-seat frame.
    const ledArray = this.identifyLedArray(ranges, total, seatIdx, rgb);
    // Push it at full brightness.
    this.httpPost({ on: true, bri: 255, seg: { i: ledArray } });
  }

  /**
   * Whole-strip white "test-blink" so the GM can see the rig respond. Holds
   * solid white for at least `holdMs` (floored at 5000ms), then recomputes
   * the module's canonical frame via restoreStrip(). Active-GM-gated.
   *
   * `count` is the physical LED count (from verifyController's info.leds.count);
   * when it is missing or 0 — as the wled-mock reports — the length falls back
   * to the seat total so the blink still covers the configured strip.
   */
  static startTestBlink(count, holdMs = 5000) {
    // Non-active GM → no I/O, no timer.
    if (game.user !== game.users?.activeGM) return;
    // Prefer the reported physical count; fall back to the seat total when it
    // is missing or 0 (mock reports leds.count:0; real hardware reports true).
    const n = Number(count) > 0 ? (Number(count) | 0) : this.buildSeatRanges().total;
    // Solid-white frame of distinct triples.
    const white = Array.from({ length: n }, () => this.IDENTIFY_RGB.slice());
    // Fire the blink.
    this.httpPost({ on: true, bri: 255, seg: { i: white } });
    // Enforce the >=5s hold regardless of a smaller caller value.
    const hold = Math.max(5000, Number(holdMs) | 0);
    // Arm the wizard-owned hold timer; on expiry, restore the canonical frame.
    this._blinkTimer = setTimeout(() => {
      // Drop the handle first so a late cancel is a no-op.
      this._blinkTimer = null;
      // Return the strip to whatever combat state currently dictates.
      this.restoreStrip();
    }, hold);
  }

  /**
   * Cancel an in-flight test-blink hold WITHOUT restoring. The wizard calls
   * this (via _onClose) so a mid-blink close can't fire a stray restore after
   * teardown; the close path drives its own restoreStrip() explicitly.
   */
  static cancelBlink() {
    // Nothing armed → nothing to do.
    if (this._blinkTimer) {
      // Disarm the hold timer.
      clearTimeout(this._blinkTimer);
      // Forget the handle.
      this._blinkTimer = null;
    }
  }

  /**
   * Active reachability probe for the controller step. httpPost swallows all
   * errors and can't report reachability, so this is a separate,
   * response-inspecting GET on `<scheme>://<host>/json/info`.
   *
   * Non-throwing; returns `{ ok, count?, reason? }`:
   *   - `{ ok:true, count }`             — 200 with an integer leds.count (0 ok).
   *   - `{ ok:false, reason:'mixed-content' }` — http target from an https page
   *      (browser-blocked); detected up front, issues ZERO fetch.
   *   - `{ ok:false, reason:'timeout' }` — the ~4s abort fired.
   *   - `{ ok:false, reason:'offline' }` — fetch rejected (DNS/refused/blocked).
   *   - `{ ok:false, reason:'http-status', status }` — non-2xx response.
   * Active-GM-gated: a non-active GM issues zero fetch.
   */
  static async verifyController() {
    // Only the canonical driver probes the controller.
    if (game.user !== game.users?.activeGM) return { ok: false, reason: 'inactive' };
    // Resolve the endpoint + the effective scheme (both read fresh).
    const { url, scheme } = this.getWledUri();
    // Proactive mixed-content pre-check: a browser blocks an http fetch from an
    // https page as an opaque TypeError (indistinguishable from offline), so
    // fail up front WITHOUT fetching and steer the GM toward HTTPS.
    if (scheme === 'http' && window.location?.protocol === 'https:') {
      return { ok: false, reason: 'mixed-content' };
    }
    // No host configured — nothing to probe.
    if (!url) return { ok: false, reason: 'no-endpoint' };
    // Arm a ~4s abort so a hung request can't wedge the wizard.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      // The info endpoint is the module's `/json` URL with `/info` appended.
      const res = await fetch(`${url}/info`, { method: 'GET', signal: controller.signal });
      // Non-2xx → a live but unhappy endpoint (wrong host root, proxy error…).
      if (!res.ok) return { ok: false, reason: 'http-status', status: res.status };
      // Parse the info body and require an integer LED count (0 is valid and
      // feeds the blink-length fallback).
      const info = await res.json();
      const count = info?.leds?.count;
      if (!Number.isInteger(count)) return { ok: false, reason: 'bad-info' };
      // Reachable and well-formed.
      return { ok: true, count };
    } catch (err) {
      // An abort (our timeout) is distinguishable from a plain reject; map each.
      return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'offline' };
    } finally {
      // Always disarm the abort timer, success or failure.
      clearTimeout(timer);
    }
  }

  /**
   * Return the strip to the module's own canonical frame after an identify /
   * blink (or on wizard close). Rather than snapshotting `/json/state` (which
   * WLED omits per-LED seg.i from, and wled-mock can't serve), recompute the
   * exact frame the combat hooks would currently drive — three-way on combat
   * STATE:
   *   - no combat            → stopCombat()  (strip off)
   *   - combat, started      → refresh()     (the current turn's frame)
   *   - combat, not started  → startCombat() (on + all black)
   * We branch on `.started`, NOT mere combat presence: an unstarted combat has
   * `combatant === null` but resolveNextCombatant() can still return turns[0],
   * so refresh() would wrongly paint the "next" seat — startCombat() is right.
   * Active-GM-gated.
   */
  static restoreStrip() {
    // Non-active GM → no I/O.
    if (game.user !== game.users?.activeGM) return;
    // No encounter at all → power the strip off.
    if (!game.combat) this.stopCombat();
    // A running combat → repaint the exact current-turn frame.
    else if (game.combat.started) this.refresh(game.combat);
    // Armed-but-unstarted → on + black (NOT a refresh frame).
    else this.startCombat();
  }

  // ---- Actor → seat assignment dialog ----------------------------------
  // Per-actor mini-form opened from the fist icon in the Actor Directory.

  static async openActorSeatDialog(actorId) {
    // Pull current actor→seat mapping; default to empty.
    const seats = game.settings.get(this.ID, 'actor-seats') ?? {};
    // Current seat number for this actor, or 0 if none set yet.
    const current = seats[actorId] ?? 0;

    // Localized dialog title.
    const title = game.i18n.localize(`${this.I18N}.settings.Actor.Title`);
    // Localized label for the seat-number input.
    const seatLabel = game.i18n.localize(`${this.I18N}.settings.Actor.Seat.Name`);
    // Localized text for the OK/Save button.
    const saveLabel = game.i18n.localize(`${this.I18N}.Button.Save`);
    // Localized text for the Cancel button.
    const cancelLabel = game.i18n.localize(`${this.I18N}.Button.Cancel`);

    // HTML body for both the V2 and legacy dialog paths. A simple form
    // with one numeric input.
    const content = `
      <form>
        <div class="form-group">
          <label>${seatLabel}:</label>
          <input type="number" min="0" step="1" name="seatID" value="${current}">
        </div>
      </form>`;

    // Prefer ApplicationV2 DialogV2 on Foundry v12+.
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    if (DialogV2) {
      // Open as a promise-returning prompt; resolves to the form value.
      const result = await DialogV2.prompt({
        // Window chrome (title bar).
        window: { title },
        // The form HTML rendered inside the dialog body.
        content,
        // OK button configuration.
        ok: {
          // Check-mark icon on the OK button.
          icon: 'fas fa-check',
          // Localized OK label.
          label: saveLabel,
          // On OK, pull the seat number out of the embedded form.
          callback: (_event, button) => button.form.elements.seatID.value
        },
        // Don't treat closing the window as a rejection — we handle null.
        rejectClose: false
      // Swallow rejection so a closed dialog doesn't throw.
      }).catch(() => null);

      // User cancelled or closed without confirming → leave config alone.
      if (result === null || result === undefined) return;
      // Refresh the mapping in case another client edited it meanwhile.
      const updated = game.settings.get(this.ID, 'actor-seats') ?? {};
      // Empty string means "remove the assignment"; store sentinel 'none'.
      updated[actorId] = result === '' ? 'none' : result;
      // Persist the updated mapping.
      await game.settings.set(this.ID, 'actor-seats', updated);
      // V2 path is done.
      return;
    }

    // Legacy v11/early-v12 fallback using the old `Dialog` class.
    // Flag set when the user clicks the affirmative button.
    let applyChanges = false;
    // Render the legacy modal dialog.
    new Dialog({
      // Reuse the localized title.
      title,
      // Reuse the same form HTML.
      content,
      // Button definitions for the legacy Dialog API.
      buttons: {
        // Affirmative button.
        yes: {
          // Check-mark icon (legacy style: inline <i>).
          icon: "<i class='fas fa-check'></i>",
          // Localized label.
          label: saveLabel,
          // Just flip the flag; persist in `close` so the DOM is still alive.
          callback: () => { applyChanges = true; }
        },
        // Cancel button.
        no: {
          // X icon for cancel.
          icon: "<i class='fas fa-times'></i>",
          // Localized cancel label.
          label: cancelLabel
        }
      },
      // Default to "no" so Escape/close is non-destructive.
      default: 'no',
      // Persist when the dialog closes — runs whether the user clicked
      // a button or dismissed the modal.
      close: (html) => {
        // Bail if the user didn't actually confirm.
        if (!applyChanges) return;
        // Support both jQuery (v10/early-v11) and raw DOM html arguments.
        const input = html[0]?.querySelector?.('[name=seatID]') ?? html.find('[name=seatID]')[0];
        // Empty input → store the "none" sentinel.
        const seatID = input?.value || 'none';
        // Re-read so concurrent edits aren't clobbered.
        const updated = game.settings.get(this.ID, 'actor-seats') ?? {};
        // Apply the new value.
        updated[actorId] = seatID;
        // Persist (legacy path returns a promise we don't need to await).
        game.settings.set(this.ID, 'actor-seats', updated);
      }
    // Show the dialog and force render.
    }).render(true);
  }

  // ---- Actor Directory button ------------------------------------------
  // Injects the fist-icon button next to each actor in the sidebar so
  // GMs can quickly assign a seat without opening the sheet.

  static onRenderActorDirectory(app, html) {
    // Non-GM users never see the button.
    if (!game.user.isGM) return;

    // Foundry v12 passes the html argument as a raw HTMLElement; older
    // cores pass a jQuery collection. Normalize to an HTMLElement.
    const root = html instanceof HTMLElement ? html : (html?.[0] ?? html);
    // Bail if we somehow got something that isn't a DOM container.
    if (!root || typeof root.querySelectorAll !== 'function') return;

    // Localized tooltip used both for `data-tooltip` (Foundry tooltips)
    // and the standard `title` attribute (browser fallback).
    const tooltip = game.i18n.localize(`${this.I18N}.settings.Actor.Title`);
    // Markup for a single button — a small `<i>` icon inside a button.
    const iconHTML = `<button type="button" class="gmhub-activeled-button flex0" data-tooltip="${tooltip}" title="${tooltip}"><i class="fa-solid fa-hand-fist"></i></button>`;

    // Match actor entries across Foundry version differences:
    //   - v12+ uses .directory-item.actor or .directory-item[data-entry-id]
    //   - older cores use li.actor
    const entries = root.querySelectorAll(
      '.directory-list .directory-item.actor, .directory-list .directory-item[data-entry-id], .directory-list li.actor'
    );

    // Inject the button into each entry, but only once per entry.
    entries.forEach((entry) => {
      // Skip entries that already have our button (re-renders).
      if (entry.querySelector(':scope > .gmhub-activeled-button')) return;
      // Append at the end of the row so it sits to the right of the name.
      entry.insertAdjacentHTML('beforeend', iconHTML);
    });

    // Bind the click handler only once per directory render root.
    if (root.dataset.gmhubActiveLedBound === '1') return;
    // Mark the root as bound so subsequent renderActorDirectory calls
    // don't stack additional click listeners.
    root.dataset.gmhubActiveLedBound = '1';

    // Single delegated listener — handles every button via event bubbling.
    root.addEventListener('click', (event) => {
      // Walk up from the click target to find our specific button class.
      const btn = event.target.closest('.gmhub-activeled-button');
      // Clicks elsewhere are ignored.
      if (!btn) return;
      // Stop Foundry's directory-item click from also firing (which would
      // open the actor sheet on top of our dialog).
      event.preventDefault();
      // Prevent the click from bubbling further up the tree.
      event.stopPropagation();

      // The enclosing entry holds the actor's id in one of two dataset
      // attributes depending on Foundry version.
      const entry = btn.closest('[data-entry-id], [data-document-id], .actor');
      // Prefer `entry-id`; fall back to `document-id` for older cores.
      const actorId = entry?.dataset.entryId ?? entry?.dataset.documentId;
      // Missing actor id → nothing meaningful to edit.
      if (!actorId) return;

      // Open the seat-assignment dialog for this actor.
      GMhubActiveLED.openActorSeatDialog(actorId);
    });
  }
}

/**
 * SeatConfigApp — GM-facing form for configuring seat ranges and the
 * current/next combatant colors.
 *
 * Uses Foundry's ApplicationV2 + HandlebarsApplicationMixin where
 * available (v12+), falling back to the classic FormApplication on
 * older cores. Both surfaces are implemented in the same class because
 * the data and submit logic are identical — only the framework hooks
 * differ.
 */

// Pull ApplicationV2 off the global Foundry namespace, if it exists.
const _AppV2 = foundry?.applications?.api?.ApplicationV2;
// Pull the Handlebars rendering mixin used to wire `.hbs` templates in.
const _HbsMixin = foundry?.applications?.api?.HandlebarsApplicationMixin;

// Class declaration with a runtime-picked base class. On v12+ we extend
// the V2 base via the Handlebars mixin; on v11 we fall back to the
// legacy FormApplication.
class SeatConfigApp extends (_AppV2 && _HbsMixin ? _HbsMixin(_AppV2) : FormApplication) {
  constructor(options = {}) {
    // Forward construction options to the chosen base class.
    super(options);
    // Snapshot of the persisted settings, used as the form's working
    // copy. Live edits mutate this and are written back on submit.
    this._working = this._loadFromSettings();
  }

  // ---- ApplicationV2 surface -------------------------------------------
  // NOTE: DEFAULT_OPTIONS must be a static *getter*, not a static field.
  // ApplicationV2 inspects `form.handler` and `actions.*` during class
  // construction and rejects anything that isn't a function. If we used
  // a static field here, the references to `_onSubmit` / `_onAddSeat` /
  // etc. would resolve to `undefined` because static method declarations
  // later in the class body haven't been attached to the class yet at
  // field-initialization time. The getter form defers lookup until the
  // property is actually accessed.

  static get DEFAULT_OPTIONS() {
    return {
      // DOM id of the rendered window.
      id: 'gmhub-activeled-seat-config',
      // Render the root as a <form> so submit handling works natively.
      tag: 'form',
      // Window chrome configuration.
      window: {
        // Localization key for the title bar.
        title: 'gmhub-activeled.settings.seat-config.Title',
        // Font Awesome icon shown in the title bar.
        icon: 'fa-solid fa-sliders',
        // CSS classes applied to the content wrapper — `standard-form`
        // pulls in Foundry's default form styling.
        contentClasses: ['standard-form', 'gmhub-activeled-seat-config']
      },
      // Initial window dimensions; height auto-sizes to content.
      position: { width: 480, height: 'auto' },
      // Form-submission options consumed by ApplicationV2.
      form: {
        // The static method that runs on submit (bound by V2 to `this`).
        handler: this._onSubmit,
        // Close the window after a successful submit.
        closeOnSubmit: true,
        // Don't submit on every input change — wait for the user.
        submitOnChange: false
      },
      // Map of data-action attribute → handler. The template uses
      // <button data-action="addSeat"> etc. to dispatch to these.
      actions: {
        // "Add seat" button handler.
        addSeat: this._onAddSeat,
        // Per-row "remove" trash icon handler.
        removeSeat: this._onRemoveSeat,
        // "Reset to defaults" button handler.
        reset: this._onReset
      }
    };
  }

  // ApplicationV2 template part registry. We have a single body part
  // pointing at the Handlebars template under the templates/ directory.
  static PARTS = {
    body: { template: 'modules/gmhub-activeled/templates/seat-config.hbs' }
  };

  // ---- Legacy FormApplication surface (v11/early-v12 fallback) ---------
  // FormApplication used a `defaultOptions` *property* (lowercase) and a
  // very different shape than ApplicationV2's DEFAULT_OPTIONS. Both
  // surfaces coexist so the module works across Foundry versions.

  static get defaultOptions() {
    // Start from the parent class's defaults so we inherit standard
    // form behaviors (e.g. submit on close, header buttons).
    const base = (super.defaultOptions ?? {});
    // Merge in our overrides. `mergeObject` is Foundry's deep-merge.
    return foundry.utils.mergeObject(base, {
      // DOM id for the rendered window.
      id: 'gmhub-activeled-seat-config',
      // Localized title with a string fallback for very old cores where
      // game.i18n might not be ready yet.
      title: game.i18n?.localize?.('gmhub-activeled.settings.seat-config.Title') ?? 'Seat configuration',
      // Path to the Handlebars template used to render the form.
      template: 'modules/gmhub-activeled/templates/seat-config.hbs',
      // Initial width in pixels.
      width: 480,
      // Auto-size height to fit content.
      height: 'auto',
      // Close the window after the form submits successfully.
      closeOnSubmit: true,
      // Don't try to auto-submit when the user just closes the window.
      submitOnClose: false
    });
  }

  // ---- Data plumbing ---------------------------------------------------

  // Read the saved settings and return them as a plain object suitable
  // for the working copy. Also performs an in-memory legacy → current
  // shape conversion when the migration hasn't run yet, so the form
  // never shows a broken view.
  _loadFromSettings() {
    // Pull the stored seat configuration (may be missing on first open).
    const cfg = game.settings.get(GMhubActiveLED.ID, 'seat-config') ?? {};
    // Defensive: only treat `seats` as a list when it actually is one.
    const rawSeats = Array.isArray(cfg.seats) ? cfg.seats : [];
    // Output array; populated by one of three branches below.
    let seats;
    // No saved seats → show the default layout in the form.
    if (!rawSeats.length) {
      // Clone each default so edits don't mutate the static.
      seats = GMhubActiveLED.DEFAULT_SEATS.map((s) => ({ ...s }));
    } else if (rawSeats[0]?.start !== undefined || rawSeats[0]?.end !== undefined) {
      // Stored shape is already current — just normalize each entry.
      seats = rawSeats.map((s) => GMhubActiveLED.normalizeSeat(s));
    } else {
      // Legacy `ledCount` shape (migration hasn't run yet, e.g. when a
      // non-GM client opens the dialog before the GM has connected).
      // Convert via the same prefix-sum rule the persistent migration
      // uses, so the user sees the right layout.
      let cursor = 0;
      seats = rawSeats.map((s) => {
        // Coerce LED count to a non-negative integer.
        const count = Math.max(0, Number(s?.ledCount ?? 0) | 0);
        // Build a current-shape seat record.
        const seat = {
          name: typeof s?.name === 'string' ? s.name : '',
          start: cursor,
          end: cursor + count - 1
        };
        // Advance the cursor by however many LEDs this seat owns.
        cursor += count;
        return seat;
      });
    }
    // Bundle seats and both colors into the working snapshot.
    return {
      seats,
      // Fall back to the default red if the stored value is empty.
      colorCurrent: game.settings.get(GMhubActiveLED.ID, 'color-current') || GMhubActiveLED.DEFAULT_COLOR_CURRENT,
      // Fall back to the default yellow if the stored value is empty.
      colorNext: game.settings.get(GMhubActiveLED.ID, 'color-next') || GMhubActiveLED.DEFAULT_COLOR_NEXT
    };
  }

  // Scrape the rendered form's current values into the working copy.
  // Called before adding/removing rows so the user's in-flight edits
  // aren't lost when the template re-renders.
  _captureFormState(form) {
    // Defensive: no form element → nothing to read.
    if (!form) return;
    // Sparse array indexed by the `seats.N.*` numeric index in field names.
    const seats = [];
    // Helper that lazily creates the seat object for index `i`.
    const ensure = (i) => { seats[i] ??= { name: '', start: 0, end: -1 }; return seats[i]; };
    // Walk every `seats.N.field` input and copy its value into `seats`.
    form.querySelectorAll('input[name^="seats."]').forEach((input) => {
      // Extract the array index and field name out of the input's `name`.
      const m = /^seats\.(\d+)\.(name|start|end)$/.exec(input.name);
      // Skip unrecognized names (defensive).
      if (!m) return;
      // Numeric seat index.
      const idx = Number(m[1]);
      // Which field: name / start / end.
      const field = m[2];
      // Ensure the seat slot exists before mutating.
      const seat = ensure(idx);
      // Name is a free-form string.
      if (field === 'name') seat.name = input.value;
      // start/end are numeric; clamp negative starts to 0 and allow
      // `end = -1` as the "empty range" sentinel.
      else seat[field] = Math.max(field === 'end' ? -1 : 0, Number(input.value) | 0);
    });
    // Filter out holes (in case the user removed a middle row).
    this._working.seats = seats.filter((s) => s);
    // Capture the two color picker values too.
    const cc = form.querySelector('input[name="colorCurrent"]');
    const cn = form.querySelector('input[name="colorNext"]');
    // Fall back to defaults when the input is empty (e.g. cleared text).
    if (cc) this._working.colorCurrent = cc.value || GMhubActiveLED.DEFAULT_COLOR_CURRENT;
    if (cn) this._working.colorNext = cn.value || GMhubActiveLED.DEFAULT_COLOR_NEXT;
  }

  // ApplicationV2 hook: builds the template context for rendering.
  async _prepareContext(_options) {
    // Delegate to the shared builder so both surfaces produce the same data.
    return this._buildContext();
  }

  // Legacy FormApplication equivalent — same purpose, different hook name.
  async getData(_options) {
    return this._buildContext();
  }

  // Compute every value the Handlebars template needs to render.
  _buildContext() {
    // Live computation of the smallest strip length the working config
    // requires. Mirrors `buildSeatRanges` but operates on the working
    // copy rather than persisted settings, so the user sees their edits.
    let total = 0;
    // Walk each seat in the working copy.
    for (const s of this._working.seats) {
      // Pull and coerce the end / start values.
      const end = Number(s.end);
      const start = Number(s.start);
      // Only widen total for non-empty, finite ranges.
      if (Number.isFinite(end) && Number.isFinite(start) && end >= start) {
        total = Math.max(total, end + 1);
      }
    }
    // Hand the template a flat object with every value it references.
    return {
      // Per-seat row data. `index` is used in field names and data-* attrs.
      seats: this._working.seats.map((s, i) => ({
        index: i,
        name: s.name ?? '',
        start: s.start ?? 0,
        end: s.end ?? 0
      })),
      // Current/next color hex strings for the color inputs.
      colorCurrent: this._working.colorCurrent,
      colorNext: this._working.colorNext,
      // Live strip-length total, displayed below the seat list.
      total,
      // Localization keys exposed to the template via `{{localize i18n.X}}`.
      i18n: {
        title: `${GMhubActiveLED.I18N}.settings.seat-config.Title`,
        seatHeader: `${GMhubActiveLED.I18N}.settings.seat-config.SeatHeader`,
        nameLabel: `${GMhubActiveLED.I18N}.settings.seat-config.NameLabel`,
        namePlaceholder: `${GMhubActiveLED.I18N}.settings.seat-config.NamePlaceholder`,
        startLabel: `${GMhubActiveLED.I18N}.settings.seat-config.StartLabel`,
        endLabel: `${GMhubActiveLED.I18N}.settings.seat-config.EndLabel`,
        colorCurrent: `${GMhubActiveLED.I18N}.settings.seat-config.ColorCurrent`,
        colorNext: `${GMhubActiveLED.I18N}.settings.seat-config.ColorNext`,
        addSeat: `${GMhubActiveLED.I18N}.settings.seat-config.AddSeat`,
        removeSeat: `${GMhubActiveLED.I18N}.settings.seat-config.RemoveSeat`,
        total: `${GMhubActiveLED.I18N}.settings.seat-config.StripLength`,
        save: `${GMhubActiveLED.I18N}.Button.Save`,
        cancel: `${GMhubActiveLED.I18N}.Button.Cancel`,
        reset: `${GMhubActiveLED.I18N}.settings.seat-config.Reset`
      }
    };
  }

  // ---- Actions ---------------------------------------------------------
  // ApplicationV2 binds these as `this`-aware callbacks via the
  // DEFAULT_OPTIONS.actions map. They run on the instance even though
  // they're declared `static` (V2 invokes them with .call).

  // "Add seat" handler — appends a new row to the working copy.
  static _onAddSeat(event) {
    // Buttons inside a <form> default to type="submit"; this stops the
    // browser from accidentally submitting when the user clicks Add.
    event?.preventDefault?.();
    // Save any in-flight typing before we re-render the form.
    this._captureFormState(this.element);
    // Suggest a non-overlapping starting LED: one past the highest end
    // of any existing seat (or 0 when there are none).
    let nextStart = 0;
    for (const s of this._working.seats) {
      const end = Number(s.end);
      if (Number.isFinite(end)) nextStart = Math.max(nextStart, end + 1);
    }
    // Append a one-LED seat at the suggested position.
    this._working.seats.push({ name: '', start: nextStart, end: nextStart });
    // Re-render so the new row appears.
    this.render();
  }

  // "Remove seat" handler — pulls the row index from the button's
  // dataset and drops that entry from the working copy.
  static _onRemoveSeat(event, target) {
    // Stop the implicit submit.
    event?.preventDefault?.();
    // Capture current edits so they survive the re-render.
    this._captureFormState(this.element);
    // Read the index off `data-seat-index`.
    const idx = Number(target?.dataset?.seatIndex);
    // Bail on malformed dataset values.
    if (!Number.isInteger(idx)) return;
    // Drop the entry in place.
    this._working.seats.splice(idx, 1);
    // Re-render so the row disappears.
    this.render();
  }

  // "Reset" handler — restores the default 6-seat layout and default
  // colors in the working copy (not yet persisted; the user still needs
  // to hit Save).
  static _onReset(event) {
    // Don't submit.
    event?.preventDefault?.();
    // Replace the working snapshot wholesale.
    this._working = {
      // Clone defaults so later edits don't mutate the static array.
      seats: GMhubActiveLED.DEFAULT_SEATS.map((s) => ({ ...s })),
      colorCurrent: GMhubActiveLED.DEFAULT_COLOR_CURRENT,
      colorNext: GMhubActiveLED.DEFAULT_COLOR_NEXT
    };
    // Re-render to show the reset state.
    this.render();
  }

  // ApplicationV2 submit handler — receives a FormDataExtended that
  // serializes itself into `formData.object` (a plain JS object).
  static async _onSubmit(_event, _form, formData) {
    // Pull the serialized form data, or an empty object as a fallback.
    const data = formData?.object ?? {};
    // Delegate to the shared persistence routine.
    await this._persist(data);
  }

  // Legacy FormApplication submit handler — receives an already-flat
  // formData object directly.
  async _updateObject(_event, formData) {
    await this._persist(formData);
  }

  // Shared persistence logic for both submit paths. Parses dotted form
  // names back into seat objects and writes the three settings.
  async _persist(formData) {
    // Sparse array; we fill in indices and then `filter` out holes.
    const seats = [];
    // Lazily create the seat object at index `i`.
    const ensure = (i) => { seats[i] ??= { name: '', start: 0, end: -1 }; return seats[i]; };
    // Walk every `seats.N.field` key in the submitted data.
    for (const [key, value] of Object.entries(formData ?? {})) {
      // Parse the dotted key into (index, field name).
      const m = /^seats\.(\d+)\.(name|start|end)$/.exec(key);
      // Skip non-matching keys (e.g. colorCurrent, colorNext).
      if (!m) continue;
      // Numeric seat index.
      const idx = Number(m[1]);
      // Field name (name/start/end).
      const field = m[2];
      // Ensure the seat record exists before mutating.
      const seat = ensure(idx);
      // Name is a string; coerce non-strings to empty.
      if (field === 'name') seat.name = typeof value === 'string' ? value : '';
      // Numbers: clamp start>=0, allow end=-1 as the empty sentinel.
      else seat[field] = Math.max(field === 'end' ? -1 : 0, Number(value) | 0);
    }
    // Compact the sparse array down to a dense one.
    const cleaned = seats.filter((s) => s);

    // Write all three settings in parallel — they're independent.
    await Promise.all([
      // Persist the seat list. If the user removed every row, fall back
      // to defaults so the next combat still has something to light.
      game.settings.set(GMhubActiveLED.ID, 'seat-config', {
        seats: cleaned.length ? cleaned : GMhubActiveLED.DEFAULT_SEATS.map((s) => ({ ...s }))
      }),
      // Persist the "current" color (with default fallback).
      game.settings.set(
        GMhubActiveLED.ID,
        'color-current',
        formData?.colorCurrent || GMhubActiveLED.DEFAULT_COLOR_CURRENT
      ),
      // Persist the "next" color (with default fallback).
      game.settings.set(
        GMhubActiveLED.ID,
        'color-next',
        formData?.colorNext || GMhubActiveLED.DEFAULT_COLOR_NEXT
      )
    ]);
  }

  // ApplicationV2 lifecycle hook — runs after every render so we can
  // re-bind input listeners to the freshly mounted DOM.
  _onRender(context, options) {
    // Forward to the base class if it implements the hook.
    if (typeof super._onRender === 'function') super._onRender(context, options);
    // Wire up live recalculation of the "Strip length" indicator.
    this._bindLiveTotal();
  }

  // Legacy FormApplication equivalent. `html` is a jQuery collection on
  // older cores; we normalize and then bind.
  activateListeners(html) {
    // Forward to the base class if it has the method.
    if (typeof super.activateListeners === 'function') super.activateListeners(html);
    // Cache the raw element for later querySelector calls.
    this.element = html[0] ?? html;
    // Wire up the live strip-length recomputation.
    this._bindLiveTotal();
  }

  // Bind `input` listeners on the seat start/end fields so the user
  // sees the strip-length total update as they type, without needing
  // to submit-and-reopen the form.
  _bindLiveTotal() {
    // `this.element` is an HTMLElement on V2 and a jQuery wrapper on
    // FormApplication — normalize either way.
    const root = this.element instanceof HTMLElement ? this.element : this.element?.[0];
    // No root → nothing to bind.
    if (!root) return;
    // The `<strong data-total-leds>` element receives the live total.
    const totalEl = root.querySelector('[data-total-leds]');
    // Bail if the template was rendered without the indicator.
    if (!totalEl) return;
    // Recompute the displayed total from current input values.
    const recompute = () => {
      // Strip length = max(end) + 1 across all rows where end >= start.
      // Use a Map keyed by seat index so start/end are paired per row.
      const byIndex = new Map();
      // Iterate every numeric input matching `seats.N.start` or `.end`.
      root.querySelectorAll('input[name^="seats."]').forEach((input) => {
        // Parse the (index, field) out of the input name.
        const m = /^seats\.(\d+)\.(start|end)$/.exec(input.name);
        // Ignore the name field and other unrelated inputs.
        if (!m) return;
        // Numeric seat index.
        const idx = Number(m[1]);
        // Pull or create the partial record for this index.
        const entry = byIndex.get(idx) ?? { start: 0, end: -1 };
        // Coerce and clamp the field value just like the persistence path.
        entry[m[2]] = Math.max(m[2] === 'end' ? -1 : 0, Number(input.value) | 0);
        // Save it back.
        byIndex.set(idx, entry);
      });
      // Walk every per-seat record and pick the largest `end + 1`.
      let total = 0;
      for (const { start, end } of byIndex.values()) {
        if (end >= start) total = Math.max(total, end + 1);
      }
      // Update the on-screen indicator.
      totalEl.textContent = String(total);
    };
    // Attach the listener to every seat input so any edit triggers a
    // recompute.
    root.querySelectorAll('input[name^="seats."]').forEach((i) => {
      i.addEventListener('input', recompute);
    });
  }
}

/**
 * SeatSetupWizard — first-run guided onboarding that walks a GM from a fresh
 * install to a working layout: verify the WLED controller, map physical LEDs
 * to named seats (with a live per-seat "identify" flash on the real strip),
 * and drag player characters onto those seats. It COMPLEMENTS SeatConfigApp
 * (kept as the quick editor) and writes the identical `seat-config` shape.
 *
 * ApplicationV2-only: the module's `minimum` is v12, so the V2 surface is
 * always present. We keep the same runtime base-pick guard SeatConfigApp uses
 * purely so an unexpected pre-v12 core can't throw at class-eval time — but
 * only the V2 surface is implemented.
 *
 * The flow is a single Handlebars template gated by an internal `_step`
 * counter (1 Controller · 2 Seats · 3 Players · 4 Confirm) with a shared
 * Back / Next / Finish footer. The root is a <div> (NOT a <form>) so Back/Next
 * never trigger a native submit and Enter-in-a-field can't jump steps. The
 * consequence is that ApplicationV2's `form` auto-serialization would be inert,
 * so the wizard persists MANUALLY in the Finish action (scrape → settings.set →
 * close). `_captureStep` scrapes the current step's inputs into the working
 * copy before every re-render so in-flight edits survive Back/Next/Finish.
 */
class SeatSetupWizard extends (_AppV2 && _HbsMixin ? _HbsMixin(_AppV2) : FormApplication) {
  // Total number of wizard steps. Later commits add each step's template
  // block; the footer shows Next below this count and Finish at it.
  static TOTAL_STEPS = 4;

  constructor(options = {}) {
    // Forward construction options to the chosen base class.
    super(options);
    // Whether this instance was auto-opened on first run (vs. via the menu).
    // The auto-opened instance marks setup complete on close (Step 5) so it
    // never re-nags; the menu-opened one does not.
    this._autoOpened = options.autoOpened === true;
    // Current step (1-based). Starts at the controller step.
    this._step = 1;
    // Working copy of everything the wizard edits; persisted only on Finish.
    this._working = this._loadFromSettings();
    // Strip WRITES (test-blink, per-seat identify) are permitted immediately
    // UNLESS a combat is already running — then the on-open warning must be
    // accepted first (see _maybeWarnActiveCombat).
    this._combatConfirmed = !game?.combat?.started;
    // Whether _onClose repaints the module's canonical frame. Normally yes;
    // the combat-warning "cancel" path clears it so declining to touch the
    // strip really does mean zero writes (there is nothing to restore).
    this._restoreOnClose = true;
    // Result of the last verifyController() call, surfaced inline in the UI.
    this._verify = null;
  }

  // DEFAULT_OPTIONS MUST be a static *getter*, not a static field — see the
  // long note on SeatConfigApp.DEFAULT_OPTIONS. V2 validates `actions.*` as
  // functions at construction; a static field would resolve the later-declared
  // static handlers to `undefined`.
  static get DEFAULT_OPTIONS() {
    return {
      // Fixed DOM id — doubles as the singleton key in
      // foundry.applications.instances (used by the auto-open path in Step 5).
      id: 'gmhub-activeled-seat-wizard',
      // Root is a <div>, NOT a <form>: Back/Next must never native-submit and
      // Enter in an input must not jump steps.
      tag: 'div',
      // Window chrome.
      window: {
        // Localization key for the title bar.
        title: 'gmhub-activeled.settings.seat-wizard.Title',
        // Wand icon — matches the settings-menu entry.
        icon: 'fa-solid fa-wand-magic-sparkles',
        // Content-wrapper classes; `standard-form` pulls in Foundry form styling.
        contentClasses: ['standard-form', 'gmhub-activeled-seat-wizard']
      },
      // Roomy enough for the seat/assignment lists; height auto-sizes.
      position: { width: 560, height: 'auto' },
      // data-action → handler map. Handlers are static methods invoked by V2
      // with `this` bound to the instance (via .call), exactly like SeatConfigApp.
      actions: {
        // Footer navigation.
        wizardBack: this._onBack,
        wizardNext: this._onNext,
        wizardFinish: this._onFinish,
        // Controller step: active reachability probe + visible test-blink.
        testConnection: this._onTestConnection
      }
    };
  }

  // Single Handlebars part; the `_step` counter selects which block renders.
  static PARTS = {
    body: { template: 'modules/gmhub-activeled/templates/seat-wizard.hbs' }
  };

  // ---- Data plumbing ---------------------------------------------------

  // Seed the working copy from persisted settings. Only the fields the
  // implemented steps edit are loaded here; later steps extend this.
  _loadFromSettings() {
    // Shorthand for the module class (settings namespace lives there).
    const S = GMhubActiveLED;
    return {
      // Controller address + transport mode (controller step).
      wledIp: game.settings.get(S.ID, 'wled-ip') ?? '',
      transportMode: game.settings.get(S.ID, 'transport-mode') ?? 'auto'
    };
  }

  // Scrape the CURRENTLY-rendered step's inputs into the working copy so a
  // Back/Next/Finish never loses in-flight typing. Extended per step; the
  // controller step contributes the address input + transport <select>.
  _captureStep(root) {
    // Use the passed container, falling back to the live root. Duck-typed on
    // `querySelector` rather than `instanceof HTMLElement` — the wizard is
    // V2-only (the root is always an HTMLElement in the browser) and this keeps
    // the check robust in any non-DOM context.
    const el = root ?? this.element;
    // Nothing to read if we didn't get a real container.
    if (!el || typeof el.querySelector !== 'function') return;
    // Controller address input.
    const ip = el.querySelector('input[name="wled-ip"]');
    if (ip) this._working.wledIp = ip.value;
    // Transport-mode <select>.
    const mode = el.querySelector('select[name="transport-mode"]');
    if (mode) this._working.transportMode = mode.value;
  }

  // Whether this client is the active LED driver. All wizard strip I/O is
  // gated on this (the Step-1 primitives enforce it internally too); a
  // non-active GM sees the strip controls disabled with a one-line notice.
  get _isActiveGM() {
    return game.user === game.users?.activeGM;
  }

  // ApplicationV2 render-context builder.
  async _prepareContext(_options) {
    // i18n namespace prefix.
    const I18N = GMhubActiveLED.I18N;
    // Current step; per-step booleans keep the template free of any dependency
    // on an `eq` Handlebars helper (portability across v12–v14).
    const step = this._step;
    // Current transport mode, defaulted, for the <select>'s `selected` markers.
    const mode = this._working.transportMode ?? 'auto';
    return {
      // Which step is active — the template switches on these.
      step,
      isController: step === 1,
      isSeats: step === 2,
      isPlayers: step === 3,
      isConfirm: step === 4,
      // Footer button visibility.
      canBack: step > 1,
      canNext: step < SeatSetupWizard.TOTAL_STEPS,
      canFinish: step === SeatSetupWizard.TOTAL_STEPS,
      // Controller step values.
      wledIp: this._working.wledIp ?? '',
      transportIsAuto: mode === 'auto',
      transportIsHttp: mode === 'http',
      transportIsHttps: mode === 'https',
      // Whether this client may drive the strip (enables the Test button).
      isActiveGM: this._isActiveGM,
      // Inline verify feedback (a localized message + status flags), if any.
      verifyMessage: this._verify?.message ?? '',
      verifyOk: this._verify?.ok === true,
      verifyBad: this._verify?.ok === false,
      // Localization keys consumed by the template.
      i18n: {
        // Step-indicator labels.
        stepController: `${I18N}.settings.seat-wizard.StepController`,
        stepSeats: `${I18N}.settings.seat-wizard.StepSeats`,
        stepPlayers: `${I18N}.settings.seat-wizard.StepPlayers`,
        stepConfirm: `${I18N}.settings.seat-wizard.StepConfirm`,
        // Controller step.
        controllerTitle: `${I18N}.settings.seat-wizard.ControllerTitle`,
        controllerIntro: `${I18N}.settings.seat-wizard.ControllerIntro`,
        // Reuse the existing address + transport strings (no duplication).
        addressLabel: `${I18N}.settings.wled-ip.Name`,
        addressHint: `${I18N}.settings.wled-ip.Hint`,
        transportLabel: `${I18N}.settings.transport-mode.Name`,
        transportAuto: `${I18N}.settings.transport-mode.Choices.auto`,
        transportHttp: `${I18N}.settings.transport-mode.Choices.http`,
        transportHttps: `${I18N}.settings.transport-mode.Choices.https`,
        testConnection: `${I18N}.settings.seat-wizard.TestConnection`,
        notActiveGm: `${I18N}.settings.seat-wizard.NotActiveGm`,
        // Footer.
        back: `${I18N}.settings.seat-wizard.Back`,
        next: `${I18N}.settings.seat-wizard.Next`,
        finish: `${I18N}.settings.seat-wizard.Finish`
      }
    };
  }

  // ---- Lifecycle -------------------------------------------------------

  // Runs once after the first render. If a combat is already running, warn the
  // GM before enabling strip writes (identify/blink would interrupt the live
  // combat frame). Continue → enable writes; cancel → close without touching
  // the strip.
  async _onFirstRender(context, options) {
    if (typeof super._onFirstRender === 'function') super._onFirstRender(context, options);
    await this._maybeWarnActiveCombat();
  }

  async _maybeWarnActiveCombat() {
    // No running combat → nothing to warn about; writes are already permitted.
    if (!game?.combat?.started) return;
    // i18n namespace prefix.
    const I18N = GMhubActiveLED.I18N;
    // Prefer the V2 dialog (always present on the v12 minimum).
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    // rejectClose:false is MANDATORY on the v12 minimum (its default `true`
    // THROWS on dismiss); the `.catch(() => false)` is belt-and-suspenders.
    const proceed = DialogV2
      ? await DialogV2.confirm({
          window: { title: game.i18n.localize(`${I18N}.settings.seat-wizard.CombatWarnTitle`) },
          content: `<p>${game.i18n.localize(`${I18N}.settings.seat-wizard.CombatWarnBody`)}</p>`,
          modal: true,
          rejectClose: false
        }).catch(() => false)
      : true;
    if (proceed) {
      // GM accepted: allow the wizard's identify/blink to POST.
      this._combatConfirmed = true;
    } else {
      // GM declined: the wizard never touched the strip, so don't repaint it
      // on the way out (that would be a stray POST over the live combat frame).
      this._restoreOnClose = false;
      this.close();
    }
  }

  // Runs on window close. Cancel any pending test-blink hold, then repaint the
  // module's canonical frame (unless we're closing because the GM declined the
  // combat warning). Step 5 extends this to also mark setup complete.
  async _onClose(options) {
    if (typeof super._onClose === 'function') super._onClose(options);
    // Kill an in-flight blink hold so it can't fire a stray restore later.
    GMhubActiveLED.cancelBlink();
    // Return the strip to whatever combat currently dictates.
    if (this._restoreOnClose) GMhubActiveLED.restoreStrip();
  }

  // ---- Actions ---------------------------------------------------------
  // Declared `static`; V2 invokes them with `this` bound to the instance.

  // "Back" — capture edits, step down, re-render. No persistence, no reload.
  static _onBack(event) {
    // <div> root means no native submit, but guard anyway.
    event?.preventDefault?.();
    // Preserve in-flight typing across the re-render.
    this._captureStep(this.element);
    // Step down (floored at the first step).
    if (this._step > 1) this._step -= 1;
    // Re-render the new step.
    this.render();
  }

  // "Next" — capture edits, step up, re-render. No persistence, no reload.
  static _onNext(event) {
    event?.preventDefault?.();
    this._captureStep(this.element);
    // Step up (capped at the last step).
    if (this._step < SeatSetupWizard.TOTAL_STEPS) this._step += 1;
    this.render();
  }

  // "Finish" — capture edits, persist, close. This step persists only wled-ip
  // + transport-mode; Steps 3–5 extend _persist.
  static async _onFinish(event) {
    event?.preventDefault?.();
    this._captureStep(this.element);
    await this._persist();
    await this.close();
  }

  // "Test connection" — save the typed address/mode (so verifyController's
  // getWledUri() sees them), actively probe the controller, and on success
  // fire a ≥5 s whole-strip white test-blink so the GM sees the rig respond.
  static async _onTestConnection(event) {
    event?.preventDefault?.();
    // Capture the typed address + mode into the working copy first.
    this._captureStep(this.element);
    // Non-active GM, or an unconfirmed running combat → no strip I/O at all.
    if (!this._isActiveGM || !this._combatConfirmed) return;
    // Persist the typed controller settings so the Step-1 primitives (which
    // read from settings via getWledUri) probe the address the GM just typed.
    await this._persistController();
    // Actively probe the controller (non-throwing; {ok,count,reason}).
    const result = await GMhubActiveLED.verifyController();
    if (!result?.ok) {
      // Surface a reason-specific error toast + inline message; issue no blink.
      const reason = result?.reason ?? 'offline';
      this._verify = { ok: false, message: this._verifyMessage(reason) };
      ui.notifications?.error(this._verify.message);
      this.render();
      return;
    }
    // Reachable: remember the count, flash the strip white, confirm inline.
    const count = Number.isInteger(result.count) ? result.count : 0;
    this._verify = { ok: true, message: this._verifyMessage('ok', count) };
    GMhubActiveLED.startTestBlink(count);
    ui.notifications?.info(this._verify.message);
    this.render();
  }

  // Map a verifyController reason (or the literal 'ok') to a localized message.
  _verifyMessage(reason, count) {
    // i18n namespace prefix.
    const I18N = GMhubActiveLED.I18N;
    // reason → message-key suffix.
    const suffix = {
      ok: 'VerifyOk',
      'mixed-content': 'VerifyMixedContent',
      timeout: 'VerifyTimeout',
      offline: 'VerifyOffline',
      'http-status': 'VerifyHttpStatus',
      'bad-info': 'VerifyBadInfo',
      'no-endpoint': 'VerifyNoEndpoint'
    }[reason] ?? 'VerifyOffline';
    // Full localization key.
    const full = `${I18N}.settings.seat-wizard.${suffix}`;
    // Only the success message interpolates the reported LED count.
    return reason === 'ok'
      ? game.i18n.format(full, { count })
      : game.i18n.localize(full);
  }

  // Persist just the controller settings (used by Test connection and Finish).
  async _persistController() {
    // Shorthand for the module class (settings namespace).
    const S = GMhubActiveLED;
    await Promise.all([
      // Store the host/IP (empty string when the GM cleared it).
      game.settings.set(S.ID, 'wled-ip', this._working.wledIp ?? ''),
      // Store the transport mode (default 'auto').
      game.settings.set(S.ID, 'transport-mode', this._working.transportMode ?? 'auto')
    ]);
  }

  // Persist everything the wizard owns. This step writes only the controller
  // settings; Steps 3–5 extend this to also write seat-config, actor-seats,
  // and setup-complete.
  async _persist() {
    await this._persistController();
  }
}

// ---- Hooks --------------------------------------------------------------
// Foundry event subscriptions — these are the only entry points the
// engine invokes on us once the module is loaded.

// `init` fires once when Foundry is bootstrapping. Use it to register
// settings — we can't read settings until after this point.
Hooks.once('init', () => {
  // Single canonical entry point on the module class.
  GMhubActiveLED.initialize();
});

// Foundry v14's settings window shows a settings-menu `label` verbatim
// (name/hint are still localized), so the "Configure seats" / "Run setup
// wizard" buttons rendered raw i18n keys. Translations are ready at
// `i18nInit`, so localize the two menu labels in place there.
Hooks.once('i18nInit', () => {
  for (const key of ['seat-config-menu', 'seat-wizard-menu']) {
    const menu = game.settings.menus.get(`${GMhubActiveLED.ID}.${key}`);
    if (menu?.label) menu.label = game.i18n.localize(menu.label);
  }
});

// `ready` fires once when the world has finished loading. Settings are
// readable and writable, players are connected, etc.
Hooks.once('ready', async () => {
  // Run the seat-config migration once, from the canonical GM client,
  // so multiple connected clients don't race to write the same setting.
  if (game.user === game.users?.activeGM) {
    // Wrap in try/catch — a failed migration shouldn't break login.
    try { await GMhubActiveLED.migrateSeatConfig(); }
    catch (err) { console.error(`${GMhubActiveLED.ID} | migration failed`, err); }
  }
});

// Optional integration with the Developer Mode module: registers our
// package id so a GM can toggle debug logging for us. No-op if Dev Mode
// isn't installed (the hook just never fires).
Hooks.once('devModeReady', ({ registerPackageDebugFlag }) => {
  registerPackageDebugFlag(GMhubActiveLED.ID);
});

// Inject the per-actor seat-assignment button whenever the Actor
// Directory sidebar re-renders. Filtered to GMs inside the handler.
Hooks.on('renderActorDirectory', (app, html) => {
  GMhubActiveLED.onRenderActorDirectory(app, html);
});

// New combat encounter — clear and power on the strip so it's visibly
// "armed" before the first turn.
Hooks.on('createCombat', () => {
  GMhubActiveLED.startCombat();
});

// Combat updated. We only care when the active turn or round changes —
// not actor-name edits, scene linkage tweaks, etc.
Hooks.on('updateCombat', (combat, change) => {
  // Bail unless this update flipped the turn or round.
  if (!('turn' in change) && !('round' in change)) return;
  // Recompute and push the LED frame for the new state.
  GMhubActiveLED.refresh(combat);
});

// Combat ended — kill the strip output.
Hooks.on('deleteCombat', () => {
  GMhubActiveLED.stopCombat();
});
