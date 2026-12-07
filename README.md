# GMhub ActiveLED

**Light up your game table — literally.**

This Foundry VTT module turns an inexpensive LED strip into a physical initiative tracker for your in-person games. Give each player a "seat" on the strip, and during combat the lights do the talking:

- 🔴 The **active player's** seat glows in the *current turn* color (red by default).
- 🟡 The **next player's** seat glows in the *next turn* color (yellow by default) — so they can start planning.
- ⚫ When combat ends, the lights switch off.

No more "whose turn is it?" — everyone at the table can see it at a glance, without looking at a screen.

## What you'll need

- An addressable LED strip (for example WS2812 or SK6812 — any strip WLED supports, with any number of LEDs).
- An ESP8266 or ESP32 board running the free [WLED firmware](https://kno.wled.ge/basics/getting-started/) — a wonderful open-source project with a simple guided setup.
- The WLED controller connected to the same network as the computer running Foundry VTT.

That's it. Once you can open your WLED controller's page in a browser, you're ready.

## Installation

1. In Foundry's setup screen, open **Add-on Modules → Install Module**.
2. Paste this manifest URL into the **Manifest URL** field and click **Install**:
   ```
   https://github.com/b34rblack-glitch/GMhub-ActiveLED/raw/main/module.json
   ```
3. Inside your world, enable the module under **Game Settings → Manage Modules**.

<details>
<summary>Prefer a manual install?</summary>

Clone or download this repository into the `modules` directory of your Foundry VTT installation, then restart Foundry:

```
git clone https://github.com/b34rblack-glitch/GMhub-ActiveLED
```

</details>

## Setup in three steps

### 1. Connect to your lights

Open **Game Settings → Configure Settings → GMhub ActiveLED** and enter your WLED controller's address in **WLED IP Address** — just the IP or hostname, e.g. `192.168.1.50` (add a port like `192.168.1.50:8080` only if you changed WLED's default). Leave **Transport mode** on **Auto** — it just works for typical home setups. If you access Foundry over HTTPS, see [Using Foundry over HTTPS](#using-foundry-over-https) below.

### 2. Map out your seats

Click **Configure seats** in the module settings. Here you describe how your strip is laid out around the table — which LEDs belong to which seat:

| Field          | What it means                                                        |
| -------------- | -------------------------------------------------------------------- |
| Seat name      | An optional label, like `GM` or `Alice` — just to keep you oriented. |
| First LED      | The first light in this seat's section (counting starts at 0).       |
| Last LED       | The last light in this seat's section.                               |

For example, a table where the GM gets a wide section and two players get five lights each:

```
Seat 0   GM       First: 0    Last: 15   → 16 lights for the GM
Seat 1   Alice    First: 16   Last: 20   → 5 lights for Alice
Seat 2   Bob      First: 21   Last: 25   → 5 lights for Bob
```

Seats can be any size, and you can add or remove them freely with **Add seat** and the trash icon. The **Strip length** counter at the bottom shows how many LEDs your layout uses — any extra lights on your strip simply stay dark.

This is also where you pick your two highlight colors: **Current turn color** and **Next turn color**. They apply to the whole table, so the meaning of each color is always the same for everyone.

### 3. Give each player a seat

In the **Actor Directory** (left sidebar), GMs see a fist icon ✊ next to each actor. Click it and choose the seat where that player sits. Actors without a seat simply don't light anything up.

## Game night

Nothing else to do — just run combat as usual:

- **Start combat** → the strip wakes up.
- **Every turn** → the active combatant's seat lights up, and the on-deck combatant's seat glows in the "next" color. Defeated combatants are skipped automatically.
- **End combat** → lights out.

Only the GM's session talks to the controller, so it works the same no matter how many players are connected.

## Lighting seats on demand (Stream Deck & macros)

Besides combat, any seat can be lit by hand — for example from a
[GMhub Stream Deck](https://github.com/b34rblack-glitch/GMhub-StreamDeck)
"Seat Light" key, or from a macro. Each seat is an independent toggle, so you
can light any mix (say seats 2, 3 and 6). While seats are lit, the rest of the
strip is dark, just like during combat. **Clearing** the seats puts the strip
back exactly as it was before the first seat was lit (your WLED mood preset or
effect). If combat is running, combat colors win on the current / next seat and
the manual seats stay lit around them; when combat ends they're still lit.

> If something else (e.g. Home Assistant) changes the WLED mood *while* seats
> are lit, clearing restores the mood from *before* — re-apply the new one.

From a macro (GM only):

```js
const led = game.modules.get("gmhub-activeled").api;
await led.toggleSeat(3, "#ff4400");     // light seat 3 orange (or turn it off if it already is)
await led.setSeat(6, { on: true });      // light seat 6 in the default violet
await led.setSeat(6, { on: false });     // turn seat 6 off
await led.clearSeats();                  // all off + restore mood lighting
led.getSeats();                          // [{ index, name, start, end, lit, color }]
Hooks.on("gmhub-activeled.seatsChanged", (seats) => console.log(seats));
```

Seat numbers are the same as in **Configure seats** (starting at 0).

## Troubleshooting

**The lights don't respond when combat starts.**
Check that the **WLED IP Address** setting is filled in, then try opening `http://<that address>/` in your browser — you should see WLED's own control page. If you can't reach it, fix the network connection first; if you can, double-check that **Transport mode** matches your setup (Auto is right for almost everyone). The module will also show the GM a notification when it can't reach the controller, with a hint about what to check.

**A section of the strip stays dark during combat.**
Those LEDs aren't assigned to any seat. Open **Configure seats** and extend a seat's range or add a new seat to cover them.

**The "next turn" light points at the wrong person.**
Defeated combatants are skipped when picking who's next, matching Foundry's own combat tracker. If your table uses a different rule, let us know in an [issue](https://github.com/b34rblack-glitch/GMhub-ActiveLED/issues).

## Using Foundry over HTTPS

If you access Foundry through a secure `https://` address, browsers won't let the page talk to a plain-HTTP device like WLED. The module handles this — you just need one extra piece of setup:

1. Put a small **reverse proxy** (such as [Caddy](https://caddyserver.com/) or nginx) in front of your WLED controller so it's reachable over HTTPS at the root of its own hostname.
2. Use a certificate your browser already trusts — for example from Let's Encrypt or your own internal CA. A self-signed certificate won't work; the browser silently refuses it.
3. Enter the proxy's hostname (not WLED's raw IP) in the **WLED IP Address** setting and leave **Transport mode** on **Auto**.

If you're hosting Foundry on your local network over plain HTTP, you can skip all of this — the default settings just work.

## Upgrading from "DigiTable - Initiative LED"

GMhub ActiveLED is the new name of this module (formerly *DigiTable - Initiative LED*). Because the module's internal ID changed with the rename, Foundry treats it as a new module: install it from the manifest URL above, enable it, and re-enter your settings (WLED address, seats, and actor assignments). You can then disable and remove the old module.

## Credits

- **Original concept and module:** [McUles](https://github.com/mcules) created the original [DigiTable Initiative LED](https://github.com/mcules/FoundryVTT-digitable-initiative-led), including the hardware design and the first implementation. This project is a fork that brings it up to date with current Foundry versions and adds the flexible seat layout and next-turn highlight. If this module makes your table better, please star the original too. ❤️
- **LED firmware:** [WLED](https://kno.wled.ge/) — the open-source firmware that makes the lights tick.

## License

Inherits the original repository's license. Use, modify, and share freely.
