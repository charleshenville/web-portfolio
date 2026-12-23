# Studio

The scene the fractal tools (Bulbs, Fractalizer) draw into, and the shell
they share. A tool brings its parameters, its looks and its object; this is
everything else.

```
params.js        the stage's parameters (frame, backdrop, environment, light, camera, post),
                 Transform and Spin, and the helpers the tools' params use (compositor format)
Stage.js         the renderer: scene → glass over a copy of it → bloom → display → gizmo
backdrop.js      the white room (a rounded box, Blender's monkey on a plinth), or a model of
                 your own centred on the origin; both moved by bdPos*, bdRotY, bdScale
environment.js   what everything reflects: the backdrop captured from the object, the studio,
                 a sky, or an HDRI (.hdr / .exr / picture); the sphere behind everything
bloom.js         dual-filter bloom (13-tap down, tent up)
meshGlass.js     glass for meshes: the frame refracted per channel (fringe), frosted, tinted
glsl.js          simplex / value / cell noise, and the defines for reading a PMREM by hand
exporter.js      PNG at any scale, MP4 offline (lib/mp4Writer)
presets.js       save / open through the dev server (<tool>-presets/, gitignored), or files
StudioTool.js    the shell: panel, transport, looks, presets, undo, gizmo, uploads, export
```

A tool object (see Stage.js) is adapter-shaped, as the compositor's are:
`{ object, sync(p, t, ctx), setEnv, glowLights, hasGlass, drawOverlay, dispose }`.
The stage places `object` under its root (Transform and Spin), so the same
object can be placed in the compositor.

- **Glow on the room.** Emissive parts list a few lights (`glowLights`,
  object space); the stage keeps a fixed pool of point lights (so no
  material recompiles as they come and go), scaled by Glow spill.
- **Environment 'room'.** Captured with the object hidden and the world
  shifted so the object is at the origin; redone when anything it shows
  changes (at most every 120 ms in the preview, every change in exports).
- **Glass.** Layer `GLASS_LAYER`, drawn after a mipmapped copy of the frame
  (`shared.tBg`); shared uniforms also carry the key light and fill for
  hand-written shaders.
- **Gizmo.** TransformControls on a stand-in; its moves become parameter
  patches (`handlePatch`), so they undo and save like any change. G toggles,
  W / E / R move / turn / scale, B switches object / backdrop.
