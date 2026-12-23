# Voltline: Collapse

An online neon stunt bike race. Everyone in a room rides the same seeded track at once (other riders are see-through ghosts that never collide). The track crumbles behind the pack, faster and faster. Crash or fall behind the collapse and you're out. Last rider standing wins, and keeps riding until their own run ends; the results only appear then, while everyone who is out watches.

- Distance earns more the farther you go: 1 point per metre up to 1000 m, 2 up to 2000 m, then 3. Landed flips earn bonuses: a backflip is 500 and a front flip 750 (they're harder to land), with extra for doubles and more. Big air earns a little extra.
- **Combo bonus:** each landing that makes it 3 or more flips in the last 8 seconds pays extra: 3 flips +400, 4 +900, 5 +1600, 6 or more +2500. A double flip counts as two. Two flips pay nothing extra.
- The run ends if the rider's head or body touches the ground, you fall into a gap, or the collapse catches you.
- **Finding other riders:** the strip at the top shows everyone still riding between the collapse (left) and the leader (right). Riders in view have name tags; riders out of view get an arrow at the screen edge with their name and distance.
- **Watching:** once you're out, the camera follows the leader, and moves on when that rider goes out. Choose someone else with the ◀ ▶ buttons, the left/right keys, or by clicking a name in the leaderboard.
- Controls: Up/W throttle, Down/S brake and reverse, Left/A lean back, Right/D lean forward. On phones, on-screen buttons appear.
- Tracks mix hills, kickers and pits with special sections:
  - **Upper decks (two layers):** a kicker launches fast riders onto a purple elevated deck; slower riders, or anyone who drops through a hole in the deck, take the lower road underneath. Hitting a deck's underside with your body is a wipeout.
  - **Mega ramps:** big launches with long landings, the best place to throw flips.
  - **Floating stones:** amber stepping stones over a long pit. Falling in ends your run.
  - **Tabletops and drop-offs.**
- Sound effects are generated in the browser (engine, landings, flips, crashes, countdown, collapse rumble). Press M or the corner button to mute.
- Rooms use a 4-letter code, up to 8 riders. The host starts each round; "Copy invite link" shares `?room=CODE`.

## Run locally

    npm install
    npm start          # http://localhost:3000

    npm test           # physics bot sims + two-client network test

## Deploy on Render

The repo includes `render.yaml`. In Render choose **New > Blueprint**, pick this repo, and apply. Or create a **Web Service** by hand: runtime Node, build `npm install`, start `npm start`, health check `/healthz`. WebSockets work on Render's web services with no extra setup.

Note: the free plan sleeps after 15 minutes idle, so the first visit after a break takes up to a minute to wake.

## Layout

- `server.js`: static file server + WebSocket rooms. Server keeps the collapse clock, eliminates riders who fall behind it or go silent, and decides the winner.
- `public/shared.js`: seeded track generator, bike physics (Verlet wheels + rider), collapse speed curve. Used by both server and browser.
- `public/client.js`: lobby UI, networking, fixed-step physics loop, neon canvas renderer, ghost interpolation.
- Tuning knobs live at the top of `public/shared.js` (`COLLAPSE`, `COMBO_WINDOW`, `COMBO_PTS`, `DIST_RATES`, `ACCEL`, `VMAX`, `LEAN_AIR`, ...).
