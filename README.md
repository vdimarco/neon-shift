# Night Shift

A top-down getaway game in an original snowy lake city, made for the Ultimate AI
Game Hackathon on Starfield Labs. You pick a night job, trip the alarm and drive.
An AI dispatcher reads how you run and sends police against you, and it talks
over a police radio.

## Play

```
npm install
npm run dev
```

Open the address Vite prints. Controls:

| Key | What it does |
| --- | --- |
| W / Up | Throttle |
| S / Down | Brake and reverse |
| A, D / Left, Right | Steer |
| Space | Handbrake (slide) |
| E | Swap cars, in an alley, when nobody sees you (once a night) |
| M | Sound on or off |
| 1, 2, 3 | Pick a job |

A gamepad works too: right trigger to drive, left trigger to brake, left stick
to steer, A or right bumper for the handbrake, X to swap cars.

## How a night plays

1. Pick one of three jobs. Each shows its payout and its risk (the starting heat).
2. Drive to the marker and stop. The crew goes in.
3. The alarm trips. Police respond, and the heat meter (1 to 5 stars) starts.
4. Lose them. Out of sight for long enough, the heat drops a star at a time.
5. With no heat left, drive into a safehouse to bank the take. A crash or an
   arrest keeps only half.

The campaign is 10 nights in one city. Each night the dispatcher unlocks a new
tactic (search sweeps on night 2, roadblocks on night 3, the helicopter on
night 5), and it remembers where you slipped away on earlier nights.

## Code

| Folder | What it holds |
| --- | --- |
| `src/city` | Seeded city generator, road graph and street names |
| `src/sim` | Car handling, the game rules, police AI and the dispatchers |
| `src/render` | three.js scene: buildings, lights, snow, cars, camera |
| `src/ui` | HUD, minimap and menus |
| `test` | Unit tests and a bot that plays full nights |

The game rules in `src/sim` never touch the renderer, so the tests run them
headless. `npm test` runs everything.

### The dispatcher

`src/sim/dispatcher.ts` defines the moves the police can make (send a car, set
a roadblock, call the helicopter, sweep an area, hold) and what each one costs.
The scripted dispatcher there picks moves by fixed rules and needs no server.

`src/sim/remoteDispatcher.ts` asks a server for the next move when
`VITE_DISPATCH_URL` is set. Every reply is checked before the game uses it, and
any error or slow answer falls back to the scripted dispatcher, so the game
always plays for free.

## How AI was used

The hackathon asks every entry to list its AI tools and what each one did.
This list grows as the build goes on.

| Tool | What it did |
| --- | --- |
| Claude (Anthropic) | Wrote the design doc, the code and the tests with the developer |
| Browser speech synthesis | Reads the police radio lines out loud (built into the browser) |

## Reused work

- three.js for rendering.
- The idea of an AI director that picks from a fixed menu of moves comes from
  the developer's earlier game, Get Plunger'd: Cottage Brawl. No code was copied.
