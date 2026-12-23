# Fractalizer

Trees grown from a start node (tree, burst, circuit, lightning), drawn as
solid tubes, wireframe, lines, glass or emissive voxels, evolving as their
depth grows, with platonic solids, numbers and tracked boxes at their
sites. `/vfx/fractalizer`. The scene, shell and export are `studio/`.

```
params.js              every parameter (compositor format); growAt(p, t)
looks.js               built-in looks
Fractalizer.js         the tool: StudioTool with the Fractalizer's parameters, looks and object
model/                 plain functions, no three, no React (node-testable)
  tree.js                the tree: nodes and branches, breadth first; sites; sway
  palette.js             the colour scheme (mirrors treeShader's treeS / treePal)
engine/                three.js, no React
  treeShader.js          growth, sway, scheme and glow in GLSL; patchTree for three's materials
  FatLines.js            lines of a width in pixels (instanced quads), grown in the shader
  glyphs.js              the glyph atlas (seven-segment and dot matrix drawn, any CSS font) and 3D text
                         (outline, backing, spacing, width, turn, align, offsets across / up / out)
  blossom.js             a blossom's petals (surface, mesh, outline) and how they sit as it opens
  TreeObject.js          the object: geometry per branch mode, leaves, text, boxes, glow lights
```

- **Growth.** `grow` (Max depth) is any fraction of a level: a branch into a
  node at depth d shows `clamp(grow - (d - 1), 0, 1)` of itself. Every
  vertex carries the depth it appears at (aTree.x), so growing is a uniform:
  nothing is rebuilt while it evolves. Tubes taper to a point at the front;
  lines are cut there; voxels pop in. Made to follow a controller.
- **Stable randomness.** A node's randomness is from the seed and its path,
  so more levels or more nodes keep the branches already there.
- **Rebuilds.** Structure (`STRUCT_KEYS`) rebuilds the tree; the branches'
  look rebuilds their geometry; colour, glow, sway and growth never do.
- **Sites.** Growing tips (riding the growth front), ends, or every node
  reached: leaves (platonic solids, a sphere, a dot grid, a blossom; solid,
  wire, both, glass, or glass with a wire whose glow is its own) and text
  (random, ticking, depth, index, distance, children, or a template; facing
  the camera or set like a sign). What of the leaves glows lights the room
  and the tree (glowLights, at the branches' glow clusters).
- **Blossoms.** Petals in rings about the tree's ends as they are (riding
  each growing end), in their own colour: a bud opening to a blossom with
  the tree's growth (Max depth over its levels, From to To) or as each
  branch finishes. On voxel branches they are voxels on the same grid, made
  again as the growth changes (aBloom marks petals and middles, for their
  colours; the sway is the shader's), in an order of their own so a cap
  thins them evenly.
- **Voxels** are solid or glass; flagged `userData.solid` (as the leaves),
  so a host's points-only glow leaves them out.
- **Boxes.** Subtrees from a level down (nested), leaves or nodes, bounded
  as far as they have grown; 3D wire boxes (with a fill) or 2D boxes /
  corners over the frame (the 2D overlay, as the Blob Tracker draws them),
  labelled (the Blob Tracker's label settings, templates with the box's
  volume and its net volume: the branches grown and leaves inside it) and
  linked parent to child.
- **Glow.** Emission is the scheme's colours; the room is lit by a few
  lights at k-means clusters of where the glow is, as much of each as has
  grown.

In the compositor it is the Fractal tree object (`fractalTree`): these
groups (less the room's glow lights: its Emission lights the scene there),
Reflections and Casts a shadow, placed by compositor/engine/studioAdapter.js,
grown from the ground. Link Max depth to a controller and it evolves. Its
G-buffer and depth for the Lines effect and objects at depth grow as it does
(`makeTreeGBuffer`, on the meshes as `userData.passMaterials`); its 2D boxes
and labels are a canvas over the frame. A Fractalizer preset loads onto it
from its panel (`presetToObjectParams`).
