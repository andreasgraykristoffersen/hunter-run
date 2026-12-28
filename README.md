# Hunter Run

GPS tag for a group. One player makes a room, the others join with a 4-letter code.

## Rules

- The host draws the border and picks the settings. The game picks the hunter at random.
- Runners get time to hide. After that, hunters see where every runner is once per interval. The spots do not move until the next one.
- A runner outside the border gets a countdown. At 0 the hunters see that runner live until they are back inside.
- A tagged runner becomes a hunter. Hunters win when no runners are left. Runners win when time runs out.
- To tag, a hunter must be close by GPS. The runner's phone asks if it is true. No answer in 15 seconds counts as yes.

## Run

    npm install
    npm start        # http://localhost:3000
    npm test

Phones only allow GPS on https, so to play for real the server must be online. `render.yaml` sets it up on Render.com.
Rooms live in memory: restarting the server ends all games. No positions are saved to disk.

## Files

- `game.js`: all rules
- `server.js`: rooms, messages, files
- `public/`: the app
- `tools/make-icons.js`: draws the app icons
