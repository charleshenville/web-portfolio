# Bulbs

Fractal blobs, ray-marched: noise in four dimensions, metaballs,
Mandelbulbs, Julias (quaternion or bulb), Mandelboxes, folded IFS (Menger,
Sierpiński, octahedral) and gyroids, in a lit surface, liquid glass or
light. `/vfx/bulbs`. The scene, shell and export are `studio/`.

```
params.js            every parameter (compositor format); the panel is drawn from it
looks.js             built-in looks
Bulbs.js             the tool: StudioTool with Bulbs' parameters, looks and object
engine/shader.js     the field (one variant per mode, by defines), the march, shading
engine/BulbObject.js the object: uniforms from (params, t), the proxy box, its shadow
```

- **In the scene.** The field is marched inside a proxy box (back faces, so
  the camera can be inside it) and writes its own depth, so it crosses the
  room correctly; its shadow is the same march from the key light
  (`customDepthMaterial`, packed depth).
- **Glass.** Refracted in at the surface, marched through the field to
  where it comes out, refracted out three times (red, green, blue by
  slightly different indices: Fringe), and read off the frame behind
  (`studio` glass pass) or the environment; tinted by the distance travelled.
- **Motion.** Pure in (params, t): waves, turns and circles are whole
  cycles a loop (seamless). w scrolls (never repeats), swings (seamless) or
  holds still for a controller.
- **Fractal units.** The field lives in a sphere of radius `uBound` (per
  mode, grown by deformation), `size` object units each. The Mandelbox is
  fitted so its half-size is 1.

In the compositor it is the Bulb object (`bulb`): these groups (less the
room's glow lights: its Emission lights the scene there) and Reflections
(its own sky or the scene captured around it), placed by
compositor/engine/studioAdapter.js. Its G-buffer and depth for the Lines
effect and objects at depth are the same march (`GBUFFER_FRAG`, on the mesh
as `userData.passMaterials`). A Bulbs preset loads onto it from its panel
(`presetToObjectParams`).
