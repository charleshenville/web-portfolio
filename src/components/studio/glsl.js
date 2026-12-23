// GLSL the studio tools share, and the defines a hand-written shader needs to
// read a PMREM environment (three's own materials get them from the renderer).

/**
 * The defines for `textureCubeUV` (three's cube_uv_reflection_fragment) on a
 * PMREM texture, as WebGLProgram works them out for its own materials.
 */
export function cubeUVDefines(texture) {
    const h = texture?.image?.height;
    if (!h) return null;
    const maxMip = Math.log2(h) - 2;
    return {
        ENVMAP_TYPE_CUBE_UV: '',
        CUBEUV_TEXEL_WIDTH: String(1 / (3 * Math.max(2 ** maxMip, 7 * 16))),
        CUBEUV_TEXEL_HEIGHT: String(1 / h),
        CUBEUV_MAX_MIP: `${maxMip}.0`,
    };
}

/** Point a hand-written material at an environment: its texture uniform and, when the size changed, its defines. */
export function setEnvMap(material, texture, uniform = 'envMap') {
    if (!material.uniforms[uniform]) return;
    material.uniforms[uniform].value = texture;
    const d = cubeUVDefines(texture);
    if (!d) return;
    if (material.defines.CUBEUV_TEXEL_HEIGHT !== d.CUBEUV_TEXEL_HEIGHT) {
        Object.assign(material.defines, d);
        material.needsUpdate = true;
    }
}

/** Equirectangular uv of a direction, as three's own equirect shaders lay it out. */
export const EQUIRECT_GLSL = /* glsl */`
vec2 stEquirectUv(vec3 dir) {
    float u = atan(dir.z, dir.x) * 0.15915494309189535 + 0.5;
    float v = asin(clamp(dir.y, -1.0, 1.0)) * 0.3183098861837907 + 0.5;
    return vec2(u, v);
}
vec3 stRotY(vec3 d, float a) {
    float c = cos(a), s = sin(a);
    return vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
}`;

// Simplex noise in 3 and 4 dimensions: Ian McEwan, Stefan Gustavson and
// Ashima Arts, webgl-noise (MIT licence). Prefixed so nothing clashes with
// three's chunks. Value noise and cells (moving Worley points) beside it.
export const NOISE_GLSL = /* glsl */`
vec4 sn_mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 sn_mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
float sn_mod289(float x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 sn_permute(vec4 x) { return sn_mod289(((x * 34.0) + 10.0) * x); }
float sn_permute(float x) { return sn_mod289(((x * 34.0) + 10.0) * x); }
vec4 sn_tis(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float sn_tis(float r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise3(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = sn_mod289(i);
    vec4 p = sn_permute(sn_permute(sn_permute(
        i.z + vec4(0.0, i1.z, i2.z, 1.0))
        + i.y + vec4(0.0, i1.y, i2.y, 1.0))
        + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = sn_tis(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

vec4 sn_grad4(float j, vec4 ip) {
    const vec4 ones = vec4(1.0, 1.0, 1.0, -1.0);
    vec4 p, s;
    p.xyz = floor(fract(vec3(j) * ip.xyz) * 7.0) * ip.z - 1.0;
    p.w = 1.5 - dot(abs(p.xyz), ones.xyz);
    s = vec4(lessThan(p, vec4(0.0)));
    p.xyz = p.xyz + (s.xyz * 2.0 - 1.0) * s.www;
    return p;
}

float snoise4(vec4 v) {
    const vec4 C = vec4(0.138196601125011, 0.276393202250021, 0.414589803375032, -0.447213595499958);
    vec4 i = floor(v + dot(v, vec4(0.309016994374947451)));
    vec4 x0 = v - i + dot(i, C.xxxx);
    vec4 i0;
    vec3 isX = step(x0.yzw, x0.xxx);
    vec3 isYZ = step(x0.zww, x0.yyz);
    i0.x = isX.x + isX.y + isX.z;
    i0.yzw = 1.0 - isX;
    i0.y += isYZ.x + isYZ.y;
    i0.zw += 1.0 - isYZ.xy;
    i0.z += isYZ.z;
    i0.w += 1.0 - isYZ.z;
    vec4 i3 = clamp(i0, 0.0, 1.0);
    vec4 i2 = clamp(i0 - 1.0, 0.0, 1.0);
    vec4 i1 = clamp(i0 - 2.0, 0.0, 1.0);
    vec4 x1 = x0 - i1 + C.xxxx;
    vec4 x2 = x0 - i2 + C.yyyy;
    vec4 x3 = x0 - i3 + C.zzzz;
    vec4 x4 = x0 + C.wwww;
    i = sn_mod289(i);
    float j0 = sn_permute(sn_permute(sn_permute(sn_permute(i.w) + i.z) + i.y) + i.x);
    vec4 j1 = sn_permute(sn_permute(sn_permute(sn_permute(
        i.w + vec4(i1.w, i2.w, i3.w, 1.0))
        + i.z + vec4(i1.z, i2.z, i3.z, 1.0))
        + i.y + vec4(i1.y, i2.y, i3.y, 1.0))
        + i.x + vec4(i1.x, i2.x, i3.x, 1.0));
    vec4 ip = vec4(1.0 / 294.0, 1.0 / 49.0, 1.0 / 7.0, 0.0);
    vec4 p0 = sn_grad4(j0, ip);
    vec4 p1 = sn_grad4(j1.x, ip);
    vec4 p2 = sn_grad4(j1.y, ip);
    vec4 p3 = sn_grad4(j1.z, ip);
    vec4 p4 = sn_grad4(j1.w, ip);
    vec4 norm = sn_tis(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    p4 *= sn_tis(dot(p4, p4));
    vec3 m0 = max(0.6 - vec3(dot(x0, x0), dot(x1, x1), dot(x2, x2)), 0.0);
    vec2 m1 = max(0.6 - vec2(dot(x3, x3), dot(x4, x4)), 0.0);
    m0 = m0 * m0;
    m1 = m1 * m1;
    return 49.0 * (dot(m0 * m0, vec3(dot(p0, x0), dot(p1, x1), dot(p2, x2)))
        + dot(m1 * m1, vec2(dot(p3, x3), dot(p4, x4))));
}

float sn_h4(vec4 p) {
    p = fract(p * vec4(0.1031, 0.1030, 0.0973, 0.1099));
    p += dot(p, p.wzxy + 33.33);
    return fract((p.x + p.y) * (p.z + p.w));
}
float sn_v3(vec4 i, vec3 f) {
    float a = mix(sn_h4(i), sn_h4(i + vec4(1, 0, 0, 0)), f.x);
    float b = mix(sn_h4(i + vec4(0, 1, 0, 0)), sn_h4(i + vec4(1, 1, 0, 0)), f.x);
    float c = mix(sn_h4(i + vec4(0, 0, 1, 0)), sn_h4(i + vec4(1, 0, 1, 0)), f.x);
    float d = mix(sn_h4(i + vec4(0, 1, 1, 0)), sn_h4(i + vec4(1, 1, 1, 0)), f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}
/** Smooth value noise in [-1, 1]. */
float vnoise4(vec4 p) {
    vec4 i = floor(p);
    vec4 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(sn_v3(i, f.xyz), sn_v3(i + vec4(0, 0, 0, 1), f.xyz), f.w) * 2.0 - 1.0;
}

vec3 sn_h33(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
}
/** Cells: near a feature point 1, far from every one -1; the points circle as w moves. */
float cells4(vec4 p) {
    vec3 i = floor(p.xyz);
    vec3 f = fract(p.xyz);
    float d = 8.0;
    for (int z = -1; z <= 1; z++)
    for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 o = sn_h33(i + g);
        o = 0.5 + 0.42 * sin(p.w + 6.2831853 * o);
        vec3 r = g + o - f;
        d = min(d, dot(r, r));
    }
    return 1.0 - 2.2 * sqrt(d);
}`;

export const QUAD_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
