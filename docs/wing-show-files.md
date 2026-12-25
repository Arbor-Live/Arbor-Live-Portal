# Wing show files

Arbor generates a Behringer WING show package for an event from the performers'
technical riders: one `.show` index, a night baseline `Default.snap`, and one
`.snap` scene per band. Crew build, edit and download it on the event's
**Show file** tab (the Show File Studio).

Code lives in [`packages/show-file/`](../packages/show-file/); the Studio is
`apps/web/src/components/events/show-file-studio/`; the download actions are
`packages/backend/convex/eventShowFileDownload.ts` and
`eventNightRiderDownload.ts`.

## What the printed brief carries

The event brief (`eventBrief.ts` → `@arbor/rider-document`) embeds the night
rider's input list and changeovers, a stage plot for **every** act on the bill
(not just the headliner), and the snake faceplate(s) — Snake A, plus Snake B
when the second box is enabled — with the `Leave empty` list and any placement
warnings. The faceplate uses the same allocator output as the show-file
download, so the printed patch and the desk cannot disagree.

## The night in one paragraph

Every band on the bill gets one patch, not one each. The allocator takes the
union of all riders and pins each instrument family to a fixed home on the stage
box, so channel names stay stable all night — Vox 1 is Vox 1 whether the singer
is Sam or Lee. Load in, recall `Default`, gain and EQ once. From then on each
band scene only touches what actually changed since the previous set.

## Blueprint vs. content

`templates/Default.snap` is a **blueprint**, not a layout to inherit. It supplies:

- **Effect engine models and params** — PCORR, DE-S2, reverbs. We find engines by
  model, so adding a second DE-S2 to the blueprint is all it takes to de-ess a
  second vocal; no code change.
- **Global desk behaviour** — `ae_globals` / `ce_globals`, `cfg` (solo, talkback,
  monitors, RTA, meters), GPIO/MIDI/OSC, cards/play/rec.

Everything the bill drives is **rebuilt** and stale leftovers are **cleared**:
the input patch, channel names/modes/tags, DCA names (blanking any group not on
the bill), FX inserts, and the surface layers. The template's old "PCORR on
ch1–4" and "DE-S2 on bus 15" are strays and do not survive a build.

**Talkback and USB music are rig furniture.** Talkback is constant: console strip
40, always patched from the desk's **local input 24** (`cfg.talk.assign` points
at strip 40). USB 1/2 walk-in music is **AUX 1** (console channel 41, `clink`ed
to AUX 2), fed from source `USB 1/2` and named so the reserved USER1 fader reads.
Neither touches the stage boxes, so the allocator does not reserve any socket for
them.

**Unowned strips are blanked.** The right half of a stereo pair rides the left's
strip, and with one snake box B's strips (17–32) are idle. Both are cleared (no
name, `grp: "OFF"`, muted) so a template leftover can never sit patched to a live
socket as a channel that no band scene unmutes.

## Patch model

Both stage boxes run the same layout, and families stay grouped so the faceplate
reads like the DCA groups. The Default.snap homes below are where each family
starts, not where it must stay — the block grows with the bill and slides to the
next free sockets, moving to the other snake if the box fills.

Ports are box-relative; on the second, daisy-chained box add 16 for the socket.

| Default ports | Region | Families (in packing order) |
|---|---|---|
| 1–4 | Vox | Vox 1–4 |
| 5–10 | Mid | Guitar, Bass, Flex1/2, Keys (stereo pairs) |
| 11–16 | Drums | Kick, Snare, Rack/Floor Tom, OH ST+48V |

Rules worth knowing:

- **48V defaults to overheads only.** A rider asking for phantom on a kick does
  not get it. The crew can switch 48V on for any other row in the Studio (a
  condenser on an acoustic, a choir mic) — but never on a kick or snare; the
  allocator refuses that and says so.
- **Inputs pack in the rider's own order.** The night list is the union of every
  band's channels, merged by role and instance and laid out in the order the
  bands wrote them — not a fixed template. Free-text labels never split a shared
  channel: an opener's "BV" and a headliner's "Backing vocal" are the same first
  backing vocal, while a band with two guitars keeps two rows (role + position).
  There are no per-family caps: two kicks, three vocals, a dozen playback feeds
  all just patch.
- **Stereo is honoured wherever the rider asked for it.** A stereo row takes a
  legal pair (adjacent, starting on an odd socket: 1-2, 3-4, 5-6 …) while one is
  free — on the second snake too, before anything on box A collapses. Only
  when no legal pair remains does a row collapse to mono, and the
  allocator names what collapsed.
- **Every socket owns a channel.** Socket N patches strip N (box A 1–16, box B
  17–32); a stereo pair shares the odd socket's strip. There are no "strip-less"
  sockets or spare-strip workarounds.
- **One snake is only offered when it fits.** A bill that is one socket over
  can still go on one box by running a stereo row mono — keys first, then the
  latest stereo rows; the overheads never collapse. Choosing one snake then
  patches those rows mono and names them (`EventPatchAllocation.monoToFit`);
  the second snake keeps them stereo. If the bill cannot sit on a single
  16-socket box even so, the one-snake control is disabled and the crew is told
  to drop an input or run the second snake. `EventPatchAllocation.fitsOneBox`
  carries this.

### Hand edits

The patch starts generated and stays editable. `events.patchPlan.edits`
(`PatchEdits` in `types.ts`) layers the crew's changes over the allocation —
the riders still drive it, so a rider change flows through and an edit whose
row disappeared simply stops applying.

- **Rows are addressed by key**, `PortAssignment.rowKey`: `sourceKey#instance`
  for a mapped input (`vox.lead#0`), `name:<normalized>` for an unmapped one,
  `custom:<id>` for a write-in.
- **Row edits**: desk name (16 chars), pinned socket, forced stereo/mono, 48V,
  desk group (DCA), WING colour, or removed from tonight's patch (reported in
  `EventPatchAllocation.removed` so it can be put back).
- **Write-ins** (`CustomInput`) are inputs no rider lists — a host mic, a
  laptop. Each is a synthetic rider channel with an optional catalogue
  `sourceKey`, so it classifies, groups, colours and packs like any rider row,
  and is live in every set unless limited to some bands.
- **Pins seat first**, in packing order; everything else packs around them. A
  pin that cannot land (taken, an even socket for a stereo row, a box not out
  tonight) falls back to automatic placement with a warning.
- **Moving freezes the layout.** `applyPatchEdit` (`edits.ts`) pins every live
  row to its current socket on the first move, so one drag never reshuffles the
  rest; a same-width occupant swaps into the vacated socket. `repack` clears
  pins; `resetAll` returns to exactly what the riders generate.

All edits are plain data (`PatchEditOp`) so the Studio, its undo stack and the
assistant apply them the same way. Because the edits live in `patchPlan`, the
brief, the night rider PDF, the faceplates and every desk download read them
with no extra plumbing.

### The assistant

The Studio's prompt bar (press `/`) takes plain words. Everyday commands parse
right in the browser with no model and apply at once, with Undo on the toast:
"rename Maya to Lead Vox", "kick to 16", "put gtr on snake B 3", "keys mono",
"48v on acoustic", "move acoustic into the keys DCA", "drop the sax", "add a
host mic on 16", "two snakes" (`parseQuickCommand` in `assistant.ts`). They
apply without a preview, so they never guess: every word has to be accounted
for, and a channel has to be named in full or by the start of one name only.

Anything else ("name the vocals after the singers", "colour the backing vocals
yellow") goes to `showFileAssistant.suggest`, which sends the request and a
compact, key-addressed view of the patch (`buildAssistantContext`) to the AI
Gateway with a strict JSON schema. The reply is validated back into
`PatchEditOp`s against the patch on screen (`opsFromAssistant`): unknown
channels, bad sockets, 48V on a kick or snare and out-of-range colours are dropped and counted, never
applied. The crew sees the list of changes and applies them as one undo step.
A move of a write-in added in the same reply becomes that add's `at`, so
nothing shifts to make room.

Model: `SHOW_FILE_AI_MODEL` / `SHOW_FILE_AI_PROVIDERS`, else the booking
summary's `AI_MODEL` / `AI_PROVIDERS`; needs `AI_GATEWAY_API_KEY`. Without a
key the quick commands still work and the bar says the AI isn't set up.
### Importing from the desk

Crews rename and recolour on the console during soundcheck. The Studio's
**Import from the desk** (or dropping the file on the Studio) reads a WING
`.snap` saved on the console, or an X32 / M32 `.scn`, and lists how it differs
from the patch: names, colours, 48V, width, and any named socket the patch
leaves empty (offered as a write-in on that socket). The crew ticks what to
adopt; it applies as one undoable step (`desk-import.ts`).
Adopting a width keeps every other channel on its socket, because the stage is
already cabled. On an X32 the socket comes from the channel's source and the
input routing, and 48V from headamps 32–63 (0–31 are the desk's own jacks).

Everything matches by **stage-box socket**, the one thing both sides share. A
WING strip's name and colour count for the socket its `in.conn` patches from,
so a re-patch on the desk still lands on the right input. Desk defaults
("Ch 12", "A.5") are ignored, and kick/snare never take 48V from a file. Our
own generated `Default.snap` reads back with nothing to change (tested).

Desk files uploaded to the event's Files (`.snap`, `.scn`) are listed in the
same dialog; `eventDeskFiles.read` fetches them server-side from R2 (only the
event's own uploads, never an arbitrary URL).

### Starting file (per venue, per event)

Every download starts from a blueprint `.snap`. By default that is Arbor's
built-in `templates/Default.snap`; a crew can swap in their own WING snapshot
from the Studio's **Starting file** card:

- **Per event** — this show only. Wins over the venue's.
- **Per venue** — the house desk's setup. Nested spaces inherit it: a file on
  the building applies to every room in it unless a room has its own.
  Operations or an admin sets it, since it changes every show there.

What the file brings: its FX engines and their settings, desk setup (`cfg`,
solo, talkback, meters, GPIO/MIDI/OSC) and bus, main and matrix processing. An
engine the house runs on a bus or the mains stays there and is never lent to a
vocal (`reservedFxSlots`).

What it must **not** bring: anything that could make a sound. A house file is
usually a console save from a real show, so `blueprintFromStartingFile` swaps
channels 1–32, preamps A.1–32, the DCAs and AUX 1 (walk-in music) for Arbor's
clean defaults, opens the mute groups, and clears channel safes and recall
scopes before the riders are patched on. Channels 33–40 and AUX 2–8 keep their
name, input and processing (a host mic on a desk input), but start muted with
the fader down and no sends. Gain and 48V reset on every input but the talkback
mic's. Buses keep their processing, not their levels or routing. Mains and
matrices stay the file's, levels included: that is the PA's setup, and nothing
reaches it until a channel comes up.

Talkback keeps the house's own channel, unless the riders patch over it (1–32,
or a strip fed from a stage-box socket): then it moves to channel 40 on local
input 24, so pressing Talk never opens a band mic.

`checkStartingFile` (`starting-file.ts`) accepts only a full console snapshot
(input sockets, all 40 channels, buses, DCAs, FX engines) and refuses a `.show`
index or an X32 scene with a message saying what to upload instead. It runs in
the browser before upload and again in `showTemplates.attach`; a file that
fails is deleted, never stored, and only an upload from the last hour that
nothing else uses can be attached, so one file never serves two places.
It also notes what the file lacks (no PCORR or DE-S2 engine, nothing on the
reverb return buses 13/14, no WING Compact surface for the fader pages), and the
build copes with each. A file in any format but `snapshot.11` is refused: the
scenes are written in that format, and a mix of two is unproven on a desk. Files live in Convex storage on `events.showTemplate` /
`venues.showTemplate`; the download actions resolve event → venue chain →
built-in (`showTemplates.effectiveStorageId`).
### Signal flow and learn mode

The Studio is also where newer crew learn the rig. Two pieces are built for
that:

- **Signal flow** (the main column's view toggle). Pick a channel and it shows
  that input's path as a row of steps: each band's name for the source and
  whether it is a mic or DI → the snake and socket (stereo, 48V) → its AES50
  input → desk strip N, in its colour → the processing the build writes (HPF,
  gate, compressor, EQ on/off from `processing.ts`; PCORR / DE-S2 inserts and
  their FX slots for vocals) → its DCAs, mute groups and USER1 fader (or the
  DCA that rides it) → Main L/R on box A 7/8, a pre-fader send to every
  monitor bus starting at −∞, and the vocal reverb returns for vocals → which
  band scenes it is live in, and which scenes recall it. With nothing picked it
  shows the night: inputs, snakes, the AES50 link, the desk's channels and
  DCAs, USER1 pages, mains and monitors, the scenes, and the fixed furniture
  (talkback on local input 24 → strip 40, USB walk-in music on AUX 1). Click a
  step and it explains itself in a sentence or two.
- **Learn mode** (the graduation-cap toggle in the Studio toolbar, remembered
  per browser). Rig words across the Studio (snake, socket, 48V, DCA, monitor
  mix, scene recall, USER layer …) get a dotted underline; click one for a
  plain definition. Off, they are ordinary text.

The step data is `channelSignalPath` / `nightSignalOverview` in
`packages/show-file/src/signal-flow.ts`. It reads only the allocation, the
plan and the generator's own constants, and shares the build's code for
vocal inserts (`vocalFxCandidates` + `planVocalFx`) and scene recall
(`sceneRecallStrips`), so the view cannot disagree with the download. The
browser has no copy of the 350 KB template, so the template's loaded FX
engines are listed in `DEFAULT_TEMPLATE_FX_ENGINES`, and a test fails if they
drift from `Default.snap`. When the show builds on a house file, the view uses
that file's engines instead (`StartingFileSummary.fxEngines`). Definitions live in
`apps/web/src/components/events/show-file-studio/glossary.ts`; wrap a label in
`<Term id="…">` to teach it. Never put a `<Term>` inside another button.

### Groups and desk pages

Groups are derived from the sources **actually present**, so a one-vocal bill
gets no Vocals DCA and a playback-heavy bill gets a Tracks DCA. Each present
group takes a DCA slot in order (D1, D2, …) and every channel is tagged into it
(`#D3,#M1,#M3`). The build also names those slots on `ae_data.dca` and blanks
every slot the bill does not fill, so the template's own DCA names ("Vox DCA",
"FX DCA") never survive a recall.

Each DCA wears its group's colour and icon (`GROUP_STYLE` in `groups.ts`) —
the same colour as its channels, which flex sockets (horns, percussion, tracks)
also take from their group. When the melodic frontline compresses into the
**Melody** DCA, its channels join Melody *as well as* their own family DCA, so
"Guitars" or "Brass & winds" still ride something.

### Fader setup

The Studio's **Faders** view picks how the night lands on USER1
(`events.patchPlan.faders`, `FaderSetup`):

- **Smart** (default) — the priority layout below.
- **DCAs only** — one fader per group (a group of one gets its channel), plus
  the Vox FX DCA after vocals. Fewest faders; good for a first show on the desk.
- **Every channel** — every channel in channel order, then the group DCAs.
- **Custom** — the crew's own order: drag a fader onto another to swap, click
  one to choose what it rides. Stored as 23 `FaderRef`s (faders 1–11, 13–24);
  fader 12 is always USB walk-in music. A ref whose channel or group is gone
  leaves its fader blank rather than shifting the rest, and "Customise" starts
  from what is on screen (`faderRefsFromPages`).

Under the faders the view lists every channel without its own fader and how it
is reached (from its group DCA, from Melody, or only on the desk's channel
layers). The preset never changes DCA tags — the Melody decision stays the
allocator's — only which faders USER1 shows.

### Monitors

Monitor buses are one plan for the night, built from every band's monitor
mixes (`monitors.ts`). A wedge is a place on the stage, so wedges merge by
where the bands drew them on the plot: the **Drum Wedge** (within 6 ft of the
kit, or a mix named for the drums), then **Wedge L / C / R** by downstage
third. An opener's "Vocals" wedge and a headliner's "Maya" wedge on the same
side share a bus. A mix with no plot symbol takes the next free front
position; more front wedges than positions get numbered **Wedge n** buses.
IEMs are per performer: the night gets as many **IEM n** buses as the busiest
band needs. Side fills split left/right.

Buses 1–12 are rebuilt from that plan (13/14 stay the reverb returns) and any
unused one is blanked. Outputs follow: main L/R always on box A's outputs
7/8, and each monitor takes the next free output in bus order — one per wedge
(the bus's left leg, `in` = 2n−1, as in the console saves), an adjacent pair
on one box per IEM. Box A has 8 outputs; the second snake adds
A.9–16, and a monitor with no output left is built but named in the warnings.
Every channel sends pre-fader to each monitor bus starting at −∞.

The outputs are part of the faceplate (`StageBoxDiagramModel.outputs`): the
Lineup tab's Night rider card and the brief's Night patch page both list each
output, its feed (Main L, Wedge L, IEM 1 R …) and what each band calls that
mix. A band's tab shows only its own mix names and greys out outputs it does
not use.

The allocator also plans the **surface pages** (WING Compact: one 12-fader
section, `USER1` holds two pages / 24 slots). Priority, highest first:

1. **Vocals explode** — the DCA then every vocal channel, paged as needed (a
   lone vocal needs no DCA).
2. **Drums collapse** to one DCA — the kit is handled as one; no kick/snare
   faders.
3. **Melodic groups** (guitar/bass/keys/strings/winds/perc) each get a
   DCA-and-members page while faders remain; once they run out, whatever is
   left folds into a single **Melody** DCA.
4. **Tracks and Utility** keep their own collapsed DCA (cued as a unit, kept out
   of Melody).
5. **Fader 12 is reserved** for USB 1/2 walk-in music.

Anything past USER1's 24 slots is still patched and named; it is listed in the
warnings so it can go on the brief. Melodic channels folded under the Melody
DCA are not overflow — the DCA is how they are ridden — so they are not warned
about. The rig is a WING Compact, so the build
writes the pages into `ce_data.layer.CMPCT[8]` (USER1) and the vocal FX returns
into `CMPCT[9]` (USER2) — not the full WING's `L` surface — and it writes them
into **every** scene, not just the night baseline, so recalling a band never
blanks the surface. Every channel also gets its family's default
gate/HPF/comp; EQ blocks keep their on/off but their gains are flattened, so a
channel never inherits the blueprint's leftover curve.

The baseline also re-points **pitch correction** and **de-essing** at the
vocals. The engines come from the template — PCORR in FX12–FX15, DE-S2 in FX11 —
and the template had PCORR left on channels 1–4, so the build clears every
channel insert and re-adds PCORR to the vocal pre insert and DE-S2 to the post
insert: leads first, then backings, cycling each engine's slots. Engines no
insert references (the blueprint's spare PCORR, its unused amp sims) are blanked
back to `NONE`, freeing the slot and its DSP. A vocal past
the loaded engines simply gets none of that effect — nothing is shared. The
template's stray de-esser insert on bus 15 is cleared too, while the named
Vox/Plate reverb returns on buses 13/14 stay as blueprint.
- **Stereo pairs are one input, drawn as two cells.** The right half mirrors the
  left's tags (ST, DI, 48V) and rides the left's channel strip.
- **Unused ports are dropped**, not drawn empty. The faceplate lists them as
  `Leave empty · A.2–9 · A.11–15`, and the snaps unpatch and blank those strips
  (`grp: "OFF"`, no name, muted) so nothing stale is left sitting on the desk.

### Two snakes, one link

The boxes are **daisy-chained**, so both hang off AES50 A — there is no AES50 B
in this rig. Box B simply starts 16 sockets further along:

| Box | AES50 sockets | Console strips | Spare strip |
|---|---|---|---|
| Snake A | A.1–16 | 1–14 | 15 |
| Snake B | A.17–32 | 17–30 | 31 |

Ports are box-relative (1–16) everywhere in the allocator, so the rules above
hold for both; `aes50PortFor()` adds the offset when writing a snap. Box B's
port 7 is socket **A.23** → console strip 23. Channel strips are independent of
the link: box A keeps Default.snap's own 1–14 mapping so the template's layer,
DCA and mute-group tags stay with the right instruments.

The faceplate is numbered for whoever is patching, not for the desk: cells show
the number printed on the SD16, with the socket in brackets only when the box
sits down the chain. Region headers and the leave-empty list follow the same
rule (`portLabel()`).

```
Snake A · A.1–16              Snake B · A.17–32 (daisy-chained)
  Vox · 1–4                     Mid · 5–10 (21–26)
    1     Ch 1   Vox 1            7 (23)  Ch 23  Flex1
  Mid · 5–10                      9 (25)  Ch 25  Keys   ST DI
    5     Ch 5   Guitar  DI       10 (26) —      Keys   ST DI
  Drums · 11–16
    11    Ch 10  Kick
    15    Ch 14  OH 48V  ST 48V

Leave empty · 2–4 · 6–9 · 12–14 · 1–6 (17–22) · 8 (24) · 11–15 (27–31)
```

Off by default. The **Snakes** control on the Night rider card turns on the
second box and assigns a side per group (Vox, Guitar, Bass, Flex, Keys, Drums).
Saved on the event as `events.patchPlan`, so the on-screen patch and the
downloaded show file cannot disagree. When the bill cannot fit on one box the
one-snake control is hidden and the crew is told to drop an input or use two
snakes.

If a box overflows, groups move to the other one automatically, least disruptive
first (keys → flex → guitar → bass → vox), with a warning naming the move. Drums
never move on their own — the kit is the one thing that should stay put.

## Scene scoping

The reason this feature exists: **the kit gets gained once and no later scene
walks over it.**

| Scene | Scope |
|---|---|
| `Default.snap` | Everything. The load-in baseline: full patch, named, all channels muted, spares unpatched. |
| Band scenes | Only channels that differ from the previous band. Sources (preamps) never. |

A three-band bill with the same backline generates something like:

```
Default.snap      ch=[++++++++++++++++++++++++++++++++++++++++]
Openers.snap      ch=[+   ++   ++  +                          ]
Middle.snap       ch=[                                        ]
Headliners.snap   ch=[      +                                 ]
```

`Middle` recalls nothing at all — identical setup to the openers. `Headliners`
touches one channel: the sax that appears on Flex1.

Gain is safe even on a channel that *does* change, because the head amp lives on
the input source (`io.in.A[n].g`), and `source` is out of scope on every band
scene. Nothing in a band scene moves a gain knob.

**Escape hatch:** the same card has a *Scene scoping on / Full recall* toggle
(`events.patchPlan.scopeScenes`) if a desk ever misbehaves.

## The `scopes` section

WING `.snap` files carry recall scoping in a **top-level `scopes` object**,
sibling to `ae_data` / `ce_data`. In `snapshot.11` every field is a **string,
one character per item: `+` in scope, a space out of scope** — the same encoding
as `ce_data.safes`.

| Field | Length | What it selects |
|---|---|---|
| `ch` | 40 | Console channels |
| `aux` / `bus` / `main` / `mtx` | 8 / 16 / 4 / 8 | Buses |
| `dca` / `mute` / `fx` | 16 / 8 / 16 | DCAs, mute groups, FX slots |
| `source` | per group (`A` = 48) | Input sockets — **preamp gain lives here**, both boxes on `A` |
| `output` | per group | Output patches |
| `area` | LEFT 7, CENTER 6, RIGHT 7, COMPACT 9, RACK 5, EXTERN 8, VIRTUAL 8 | Surface areas |
| `custom` / `setup` | 31 / 3 | Custom controls, setup |
| `contents` | 15 | Which parameter groups of an in-scope object recall |
| `mainsend` / `bussend` | 4 / 24 | The panel's own MAIN and SEND entries |

### How this was established

Wing-Edit exports omit `scopes` entirely — our `Default.snap` template and the
committed DayNMayfield files all lack it — so there was no sample in the repo.
The format above comes from `.snap` files saved **on the console** with the
scope edited, cross-checked against a screenshot of its Edit Scope page:
deselecting CH 10–13, DCA 10–13 and FX 11–14 in the object grid produced spaces
at exactly those positions. That is what confirms the per-object strings are the
recall selection rather than a record of what was saved.

Those scope blocks are committed at
[`packages/show-file/templates/scopes-reference.json`](../packages/show-file/templates/scopes-reference.json),
and `allocate.test.ts` asserts our generated scope matches them field-for-field.
Keep that test — it is the only guard against the shape drifting.

> **Do not use** the `scopes` description in Patrick-Gilles Maillot's
> [WING OSC documentation](https://wing-docs.com/pdf/OSC_Documentation.pdf)
> (pp. 57–59). It is OSC v0.3.2 and describes nested booleans with different
> field names (`routin`, `routout`, `cfg`, `data`). That shape is obsolete;
> writing it produces a file the desk will not scope as intended. `ce_data.safes`
> changed the same way, from booleans to packed strings.

### Open: the `contents` slot order

The CONTENTS panel has 17 tiles. MAIN and SEND are not `contents` slots — they
are the separate `mainsend` / `bussend` fields — leaving exactly 15:

```
CUST  TAGS  CONN  IN/HA  FILTER  DELAY  GATE  DYN  INS1  INS2  EQ  PAN  FDR  MUTE  CONFIG
```

The mapping from tile order to string order is **unresolved**: a console save
with only IN/HA ticked wrote slot 2, while panel reading order puts IN/HA at
slot 4. We therefore write `contents` all `+` rather than guess. To pin it, save
a snap with CONTENTS set to NONE and a single tile ticked, and read the index
back out.

This only matters for a refinement we have not built (dropping IN/HA to
belt-and-brace the head amp, or per-parameter scoping like "recall mutes, never
touch my EQ"). Gain protection does not depend on it.

## Other consoles (X32 / M32, X Air / XR18)

The same allocation also renders for the two smaller desks. The **Show file**
tab's desk picker chooses the target; the Studio's night panel lists whatever
that desk adds to the warnings (from `previewByEventId`, the same build as the
archive run with `archive: false`), and Download packs `-show.zip`, `-x32.zip`
or `-xr18.zip`. Code: `packages/show-file/src/x32.ts` and `xair.ts`, with
colour/icon translation in `palette.ts`; UI in
`apps/web/src/components/events/show-file-studio/`.

- **X32 / M32** — the rig is already AES50 A, so a channel maps straight to its
  socket: Snake A ports 1–16 → channels 1–16, Snake B → 17–32, fed by
  `/config/routing/IN A1-8 A9-16 A17-24 A25-32 AUX1-6`. The X32 has no stereo
  channel, so a Keys or OH pair becomes two hard-panned mono channels linked in
  `/config/chlink` (only odd-aligned pairs link), and 48V moves to the
  `/headamp/NNN` node. Scenes open with `#4.0#`, LF line endings.
  Band scenes are **sparse**: they carry only the `/ch/NN/mix` lines whose mute
  changed, so the night baseline’s `/ch/NN/preamp` (gain) is never recalled over
  a gained kit — the same protection the Wing gets from `source` being out of
  scope. Mute and fader share that node on an X32, so unmuting recalls unity
  fader.
- **X Air / XR18** — no AES50, so the snake becomes the mixer’s **local**
  channels: Snake A port *n* → `Innn` on channel *n*. The second snake has
  nowhere to land and is named in the warnings. X AIR Edit will not load a
  partial scene, so every scene carries the complete node set (channels, buses,
  FX, routing, headamps) and per-band recall is a full scene. **Unlike the Wing
  and X32, an XR18 band scene therefore recalls gain and faders** — set channel
  safes on the desk if you need those protected.

Nothing here has been through a real show. Worth confirming once: load a
generated package, recall `Default`, gain the kit, then step the band scenes and
check drum gain and EQ do not move. The top-level `updated` field Wing-Edit adds
on save is cosmetic; we do not write it.

## FX rack

The Studio's **FX** view (next to Stage box / Channels / Faders) lists every
effect slot the downloaded file holds on the desk picked in the toolbar: the
engine, a plain name ("Vocal reverb (hall)"), one sentence on what it does,
what feeds it and where it comes back. Free slots are shown as free.

The rack is read off the real build, never guessed: `previewByEventId` runs
the same `buildShowPackage` as the download and returns `fxRack`
(`packages/show-file/src/fx-rack.ts`). The WING rack reads the built night
snap (engines, channel/bus inserts, channel sends, bus mains and DCA tags);
the X32 / X Air racks parse the night `.scn`; the Mixing Station racks read
the baseline FX block each `.msz` carries. When a writer changes, the rack
follows.

| Desk | What the file writes | Controls |
|---|---|---|
| WING | Reverbs from the blueprint on FX1 (VSS3, "Medium Vocal Hall") and FX2 (PLATE), returned on bus 13 "Vox Rvrb" / 14 "Plate Rvrb" under the Vox FX DCA; PCORR on each vocal's pre insert, DE-S2 on its post insert; every other engine blanked to `NONE`. | Per vocal: **pitch correction** and **de-esser** on/off (default on). |
| X32 / M32 (`.scn`) | No FX at all. The desk keeps whatever it has loaded. | None (read-only). |
| X Air / XR18 (`.scn`) | FX1–4 = VRM, HALL, MODD, DIMC (`FX_DEFAULTS`), each fed by its FX send (channel `/mix/07–10`, all off at −∞) and back on FX return 1–4 at 0 dB into LR. Every scene writes the same rack. | None (read-only). |
| Mixing Station | Nothing set by Arbor; each scene carries Mixing Station's offline baseline FX (XR18: Hall Reverb ×4; X32: Hall Reverb ×4 + Dual GEQ ×4). | None (read-only). |

**Vocal switches.** Stored as `PatchPlan.fx.vocals` (`{ key, pitchCorrection?,
deEsser? }`, only the switches turned off are kept) and applied with the
`setVocalFx` edit op, one undo step each. The allocator copies the choice onto
each live vocal row (`PortAssignment.vocalFx`); `planVocalFx` gives a vocal
with an effect off no engine of that model, so the snap writes no insert and
`clearUnusedFx` blanks an engine nobody uses (turn pitch correction off on
every vocal and no PCORR is left in the file). Band scenes carry the same
chain. Only the WING writes the chain; on other desks the switches are kept for
when you build for the WING. Reset all keeps them, like the snake choice.

**Held back** (shown read-only, follow-ups): choosing the WING reverb
character, picking X32 / XR18 effects per slot, and Mixing Station FX. None
of those formats is backed by a writer or a console save in this repo yet,
and a wrong FX block can make a desk reject a scene.

Reverb sends are written per instrument (`applyReverbSends`): vocals have
their send to bus 13 switched on, kick, snare and toms theirs to bus 14, and
everything else is off. That is what the blueprint had on its own vocal and drum
strips; it now follows the patch when an input moves. Every level starts at −∞.
Effects a house file runs on the mains, a matrix or a wedge show as in use.

## Tests

```bash
npx vitest run packages/show-file       # allocation, snaps, scope shape
npx vitest run apps/web/src/components  # faceplate + signal-flow render smoke tests
```
