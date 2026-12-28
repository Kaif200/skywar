/** Full-screen shaders for everything that happens between the lens and the print. */
import { STOPS_ABOVE, STOPS_BELOW } from './grade.ts';
import { SCENE_GLSL } from './volumetrics.ts';

/** How far each point moved on screen while the shutter was open, and whether it belongs to the jet we follow. */
export const VELOCITY = /* glsl */ `
  varying vec2 vUv;
  ${SCENE_GLSL}
  uniform mat4 uPreviousView, uToJet, uPreviousJet;
  uniform vec3 uMoved, uJetSize;
  uniform float uShutter;
  void main() {
    float z = sceneDepth(vUv);
    vec3 p = viewRay(vUv) * z;
    vec3 q = (uToJet * vec4(p, 1.)).xyz;
    bool jet = z < 120. && all(lessThan(abs(q), uJetSize));
    vec4 old = jet ? uPreviousJet * vec4(p, 1.) : uPreviousView * vec4(p + uMoved, 1.);
    vec2 v = old.w > .01 ? (vUv - (old.xy / old.w * .5 + .5)) * uShutter : vec2(0.);
    float len = length(v);
    v *= min(1., .045 / max(len, 1e-5));
    gl_FragColor = vec4(v, jet ? 1. : 0., min(z, 6e4));
  }`;

export const MOTION_BLUR = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uScene, uVelocity;
  uniform vec2 uSize;
  float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
  void main() {
    vec4 here = texture2D(uVelocity, vUv);
    vec4 c = texture2D(uScene, vUv);
    float len = length(here.xy * uSize);
    if (len > 1.2) {
      vec3 sum = c.rgb;
      float total = 1.;
      int n = int(clamp(len * .5, 4., float(BLUR_STEPS)));
      float jitter = dither(gl_FragCoord.xy);
      for (int i = 0; i < n; i++) {
        vec2 at = vUv + here.xy * ((float(i) + jitter) / float(n) - .5);
        vec4 there = texture2D(uVelocity, at);
        // The jet we follow stays sharp, so it must not bleed into the background rushing past.
        float w = abs(there.z - here.z) > .5 ? 0. : 1.;
        // Neither may anything nearer that is standing still.
        w *= there.w < here.w * .7 ? clamp(length(there.xy * uSize) / len, 0., 1.) : 1.;
        sum += texture2D(uScene, at).rgb * w;
        total += w;
      }
      c.rgb = sum / total;
    }
    gl_FragColor = c;
  }`;

/** Depth of field for long lenses: a disc of samples as wide as the blur. */
export const FOCUS = /* glsl */ `
  varying vec2 vUv;
  ${SCENE_GLSL}
  uniform sampler2D uScene;
  uniform vec2 uSize;
  uniform vec2 uFocus; // distance, aperture
  float blur(float z) { return min(uFocus.y * abs(z - uFocus.x) / max(z, 1.), 1.) * uSize.y * .013; }
  void main() {
    float z = sceneDepth(vUv), r = blur(z);
    vec3 sum = texture2D(uScene, vUv).rgb;
    float total = 1., a = dither(gl_FragCoord.xy) * 6.28318, reach = uSize.y * .013 * min(1., uFocus.y);
    for (int i = 0; i < 26; i++) {
      float d = sqrt((float(i) + .5) / 26.) * reach;
      vec2 at = vUv + vec2(cos(a), sin(a)) * d / uSize;
      a += 2.3999632;
      float zs = sceneDepth(at), rs = blur(zs);
      // Blurred things spread over sharp ones only when they are in front.
      if (zs > z) rs = min(rs, r * 2.);
      float w = smoothstep(d - 1., d + 1., rs);
      sum += min(texture2D(uScene, at).rgb, vec3(60.)) * w;
      total += w;
    }
    gl_FragColor = vec4(sum / total, 1.);
  }`;

export const SHRINK = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uFrom;
  uniform vec2 uTexel;
  uniform float uFirst;
  vec3 tap(float x, float y) { return texture2D(uFrom, vUv + vec2(x, y) * uTexel).rgb; }
  // Averages by inverse brightness, so that a single glittering pixel does not flash.
  vec3 calm(vec3 a, vec3 b, vec3 c, vec3 d) {
    vec4 w = 1. / (1. + vec4(dot(a, vec3(.33)), dot(b, vec3(.33)), dot(c, vec3(.33)), dot(d, vec3(.33))));
    return (a * w.x + b * w.y + c * w.z + d * w.w) / dot(w, vec4(1.));
  }
  void main() {
    vec3 a = tap(-2., 2.), b = tap(0., 2.), c = tap(2., 2.), d = tap(-2., 0.), e = tap(0., 0.), f = tap(2., 0.), g = tap(-2., -2.), h = tap(0., -2.), i = tap(2., -2.);
    vec3 j = tap(-1., 1.), k = tap(1., 1.), l = tap(-1., -1.), m = tap(1., -1.);
    vec3 o = uFirst > .5
      ? calm(j, k, l, m) * .5 + (calm(a, b, d, e) + calm(b, c, e, f) + calm(d, e, g, h) + calm(e, f, h, i)) * .125
      : e * .125 + (a + c + g + i) * .03125 + (b + d + f + h) * .0625 + (j + k + l + m) * .125;
    gl_FragColor = vec4(min(o, vec3(4000.)), 1.);
  }`;

export const SPREAD = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uFrom, uSame;
  uniform vec2 uTexel;
  uniform float uShare;
  void main() {
    vec4 d = uTexel.xyxy * vec4(1., 1., -1., 0.);
    vec3 s = texture2D(uFrom, vUv - d.xy).rgb + texture2D(uFrom, vUv - d.wy).rgb * 2. + texture2D(uFrom, vUv - d.zy).rgb
      + texture2D(uFrom, vUv + d.zw).rgb * 2. + texture2D(uFrom, vUv).rgb * 4. + texture2D(uFrom, vUv + d.xw).rgb * 2.
      + texture2D(uFrom, vUv + d.zy).rgb + texture2D(uFrom, vUv + d.wy).rgb * 2. + texture2D(uFrom, vUv + d.xy).rgb;
    gl_FragColor = vec4(mix(texture2D(uSame, vUv).rgb, s / 16., uShare), 1.);
  }`;

/** Stretches the brightest points sideways, as an anamorphic lens does. */
export const STREAK = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uFrom;
  uniform vec2 uStep;
  uniform float uThreshold;
  void main() {
    vec3 s = vec3(0.);
    float total = 0.;
    for (int i = -7; i <= 7; i++) {
      float w = exp(-abs(float(i)) * .28);
      vec3 c = texture2D(uFrom, vUv + uStep * float(i)).rgb;
      if (uThreshold > 0.) {
        // Only the middle of a light streaks, which keeps the line thin.
        vec2 up = vec2(0., .012), at = vUv + uStep * float(i);
        c = min(c, min(texture2D(uFrom, at + up).rgb, texture2D(uFrom, at - up).rgb));
        c *= smoothstep(uThreshold, uThreshold * 3., max(c.r, max(c.g, c.b)));
      }
      s += min(c, vec3(400.)) * w;
      total += w;
    }
    gl_FragColor = vec4(s / total, 1.);
  }`;

/** Lens, exposure and film: scene light in, print colours out, brightness in alpha for the edge filter. */
export const DEVELOP = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uScene, uBloom, uHalo, uStreak;
  uniform highp sampler3D uLookA, uLookB;
  uniform float uExposure, uLookMix, uTableSize, uBloomShare, uHalation, uStreaks, uAberration, uAspect, uVignette;
  vec3 print(sampler3D look, vec3 c) {
    vec3 t = clamp((log2(max(c, vec3(1e-9)) / .18) + ${STOPS_BELOW.toFixed(1)}) / ${(STOPS_BELOW + STOPS_ABOVE).toFixed(1)}, 0., 1.);
    return texture(look, t * (1. - 1. / uTableSize) + .5 / uTableSize).rgb;
  }
  void main() {
    vec2 d = vUv - .5;
    float r2 = dot(d * vec2(uAspect, 1.), d * vec2(uAspect, 1.));
    vec2 split = d * r2 * uAberration;
    vec3 c = vec3(texture2D(uScene, vUv + split).r, texture2D(uScene, vUv).g, texture2D(uScene, vUv - split).b);
    c = mix(c, texture2D(uBloom, vUv).rgb, uBloomShare);
    // Light that passes through the film bounces off its back and returns red.
    vec3 halo = texture2D(uHalo, vUv).rgb;
    c += vec3(1., .24, .05) * max(0., dot(halo, vec3(.3, .6, .1)) - dot(c, vec3(.3, .6, .1)) * .5) * uHalation;
    c += texture2D(uStreak, vUv).rgb * vec3(.32, .58, 1.) * uStreaks;
    float corner = 1. - uVignette * smoothstep(.12, 1.05, r2);
    c *= uExposure * corner * corner;
    vec3 o = print(uLookA, c);
    if (uLookMix > 0.) o = mix(o, print(uLookB, c), uLookMix);
    gl_FragColor = vec4(o, dot(o, vec3(.299, .587, .114)));
  }`;

/** Smooths leftover jagged edges, scales to the screen, then adds grain and the cinema frame. */
export const PRINT = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uFrom;
  uniform vec2 uTexel, uScreen;
  uniform float uGrain, uFilmFrame, uBars, uFade, uSharpen;
  float hash(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float soft(vec2 p, float seed) {
    vec2 i = floor(p), f = fract(p);
    return mix(mix(hash(vec3(i, seed)), hash(vec3(i + vec2(1, 0), seed)), f.x), mix(hash(vec3(i + vec2(0, 1), seed)), hash(vec3(i + vec2(1, 1), seed)), f.x), f.y);
  }
  vec3 smoothEdges(vec2 uv) {
    vec4 m = texture2D(uFrom, uv);
    float n = texture2D(uFrom, uv + vec2(0., uTexel.y)).a, s = texture2D(uFrom, uv - vec2(0., uTexel.y)).a;
    float e = texture2D(uFrom, uv + vec2(uTexel.x, 0.)).a, w = texture2D(uFrom, uv - vec2(uTexel.x, 0.)).a;
    float lo = min(m.a, min(min(n, s), min(e, w))), hi = max(m.a, max(max(n, s), max(e, w)));
    float range = hi - lo;
    if (range < max(.035, hi * .1)) return m.rgb + (m.rgb * 4. - texture2D(uFrom, uv + uTexel * vec2(.7, .7)).rgb - texture2D(uFrom, uv + uTexel * vec2(-.7, .7)).rgb - texture2D(uFrom, uv + uTexel * vec2(.7, -.7)).rgb - texture2D(uFrom, uv - uTexel * .7).rgb) * uSharpen;
    float nw = texture2D(uFrom, uv + uTexel * vec2(-1., 1.)).a, ne = texture2D(uFrom, uv + uTexel).a;
    float sw = texture2D(uFrom, uv - uTexel).a, se = texture2D(uFrom, uv + uTexel * vec2(1., -1.)).a;
    float across = abs(nw + ne - 2. * n) + 2. * abs(w + e - 2. * m.a) + abs(sw + se - 2. * s);
    float down = abs(nw + sw - 2. * w) + 2. * abs(n + s - 2. * m.a) + abs(ne + se - 2. * e);
    bool level = down >= across;
    float a = level ? n : e, b = level ? s : w;
    float ga = abs(a - m.a), gb = abs(b - m.a);
    float side = ga >= gb ? 1. : -1.;
    vec2 to = (level ? vec2(0., uTexel.y) : vec2(uTexel.x, 0.)) * side;
    vec2 run = level ? vec2(uTexel.x, 0.) : vec2(0., uTexel.y);
    float mid = (m.a + (ga >= gb ? a : b)) * .5, steep = max(ga, gb) * .25;
    // Walk both ways along the edge to find how long this step in the staircase is.
    vec2 p = uv + to * .5;
    float dl = 0., dr = 0., vl = 0., vr = 0.;
    for (int i = 1; i <= 8; i++) { dl = float(i) * (i > 4 ? 1.8 : 1.); vl = texture2D(uFrom, p - run * dl).a - mid; if (abs(vl) >= steep) break; }
    for (int i = 1; i <= 8; i++) { dr = float(i) * (i > 4 ? 1.8 : 1.); vr = texture2D(uFrom, p + run * dr).a - mid; if (abs(vr) >= steep) break; }
    float near = min(dl, dr), end = dl < dr ? vl : vr;
    float shift = (m.a - mid < 0.) != (end < 0.) ? .5 - near / (dl + dr) : 0.;
    float blur = clamp(abs(((n + s + e + w) * 2. + nw + ne + sw + se) / 12. - m.a) / range, 0., 1.);
    blur = blur * blur * (3. - 2. * blur);
    return texture2D(uFrom, uv + to * max(shift, blur * blur * .7)).rgb;
  }
  void main() {
    vec3 c = smoothEdges(vUv);
    // Film runs at 24 frames a second, and so does its grain.
    vec2 g = gl_FragCoord.xy * 1080. / max(uScreen.y, 720.);
    float seed = mod(uFilmFrame, 97.) + 1.;
    vec3 grain = vec3(soft(g * .82, seed), soft(g * .82 + 71., seed), soft(g * .74 + 139., seed)) - .5;
    grain = mix(vec3(grain.g), grain, .3);
    float y = dot(c, vec3(.3, .59, .11));
    c += grain * uGrain * .085 * (.25 + 1.5 * sqrt(max(0., y * (1. - y))));
    c *= 1. - uFade;
    float edge = abs(vUv.y - .5) * uScreen.y - uBars;
    c *= clamp(.5 - edge, 0., 1.);
    gl_FragColor = vec4(c + (hash(vec3(gl_FragCoord.xy, seed)) - .5) / 255., 1.);
  }`;
