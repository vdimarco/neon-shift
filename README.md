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

The city is busy. Ordinary drivers keep to their lane, brake for you and turn
at random. Hit one while the police have lost you, and the driver calls it in:
the police learn where you are. People on the sidewalks step back from a fast
car.

## Code

| Folder | What it holds |
| --- | --- |
| `src/city` | Seeded city generator, road graph and street names |
| `src/sim` | Car handling, the game rules, police AI and the dispatchers |
| `src/render` | three.js scene: buildings, shop fronts, neon signs, people, steam, snow, cars, camera, glow |
| `src/ui` | HUD, minimap and menus |
| `server` | The AI dispatcher: request checks, prompt, model call and spending cap |
| `api` | Serverless entry that serves the AI dispatcher at `/api/dispatch` |
| `test` | Unit tests and a bot that plays full nights |

The game rules in `src/sim` never touch the renderer, so the tests run them
headless. `npm test` runs everything.

### Art

`public/art` holds AI-made pictures, shrunk for phones (under 500 KB in all).
`useArt` in `src/render/textures.ts` draws each one over a painted texture
once it loads, so the city shows at once and keeps its painted look if a
picture fails. Bright warm parts of the wall and shop pictures become the glow
map, so lit windows light up at night. The car pictures show on the start and
end screens.

### Models

`public/models` holds AI-made 3D models: 4 cars, 6 buildings and 6 street
props, shrunk for phones with glTF Transform (WebP textures, quantized
meshes, 4.2 MB in all). `src/render/cars.ts` swaps each car's built body for
its model once it loads. `src/render/models.ts` fits a building model to
every lot, facing the nearer street, and draws each kind as one instanced
mesh; it only replaces the code-built city when every district has a model.
Street props go along the curbs and alleys. Without the files the code-built
city and cars stay.

### The dispatcher

`src/sim/dispatcher.ts` defines the moves the police can make (send a car, set
a roadblock, call the helicopter, sweep an area, hold) and what each one costs.
The scripted dispatcher there picks moves by fixed rules and needs no server.

`src/sim/remoteDispatcher.ts` asks a server for the next move when
`VITE_DISPATCH_URL` is set. Every reply is checked before the game uses it, and
any error falls back to the scripted dispatcher, so the game always plays for
free. If the server takes more than 1.5 seconds, a scripted move covers that
turn, and the server's answer still counts if it lands within 6 seconds.

### The AI dispatcher server

`server/dispatchCore.ts` is the server side. For each turn it:

1. Checks the request shape and size, and refuses anything odd.
2. Answers `hold` without a model call when the budget covers no move.
3. Applies the spending cap: a daily call limit for all players and a minimum
   gap between calls from one address.
4. Sends Claude the situation in plain words, with street names and node
   numbers, and only the moves this night unlocks and the budget covers.
5. Reads the answer as structured JSON and runs the game's own move check on
   it before it goes back to the game.

Settings (environment variables):

| Variable | Default | What it does |
| --- | --- | --- |
| `GEMINI_API_KEY` | none | Key for the Gemini API. When set, the dispatcher uses Gemini (`DISPATCH_MODEL`, default `gemini-3.8-flash`) and the radio voice is read by Gemini's speech model (`VOICE_MODEL`, default `gemini-3.8-flash-tts`). Keep it on the server only. |
| `ANTHROPIC_API_KEY` | none | Key for the Claude API, used by the dispatcher when no Gemini key is set. Keep it on the server only. |
| `VOICE_DAILY_CALLS` | 3000 | Radio lines read per day, all players together. Past it, the game uses the browser's own speech. |
| `DISPATCH_MODEL` | `claude-opus-5-5` | Model for the dispatcher |
| `DISPATCH_DAILY_CALLS` | `2000` | Model calls allowed per day, all players together |
| `DISPATCH_MIN_GAP_MS` | `2000` | Least time between calls from one address |
| `DISPATCH_ALLOW_ORIGIN` | `*` | Origin allowed to call the server; set it to the game's address |

The cap lives in memory and resets when the server restarts, so also set a
monthly spend limit on the API account.

Run the whole loop on one machine:

```
ANTHROPIC_API_KEY=... DISPATCH_DEV=1 VITE_DISPATCH_URL=/api/dispatch npm run dev
```

Deploy: `api/dispatch.ts` exports `POST` and `OPTIONS` web handlers, so a host
that runs files in `api/` as functions (Vercel, for example) serves it as is.
Build the game with `VITE_DISPATCH_URL` set to that address.

## How AI was used

The hackathon asks every entry to list its AI tools and what each one did.
This list grows as the build goes on.

| Tool | What it did |
| --- | --- |
| Claude (Anthropic) | Wrote the design doc, the code and the tests with the developer |
| Claude API (`claude-opus-5-5`) | Runs the police dispatcher during play: picks each police move and writes the radio line |
| Higgsfield image generation (`gpt_image_2_6`) | Made the building, shop front and road textures and the four car pictures in `public/art` |
| Higgsfield image-to-3D (`meshy_v7_image_to_3d`) | Turned AI-made reference pictures into the 3D cars, buildings and street props in `public/models` |
| Browser speech synthesis | Reads the police radio lines out loud (built into the browser) |

## Reused work

- three.js for rendering.
- The idea of an AI director that picks from a fixed menu of moves comes from
  the developer's earlier game, Get Plunger'd: Cottage Brawl. No code was copied.
