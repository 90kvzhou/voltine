# Voltline: Collapse

An online neon stunt bike race. Everyone in a room rides the same seeded track at once (other riders are see-through ghosts that never collide). The track crumbles behind the pack, faster and faster. Crash or fall behind the collapse and you're out. Last rider standing wins.

- Distance earns points (1 per metre). Landed flips earn bonuses (500 for one, 1600 for a double, ...). Big air earns a little extra.
- The run ends if the rider's head or body touches the ground, you fall into a gap, or the collapse catches you.
- Controls: Up/W throttle, Down/S brake and reverse, Left/A lean back, Right/D lean forward. On phones, on-screen buttons appear.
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
- Tuning knobs live at the top of `public/shared.js` (`COLLAPSE`, `ACCEL`, `VMAX`, `LEAN_AIR`, ...).
