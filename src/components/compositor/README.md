# Compositor

Replaces the Scan Compositor, the Audio Visualizer and the Track Editor.

```
model/      plain data and pure functions, no three.js, no React
  schema.js       object types, their parameters and inspector layout
  controllers.js  kick / band / LFO / keyframes / switch, evaluated at a time;
                  a logic's inputs are switches in a state or any number signal
                  compared (> ≥ < ≤ = ≠), the music reaching it on lookup.ctx.
                  A link to a Switch (and a logic's or expression's input on one)
                  is on in one state or several (`state`, and `states` when more:
                  statesOf / withStates), picked in its menu
  maps.js         link maps (normal, inverted, ease…) and new-link defaults
  resolve.js      an object's parameters at a time, links applied
  expr.js         the maths language: x(t) = cos θ t, P_2.x, {{ω_1}} in text
  spline.js       interpolating splines of degree 1-5, C^(k-1) at every point
  globals.js      variables (project.variables) and splines, valued at a frame;
                  a text variable's words fill their own {{…}} (values, other
                  text variables), a loop back to itself showing ?
  acoustics.js    a sound's features (STFT, once per sound) and a Sound spline's keypoints from them
  script.js       scripts' language: a small Python (if/elif/else, assignment, f-strings, slices,
                  builtins, math; no loops or functions), lexed losslessly so the editor colours what runs
  scripts.js      script overrides (project.scripts): run once a frame after links (resolve.js's
                  scriptRun), their writes winning; what names mean (objects, tracks and controllers
                  by script id: `sid`, else their own id; variables by symbol, γ_0, or spelled, gamma_0;
                  time, frame, beat…);
                  script ids kept unique (a copy's becomes name_2) and renamed in scripts on request
  curvePresets.js ready-made equations (the Curve's shapes among them)
  splineLabels.js a spline's points as child objects (marker + LaTeX label), kept in step with its points
  stageCopy.js    copying clips; a 3D stage's clip copies its whole stage as a new one
  breakdown.js    sample breakdowns: originals (rows), the resample, its clip and matches; what of
                  each original it plays (usesOf), what is playing at a time, what is lit
  controllerGroups.js named groups the controllers' lanes and outliner rows fold under
                  (project.controllerGroups, a controller's `group`); open or folded is UI state
  controllerCopy.js copying controllers: the paste is the same controller (inputs and all) linked
                  to nothing yet; into another project, what its inputs read comes along
  timeline.js     clips, source time (hold / loop / ping-pong), the program at t; semitones
                  (a clip or a whole track: speed and pitch together, retimeClips stretching
                  each to play the same source and moving the later ones along)
  stack.js        the Layers: the video tracks, 2D objects and effects over the 3D picture, in one order
  project.js      the project document, scenes, file format
  cuts.js         auto-cut: filling a Switch from kicks or a tempo grid
  tempo.js        the project's tempo, which every tempo field follows until given its own
  grid.js         the timeline's tempo grid (project.grid): bars and beats at the project's tempo
                  from a first downbeat set to the hundredth of a millisecond (a render's leading
                  silence), its lines in a range, snapping at a division (bar … 1/64, triplets) for
                  what's chosen to snap (clips, keys, cuts, the playhead), bar.beat.sixteenth
  meshEdits.js    a scan's mesh edits (holes filled, faces cut, vertices moved) as a patch on its triangles
  storage.js      save / open (dev server → compositor-projects/, or files)
engine/     three.js and media, no React
  Engine.js       renderer, scenes, cameras, modes, gizmo, compositing passes
  takeRig.js      a take's scan (mesh / points / wireframe) and its solve
  depthRig.js     a depth take's (no scan; backend/vidtrack/depth_take.py): its pixels as points at
                  their depth, in the world through each frame's solved camera; the depth as a
                  mesh (hide behind it, shadows on it); the map's texture
  depthMapLayer.js a depth take's Depth map: its depth through a colour map, over the footage
  depthPack.js    a depth take's depth.bin, decoded frame by frame in a worker (depthPack.worker.js)
  depthCodec.js   the pack's format (bit-exact with backend/vidtrack/depth.py); depthPalettes.js its colour maps
  meshEditor.js   mesh edit mode: picking, the overlay and the tools that fill a scan's holes
  adapters.js     placed objects wrapping lib/ (protagonist, sackboy, the headphone cat, props…)
  sleepZs.js      the headphone cat's Sleep Z's: letters (any font, colour) floating up off his head in an S,
                  shrinking away as they climb, placed from the timeline's time, drawn after the rest of the see-through 3D (a
                  model's leaves can't lay over them where they are in front). His Sleep pose lies him on his
                  stomach, head turned and laid on his paws; Rest on the floor (Motion) lowers him until his lowest point,
                  headphones and all, is on it
  curveObject.js  Equations and Splines: ribbon lines, instanced or wire points
  wisps.js        ribbons streaming off a point cloud (flow, drift, splash, gather), traced in the shader
  particleFlow.js a cloud's points moved as particles (splash, drag toward flow + drift, gather), traced in the shader
  flowField.js    the curled-wave flow field both of those move through
  textObject.js   text in the scene or over the frame, plain or LaTeX
                  (a Visualizer in the scene can be extruded: its drawing stacked in slices, as many as
                  its depth covers pixels on screen, the ends in its colours and the sides darker)
  pictures.js     Image objects' pictures: PNG/JPEG/WebP, and GIFs decoded frame by frame (played on the timeline)
  breakdownAudio.js a sample breakdown's files decoded (and which are missing here), what it plays,
                  waveform peaks
  breakdownDraw.js the Visualizer's Sample breakdown: a row per original, the sampled parts lit, playheads
  meters.js       Visualizers drawn flat on text's patch: spectrum, spectrogram, waveform, oscilloscope,
                  levels, loudness, stereo field. Each frame is worked out from the music buffer at the
                  playhead (release and peak hold from the frames before), never carried over, so an
                  export draws what the preview does
  shapeObject.js  shapes (cube, sphere…): a real object, or an invisible stand-in that hides what's behind it like the scan
  modelObject.js  Model: your own 3D model (GLB / glTF, FBX, OBJ + .mtl, STL, PLY, USDZ, DAE, 3MF, 3DS), uploaded and
                  kept in this browser, the files it refers to found by name among those uploaded with it; sized
                  and stood on the origin, its own materials or a look (lit, flat, normals, glass), its animation on
                  the timeline's clock. Add one to a scene (Add → 3D model…), or import one as a stage of its own
                  (Add media → 3D model as its own stage, or Import, or drop the file). modelFormats.js: its formats
  manifoldAdapter.js a Manifold (components/manifolds): the tool's object placed and spun; it reflects its own sky or
                  the scene (a cube capture of the scan's unlit copy and the 3D in front); its points edited as corners
  linesFx.js      Lines & fill (the tool's EdgeFx): the 3D as a G-buffer (normals, depth, coverage), for the Lines
                  effect over the picture and for a Manifold's lines on itself alone
  latex.js        MathJax, loaded on first use (mathjax.js), drawn as paths
  backdrop.js     a take's or stage's Background as a world: a Manifolds sky (sky, studio, bands, room) or a 360°
                  picture or HDRI (.hdr), drawn first through the program camera's turn and lens (never nearer
                  than anything); optionally the scene's environment, lighting and reflected in shiny objects
                  and a cube map of it that Manifolds reflecting the scene see behind it. The Background grade
                  (the one colour grade, on the Take or Stage) grades every material it draws with (past white
                  kept: graded at white, scaled back), so it shows, lights and is reflected graded
  glass.js        Glass: shapes (Shading: Glass) and text, pictures and visualizers in the scene (their drawing's
                  outline the shape, its edges bevelled; extruded, a block). Refraction, Thickness, Fringe
                  (dispersion over six wavelengths), Frost (a mipmapped, ring-tapped blur), Tint, Reflection
                  (Fresnel), Highlights (the sun), all in screen space off a copy of the frame (Engine.drawGlass)
  videoFrame.js   a video track's Crop, Frame and Blend & key: the base track's crop and frame (of the frame as
                  its camera shows it) as a 2D change following the camera's projection (the 3D, footage,
                  mattes and depth map framed together, 2D over the frame left where it is, the backdrop
                  where it no longer covers: Engine.maskBase); a video layer's quad cropped, fitted, placed,
                  keyed (luma / chroma, spill) and soft-edged, then laid with its blend (Engine.drawTracks)
  media.js        media links, audio mix + analysis, <video> pool
  transport.js    the clock (the audio hardware's while sound plays)
  exporter.js     offline frame-exact MP4 export (WebCodecs), and stills: one frame as a PNG,
                  previewed and scrubbed in the Export dialog, as large as the browser will draw
                  (Chrome caps a WebGL canvas near 33 megapixels, so the sizes offered stop there).
                  AAC sound gets an edit list skipping the encoder's 2112-sample lead-in (withEditList;
                  mp4-muxer writes none), or it plays 48 ms behind the picture
  lensFx.js       grain, lens flare, lens distortion, chromatic aberration, motion blur passes. The flare
                  blurs at a size set from the output's width (Blur size widens it), as the glows do
                  (lib/refBloom.js), so its blurs cover the same share of the frame at any drawing size
  pointCover.js   what stands in front of the points for their glow: the 3D nearer than the points
                  around each pixel (and the real scene, for points at depth), and the 2D laid so far
  cutout.js       depth-only and G-buffer passes keep text's and pictures' cut-outs (only the letters hide)
ui/         React: Sidebar (outliner) + Inspector, Timeline (with the tempo grid behind its lanes and
            bar numbers under its seconds, the ruler button turning both off; Alt while dragging
            places off the grid; tracks reordered by dragging their heads, among their own kind,
            the top video track in front), Params (link menu),
            Maths (expression fields, spline points, variables), SoundSpline (its sound and keypoints),
            ManifoldPanel (a Manifold's look from a Manifolds preset, and its points),
            MeshEdit (the Scan mesh's Edit mesh panel), GradePanel (the colour grade, wherever one is),
            BreakdownPanel / BreakdownLanes / useBreakdowns (sample breakdowns: settings, the timeline's
            lanes to tweak matches, making them and running the matcher), SocialOverlay (a phone app's UI
            over the frame while editing), TrackFrameOverlay (a selected video track's picture over the
            frame: drag to move, corners scale with the opposite corner held (alt: about the middle), edges crop with the rest held still, the knob turns),
            Scripts (the Scripts section's rows, the script editor: a textarea over its coloured copy, with
            completion, smart indent and error marks; every object, track and controller's Script id, copied
            with a click, renamed with a dialog offering to change the scripts that use it; the "py" mark on
            a parameter a script sets now),
            FrameTextOverlay (2D text, pictures and visualizers over the frame: Box sizes its box, Stretch
            pulls what it draws, Warp moves each corner). With the toolbar's Snap on, both snap when
            brought near the frame: a move its middle to the frame's middle and its sides to the frame's
            sides (two at once: a corner); a handle its side or corner to the frame's sides and middle lines
```

Rules of the road:

- Every parameter is a plain value on its object; a controller link
  (`object.links[key]`) overrides it at render time. Nothing writes modulated
  values back into the project.
- Controllers are pure functions of timeline time and the music analysis, so
  the preview and an export agree frame for frame.
- In the output's shape the preview canvas draws at the output's own resolution,
  scaled to fit on screen (Engine.fit), and glows and the flare blur at sizes set
  from the output's width, so what pixels and blurs the preview shows are the
  export's.
- A video track's Gain is the level of its clips' own sound (Its own sound on);
  a hidden track is silent unless Sound when hidden is on (media.js mixProject).
  A video track can have its own kick and bands too (its inspector's
  Controllers): they hear its clips' own sound alone, analysed only for the
  video tracks some controller listens to.
- A 2D object (text, picture, visualizer laid over the frame) can be Behind
  the 3D: it leaves the Layers order and is drawn into the scene's
  background (Engine.renderBack), over its colour or world and the video
  tracks under a Transparent one, with the scene's 3D drawn over it.
- Under a scene whose Background is Transparent shows what is on the tracks
  under it, another scene too (Engine.underShown): that scene is drawn first,
  as if it were the base (its camera, footage, mattes, windows, its base
  track's framing, quad trees and sorts, its own 2D), into a picture of its
  own (renderAt with `opts.sub`), laid under the one above as a video track
  would be, with the post effects aimed at its track. The program's effects
  run once, over everything. If it is Transparent too, what is under it shows
  in turn (up to 4 deep). Each scene keeps its own mattes (matteSet) and
  Background world (backdropFor), so two drawn every frame don't thrash one.
- A window can run its own Blob Tracker (its `blob_` settings, made by
  schema.js blobGroups as the effect's are) on the frame behind it, with its
  quad tree: on the window plane (unwarped, as the quad tree's plane) or its
  box on screen; after the quad tree, on its output and in its layout, when
  that is on (Engine.windowQuadTree, windowBlobs). The boxes and labels go
  into an overlay the window's effect pass lays over everything else it does
  (windows.js fxMaterial tBlob). The Blob Tracker effect's own windows don't
  get one.
- A post effect (glow, grade, haze, grain, the lens effects, motion blur) works
  on the whole program or, by its Apply to, one video track: it then runs on
  that track's picture alone as the track is laid (Engine.runTrackPost, in the
  Layers' order), over nothing, and is laid premultiplied with the track's own
  coverage, its light (a glow's) going past it, what it makes of black (a
  lift, grain) kept off where the track isn't. A distortion on a track that
  doesn't fill the frame bends its picture inside its own outline.
- An audio track has two levels: Gain, what is heard and exported, and
  Visualizer gain, what the controllers and visualizers hear (media.js
  mixProject `music`). A kick or band listens to one audio track alone
  (`ctrl.track`; the analysis's `tracks`, each track mixed on its own) or,
  with none, to them all (model/controllers.js musicFor). Each audio track's
  own kick and bands sit in a group of its own (`group.track`, renamed with
  it); a new project's A1 has them, a new audio track offers them (its
  inspector's Controllers), and an older project's loose ones become A1's
  (with several audio tracks, an All audio group's).
- Every colour a controller, a switch's state or a breakdown's row is given
  comes from one palette (model/controllers.js CONTROLLER_COLORS: blues,
  greens, whites, a purple now and then, every one at least 5:1 against the
  dark UI); older projects' are moved onto it as they open (paletteColor).
- At any time the topmost visible 3D clip (take or stage) is the base; plain
  video clips above it are flat layers. Each take has its own scene in its own
  scan frame. A depth take's scene (scene.kind 'depth') has no scan: its Depth
  points and Depth map come from per-frame depth. Its track is solved from
  the footage and depth (backend/vidtrack/depth_track.py), so each frame's
  points go into the world through that frame's camera, and the camera,
  held at each frame's pose, moves through them.
- A video track's Crop and Frame (model/schema.js TRACK_PARAMS,
  engine/videoFrame.js) work on a take or stage under everything as on a
  video over it. Its picture (Picture) is the output's shape, or one of its
  own (the take's footage resolution, or one set on the track): the camera
  films at that shape (camAspect), and it is placed on the output like a
  video, its Background around it. It is cropped, fitted (Its own size: its
  pixels against the output's), scaled, placed, turned, mirrored. Points,
  wisps and lines sized in screen pixels take the picture's size on screen
  (Engine.pictureZoom), as if it were drawn at its own resolution. That is a 2D change of the
  frame's coordinates, put after the program camera's projection once the
  camera is chosen (frameProjection), so the 3D is drawn framed at full
  sharpness; the footage and depth map quads take the same change
  (coverQuad), mattes read through it (matteCropOf: a Matrix3, screen to
  footage), and 2D over the frame, placed by the projection's inverse,
  stays where it is on screen. Where the picture no longer covers the frame
  its Background is laid over it (maskBase). Rotoscoping draws unframed. A
  video over it is framed, keyed and blended on its own quad; one with a
  blend other than Normal is drawn alone and laid as a 2D object is.
- Glass (engine/glass.js) is on a layer of its own (LAYER.GLASS: the
  layer walk puts any node with `userData.glass` there), drawn after the
  rest of the 3D and the mattes (Engine.drawGlass): the frame so far is
  copied (mipmapped), then the glass is drawn into it against its depth,
  each reading the copy where its view comes out. Held off the mattes as
  its Mattes says; it casts no shadow; glass behind glass isn't seen through
  the nearer. It wants the frame in a target, as 2D objects do.
- A take's mattes (its roto'd real objects) and each 3D object: its Mattes
  setting says whether it goes as the take's holdouts do (which stand the
  matted objects in front of all the 3D), is hidden wherever any matte is
  on its own, holdouts or not, the rest of the frame left as it is
  (UNDER_MATTE: drawn last, and the frame without it laid back inside the
  mattes, Engine.withHidden), or is drawn over them (OVER_MATTE: after the
  holdout is laid, and taken off it so glows treat it as in front too).
- A placed object's Layer can also be At depth: through the take's camera it
  is drawn last, in a target of its own, against the depth of the rest of the
  3D and of the real scene (a depth take's untorn depth surface, or a scan's
  depth-only copy), then laid over the frame, so whatever of the real scene
  is nearer, footage included, stays in front of it (Engine.drawAtDepth). The
  frame's own depth is left alone. With a free camera it draws as in front.
  A depth take's Depth map is never under it: the footage without the map is
  laid back wherever it is, so what shows through it is the footage.
- The canvas's shape (Engine.viewAspect): the output's in Preview; a take's
  own resolution's while orbiting or editing it with the free camera (the
  edit view's outputShape puts the output's back); the take's as shot while
  rotoscoping.
- Only what is shown can be picked in the viewport (a hidden model fades
  out but stays in the scene; it still can't be picked). Edit mode's view
  options (toolbar, kept in the browser; Engine.setEditView): look through
  the program camera, footage and all; show hidden objects, drawn and
  pickable as if Visible; camera frustums.
- The Layers (model/stack.js, `project.stack`, bottom first): over the 3D
  picture, the plain video tracks, the 2D objects (text, images and
  visualizers placed in the frame) and the effects, in one order the user
  sets (the outliner's Layers section, drag or ] and [). Engine.runStack lays
  them in turn: a 2D object is drawn alone and laid with its blend (held off
  the mattes as its Mattes setting says, in its Placement: On top ignores
  them, so only the Layers order covers it); an effect works on everything
  below it. Glows and picture effects work in linear light, grade, haze,
  grain and flare on display colour, the lens effects on either; the frame
  is turned between the two only where the next layer wants the other.
  Picking and the 2D boxes follow only the lens distortions under each
  object. Projects without a stack get the old order (2D by their Order,
  the tracks, picture effects, glows, the rest).
- A points-only glow stops where something is in front of the points:
  points the scene hides (at depth: the real scene too) aren't in what
  blooms, and the halo and its light are held off whatever is nearer than
  the points around it, and off the 2D laid under the glow (pointCover.js).
- One colour grade (lib/pictureGrade.js, its parameters in lib/gradeParams.js)
  for the Grade effect, the footage, each video track and every screen (a
  prop's, a window's): the same parameters, shader and panel (ui/GradePanel.js,
  for a schema group with `panel: 'grade'`). Basic (exposure, contrast,
  shadows, highlights, saturation, vibrance...), lift/gamma/gain wheels,
  curves (master, then R, G, B; baked to a row of texels per grade) and
  colour isolation: a hue (picked off the frame with the eyedropper, which
  draws it once with that grade left out, Engine.pickColor), its range and
  softness, the saturation and brightness it needs, then its own hue,
  saturation and exposure and the rest's (a colour splash: the rest at no
  saturation). The key is taken on the colour as it comes in, before the
  grade.
- Objects at depth (Layer: At depth) are behind the real scene only while it
  is in the picture: the footage or a depth take's Depth map shown. With
  neither (a take's Points alone, or nothing), the real-scene occluder is
  left out, and they are behind the points that write depth instead
  (Engine.realShown, realSceneOccluder).
- What a 3D clip films through (`clip.camera`): the take's solve, or a
  Camera object; or, following a Switch (`clip.cameraSwitch`), whichever its
  state picks; or a blend of two (`clip.cameraBlend: { from, to,
  controller }`), as far from `from` (0) to `to` (1) as the controller is
  (a Keyframes controller, made for it, by default). Each end is that camera
  exactly (the solve through its own frustum); between them position lerps,
  rotation slerps and the lens moves as a zoom would (tan of half the field,
  geometrically; a solve's taken at the output's cover). A Camera's Pose from
  can be the take's solve (`params.source: 'solve'`, Add > Solve camera):
  it is then the solve's pose and lens each frame (Engine.solveView, a zoom
  take's per-frame focal included), seen, picked and blended like any camera,
  and its frustum stands in for the solve's.
- Keyframes (model/easing.js): a Keyframes controller's Between keys is the
  transition every stretch takes unless its first key sets its own
  (`key.ease`, right-click the key in the lane): Linear, Ease in / out /
  in-out (quadratic; 'smooth' is the old Smooth), their strong (cubic)
  versions, Cubic bezier (CSS's cubic-bezier(x1, y1, x2, y2): the
  controller's bx1..by2, or the key's own `key.bezier`; y may overshoot,
  the value still held to 0..1) and Hold. keysAt, the lane's curve and a
  Logic's crossings all read the same curve.
- Sample breakdowns (model/breakdown.js): an audio media item with a
  `breakdown`, played by its clip like any sound (so its clip is its
  playhead). A resample and its original(s) make one; its files are kept by
  the dev server in compositor-audio/ (gitignored), so it opens in any
  browser here, and an older one's uploads move there when opened where
  they are; a file missing here is flagged in its panel to be found again.
  The matcher (backend/samples/match.py, run by the dev server, the audio
  sent as PCM) cuts the resample into chops at its silences and onsets and
  finds each in the originals, over a grid of resample (pitch with speed)
  and stretch (time alone) changes, compared only in the frequencies both
  share; a chop counts where it fits the original clearly better than it
  fits the original backwards, the chops prefer the change most agree on,
  and chops that carry on from each other are joined. Matches can then be
  edited (inspector, or the timeline's breakdown lane), and edited ones are
  kept when it runs again. It plays the resample or an original straight;
  the Visualizer's Sample breakdown kind draws it. Its files are decoded
  before an export draws a frame. (Breakdowns once made from FL Studio
  projects are dropped when a project is opened.)
- The phone overlay (ui/SocialOverlay.js, the phone button) is page
  elements over the engine's stage: it is never in a render or a still.
  The safe-zone guide beside it (SafeZoneGuide, the scan button) is the
  same, for all three apps at once: each one's clear area (SAFE) outlined,
  and what any of them covers shaded.
