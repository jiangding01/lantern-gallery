export const VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec2 aUv;

uniform sampler2D uDepthMap;
uniform mat4 uProj;
uniform mat4 uView;
uniform float uDepthScale;
uniform float uAspect;
uniform float uPointSize;
uniform int uIsPoints;
uniform vec2 uResolution;

out vec2 vUv;
out vec3 vWorldPos;
out float vDepth;
out float vEdgeFade;
out float vStretch;

// 5-tap smooth depth sampling to eliminate sharp vertex spikes.
// The tap radius is a fixed UV distance (one 320×180 cell), independent of mesh density,
// so the 640×360 relief mesh and the 320×180 point cloud displace along the same smoothed field.
float sampleSmoothDepth(vec2 uv) {
  vec2 texel = vec2(1.0 / 320.0, 1.0 / 180.0);
  float c = texture(uDepthMap, uv).r;
  float l = texture(uDepthMap, clamp(uv - vec2(texel.x, 0.0), 0.0, 1.0)).r;
  float r = texture(uDepthMap, clamp(uv + vec2(texel.x, 0.0), 0.0, 1.0)).r;
  float u = texture(uDepthMap, clamp(uv - vec2(0.0, texel.y), 0.0, 1.0)).r;
  float d = texture(uDepthMap, clamp(uv + vec2(0.0, texel.y), 0.0, 1.0)).r;
  return c * 0.44 + (l + r + u + d) * 0.14;
}

// Displaced surface point for a UV. Looking-Glass portal edge pinning: gently anchor the outer
// 4% border toward Z=0 so foreground pillars/objects never curl the frame silhouette like warped paper.
vec3 surfacePos(vec2 uv, float depth) {
  float edgeDist = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float edgePin = smoothstep(0.0, 0.048, edgeDist);
  return vec3((uv.x - 0.5) * 2.0 * uAspect, (0.5 - uv.y) * 2.0, (depth - 0.44) * uDepthScale * mix(0.18, 1.0, edgePin));
}

vec2 toPixels(mat4 viewProj, vec3 p) {
  vec4 clip = viewProj * vec4(p, 1.0);
  return clip.xy / max(clip.w, 1e-3) * 0.5 * uResolution;
}

void main() {
  vUv = aUv;
  float depth = sampleSmoothDepth(aUv);
  vDepth = depth;

  float edgeDist = min(min(aUv.x, 1.0 - aUv.x), min(aUv.y, 1.0 - aUv.y));
  vEdgeFade = smoothstep(0.0, 0.032, edgeDist);

  vec3 worldPos = surfacePos(aUv, depth);
  vWorldPos = worldPos;

  vec4 viewPos = uView * vec4(worldPos, 1.0);
  gl_Position = uProj * viewPos;

  // Rubber-sheet stretch, measured per vertex so the fragment ramps interpolate smoothly across
  // triangles (a per-fragment dFdx/dFdy measure is constant per triangle, which made the gap
  // shading change in mesh-grid blocks: the jagged "straight cut" edges). Differences over one
  // 640x360 mesh cell give the screen-space Jacobian d(pixel)/d(worldXY); its largest
  // singular value, relative to a camera-facing flat plane at the same distance, is how much a
  // pixel magnifies the image along the most-stretched direction (1 = not stretched).
  vStretch = 1.0;
  if (uIsPoints == 1) {
    // Size the sprite relative to the on-screen spacing of the 320x180 point grid (one row is
    // 2/180 world units), so the cloud keeps the same density at any canvas resolution or DPR.
    // A fixed pixel size covered only ~10% of a 2x-DPR canvas and recorded almost black.
    float dist = max(0.8, -viewPos.z);
    float rowSpacingPx = uProj[1][1] * uResolution.y / (180.0 * dist);
    gl_PointSize = clamp(uPointSize * 0.21 * rowSpacingPx, 1.0, 64.0);
  } else {
    vec2 h = vec2(1.0 / 640.0, 1.0 / 360.0);
    vec2 uvL = vec2(max(aUv.x - h.x, 0.0), aUv.y);
    vec2 uvR = vec2(min(aUv.x + h.x, 1.0), aUv.y);
    vec2 uvU = vec2(aUv.x, max(aUv.y - h.y, 0.0));
    vec2 uvD = vec2(aUv.x, min(aUv.y + h.y, 1.0));
    vec3 pL = surfacePos(uvL, sampleSmoothDepth(uvL));
    vec3 pR = surfacePos(uvR, sampleSmoothDepth(uvR));
    vec3 pU = surfacePos(uvU, sampleSmoothDepth(uvU));
    vec3 pD = surfacePos(uvD, sampleSmoothDepth(uvD));
    mat4 viewProj = uProj * uView;
    vec4 clipC = viewProj * vec4(worldPos, 1.0);
    vec2 cPx = clipC.xy / max(clipC.w, 1e-3) * 0.5 * uResolution;
    vec2 aR = (toPixels(viewProj, pR) - cPx) / max(pR.x - worldPos.x, 1e-6);
    vec2 aL = (cPx - toPixels(viewProj, pL)) / max(worldPos.x - pL.x, 1e-6);
    vec2 bU = (toPixels(viewProj, pU) - cPx) / max(pU.y - worldPos.y, 1e-6);
    vec2 bD = (cPx - toPixels(viewProj, pD)) / max(worldPos.y - pD.y, 1e-6);
    // Screen direction of world +X / +Y on the undisplaced plane here (derivative of the
    // perspective divide, up to the positive factor 1/w^2), scaled to pixels like the differences.
    vec2 eX = (viewProj[0].xy * clipC.w - clipC.xy * viewProj[0].w) * uResolution;
    vec2 eY = (viewProj[1].xy * clipC.w - clipC.xy * viewProj[1].w) * uResolution;
    // A one-sided difference counts only if that neighbour exists (not clamped at the border) and
    // the cell is not folded over: on the occluding side of a figure the cliff cell projects
    // backwards (hidden behind the figure), and its large reading must not leak onto the visible
    // silhouette as a dark halo. Of the valid sides take the steeper one: a central difference
    // would average the cliff cell with its flat neighbour and under-read the sheet.
    bool okR = uvR.x > aUv.x && dot(aR, eX) > 0.0;
    bool okL = uvL.x < aUv.x && dot(aL, eX) > 0.0;
    bool okU = uvU.y < aUv.y && dot(bU, eY) > 0.0;
    bool okD = uvD.y > aUv.y && dot(bD, eY) > 0.0;
    vec2 a = okR && (!okL || dot(aR, aR) > dot(aL, aL)) ? aR : (okL ? aL : vec2(0.0));
    vec2 b = okU && (!okD || dot(bU, bU) > dot(bD, bD)) ? bU : (okD ? bD : vec2(0.0));
    // Largest singular value of [a b], written without the t*t - 4*det*det cancellation (with
    // w >= 1e-3 every term stays well inside float range); the result is capped below.
    float aa = dot(a, a);
    float bb = dot(b, b);
    float ab = dot(a, b);
    float sMax = sqrt(0.5 * (aa + bb + sqrt((aa - bb) * (aa - bb) + 4.0 * ab * ab)));
    float nominalPxPerWorld = uProj[1][1] * uResolution.y / (2.0 * max(-viewPos.z, 1e-3));
    vStretch = min(sMax / max(nominalPxPerWorld, 1e-6), 64.0);
  }
}
`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
in vec3 vWorldPos;
in float vDepth;
in float vEdgeFade;
in float vStretch;

uniform sampler2D uColorMap;
uniform sampler2D uDepthMap;
uniform sampler2D uNormalMap;

uniform vec2 uResolution;
uniform mat4 uProj;
uniform vec3 uCamPos;
uniform vec2 uLightUv;
uniform float uTime;
uniform float uAspect;
uniform float uDepthScale;
uniform float uNormalStrength;
uniform float uLightIntensity;
uniform float uSpecularPower;
uniform float uAmbient;
uniform float uSplitX;
uniform float uLightning;
uniform float uFade;       // 0..1 cinematic scene transition fade
uniform float uDustStyle;  // 0: warm floating dust, 1: fine night mist/rain glints
uniform vec3 uTouch;       // portrait reel "finger" ring: xy = pixel position, z = opacity (0 = off)

uniform int uPreset;       // 0: lantern, 1: cyber, 2: daylight, 3: storm
uniform int uRevealMode;   // 0: off, 1: orig, 2: depth, 3: normal, 4: quad-strip
uniform int uUseShadow;
uniform int uFlipNormalY;
uniform int uIsPoints;

out vec4 fragColor;

// Refined magma-like depth colormap for X-Ray reveal
vec3 depthColorRamp(float t) {
  vec3 c0 = vec3(0.04, 0.03, 0.12);
  vec3 c1 = vec3(0.32, 0.08, 0.45);
  vec3 c2 = vec3(0.78, 0.22, 0.34);
  vec3 c3 = vec3(0.98, 0.62, 0.18);
  vec3 c4 = vec3(0.99, 0.96, 0.78);
  if (t < 0.25) return mix(c0, c1, t / 0.25);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) / 0.25);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) / 0.25);
  return mix(c3, c4, (t - 0.75) / 0.25);
}

// Fast 2D hash for volumetric atmospheric dust motes
float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

// Procedural subtle glowing dust motes / rain glints visible ONLY inside lit light cones
float computeDustMotes(vec2 uv, float time, float isRain) {
  float acc = 0.0;
  for (int layer = 0; layer < 2; layer++) {
    float scale = layer == 0 ? 28.0 : 48.0;
    float speed = layer == 0 ? 0.038 : 0.062;
    vec2 drift = isRain > 0.5
      ? vec2(-0.04, 0.42) * time * (1.0 + float(layer) * 0.45)
      : vec2(sin(time * 0.28 + float(layer) * 2.1) * 0.06, -speed * time);
    vec2 p = (uv + drift) * vec2(scale * uAspect, scale);
    vec2 id = floor(p);
    vec2 f = fract(p) - 0.5;

    float rnd = hash21(id + float(layer) * 19.7);
    if (rnd > 0.76) {
      vec2 offset = vec2(hash21(id * 1.31) - 0.5, hash21(id * 2.17) - 0.5) * 0.55;
      vec2 diff = f - offset;
      if (isRain > 0.5) {
        // Fine diagonal rain glint streak
        diff.x *= 2.6;
        diff.y *= 0.65;
      }
      float d = length(diff);
      float twinkle = 0.55 + 0.45 * sin(time * (2.6 + rnd * 5.0) + rnd * 40.0);
      float radius = layer == 0 ? 0.11 : 0.085;
      float mote = smoothstep(radius, 0.0, d) * twinkle;
      acc += mote * (layer == 0 ? 0.65 : 0.45);
    }
  }
  return acc;
}

// Derive macro normal + screen-space Cavity Ambient Occlusion from Depth Map
void computeDepthNormalAndAO(vec2 uv, float centerDepth, out vec3 depthNormal, out float cavityAO) {
  vec2 e1 = vec2(1.0 / 640.0, 1.0 / 360.0);
  float dL = texture(uDepthMap, uv - vec2(e1.x, 0.0)).r;
  float dR = texture(uDepthMap, uv + vec2(e1.x, 0.0)).r;
  float dU = texture(uDepthMap, uv - vec2(0.0, e1.y)).r;
  float dD = texture(uDepthMap, uv + vec2(0.0, e1.y)).r;

  float sx = (dL - dR) * uDepthScale * 3.6;
  float sy = (dD - dU) * uDepthScale * 3.6;
  depthNormal = normalize(vec3(sx, sy, 1.0));

  // Wider ring for deep carving crevices & gear hollows
  vec2 e2 = vec2(1.0 / 160.0, 1.0 / 90.0);
  float ring = (
    texture(uDepthMap, clamp(uv + vec2(e2.x, 0.0), 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv - vec2(e2.x, 0.0), 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv + vec2(0.0, e2.y), 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv - vec2(0.0, e2.y), 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv + vec2(e2.x, e2.y) * 0.7, 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv - vec2(e2.x, e2.y) * 0.7, 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv + vec2(e2.x, -e2.y) * 0.7, 0.0, 1.0)).r +
    texture(uDepthMap, clamp(uv + vec2(-e2.x, e2.y) * 0.7, 0.0, 1.0)).r
  ) * 0.125;

  float crevice = max(0.0, ring - centerDepth);
  cavityAO = clamp(1.0 - crevice * (4.8 + uDepthScale * 4.2), 0.36, 1.0);
}

// 14-step screen-space relief self-shadowing against depth heightfield
float computeReliefShadow(vec2 uv, float baseDepth, vec3 lightPos) {
  if (uUseShadow == 0 || uDepthScale < 0.04) return 1.0;

  vec2 toLightWorld = lightPos.xy - vWorldPos.xy;
  vec2 lightUvDir = vec2(toLightWorld.x / (2.0 * uAspect), -toLightWorld.y / 2.0);
  float lightDistXY = length(lightUvDir);
  if (lightDistXY < 0.001) return 1.0;

  float marchLen = min(lightDistXY, 0.27);
  vec2 stepUv = (lightUvDir / lightDistXY) * (marchLen / 14.0);

  float targetZ = lightPos.z;
  float currentZ = (baseDepth - 0.44) * uDepthScale;
  float stepZ = ((targetZ - currentZ) * (marchLen / max(lightDistXY, 0.08))) / 14.0;

  float occlusion = 0.0;
  vec2 p = uv;
  float rayZ = currentZ;

  for (int i = 1; i <= 14; i++) {
    p += stepUv;
    rayZ += stepZ;
    if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) break;
    float h = (texture(uDepthMap, p).r - 0.44) * uDepthScale;
    float diff = h - rayZ;
    if (diff > 0.011) {
      float falloff = 1.0 - float(i) / 15.0;
      occlusion = max(occlusion, clamp(diff * 8.8, 0.0, 1.0) * falloff);
    }
  }
  return mix(1.0, 0.15, smoothstep(0.0, 0.85, occlusion));
}

// Physically inspired diffuse + dual-lobe GGX-like specular with metallic tinting
vec3 evalPointLight(
  vec3 albedo,
  vec3 N,
  vec3 V,
  vec3 pos,
  vec3 lightPos,
  vec3 lightCol,
  float intensity,
  float specWeight,
  float shadow,
  float ao
) {
  vec3 Lvec = lightPos - pos;
  float dist = length(Lvec);
  vec3 L = Lvec / max(dist, 0.0001);

  float atten = 1.0 / (1.0 + 1.18 * dist * dist + 0.42 * dist);
  float NdotL = max(dot(N, L), 0.0);
  float wrapDiff = clamp((dot(N, L) + 0.16) / 1.16, 0.0, 1.0);
  float diff = mix(NdotL, wrapDiff, 0.24);

  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);
  float fresnel = 0.08 + 0.92 * pow(1.0 - VdotH, 4.0);

  float lum = dot(albedo, vec3(0.299, 0.587, 0.114));
  float specMask = mix(0.45, 1.45, smoothstep(0.16, 0.82, lum));
  float specSharp = pow(NdotH, 68.0) * 1.15;
  float specMid = pow(NdotH, 14.0) * 0.30;
  vec3 specCol = mix(vec3(1.0), albedo * 1.42, 0.46);

  vec3 diffuseTerm = albedo * lightCol * diff * mix(1.0, ao, 0.55);
  vec3 specularTerm = specCol * lightCol * (specSharp + specMid) * specWeight * specMask * (0.65 + 0.55 * fresnel) * smoothstep(0.0, 0.14, NdotL);

  return (diffuseTerm + specularTerm) * intensity * atten * shadow;
}

vec3 evalDirLight(
  vec3 albedo,
  vec3 N,
  vec3 V,
  vec3 L,
  vec3 lightCol,
  float intensity,
  float specWeight,
  float shadow,
  float ao
) {
  float NdotL = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float lum = dot(albedo, vec3(0.299, 0.587, 0.114));
  float specMask = mix(0.4, 1.38, smoothstep(0.18, 0.84, lum));
  vec3 specCol = mix(vec3(1.0), albedo * 1.35, 0.45);
  vec3 spec = specCol * lightCol * (pow(NdotH, 52.0) * 0.95 + pow(NdotH, 11.0) * 0.24) * specWeight * specMask * smoothstep(0.0, 0.12, NdotL);
  return (albedo * lightCol * NdotL * mix(1.0, ao, 0.5) + spec) * intensity * shadow;
}

// ACES filmic tone mapping
vec3 acesToneMap(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  if (uIsPoints == 1) {
    vec2 pc = gl_PointCoord - 0.5;
    if (dot(pc, pc) > 0.25) discard;
  }

  // Per-pixel depth gradient: only meaningful for point sprites (discard flying pixels below)
  float stretchGrad = length(vec2(dFdx(vDepth), dFdy(vDepth)));

  // Anti-stretch "rubber sheet" suppression. Triangles bridging a depth discontinuity
  // (e.g. foreground pillar -> background) smear a few texels over many pixels. vStretch is that
  // magnification, measured per vertex in the vertex shader and interpolated, so the ramps below
  // fade smoothly across facets instead of switching in mesh-grid blocks.
  float stretch = vStretch;
  // Point sprites skip all three ramps (their gaps are handled by the stretchGrad discard below).
  bool isPts = uIsPoints == 1;
  // Smear removal kicks in early so the dimming ramp never shows half-blended streaks
  float blurMix = isPts ? 0.0 : smoothstep(1.6, 2.8, stretch);
  float sheet = isPts ? 0.0 : smoothstep(1.8, 4.0, stretch);
  // Wide sheets (a whole pillar-to-wall gap, measured stretch mostly 6-20x) are real occlusion
  // holes: keep them in shadow. Notches around figures mostly measure 1.6-4x and stay soft.
  float deepGap = isPts ? 0.0 : smoothstep(4.0, 7.0, stretch);

  // Soft gap instead of a black hole: on stretched facets swap the smeared texels for a heavily
  // mip-blurred colour (no streak detail left), flatten the normal map and dim only moderately.
  vec3 srgbAlbedo = texture(uColorMap, vUv).rgb;
  vec3 rawNormal = texture(uNormalMap, vUv).rgb;   // kept unblended for the Normal X-Ray panel
  vec3 shadeNormal = rawNormal;
  if (blurMix > 0.0) {
    // Mip level whose width is ~60 texels (level 5 of the 1920-wide gallery maps), so the blur
    // radius stays the same for uploaded images of any resolution
    float gapLod = max(0.0, log2(float(textureSize(uColorMap, 0).x) / 60.0));
    vec3 gapColor = textureLod(uColorMap, vUv, gapLod).rgb;
    srgbAlbedo = mix(srgbAlbedo, gapColor, blurMix);
    shadeNormal = mix(rawNormal, vec3(0.5, 0.5, 1.0), blurMix);
  }
  vec3 albedo = pow(srgbAlbedo, vec3(2.15));
  float depth = texture(uDepthMap, vUv).r;
  float stretchMask = mix(1.0, 0.45, sheet) * mix(1.0, 0.3, deepGap);

  // Decode tangent-space normal
  vec3 nTex = shadeNormal * 2.0 - 1.0;
  if (uFlipNormalY == 1) nTex.y = -nTex.y;
  nTex.xy *= uNormalStrength;
  nTex = normalize(nTex);

  vec3 nDepth;
  float cavityAO;
  computeDepthNormalAndAO(vUv, depth, nDepth, cavityAO);
  // The sharp depth map steps right across a gap facet, so its normal and crevice AO swing
  // wildly there and light the smeared facet into bright/dark ribbons: flatten them with the albedo.
  nDepth = normalize(mix(nDepth, vec3(0.0, 0.0, 1.0), blurMix));
  cavityAO = mix(cavityAO, 0.75, blurMix);

  vec3 N = normalize(vec3(nTex.xy + nDepth.xy * 0.34, max(0.15, nTex.z)));
  vec3 V = normalize(uCamPos - vWorldPos);

  // Interactive 3D light position hovering in front of the relief
  float lx = (uLightUv.x - 0.5) * 2.0 * uAspect;
  float ly = (0.5 - uLightUv.y) * 2.0;
  float hoverZ = 0.54 + uDepthScale * 0.58;
  vec3 mainLightPos = vec3(lx, ly, hoverZ);

  vec3 lit = vec3(0.0);
  vec3 dustColor = vec3(1.0, 0.78, 0.44);
  float dustCone = 0.0;

  if (uPreset == 0) {
    // 🏮 提灯夜游: Warm flickering amber lantern + cool museum moonlight rim + floating dust
    float flicker = 1.0
      + 0.042 * sin(uTime * 7.3)
      + 0.028 * sin(uTime * 13.7 + 1.4)
      + 0.016 * cos(uTime * 23.1);
    vec3 lanternPos = mainLightPos + vec3(0.012 * sin(uTime * 3.2), 0.014 * cos(uTime * 4.1), 0.0);
    float sh = computeReliefShadow(vUv, depth, lanternPos);

    vec3 lanternCol = mix(vec3(1.0, 0.44, 0.16), vec3(1.0, 0.74, 0.40), 0.78);
    lit += evalPointLight(albedo, N, V, vWorldPos, lanternPos, lanternCol, uLightIntensity * 1.45 * flicker, uSpecularPower, sh, cavityAO);

    // Deep museum night ambient so the lantern beam pops with dramatic chiaroscuro contrast
    vec3 moonAmb = mix(vec3(0.032, 0.048, 0.095), vec3(0.085, 0.105, 0.155), depth);
    lit += albedo * moonAmb * (uAmbient * 3.6) * cavityAO;

    // Very faint cool moonlight rim just to hint silhouettes in darkness
    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2);
    lit += vec3(0.22, 0.32, 0.55) * rim * 0.055 * (0.35 + 0.65 * depth);

    // Soft volumetric lantern core & air halo integrated directly in 3D space
    float cursorDist = length(vWorldPos.xy - lanternPos.xy);
    float halo = exp(-cursorDist * 2.9) * 0.12 * flicker;
    float orbCore = exp(-cursorDist * 22.0) * 0.34 * flicker;
    float inFrontFactor = smoothstep(lanternPos.z + 0.05, lanternPos.z - 0.15, vWorldPos.z);
    lit += vec3(1.0, 0.68, 0.30) * halo + vec3(1.0, 0.90, 0.68) * orbCore * inFrontFactor;

    dustCone = exp(-cursorDist * 1.85) * 0.38 * flicker;
    dustColor = vec3(1.0, 0.82, 0.48);
  } else if (uPreset == 1) {
    // ⚡ 赛博双色: Electric cyan cursor light + opposing magenta rim light + rain glints
    float shCyan = computeReliefShadow(vUv, depth, mainLightPos);
    vec3 cyanCol = vec3(0.06, 0.92, 1.0);
    vec3 magCol = vec3(1.0, 0.15, 0.58);

    vec3 magPos = vec3(-lx * 0.80 + 0.32 * sin(uTime * 0.9), -ly * 0.70 + 0.22 * cos(uTime * 1.1), hoverZ * 0.94);
    float shMag = computeReliefShadow(vUv, depth, magPos);

    lit += evalPointLight(albedo, N, V, vWorldPos, mainLightPos, cyanCol, uLightIntensity * 1.48, uSpecularPower * 1.55, shCyan, cavityAO);
    lit += evalPointLight(albedo, N, V, vWorldPos, magPos, magCol, uLightIntensity * 1.18, uSpecularPower * 1.45, shMag, cavityAO);

    lit += albedo * vec3(0.042, 0.055, 0.135) * (uAmbient * 3.2) * cavityAO;

    float rim = pow(1.0 - max(dot(N, V), 0.0), 2.6);
    lit += mix(cyanCol, magCol, vUv.x) * rim * 0.12;

    float dCyan = length(vWorldPos.xy - mainLightPos.xy);
    float dMag = length(vWorldPos.xy - magPos.xy);
    lit += cyanCol * exp(-dCyan * 22.0) * 0.22 + cyanCol * exp(-dCyan * 3.4) * 0.07;

    dustCone = exp(-dCyan * 1.7) * 0.34 + exp(-dMag * 1.9) * 0.24;
    dustColor = mix(cyanCol, magCol, clamp(dCyan / max(dCyan + dMag, 0.001), 0.0, 1.0));
  } else if (uPreset == 2) {
    // ☀️ 日照移影: Sweeping golden-hour directional sunlight
    float sunAngle = (uLightUv.x - 0.5) * 2.55;
    float sunElev = mix(0.28, 1.05, 1.0 - uLightUv.y);
    vec3 sunDir = normalize(vec3(sin(sunAngle), sunElev - 0.42, cos(sunAngle) * 0.85 + 0.35));
    float shSun = computeReliefShadow(vUv, depth, vWorldPos + sunDir * 3.5);

    float sideFactor = clamp(abs(uLightUv.x - 0.5) * 2.0, 0.0, 1.0);
    vec3 sunCol = mix(vec3(1.0, 0.95, 0.86), vec3(1.0, 0.60, 0.28), sideFactor);

    lit += evalDirLight(albedo, N, V, sunDir, sunCol, uLightIntensity * 0.76, uSpecularPower * 1.0, shSun, cavityAO);

    vec3 skyFill = mix(vec3(0.14, 0.11, 0.09), vec3(0.22, 0.31, 0.44), N.y * 0.5 + 0.5);
    lit += albedo * skyFill * (uAmbient * 2.6 + 0.06) * cavityAO;

    dustCone = 0.14;
    dustColor = sunCol;
  } else {
    // 🌩️ 雷雨惊蛰: Moody storm night + cursor flashlight + dramatic lightning bursts
    float shTorch = computeReliefShadow(vUv, depth, mainLightPos);
    vec3 torchCol = vec3(0.76, 0.90, 1.0);

    lit += evalPointLight(albedo, N, V, vWorldPos, mainLightPos, torchCol, uLightIntensity * 1.28, uSpecularPower * 1.25, shTorch, cavityAO);
    lit += albedo * vec3(0.030, 0.055, 0.11) * (uAmbient * 3.2) * cavityAO;

    if (uLightning > 0.005) {
      vec3 boltDir = normalize(vec3(0.32 * sin(uTime * 3.0), 0.78, 0.65));
      float shBolt = computeReliefShadow(vUv, depth, vWorldPos + boltDir * 4.0);
      vec3 boltCol = vec3(0.78, 0.90, 1.0);
      lit += evalDirLight(albedo, N, V, boltDir, boltCol, uLightning * 3.3, uSpecularPower * 1.6, shBolt, cavityAO);
      lit += albedo * boltCol * uLightning * 0.42;
    }

    float dTorch = length(vWorldPos.xy - mainLightPos.xy);
    dustCone = exp(-dTorch * 1.8) * 0.34 + uLightning * 0.35;
    dustColor = torchCol;
  }

  // Add volumetric dust motes / rain glints inside the illuminated cone (mesh mode only)
  if (uIsPoints == 0 && dustCone > 0.02) {
    float isRain = (uPreset == 3 || uDustStyle > 0.5) ? 1.0 : 0.0;
    float motes = computeDustMotes(vUv, uTime, isRain);
    lit += dustColor * motes * dustCone;
  }

  // Apply anti-stretch mask & Looking-Glass dark portal framing
  lit *= stretchMask;
  float distEdge = length((vUv - 0.5) * vec2(1.12, 1.0));
  lit *= mix(1.0, 0.82, smoothstep(0.46, 0.90, distEdge));

  vec3 finalLit = pow(acesToneMap(lit), vec3(1.0 / 2.15));

  if (uIsPoints == 1) {
    float d2 = dot(gl_PointCoord - 0.5, gl_PointCoord - 0.5);
    float alpha = smoothstep(0.25, 0.04, d2) * vEdgeFade * uFade;
    // Discard stretched flying pixels in point cloud mode for crisp 3D silhouettes
    if (stretchGrad > 0.085) discard;
    fragColor = vec4(finalLit * 1.22, alpha);
    return;
  }

  // Screen-space X-Ray Reveal so draggable handle aligns 1:1 regardless of 3D orbit angle
  float screenX = gl_FragCoord.x / max(uResolution.x, 1.0);
  vec3 outCol = finalLit;

  if (uRevealMode >= 1 && uRevealMode <= 3) {
    if (screenX > uSplitX) {
      if (uRevealMode == 1) {
        // Unlit albedo carries the same gap treatment as the lit path (blurred colour + dimming);
        // smooth depth/normal ramps stay unmasked (masking exposes the mesh grid as dark steps)
        outCol = srgbAlbedo * stretchMask;
      } else if (uRevealMode == 2) {
        outCol = depthColorRamp(depth);
      } else {
        outCol = rawNormal;
      }
    }
    float seamDist = abs(screenX - uSplitX);
    float seam = smoothstep(0.0020, 0.0, seamDist);
    float seamGlow = exp(-seamDist * 110.0) * 0.34;
    vec3 seamCol = vec3(0.96, 0.79, 0.44);
    outCol = mix(outCol, seamCol, seam);
    outCol += seamCol * seamGlow;
  } else if (uRevealMode == 4) {
    if (screenX < 0.25) {
      outCol = srgbAlbedo * stretchMask;
    } else if (screenX < 0.50) {
      outCol = depthColorRamp(depth);
    } else if (screenX < 0.75) {
      outCol = rawNormal;
    } else {
      outCol = finalLit;
    }
    float dMin = min(abs(screenX - 0.25), min(abs(screenX - 0.50), abs(screenX - 0.75)));
    float line = smoothstep(0.0016, 0.0, dMin);
    outCol = mix(outCol, vec3(0.95, 0.80, 0.48), line * 0.88);
  }

  // Portrait reel: a fingertip ring where the light is, so phone viewers read it as touch-driven
  if (uTouch.z > 0.001) {
    float R = uResolution.y * 0.028;
    float d = length(gl_FragCoord.xy - uTouch.xy);
    float ring = smoothstep(R * 0.11, R * 0.03, abs(d - R));
    float fill = smoothstep(R, R * 0.55, d) * 0.14;
    float halo = exp(-max(d - R, 0.0) / (R * 0.45)) * 0.16 * step(R, d);
    outCol = mix(outCol, vec3(1.0, 0.98, 0.95), clamp((ring * 0.82 + fill) * uTouch.z, 0.0, 1.0));
    outCol += vec3(1.0, 0.93, 0.82) * halo * uTouch.z;
  }

  // Smooth Looking-Glass edge feathering into obsidian canvas background (#07080b)
  vec3 bgCol = vec3(0.027, 0.031, 0.043);
  outCol = mix(bgCol, outCol, vEdgeFade);
  outCol = mix(bgCol, outCol, uFade);

  fragColor = vec4(outCol, 1.0);
}
`;
