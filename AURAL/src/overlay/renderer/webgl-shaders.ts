const quadCorner = `
vec2 corner() {
  return vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
}
`;

export const letterVertex = `#version 300 es
layout(location = 0) in vec4 posRotScale;   // x, y, rotation, scale
layout(location = 1) in vec4 uvRect;        // u0, v0, du, dv
layout(location = 2) in vec4 sizeAndStyle;  // w, h, opacity, accent
layout(location = 3) in float flash;

uniform vec2 viewport;

out vec2 vUv;
out float vOpacity;
out float vAccent;
out float vFlash;

${quadCorner}

void main() {
  vec2 c = corner();
  vec2 local = (c - 0.5) * sizeAndStyle.xy * posRotScale.w;
  float cs = cos(posRotScale.z);
  float sn = sin(posRotScale.z);
  vec2 rotated = vec2(
    local.x * cs - local.y * sn,
    local.x * sn + local.y * cs
  );
  vec2 p = (posRotScale.xy + rotated) / viewport;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  vUv = uvRect.xy + c * uvRect.zw;
  vOpacity = sizeAndStyle.z;
  vAccent = sizeAndStyle.w;
  vFlash = flash;
}
`;

export const letterFragment = `#version 300 es
precision mediump float;

uniform sampler2D normalAtlas;
uniform sampler2D accentAtlas;
uniform vec3 accentColor;

in vec2 vUv;
in float vOpacity;
in float vAccent;
in float vFlash;

out vec4 color;

void main() {
  vec4 baseTex = texture(normalAtlas, vUv);
  vec4 accentTex = texture(accentAtlas, vUv);
  vec4 mixed = mix(baseTex, accentTex, vAccent);
  vec3 tint = mix(accentColor, vec3(1.0), 0.45);
  mixed.rgb += tint * (mixed.a * vFlash * 0.55);
  color = mixed * vOpacity;
}
`;

export const sparkVertex = `#version 300 es
layout(location = 0) in vec4 xyRadAlpha; // x, y, radius, alpha
layout(location = 1) in float warmth;

uniform vec2 viewport;

out vec2 vPoint;
out float vAlpha;
out float vWarmth;

${quadCorner}

void main() {
  vec2 c = corner() * 2.0 - 1.0;
  vPoint = c;
  vAlpha = xyRadAlpha.w;
  vWarmth = warmth;
  vec2 p = (xyRadAlpha.xy + c * xyRadAlpha.z * 3.0) / viewport;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}
`;

export const sparkFragment = `#version 300 es
precision mediump float;

uniform vec3 accentColor;

in vec2 vPoint;
in float vAlpha;
in float vWarmth;

out vec4 color;

void main() {
  // Subtle crisp terminal pixel-square core + soft phosphor halo
  float box = max(abs(vPoint.x), abs(vPoint.y));
  float core = 1.0 - smoothstep(0.18, 0.45, box);
  float r = length(vPoint);
  float halo = (1.0 - smoothstep(0.10, 1.0, r)) * 0.48;
  float a = max(core, halo) * vAlpha;
  vec3 tint = mix(accentColor, vec3(1.0), 0.25 + vWarmth * 0.35);
  vec3 rgb = mix(tint, vec3(1.0), core * 0.65);
  color = vec4(rgb * a, a);
}
`;
