# Hunter Run

GPS tag for a group. Play: https://andreasgraykristoffersen.github.io/hunter-run/

One player makes a room, the others join with the 6-letter code or the invite link.

## Rules

- The host draws the border and picks the settings. The game picks the hunter at random.
- Runners get time to hide. After that, hunters see where every runner is once per interval. The spots do not move until the next one.
- A runner outside the border gets a countdown. At 0 the hunters see that runner live until they are back inside.
- A tagged runner becomes a hunter. Hunters win when no runners are left. Runners win when time runs out.
- To tag, a hunter must be close by GPS. The runner's phone asks if it is true. No answer in 15 seconds counts as yes.

## How it works

There is no game server. The host's phone runs the game, so the host must keep it open with the screen on.
Phones talk through free public MQTT relays (HiveMQ and EMQX). Everything is encrypted: the relays cannot read names
or positions, and players cannot read each other's positions. The host's phone does know where everyone is.
The relays are meant for small projects and come with no promise that they are always up.

Maps come from OpenStreetMap, and place search from Nominatim.

## Files

- `docs/`: the app, served by GitHub Pages
  - `game.js`: all rules
  - `host.js`: runs the room on the host's phone
  - `net.js`: encrypted messages between phones
  - `app.js`: screens, maps, GPS
- `test/`: `npm test`
- `tools/`: `npm start` tries the app on this PC, `npm run vendor` copies the libraries into `docs/vendor`
