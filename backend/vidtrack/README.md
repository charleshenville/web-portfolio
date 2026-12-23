# vidtrack — camera tracking for scanned objects

Takes a video of an object and the GLB you scanned it into, and works out where
the camera was for every frame **in the GLB's own coordinate system**. The web
tool at `/vfx/scan-compositor` then renders the scan through that camera, so the
mesh, its wireframe or its point cloud sit locked onto the real object in the
footage, and exports the result with its sound.

## Why it does not use structure from motion

The obvious approach is SfM (COLMAP): solve the camera from the footage, then
register the result onto the mesh. That was tried first and it does not work on
this material, for a reason worth recording.

SfM recovers geometry from parallax, so it needs the camera to travel. These
clips barely move — tracking features from the first frame to the last gives a
median displacement of about **70px out of 1920**, roughly 4% of frame width,
and most of that is rotation rather than translation. COLMAP's own two-view
geometry agrees: nearly every image pair comes back classified `PLANAR` or
`WATERMARK` rather than `CALIBRATED`, and the mapper cannot even choose an
initial pair. Filming an object you have just scanned tends to produce exactly
this — you stand in front of it and film, you do not orbit it.

So the structure is never recovered. It does not need to be: the scan already
*is* the structure, and the camera can be solved against it directly.

## What it does instead

`localize.py` solves each frame against the model:

1. **Find the shot.** The mesh is rendered from viewpoints spread over a sphere
   and each render is matched against one keyframe. A render looks like a
   photograph — contiguous and correctly perspectived — which is exactly what
   the texture atlas does not, its charts being small, rotated and resampled.
   Matching against the raw atlas was tried and yields almost nothing; matching
   against renders works. The winning viewpoint is then re-rendered from the
   pose it implies and rematched, which tightens it further.
2. **Densify.** Matching alone yields as few as 60 correspondences, and
   optical flow sheds them steadily — which on a longer take starves the solve
   partway through. But at the converged pose the render is aligned with the
   frame, so *any* trackable corner can be given a 3D position by reading the
   render's world buffer underneath it. That turns tens of points into ~1200,
   spread over the whole object. On these clips it lifted the median inlier
   count from ~65 to ~1180.
3. **Carry it through the take.** Those 2D points are tracked with optical flow,
   which preserves the correspondence; over this little motion LK is near-exact.
   Several anchors are located *independently* across the clip (one per ~70
   frames) and each tracks outwards, with every frame taking the pose from
   whichever anchor has the most inliers on it. Because each anchor is solved
   against the model from scratch, they cannot drift relative to one another.
4. **Solve each frame by PnP** on the tracked correspondences. One view is
   enough, so zero camera translation is fine, and the pose arrives *already in
   the mesh's frame* — there is no similarity transform left to solve, which is
   where the two-stage SfM approach is most likely to fail.
5. **Refine by optical flow** (`refine.py`). Everything above steers by SIFT,
   and SIFT only fires on the scan's most distinctive patches — a sign, some
   lettering. On an object that is mostly plain material, that anchors the
   solve by one small region and leaves the rest free to swing: on Galbraith
   the two signs at the foot of a concrete column sat within a few pixels
   while the street number higher up was 40px adrift. Densifying does not
   help, since it reads its 3D from a render at the solve's own pose. Flow
   needs no features: DIS flow from the scan rendered at the solved pose to
   the real frame gives an offset at every textured pixel, plain concrete
   included, and each vector is a 2D-3D correspondence through the render's
   world buffer. Refining the pose on those, re-rendering and repeating pulls
   the whole object into line. It also refits the focal on them, pooled over
   a spread of frames, which is the measurement a wrong focal actually fails;
   Galbraith's moved from 1350 to about 1400. A frame keeps its solved pose
   whenever refining does not lower its flow residual, so a blurred pan is
   never made worse.

Two details that matter:

- **Matching happens at the render's resolution.** SIFT tolerates a scale gap
  but does not relish one, and 1920px frames against 720px renders cost most of
  the matches. Downscaling the frame roughly doubled the correspondence count.
- **Focal length is swept against the model.** The clips carry no usable EXIF,
  and with this little motion the focal cannot be recovered from the trajectory
  either. Testing candidates against known 3D gives a clear optimum — both
  clips independently landed on 1536px, which is a good sign given they came
  from the same phone. The grid reaches down to the 0.5x ultrawide; it used
  to stop at 0.55x the frame width, and an ultrawide take simply picked that
  edge, which PnP then hid by moving the camera - the centre of frame lined
  up and nothing else did. The winner is then fitted by least squares on
  SIFT matches from several frames. Not on densified points: their 3D is read
  from a render at the current focal, so they agree with whatever focal they
  are given.

## Checking the result

Inlier counts only say the solver found a self-consistent answer, not a correct
one. `verify.py` draws the scan back through each solved camera:

```
../venv/bin/python verify.py work/tagbox --glb assets/tagbox.glb --mode edge
```

`--mode edge` draws the silhouette in red and creases in yellow over the
footage, which exposes misalignment far more plainly than a blend. `--video`
renders the whole take rather than a contact sheet. Both current takes line up
to within a pixel or two across every frame.

Edge mode has a blind spot, though: on a plainly textured object it draws a
cloud of crease lines that looks aligned whether it is or not. On Galbraith
it passed a solve whose street number was doubled 40px in the blend. Look at
both, and in the blend look at lettering and signs *away* from wherever the
solve is strongest. Any check built on feature matches shares the solve's own
blindness — it finds the patches the solve already lined up — so the honest
numeric check is the flow residual `refine.py` prints by quarter of the
frame, which covers the plain surfaces too.

The other check is the tool itself: open the take, leave the footage on with the
wireframe over it, and scrub. If the overlay sits slightly off, the panel's
**Alignment nudge** trims it by hand without re-solving.

## What the web tool does with a take

Worth knowing, because it shapes what the pipeline has to publish:

- **It loops.** *Ping-pong* runs the take backwards to its start rather than
  cutting back to it, which turns three seconds of footage into a seamless
  loop - and the clip's own sound is reversed along with the picture. That
  means the published mp4 is seeked to, frame by frame, in both directions,
  which is why it is encoded with a keyframe every fifteen frames rather than
  libx264's default 250. A long GOP makes every backwards step decode from
  far away, and the preview crawls.
- **It exports sound.** The take's own audio and whatever music is loaded in
  the Scene panel are mixed over the same frame list the picture uses, so they
  cannot drift, and muxed into the mp4 as AAC. The pipeline carries the
  source's audio into the published copy for exactly this reason.
- **It exports the loop.** *Full track* writes as many cycles as the loaded
  music needs and stops on the last beat of it; *Cycles* writes a set number.
  Either can run to thousands of frames, so an export larger than about half a
  gigabyte is streamed straight to a file you choose rather than assembled in
  memory.

## Running it

Everything uses `backend/venv` (Python 3.13):

```
../venv/bin/python pipeline.py --video ~/Downloads/thing.MOV --glb ~/Downloads/thing.glb
```

That runs every stage and publishes the take to `public/mv/<name>/`, where the
web tool picks it up via `manifest.json`. Stages are resumable:

```
../venv/bin/python pipeline.py --name thing --only solve,export,verify
```

| Stage | What it does |
| --- | --- |
| `frames` | ffmpeg splits the video into JPEGs |
| `cloud` | samples a coloured point cloud sized to the scan, and low-poly copies for the wireframe |
| `solve` | locates the camera against the scan, frame by frame |
| `refine` | pulls each pose into line by optical flow, and refits the focal |
| `export` | writes `track.json` and a web-playable H.264 copy |
| `verify` | draws the solve back over the footage |
| `publish` | copies assets across and registers the take, without reloading an open compositor |
| `roto` | writes the take's object mattes from `roto/<take>.json` (see below) |

`decimate.py` makes the wireframe's low-poly copies from every mesh in the
GLB (a scan whose texture overflows one page arrives as several, one per
page), welded by position first. A textured scan splits its vertices at
every seam of its texture atlas, so unwelded it is hundreds of loose charts.
The decimator used to take those for specks - leaves, gravel - and drop any
under 0.4% of the faces, which on Myhal was 1184 "specks" and 145k faces, 45%
of the scan; every take lost some, and on Bench the medium wireframe missed
46% of the surface. Welded,
a scan is 1-7 real shells and none is small enough to matter, so nothing is
dropped (`--min-shell` brings the filter back if a scan ever needs it).

The point cloud is sized to the scan: 2500 points per square metre of
surface, between 300k and 1M (`--points` fixes the count, `--points-per-m2`
changes the rate). A fixed 300k was 270k/m^2 on a statue and 1.4k/m^2 - one
every 2.7 cm - on the Myhal atrium. For more than that, the compositor's Scan
points go past density 1, and samples the mesh itself in the browser.

Knobs worth knowing when a take misbehaves:

- `--views` widens the viewpoint search (default 260). Raise it if the keyframe
  cannot be located at all.
- `--keyframe N` picks which frame to locate first; the default is the middle.
  Choose one where the object is large, sharp and unoccluded.
- `--anchors N` sets how many independently located keyframes to use. The
  default scales with clip length; raise it if coverage drops out in the middle
  of a long take, or pass 1 to force the old single-anchor behaviour.
- `--interior` is for a take filmed from inside the scan - a room, a
  stairwell. The default search places cameras on a sphere around the scan,
  which from inside only ever sees the backs of the walls. Interior mode
  probes a grid with tiny cube-map renders to find the open space, then
  searches from points spread through it, looking every way. Pass `--focal`
  with it if you know the lens: an interior sweep costs a few minutes a step.
- Each anchor first refines from the pose the previous anchor's tracking
  carried to its frame, and only searches if that fails. This is what gets
  an interior take through stretches of bare wall, and it is still a fresh
  solve against the scan, so nothing drifts.
- `--focal N` skips the sweep when you already know the answer — 1536 for the
  iPhone 14 Pro main camera at 1920x1440, about 870 for its 0.5x ultrawide
  at 1920x1080. A focal given this way is taken as known, so the refine
  stage keeps it rather than refitting. Note the sweep's inlier scores can
  be nearly flat on a small or nearly planar scan - Galbraith's ran 79-96
  from 576px to 3264px - and then its choice means little; the refine
  stage's dense fit is the one to trust there.
- `--smooth` (on `localize.py`) sets the trajectory smoothing window. Per-frame
  PnP is drift-free but jittery; 7 frames suits a handheld phone.
- `--min-anchor` (on `localize.py`) is the inlier count an anchor must reach
  before it is trusted, 12 by default. An anchor located on a handful of
  matches will still densify to a thousand points - densification believes
  whatever pose it is handed - and would then outvote good anchors on sheer
  point count. Anchors below the floor are skipped, as is any anchor whose
  correspondences will not re-solve; a take is no longer thrown away because
  one of its twenty-five anchors landed badly.

A healthy take solves nearly every frame with a median inlier count in the
hundreds; the three current ones sit at 1177, 1185 and 140. A median below
about 25, or a solved-frame count well short of the total, means the pose is
unreliable even though it technically solved — check `verify.py` before
trusting it, and try more `--anchors` or a different `--keyframe`.

## Zoom takes (`--zoom`)

A camera with a zoom lens - the Toronto takes were a Lumix GH4 on a zoom -
changes its focal through the take, and the solve above assumes one focal.
Met with a zoom, a fixed-focal PnP moves the camera along its view instead,
which lines up the middle of the frame and little else on anything with
depth. `--zoom` solves a focal per frame:

```
../venv/bin/python pipeline.py --video thing.MOV --glb thing.glb --zoom
```

- **Sweep.** The focal grid runs on to 8.6x the frame width (a 14-140mm on
  Micro Four Thirds is about 0.8x-8x in 1080p), swept on the first anchor
  only. The plausible-camera box grows to 16 radii, since a long lens
  films from further off.
- **Anchors.** Each anchor fits its own focal with its pose on its SIFT
  matches (`fit_pose_focal`, robust least squares), starting from the focal
  tracking carried to it and rematching at the fitted value.
- **Tracking.** Every frame fits pose and focal together on its tracked
  points, RANSAC at the previous frame's focal with a wider gate, then
  refit and re-gated at the new one. The focal is held loosely (2% a
  frame) to its neighbour's.
- **Refine.** Each frame refits its focal on its own dense flow
  correspondences; there is no take-wide focal fit.
- **Zoom or walk.** On a flat face filmed square-on, zooming in and walking
  closer look the same, and a per-frame fit lets focal and distance drift
  together: on Eyez (a graffiti wall) they wandered 15% while the wall's
  size in frame held to 1%. `settle_zoom` in refine.py lets each frame
  slide along that line, and chooses the slides together: the camera's
  motion along its view costs, against what the frame's own off-plane
  points say. Where the scene has depth the data decides; where it does
  not, the camera stands still and the lens zooms. Moving a frame along
  that line hardly shifts the overlay: the data term only lets it move
  about a pixel rms.
- **Output.** `sfm.json` frames carry `"focal"`, `track.json` frames carry
  `"f"` (fx = fy, principal point fixed), and `intrinsics.dynamic_focal` is
  set, with fx/fy the median. The compositor's tracked camera reads each
  frame's `f` (`poseAt` interpolates it geometrically; `intrinsicsAt`);
  takes without it are unchanged. `verify.py` renders through each frame's
  own focal.

Eyez: 285/285 frames, median 1171 inliers, flow residual 3-4 px; the focal
settled at 1660-2160 px (the take is mostly a still framing, then a quick
sideways move at the end, where frames 272-280 sit at ~15 px).

## The Pipeline page, and batches

Takes are made and watched from the compositor: its bar's **Pipeline**
button, or http://localhost:3000/#/vfx/compositor/pipeline under `npm start`.
A **depth take** is a video alone; a **scan take** a video and its GLB. Drop
the files in, check the name (taken from the video's) and the options (the
focal, the camera solved or still and the model for a depth take; the zoom
and interior flags for a scan take; anything else as command-line arguments),
and **Upload and run**. Files land in `work/_uploads/`, named by their
contents; takes run one at a time, never alongside another run (one from a
terminal waits too). Each run shows its stages, how far through the current
one it is (frames written, depth's frames and rate, packing, the camera
odometry and bundle adjustment, the focal sweep and anchors, refine's frame),
its log, and what it has made so far: for a scan take the solve (frames,
inliers, the focal through a zoom take) and the verify sheets, for a depth
take the depth pack, the camera track and the preview video. A run can be
stopped (it keeps what it made), a queued one cancelled, a failed or stopped
one resumed from the stage it ended on, and a published take added to the
open project. Leaving for the page and coming back keeps the project.

Behind it is `backend/utils/pipeline_server.py` (see its README), which the
dev server starts the first time the page asks. A take it starts runs in its
own session, so it outlives the dev server.

Every run of `pipeline.py` or `depth_take.py`, however it was started, is
recorded in `work/_runs/` and shows on the page, with its output in
`work/_runs/<run>.log`.

`batch.py` runs a list of takes, scan or depth, one after another, and the
page shows the whole queue:

```
../venv/bin/python batch.py jobs.json   # resumable; --retry, --redo NAME
```

A jobs file is a JSON list of `{"name", "kind": "scan" | "depth", "video",
"glb", "args": [...], "only": "..."}` (kind defaults to scan; a depth take
has no glb). `work/_batch/status.json` remembers which finished.

## Object mattes (roto)

A matte says, frame by frame, where a real object is in the footage, so the
compositor can keep it in front of whatever is placed "in front of the video"
(a **holdout**), or hold a window's cut or effects to inside or outside it.
They are made in the compositor itself - Scene panel, **Roto mode** - with
Meta's [SAM 2](https://github.com/facebookresearch/sam2) video predictor
(Apache 2.0) running on this machine.

**Making one.** In Roto mode the take holds on a frame. Add an object, then on
the footage: click to include, alt-click (or right-click) to exclude, drag on
empty footage for a box, drag a click to move it, right-click a click to take
it away. The mask comes back as you click. **Whole take** tracks the object
from its first clicked frame to the end and back to the start; scrub (`,` and
`.`) to a frame it got wrong and click again there - that frame becomes a
keyframe the model is held to - then track again (whole take, or only
forwards or backwards from here). Where clicks are not enough, the **Brush**
and **Eraser** paint the mask on that frame; paint always wins over the model
and is reapplied whenever the object is re-tracked. **Write mattes** encodes
every object.

Everything you do is saved as you do it, to `roto/<take>.json` (committed:
clicks, boxes, brush strokes, names). What the model made of it - an 8-bit
mask per object per frame - is in `work/<take>/roto/` (not committed). A
written matte is:

- `public/mv/<take>/<take>_matte_<object>_<stamp>.mp4` and `..._rev.mp4`:
  grayscale H.264 at the footage's size, frame count and rate, a keyframe
  every 15 frames like the footage, the reverse for ping-pong. Each frame is
  the mask averaged with its neighbours (Smooth, +/-1 frame by default, which
  is what stops an edge shimmering), firmed back up (Choke moves the edge in
  or out), the brush strokes painted over, then feathered (1.5 px).
- an entry in `src/data/mattes.json`, which the build bundles: the tool finds
  a take's mattes there, so the published site needs no server.

Files under `public/` are never rewritten in place: the dev server reloads
the page whenever one *changes* (it ignores new and deleted files), which
would throw away the session. So a matte is encoded under `work/`, renamed
into `public/` complete under a new stamp, and the old one deleted - and the
session JSON lives here rather than beside the take.

**The server.** `roto_server.py` keeps the model and one take's tracking
state loaded on `127.0.0.1:8765`. The dev server (`src/setupProxy.js`)
forwards `/__scan-compositor/roto/*` to it and starts it the first time Roto
mode asks, logging to `roto_server.log`; it goes down with `npm start`. To
run it yourself (another model, or to watch it):

```
../venv/bin/python roto_server.py --model small
```

Checkpoints are fetched into `checkpoints/` (gitignored) on first use.
Measured on an M1 Pro (MPS), per frame of tracking, one object:

| Model | float16 | float32 |
| --- | --- | --- |
| `base_plus` (default) | 1.0-1.1 s | 1.3-1.5 s |
| `small` | 0.72 s | |
| `tiny` | 0.6-0.68 s | |

So a 300-frame take tracks in about five minutes on base-plus, which is
worth it for hair and hands. A click costs about 0.6 s on a frame the model
has not seen (the image encoder) and 0.05 s after that. The small models are
not much faster because the floor is SAM 2's memory attention, not its
encoder. Only the object being worked on is tracked, so fixing one does not
re-run the others.

SAM 2's own frame loader would hold the whole take as float32 at 1024x1024
(12 MB a frame); the server reads frames off disk as the model asks for them
instead. After a restart, the model has forgotten every mask it made, and a
correction click means nothing without the mask it corrects; so a frame the
model has no mask for is seeded with the one on disk before new clicks are
applied, and they refine that, as they did originally.

**Without the tool.** The `roto` stage writes the mattes from the session:

```
../venv/bin/python pipeline.py --name popeyes --only roto
../venv/bin/python pipeline.py --name popeyes --only roto --repropagate
```

It reuses the masks in `work/` when every object has one on every frame,
and otherwise (or with `--repropagate`, e.g. on a fresh clone) re-runs SAM 2
from the session: each tracking pass as it was run in the tool (whole take,
or forwards or backwards from a frame, and as far as it got before being
stopped), with the clicks made before it put in first, one at a time in the
order they were made. Both orders matter: whether a frame had been tracked
when it was clicked decides whether SAM 2 reads the click as a new object or
a correction, and each click refines the mask the one before it gave. On
onetwo, one whole-take pass per round with each frame's clicks sent at once
gave masks a third smaller mid-take; replayed as made, every sampled frame
matches the tool's to three decimals. Brush strokes are painted on top as
always.

**In the compositor.** A take's mattes are decoded frame by frame in step
with the footage (WebCodecs, the reversed copy while ping-ponging), in the
preview as in an export. Holdouts are on per matte by default and listed
under Roto in the Scene panel; a window's panel has *Hold to a matte*, inside
or outside.

## Depth takes (no scan)

Sometimes a scan is not feasible: the subject moves, it is gone by the time
you could scan it, or it is a person. `depth_take.py` makes a take from the
video alone, with depth for every frame in place of a scan:

```
../venv/bin/python depth_take.py --video ~/Downloads/thing.MOV [--focal 1536]
../venv/bin/python depth_take.py --name thing --only export,track,publish --focal 1500
```

| Stage | What it does |
| --- | --- |
| `frames` | ffmpeg splits the video into JPEGs, as for a scan take |
| `depth` | Video Depth Anything over every frame -> `work/<take>/depth/raw.npy` |
| `export` | the footage and its reverse (as a scan take's) and the depth pack |
| `track` | the camera, solved from the footage and the depth (`depth_track.py`) -> `track.json`; `--still` keeps it at the origin |
| `verify` | `work/<take>/depth/preview.mp4` (footage beside colour-mapped depth), one frame as `points_<n>.ply`, and six frames' points where the track puts them as `points_world.ply` (one scene if the solve holds) |
| `publish` | into `public/mv/<take>/`, listed in the manifest with `"kind": "depth"` |

**Why this model.** Per-frame monocular depth (Depth Anything V2, MiDaS)
flickers: every frame guesses its own scale, and a still wall breathes.
[Video Depth Anything](https://github.com/DepthAnything/Video-Depth-Anything)
adds temporal attention to Depth Anything V2's decoder, so the model looks at
32 frames at once. It runs over the take in overlapping windows, and every
window also sees the take's first frame and some of the previous window's
frames, so depth agrees across the whole take, not just within a window. The
repo pins torch 2.1, xFormers and decord, so `vda/` holds a slim copy that
runs here (MPS, fp16) and matches upstream's output to 2e-6. See
`vda/README.md`. The default is the **metric Small** model
(Apache-2.0, like the code): depth in metres, which is what turning pixels
into points needs. `--relative` gives the relative model's disparity, which
is finer but has no scale. `--encoder vitb|vitl` have 4x and 13x the
parameters and score better in upstream's benchmarks; they are slower
(not measured here), and their weights are CC-BY-NC-4.0.

**How good it is.** Checked on Kickass, whose scan and solve give true depth
for every pixel: the metric depth is within 2.5% of the true scale over the
take, and the shape is within 2% after scale wherever the scan covers the
frame. The scale wanders slowly, +/-4% over a few hundred frames, but
smoothly (0.4% a frame). Fitting each window's scale to the frames it shares
with the last (as the relative model's scale and shift are fitted) was tried:
it halves the typical wander, but pulls the scale off where the view has
moved far from the first frame and puts a visible step at each seam, so
upstream's no-fit stands. The output is depth along the optical axis, not
range (the error does not grow towards the frame's edges). The Small model
runs at 3.7 frames a second on an M1 Pro.

**The camera.** It moves as the real one did, and the points stay where they
are in the world. `depth_track.py` is RGB-D visual odometry: corners are
tracked through the footage with optical flow (forward-backward checked),
each placed in the world by the depth where it is first seen, and every
frame is solved by PnP against them and held to its own depth as well
(reprojection alone barely pins how far the camera moves along its view
when the scene is tens of metres off). New corners come as old ones are
lost, and a bundle adjustment over the take then moves every pose and point
together against every observation, image position and depth both, which
takes out the chain's drift. On Antenna (483 frames, a 12 m walk past a
satellite dish): all frames solve, reprojection 0.29 px rms, and the
points the camera has tracked longest sit within 2-2.5% of where each
frame's depth puts them (6-7% before the adjustment, with a bias). About
three minutes, most of it the adjustment (`--no-bundle` skips it in the
CLI). The model's metric scale held to 1-3% over the take, so no
per-frame scale is applied: correcting it frame by frame did not help, and
feeding the correction into new points compounded to 1.5x. The world is
the first frame's camera, levelled (up is the direction most nearly square
to every camera's right-hand side), with its centre at the origin; the
track is in the scan takes' format, so the compositor's camera code reads
it as it is. Relative depth has no scale to solve in and stands still, as
does `--still`. The model does not know the lens: `--focal` gives it in
footage pixels, otherwise 0.8x the long side (a phone main camera) is
assumed and flagged in `depth.json`. The solve uses the lens, so a new
`--focal` needs `export,track` again. The compositor's focal scale changes
the camera and the unprojection together; it doesn't re-solve, so a large
change bends the camera path a little.

**The pack.** `depth.bin` holds every frame at the network's resolution (686x518
for 4:3, 924x518 for 16:9), and `depth.json` describes it: frame offsets,
quantisation, intrinsics, per-frame min/median/max and the take's range. Depth
is 16-bit log depth over the take's own full range, so no value is clipped
and a step is 0.1% of the distance everywhere. That is about the model's own
resolution (it computes in fp16) and half the spacing of neighbouring points,
so it never shows as terracing. A finer step stores fp16's noise: 1e-4 made
Kickass's pack 1.6x the size. Each frame is coded on its own (JPEG-LS's
median predictor, zigzag residuals in two byte planes, deflate), so any frame
decodes alone: `fflate`'s `unzlibSync` (three.js ships it) then one pass,
about 10 ms for a 924x518 frame in JS, bit-exact with `depth.py`'s decoder.
Size depends on how much edge the scene has: 89 kB a frame on Kickass (a
sign and a wall, 49 MB for 551 frames), 310 kB on Rosedale (bare branches
against the sky, 121 MB for 390). Halving the resolution would cut that to a
third, but it would lose exactly those branches. Like the footage, the pack
is gitignored (a pack can pass GitHub's 100 MB file limit); `--only export`
rebuilds it from `work/<take>/depth/raw.npy`, or `--only frames,depth,export`
rebuilds it from the video.

**In the compositor.** Add media > Depth take lists them (scan takes are
under Add media > Take). A depth take's scene has a Take, the Footage, a
**Depth map** (the depth through a colour map, over the footage: range,
scale, repeats, a pulse band travelling through the depth, edge light; all
linkable to controllers) and **Points** (every pixel of the depth grid at its
depth, coloured from the footage, or by depth; with everything scan points
have: the spectrum pulse, flow, wisps, emission). Each frame's points are
unprojected through that frame's solved camera into the world, so the scene
stays put and the camera moves through it (the camera holds each frame's
pose, stepping with the footage, so the points always sit on it). The
Take's lens (focal scale) changes the camera and the unprojection together; "Hide behind the depth" hides placed objects behind the real
scene, and the sun's shadows land on it, both through the depth as a mesh.
Depth is decoded in a worker, a few frames ahead of playback, and an export
waits for each frame's.

Unprojecting, as the compositor does: grid pixel (x, y) of W x H has its
centre at u = (x + 0.5) / W * width, v = (y + 0.5) / H * height in footage
pixels, and at depth z lies at ((u - cx) / fx * z, -(v - cy) / fy * z, -z)
in three.js axes.

## The SfM path

`sfm.py` and `align.py` implement the COLMAP route and its registration step.
Nothing in the pipeline calls them, and they are no use on footage like this,
but they are the better tool if you ever shoot a **proper orbit** — walking all
the way around the object — since a real reconstruction beats single-view PnP
on accuracy. `align.py` carries the result into the mesh's frame by trimmed,
colour-ranked ICP seeded from where the camera axes converge. Delete both if you
would rather not maintain them.

## Layout

```
localize.py      model-based solver -> sfm.json, alignment.json
refine.py        optical-flow refinement of sfm.json (solve kept as sfm_solve.json)
render.py        offscreen textured renderer (world position per pixel)
verify.py        draws a solve back over its footage
decimate.py      low-poly copies (coarse/medium/fine) for the wireframe
export_track.py  convention/frame conversion -> track.json, <name>.mp4
roto.py          object mattes: SAM 2 driving, masks, matte encoding (--only roto)
roto_server.py   the compositor's Roto mode back end (started by npm start)
roto/<name>.json a take's roto session: objects, clicks, brush strokes
pipeline.py      orchestrator
batch.py         runs a list of takes (scan or depth) one after another
../utils/        run records and the Pipeline page's back end (pipeline_server.py)
depth_take.py    orchestrator for a take with no scan: per-frame depth instead
depth.py         Video Depth Anything over a take -> raw.npy, the depth pack, a preview
vda/             Video Depth Anything, vendored and trimmed (see vda/README.md)
sfm.py/align.py  the unused SfM route; see above
work/<name>/     frames and intermediates, roto masks (gitignored)
checkpoints/     SAM 2 and Video Depth Anything weights (gitignored, fetched on first use)
assets/          working copies of the GLBs, clouds and wireframe meshes
```

## Shooting for better results

If you can, **walk around the object** while filming. That gives real parallax,
which makes the solve far more accurate and opens up the SfM path. Failing that,
the single most useful thing is to keep the object large and sharp in frame —
the solve's accuracy is set by how well the keyframe matches the scan.
