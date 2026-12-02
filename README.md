# Csnister — FL Studio AI Producer

An agentic AI producer with Equation Studio built in. It writes MIDI straight
into your FL Studio browser, remembers your projects, gives FL-specific patch
and mix advice, and can build generative patterns from equations.

Runs on **Gemini** (free tier) with automatic fallback to a **local model**
via Ollama.

---

## Setup

1. **Double-click `setup.bat`** — creates the virtual environment and installs
   everything. Takes a few minutes.

2. **Get a free Gemini key** at <https://aistudio.google.com> → "Get API key".

3. **Open `.env`** in Notepad, paste the key after `GEMINI_KEY=`, save.

4. **Check the MIDI path** in `.env`. It should point at a folder inside your
   FL Studio projects directory:

   ```
   MIDI_OUT_DIR=C:/Users/YOURNAME/Documents/Image-Line/FL Studio/Projects/agent_midi
   ```

   Create that folder if it isn't there.

5. **Add it to FL Studio**: Options → File settings → Browser extra search
   folders → pick the `agent_midi` folder, name it `AI`.

6. **Verify** — `python doctor.py`. Everything should say `[ok]`.

---

## Daily use

**Double-click `Csnister.vbs`.** Run `Make_Desktop_Shortcut.vbs` once to put
it on your Desktop, then right-click → Pin to taskbar.

```
Csnister.vbs nightdrive      # opens the "nightdrive" project
start.bat nightdrive         # terminal version
```

Each project name keeps its own memory — BPM, key, references, decisions and
generated files, all reloaded on restart.

### Workflow

```
dark melodic techno, 128 bpm, F minor. reference Anyma and Massano.
give me an 8 bar drum loop and a hypnotic arp
now build the full track
analyze C:/exports/nightdrive_v1.wav
```

Then in FL press **F8** for the browser, open the `AI` folder, and drag the
`.mid` files onto the playlist or channel rack.

---

## The window

| Control | Does |
|---|---|
| **Chat / Studio** | Switch between the producer chat and Equation Studio |
| **MODEL** | Switch gemini / qwen mid-conversation |
| **PROJECT** | Switch project, or type a new name and press Enter |
| **Memory** | What it remembers about this project |
| **Preferences** | Standing preferences it has learned about you |
| **Open MIDI folder** | Opens the output folder in Explorer |
| **Enter** | Send (Shift+Enter for a new line) |

The waveform in the header runs while it's working.

---

## Equation Studio

The Studio tab is a full 3D equation sequencer: each track's notes come from
a formula rather than a drawn pattern. Change one number and the whole
pattern moves.

The agent can drive it. Ask for something generative and it will write the
equations itself:

```
build me a hypnotic polyrhythmic arp in the studio — 128bpm, F minor,
something that drifts over 4 bars rather than repeating
```

When it sounds right, **export to FL** — one `.mid` per track, swing and
velocity exactly as you heard them, drums already on GM notes so they drop
straight onto FPC.

Tempo and key are shared: change them in either place and both follow.

Songs you save in the Studio's Library tab land in `studio_songs/` as plain
JSON you can open, copy or delete yourself.

### The equation language

Variables: `x` (beats), `i` / `step`, `bar`, `beat`, `y` (lane), `loop`,
`prog`. Any single letter you use becomes a slider.

Functions: `sin cos tan atan2 exp ln log sqrt abs floor ceil round sign
fract pow mod min max clamp`, `saw tri sq pulse`, `rnd noise gauss`,
`euclid(i,hits,steps)`, `pick(i, a,b,c…)`, `sum`, `if(test,a,b)`.

```
pick(i, 0,3,5,7)        a four-note figure
euclid(i,5,16)          5 hits spread over 16 steps
floor(sin(x*0.5)*4)     a slow sine melody
i%4==0                  every fourth step
```

Track modes: **notes** (value = scale degree), **hits** (fires above the
threshold — drums), **terrain** (read across every lane, giving chords and
clouds), **curve** (notes, with the zq value choosing the layer).

---

## What it can generate

| Tool | Output |
|---|---|
| `chord_progression` | Block chords, any voicing/inversion |
| `drum_pattern` | Step-sequenced drums with swing and ghost notes |
| `bassline` | Rhythmic bass with per-note velocity |
| `melody` | Lead lines with humanization |
| `arpeggio` | Arpeggiated progressions |
| `genre_groove` | Authentic drum loop for 10 genres |
| `arrangement` | **A full track** — intro/verse/hook/bridge/outro as linked MIDI, density varied per section |
| `automation_curve` | MIDI CC sweeps you can link to any FL knob |
| `analyze_audio` | Mix critique from a bounced WAV |
| `studio_*` | Seven tools for driving Equation Studio |

Genres carry their own grid, swing, groove and bass behaviour: trap and
drill run on a 32nd grid with long 808s, house and techno four-on-the-floor
with offbeat bass, dnb holds 4-beat subs.

---

## Tuning its taste

`producer/persona.py` is the highest-leverage file here. The `FEW_SHOTS`
string holds example exchanges that define its voice. Add your own critiques
in the style you actually want — it changes the output more than switching
to a bigger model would.

---

## Local model (optional)

Install [Ollama](https://ollama.com), then:

```
ollama pull qwen3.5:9b
```

For reliable tool calling you need a bigger context than Ollama's default.
Create `Qwen.Modelfile`:

```
FROM qwen3.5:9b
PARAMETER num_ctx 12288
PARAMETER num_gpu 99
PARAMETER temperature 0.85
PARAMETER num_predict 2500
```

```
ollama create csnister-qwen -f Qwen.Modelfile
```

Check it fits with `ollama ps` — PROCESSOR must say **100% GPU**. If not,
lower `num_ctx` to 8192 and rebuild.

Gemini's free tier is 1,500 requests/day, far more than a session uses, so
the local model is mainly for working offline.

---

## Layout

```
fl_producer/
├── Csnister.vbs              launch (no console)
├── Make_Desktop_Shortcut.vbs
├── setup.bat / start.bat
├── app.py  run.py  doctor.py
├── .env                      your keys and paths
├── midi_out/                 fallback output folder
├── sessions/                 per-project memory (JSON)
├── studio_songs/             songs saved in the Studio tab
└── producer/
    ├── config.py             env, paths, providers
    ├── theory.py             scales, chords, voicings
    ├── groove.py             10 genres: grids, swing, fills, bass styles
    ├── midi_engine.py        MIDI writer (swing, humanize, CC)
    ├── persona.py            system prompt + few-shots   <- tune this
    ├── llm.py                provider router + fallback
    ├── memory.py             persistent project memory
    ├── agent.py              tool-execution loop
    ├── cli.py / desktop.py   terminal and window
    ├── ui/                   the chat interface
    ├── studio/               Equation Studio + local server
    │   ├── server.py         serves the UI, studio and API
    │   ├── songs.py          song store (replaces the Node backend)
    │   ├── midi_bridge.py    studio notes -> .mid in FL's folder
    │   ├── link.py           agent <-> studio channel
    │   └── web/              the built Equation Studio
    └── tools/                the 18 tools
```

---

## Troubleshooting

**"All providers failed"** — run `python doctor.py`. Usually a missing
Gemini key in `.env`, or a retired model name.

**Studio tab greyed out** — `producer/studio/web/index.html` is missing.

**MIDI not showing in FL** — press F8 to refresh the browser, and check the
folder is registered under Options → File settings.

**Notes in the wrong octave** — say "put the bass an octave lower". It
regenerates.

---

## How it fits together

The window loads from a local HTTP server on 127.0.0.1 (random free port,
nothing network-reachable). That is what lets Equation Studio run in a
same-origin iframe beside the chat, share state with it, and have its save
API answered by Python instead of the original Node backend — so there is no
Node dependency and no second process to start.
