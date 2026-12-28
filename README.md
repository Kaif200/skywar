# Sky Warriors AI

A 3D fighter jet game you fly with your hand in front of a webcam, alone or online with up to eight pilots. Hand tracking happens on your computer. No video is ever uploaded.

## Run it

You need Node.js 22.18 or newer, a webcam, and a recent version of Chrome or Edge.

```powershell
npm install
```

```powershell
npm run dev
```

Open the address it prints (usually http://localhost:5173), choose a mode and select **Fly with your hand**. The first run downloads the 8 MB hand model into `public/models`. After that the game works offline.

## Play online

Online play also needs Python 3.10 or newer. The first start creates a private Python environment in `server/.venv` and takes about a minute.

On this computer only, for trying it out in two windows:

```powershell
npm run online
```

With other computers on the same network:

```powershell
npm run online:lan
```

This prints an address for your friends, such as `https://192.168.1.20:5173/`. Browsers only allow the webcam on secure pages, so the address uses a certificate made on your computer, and every browser warns about it once. Windows may also ask whether Node.js may use the network.

Then select **Play online**, enter a name and open a room. The others enter its four letters, or open the invitation link.

| Match | Rules |
| --- | --- |
| Dogfight | Everyone for themselves. First to 10. Up to 6 computer pilots can join in |
| Teams | Amber against Mint. First to 15 |
| Defend the island | Everybody together against five waves of raiders, with shared lives |
| Fly together | No weapons, just formation |

Dogfight and Teams end after 10 minutes at the latest. A match cannot stand still, so when you pause or take your hand away the autopilot flies for you. If your connection drops, your seat and score are kept for 20 seconds.

**What is sent:** your pilot name, your choice of jet, and the position, movement and actions of your jet, 20 times a second. Never video, and never hand positions.

**On the internet:** run `npm run build`, then start the server behind any `https` proxy. It serves the game from `dist` as well:

```powershell
server\.venv\Scripts\python.exe -m uvicorn app:app --app-dir server --host 127.0.0.1 --port 8000 --ws-max-size 16384
```

Rooms live in the memory of that one process. There are no accounts, and anybody with the address can open a room. If you only want to play alone, `dist` works on any static `https` host without the server.

## Controls

Your open palm is the stick. Where you hold it during calibration is level flight.

| Hand | Action |
| --- | --- |
| Move left or right | Bank and turn |
| Move up or down | Climb or descend |
| Tilt your wrist | Extra bank |
| 🖐️ Open palm | Starts the engine |
| 👍 Thumbs up | Afterburner |
| ✊ Fist | Air brake, wheel brakes on the ground |
| ✌️ Victory sign | Fires. Launches a missile when the target is locked, otherwise the cannon |
| ☝️ Index up, 👇 index down | Climb, descend |
| 🤟 Three fingers | Next camera: chase, cockpit, cinema |
| 🙌 Two open hands | Defensive roll with flares |
| 👊 Two fists | Landing mode: gear, flaps, automatic throttle and approach assist |

**Pause:** take your hand out of the picture, or push your open palm towards the camera for a second. **Resume:** hold up an open palm.

You can reassign gestures and adjust sensitivity, dead zone, smoothing and gesture certainty in Settings.

**Keyboard fallback:** arrows steer, Q and E yaw, Shift afterburner, B brake, Space fire, F defensive roll, G landing mode, C camera, Enter engine, Esc pause.

### Tips

- Light your hand from the front and sit about an arm's length from the camera.
- If gestures trigger by accident, raise "Gesture certainty". If the jet feels nervous, raise "Smoothing" or "Dead zone".
- The picture lowers its own resolution when the graphics card cannot keep up. On an older laptop, set Graphics to Low as well.

## The picture

Settings has six ways to develop the film (Directed changes with the light and weather), film grain, motion blur, and the wide frame of the cinema camera.

| Effect | Where |
| --- | --- |
| Hydraulic erosion: rain and rivers carve the whole island | `scripts/terrain` |
| Geometry clipmaps: one mesh from 3 m cells out past the horizon | `src/environment/clipmap.ts` |
| Texture splatting: grass, forest floor, rock, sand and snow by slope and height | `src/environment/groundTextures.ts`, `groundMaterials.ts` |
| Rayleigh scattering, with Mie haze and ozone | `src/render/atmosphere.ts` |
| Image-based lighting from the actual sky | `src/render/environmentLight.ts` |
| Crepuscular rays and clouds | `src/render/volumetrics.ts`, `shadowField.ts` |
| Wingtip vortices, from lift, speed and air density | `src/combat/vortices.ts` |
| Shock diamonds in the afterburner | `src/combat/plumes.ts` |
| Dynamic camera | `src/game/cameraDirector.ts` |
| Wave function collapse for the city's streets and blocks | `src/city/wfc.ts`, `cityPlan.ts` |
| Interior mapping: rooms behind every window | `src/city/facade.ts` |
| Quaternion flight, and control surfaces that follow the stick | `src/physics/flightModel.ts`, `src/aircraft/surfaces.ts` |
| Planar reflections on the sea, wet runways and the carrier deck | `src/render/reflections.ts` |
| Subsurface scattering: sunlight through leaves and the crests of waves | `src/environment/Trees.tsx`, `Ocean.tsx` |
| Colour grading, bloom, halation, depth of field, motion blur | `src/render/grade.ts`, `lens.ts` |

## How it works

```
webcam → MediaPipe Hand Landmarker (21 landmarks per hand, GPU or CPU)
       → features      joint angles, finger extension, palm position, roll, size
       → classifier    a confidence for every pose
       → stabilizer    debounce and hysteresis
       → One Euro low-pass filter → calibration → dead zone and response curve
       → control mapper    gestures to actions, exponential smoothing
       → simulation        flight model, combat, missions ⇄ online match (optional)
       → React Three Fiber scene, film pipeline, canvas HUD, Web Audio
```

| Folder | Contents |
| --- | --- |
| `src/computer-vision` | Camera handling, MediaPipe, landmark drawing |
| `src/gesture-recognition` | Features, classifier, stabilizer, engine |
| `src/controls` | Filters, calibration, gesture mapping |
| `src/physics` | Arcade and simulation flight models, autopilot |
| `src/aircraft` | Aircraft data, procedural models, moving parts |
| `src/environment`, `src/city` | Terrain, sky, sea, trees, airbase, carrier, Port Ansel's city |
| `src/render` | Light, air, reflections, lens and film |
| `src/combat` | Enemy AI, weapons, flames, vortices, particles |
| `src/game` | Simulation, missions, camera, scene, state |
| `src/net` | Online matches: messages, clock, smoothing |
| `src/hud`, `src/audio`, `src/components` | HUD, synthesised sound, screens |
| `server` | The match server: FastAPI and WebSocket |

Online, every browser flies its own jet, so steering never waits for the network. The server decides everything that people could argue about: hits, missiles, kills, respawns and who has won. It checks that claims are plausible, but it is made for friends, not for tournaments.

### Tests

The simulation does not depend on rendering or the camera, so it can be tested without a browser:

```powershell
npm test
```

```powershell
npm run test:server
```

### Changing the world

The eroded terrain is stored in `public/terrain`. After changing `scripts/terrain`, make it again:

```powershell
npm run terrain
```

After changing the terrain, the city or the aircraft, tell the server about it:

```powershell
npm run server:data
```

## Known limits

- Sounds and music are synthesised, not recorded. The radio uses your system's speech voice.
- The aircraft, places and weapons are fictional.
