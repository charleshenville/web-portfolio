# Compositor

Replaces the Scan Compositor, the Audio Visualizer and the Track Editor.

```
model/      plain data and pure functions, no three.js, no React
  schema.js       object types, their parameters and inspector layout
  controllers.js  kick / band / LFO / keyframes / switch, evaluated at a time;
                  a logic's inputs are switches in a state or any number signal
                  compared (> ≥ < ≤ = ≠), the music reaching it on lookup.ctx
  maps.js         link maps (normal, inverted, ease…) and new-link defaults
  resolve.js      an object's parameters at a time, links applied
  expr.js         the maths language: x(t) = cos θ t, P_2.x, {{ω_1}} in text
  spline.js       interpolating splines of degree 1-5, C^(k-1) at every point
  globals.js      variables (project.variables) and splines, valued at a frame;
                  a text variable's words fill their own {{…}} (values, other
                  text variables), a loop back to itself showing ?
  acoustics.js    a sound's features (STFT, once per sound) and a Sound spline's keypoints from them
  curvePresets.js ready-made equations (the Curve's shapes among them)
  splineLabels.js a spline's points as child objects (marker + LaTeX label), kept in step with its points
  stageCopy.js    copying clips; a 3D stage's clip copies its whole stage as a new one
  timeline.js     clips, source time (hold / loop / ping-pong), the program at t
  stack.js        the Layers: the video tracks, 2D objects and effects over the 3D picture, in one order
  project.js      the project document, scenes, file format
  cuts.js         auto-cut: filling a Switch from kicks or a tempo grid
  tempo.js        the project's tempo, which every tempo field follows until given its own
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
  curveObject.js  Equations and Splines: ribbon lines, instanced or wire points
  wisps.js        ribbons streaming off a point cloud (flow, drift, splash, gather), traced in the shader
  particleFlow.js a cloud's points moved as particles (splash, drag toward flow + drift, gather), traced in the shader
  flowField.js    the curled-wave flow field both of those move through
  textObject.js   text in the scene or over the frame, plain or LaTeX
  pictures.js     Image objects' pictures: PNG/JPEG/WebP, and GIFs decoded frame by frame (played on the timeline)
  meters.js       Visualizers drawn flat on text's patch: spectrum, spectrogram, waveform, oscilloscope,
                  levels, loudness, stereo field. Each frame is worked out from the music buffer at the
                  playhead (release and peak hold from the frames before), never carried over, so an
                  export draws what the preview does
  shapeObject.js  shapes (cube, sphere…): a real object, or an invisible stand-in that hides what's behind it like the scan
  manifoldAdapter.js a Manifold (components/manifolds): the tool's object placed and spun; it reflects its own sky or
                  the scene (a cube capture of the scan's unlit copy and the 3D in front); its points edited as corners
  linesFx.js      Lines & fill (the tool's EdgeFx): the 3D as a G-buffer (normals, depth, coverage), for the Lines
                  effect over the picture and for a Manifold's lines on itself alone
  latex.js        MathJax, loaded on first use (mathjax.js), drawn as paths
  media.js        media links, audio mix + analysis, <video> pool
  transport.js    the clock (the audio hardware's while sound plays)
  exporter.js     offline frame-exact MP4 export (WebCodecs), and stills: one frame as a PNG,
                  previewed and scrubbed in the Export dialog, as large as the browser will draw
                  (Chrome caps a WebGL canvas near 33 megapixels, so the sizes offered stop there)
  lensFx.js       grain, lens flare, lens distortion, chromatic aberration, motion blur passes
  pointCover.js   what stands in front of the points for their glow: the 3D nearer than the points
                  around each pixel (and the real scene, for points at depth), and the 2D laid so far
  cutout.js       depth-only and G-buffer passes keep text's and pictures' cut-outs (only the letters hide)
ui/         React: Sidebar (outliner) + Inspector, Timeline, Params (link menu),
            Maths (expression fields, spline points, variables), SoundSpline (its sound and keypoints),
            ManifoldPanel (a Manifold's look from a Manifolds preset, and its points),
            MeshEdit (the Scan mesh's Edit mesh panel), GradePanel (the colour grade, wherever one is)
```

Rules of the road:

- Every parameter is a plain value on its object; a controller link
  (`object.links[key]`) overrides it at render time. Nothing writes modulated
  values back into the project.
- Controllers are pure functions of timeline time and the music analysis, so
  the preview and an export agree frame for frame.
- At any time the topmost visible 3D clip (take or stage) is the base; plain
  video clips above it are flat layers. Each take has its own scene in its own
  scan frame. A depth take's scene (scene.kind 'depth') has no scan: its Depth
  points and Depth map come from per-frame depth. Its track is solved from
  the footage and depth (backend/vidtrack/depth_track.py), so each frame's
  points go into the world through that frame's camera, and the camera,
  held at each frame's pose, moves through them.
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
  the mattes as its Mattes setting says); an effect works on everything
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
