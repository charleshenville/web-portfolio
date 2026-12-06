// What an imported model (engine/modelObject.js) can be, and how it can look.
// Plain data, so the schema and the UI can take it without the loaders.

/** The model files it opens. */
export const MODEL_EXT = /\.(glb|gltf|fbx|obj|stl|ply|usdz|dae|3mf|3ds)$/i;
/** Files a model may refer to (uploaded alongside it). */
export const MODEL_SIDE_EXT = /\.(bin|mtl|png|jpe?g|webp|gif|bmp|tga|tiff?|dds|ktx2)$/i;
export const MODEL_ACCEPT = '.glb,.gltf,.fbx,.obj,.stl,.ply,.usdz,.dae,.3mf,.3ds,.bin,.mtl,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tga,.tif,.tiff,.dds,.ktx2';
export const MODEL_LOOKS = [['own', 'Its own materials'], ['lit', 'Lit by the sun, one colour'], ['flat', 'Flat colour'], ['normal', 'Normals'], ['glass', 'Glass']];

/** An upload's file name (its id is `upload:name|size`). */
export const uploadName = (id) => String(id || '').replace(/^upload:/, '').split('|')[0];
