// src/core/render/gpu/shaders.ts
//
// Shaders GLSL ES 3.00. Convenciones:
//   • Toda salida es RGBA PREMULTIPLICADO.
//   • u_matrix: coordenadas locales del trazo → píxeles de dispositivo del target
//     (= cámara × matriz del trazo). Y crece hacia abajo como en Canvas2D.
//   • El clip-space invierte Y (fila 0 de la textura = borde inferior), así que
//     componer un FBO con UV estándar lo deja en la orientación correcta.

export const STAMP_MODE = {
    ELLIPSE: 0,
    TIP: 1,
    INK: 2,
    CAPSULE: 3,
} as const;

export const MAX_INK_FIBERS = 8;

const PX_TO_CLIP = /* glsl */ `
vec4 pxToClip(vec2 px) {
    vec2 c = px / u_resolution * 2.0 - 1.0;
    return vec4(c.x, -c.y, 0.0, 1.0);
}
`;

export const STAMP_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_i0;
layout(location = 2) in vec4 a_i1;

uniform mat3 u_matrix;
uniform vec2 u_resolution;
uniform highp int u_mode;
uniform float u_pxLocal;   // tamaño de 1 píxel de dispositivo en unidades locales

out vec2 v_local;
out vec4 v_params;
out vec2 v_uv;
out vec2 v_paper;   // posición en espacio local del trazo (≈ papel) para el grano

${PX_TO_CLIP}

void main() {
    float aa = u_pxLocal;
    vec2 pos;
    if (u_mode == ${STAMP_MODE.CAPSULE}) {
        vec2 p0 = a_i0.xy;
        vec2 p1 = a_i0.zw;
        float hw = a_i1.x;
        vec2 d = p1 - p0;
        float len = length(d);
        vec2 dir = len > 1e-5 ? d / len : vec2(1.0, 0.0);
        vec2 nrm = vec2(-dir.y, dir.x);
        float ext = hw + aa;
        vec2 local = vec2(a_corner.x * (len * 0.5 + ext), a_corner.y * ext);
        pos = (p0 + p1) * 0.5 + dir * local.x + nrm * local.y;
        v_local = local;
        v_params = vec4(len * 0.5, hw, a_i1.y, 0.0);
        v_uv = vec2(0.0);
    } else {
        vec2 h = max(a_i0.zw, vec2(1e-4));
        vec2 local = a_corner * (h + vec2(aa));
        float cs = cos(a_i1.x);
        float sn = sin(a_i1.x);
        pos = a_i0.xy + vec2(local.x * cs - local.y * sn, local.x * sn + local.y * cs);
        v_local = local;
        v_params = vec4(h, a_i1.y, 0.0);
        v_uv = local / h * 0.5 + 0.5;
    }
    v_paper = pos;
    vec3 px = u_matrix * vec3(pos, 1.0);
    gl_Position = pxToClip(px.xy);
}
`;

export const STAMP_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_local;
in vec4 v_params;
in vec2 v_uv;
in vec2 v_paper;

uniform highp int u_mode;
uniform vec3 u_color;
uniform float u_pxLocal;
uniform float u_opacity;
uniform sampler2D u_tip;
uniform vec4 u_fibers[${MAX_INK_FIBERS}];
uniform int u_fiberCount;
// Grano de papel (CustomStampStrokeGrain de Concepts: GrainTexture/GrainZoom/
// GrainOffset). Se muestrea en espacio de PAPEL, no de sello: todos los sellos
// que se solapan revelan el mismo "diente", como el grafito real.
uniform float u_grain;       // 0 = sin grano
uniform float u_grainScale;  // tamaño de celda en unidades locales

out vec4 outColor;

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/** Multiplicador de cobertura del grano ∈ [~0.1, 1]. */
float paperTooth() {
    if (u_grain <= 0.0) return 1.0;
    vec2 q = v_paper / u_grainScale;
    // Fibras ligeramente anisótropas (papel prensado) + dos octavas
    float n = valueNoise(q * vec2(1.0, 0.72)) * 0.62
            + valueNoise(q * 2.31 + vec2(17.3, 5.1)) * 0.28
            + hash12(floor(q * 3.7)) * 0.10;
    float g = smoothstep(0.18, 0.78, n);
    // Celdas sub-píxel → se desvanece el grano (sin centelleo al alejar)
    float fade = clamp(u_grainScale / (u_pxLocal * 1.6) - 0.4, 0.0, 1.0);
    return mix(1.0, mix(0.08, 1.0, g), u_grain * fade);
}

float ellipseCoverage(vec2 p, vec2 h, float aa) {
    // Distancia firmada aproximada f/|∇f| para f = |p/h| - 1
    vec2 q = p / h;
    float k = length(q);
    vec2 g = p / (h * h);
    float gl = max(length(g) / max(k, 1e-6), 1e-6);
    float d = (k - 1.0) / gl;
    float cov = clamp(0.5 - d / aa, 0.0, 1.0);
    // Elipses sub-píxel: atenuar por área (evita puntos "gordos" al alejar zoom)
    float minR = min(h.x, h.y);
    cov *= clamp(minR * 2.0 / aa, 0.0, 1.0);
    return cov;
}

float boxCoverage(vec2 p, vec2 center, vec2 halfSize, float aa) {
    vec2 d = abs(p - center) - halfSize;
    float cx = clamp(0.5 - d.x / aa, 0.0, 1.0);
    float cy = clamp(0.5 - d.y / aa, 0.0, 1.0);
    return cx * cy;
}

void main() {
    float aa = u_pxLocal;
    float opacity = v_params.z * u_opacity;

    if (u_mode == ${STAMP_MODE.TIP}) {
        if (v_uv.x < 0.0 || v_uv.y < 0.0 || v_uv.x > 1.0 || v_uv.y > 1.0) discard;
        vec4 t = texture(u_tip, v_uv);
        outColor = t * (opacity * paperTooth());
        return;
    }

    float cov;
    if (u_mode == ${STAMP_MODE.CAPSULE}) {
        float halfLen = v_params.x;
        float hw = v_params.y;
        vec2 q = vec2(max(abs(v_local.x) - halfLen, 0.0), v_local.y);
        float d = length(q) - hw;
        cov = clamp(0.5 - d / aa, 0.0, 1.0);
        cov *= clamp(hw * 2.0 / aa, 0.0, 1.0);
        opacity = v_params.z * u_opacity;
    } else {
        vec2 h = v_params.xy;
        cov = ellipseCoverage(v_local, h, aa);
        if (u_mode == ${STAMP_MODE.INK}) {
            // Fibras del felt tip recortadas analíticamente (antes: destination-out en offscreen)
            for (int i = 0; i < ${MAX_INK_FIBERS}; i++) {
                if (i >= u_fiberCount) break;
                vec4 f = u_fibers[i]; // nx, fiberWidth, lengthRatio, offsetY
                float nx = f.x;
                float fiberX = nx * h.x;
                float halfH = h.y * sqrt(max(0.0, 1.0 - nx * nx));
                float fiberH = halfH * f.z;
                float offY = f.w * halfH;
                cov *= 1.0 - boxCoverage(v_local, vec2(fiberX, offY), vec2(f.y * 0.5, fiberH), aa);
            }
        }
    }

    float a = cov * opacity * paperTooth();
    if (a <= 0.0) discard;
    outColor = vec4(u_color * a, a);
}
`;

/** Polígonos (stencil nonzero) y quads de cobertura. */
export const SHAPE_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
uniform mat3 u_matrix;
uniform vec2 u_resolution;
${PX_TO_CLIP}
void main() {
    vec3 px = u_matrix * vec3(a_pos, 1.0);
    gl_Position = pxToClip(px.xy);
}
`;

export const SHAPE_FS = /* glsl */ `#version 300 es
precision highp float;
out vec4 outColor;
void main() { outColor = vec4(1.0); }
`;

/**
 * Composición de texturas en píxeles de dispositivo.
 *   u_tint = 0 → salida = texel × opacidad (capas premultiplicadas)
 *   u_tint = 1 → salida = color × (texel.a × opacidad)  (máscaras de forma)
 */
export const COMPOSITE_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner; // 0..1
uniform vec4 u_rect;        // x, y, w, h en píxeles del target
uniform vec4 u_uvRect;      // u0, v0, u1, v1
uniform vec2 u_resolution;
out vec2 v_uv;
${PX_TO_CLIP}
void main() {
    vec2 px = u_rect.xy + a_corner * u_rect.zw;
    v_uv = mix(u_uvRect.xy, u_uvRect.zw, a_corner);
    gl_Position = pxToClip(px);
}
`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
uniform int u_tint;
uniform vec3 u_color;
out vec4 outColor;
void main() {
    vec4 t = texture(u_tex, v_uv);
    if (u_tint == 1) {
        float a = t.a * u_opacity;
        outColor = vec4(u_color * a, a);
    } else {
        outColor = t * u_opacity;
    }
}
`;
