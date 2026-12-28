/**
 * Clouds and crepuscular rays.
 *
 * Every pixel marches a ray through the air at reduced resolution. On the way it
 * collects sunlight scattered in clouds, and takes away the haze's share of
 * sunlight wherever a mountain, a building or a cloud stands in front of the sun.
 * What is left between those shadows are the beams of light.
 */
import { HalfFloatType, type Matrix4, type Texture, Vector2, Vector3, Vector4, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { createTarget, ScreenPass } from './gpu.ts';
import { AIR_GLSL, CLOUD_BASE, CLOUD_SPAN, CLOUD_TOP, worldUniforms } from './worldShading.ts';

/** Turns the depth buffer back into positions. Shared by every full-screen effect. */
export const SCENE_GLSL = /* glsl */ `
  uniform highp sampler2D uDepth;
  uniform vec3 uLinear, uEye, uRight, uUp, uForward;
  /** Distance along the view axis. */
  float viewDepth(float d) { return uLinear.y / ((uLinear.z > .5 ? d : 2. * d - 1.) + uLinear.x); }
  float sceneDepth(vec2 uv) { return viewDepth(texture2D(uDepth, uv).r); }
  /** World-space ray through a pixel, one metre long along the view axis. */
  vec3 viewRay(vec2 uv) { vec2 n = uv * 2. - 1.; return uForward + uRight * n.x + uUp * n.y; }
  float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }`;

const CLOUD_GLSL = /* glsl */ `
  uniform highp sampler3D uShape;
  uniform float uOvercast;
  const float BASE = ${CLOUD_BASE}., TOP = ${CLOUD_TOP}.;
  const float THICK = .034;
  float cloudDensity(vec3 p, float lod, bool fine) {
    float h = (p.y - BASE) / (TOP - BASE);
    if (h <= 0. || h >= 1.) return 0.;
    vec2 st = (p.xz + uCloudDrift) / ${CLOUD_SPAN}.;
    vec4 m = textureLod(uCloudMap, st, 0.);
    float c = smoothstep(1. - uCloudCover, 1.28 - uCloudCover, m.r);
    if (c <= 0.) return 0.;
    // Flat bottoms, and tops that rise highest in the middle of a cloud.
    float top = mix(.22, .95, m.g) * (.35 + .65 * c);
    float body = c * smoothstep(0., .06, h) * smoothstep(top, top * .45, h);
    vec3 q = vec3(p.x + uCloudDrift.x, p.y - uTime * 1.5, p.z + uCloudDrift.y);
    // The large noise has wider cells, so it can stay sharper than the small one.
    vec3 n = textureLod(uShape, q / 3600., max(0., lod - 2.2)).rgb;
    float d = body * 1.12 - (1. - n.r) * .82;
    if (d <= 0.) return 0.;
    if (fine) {
      // Erode the edges: wispy underneath, puffy on top.
      vec3 e = textureLod(uShape, q / 760., lod).rgb;
      float wear = mix(1. - (e.g * .65 + e.b * .35), e.g * .65 + e.b * .35, .35 * smoothstep(.0, .25, h));
      d -= wear * .34 * (1. - clamp(d * 1.6, 0., 1.));
    }
    return clamp(d * 2.6, 0., 1.);
  }
  float lobe(float c, float g) { return .0795775 * (1. - g * g) / pow(1. + g * g - 2. * g * c, 1.5); }
  // Light scattered many times keeps going forward, less so each time.
  float cloudPhase(float c, float spread) { return mix(lobe(c, -.18 * spread), lobe(c, .82 * spread), .62); }
  vec3 cloudGlow(vec3 p, float c, float lod, float d) {
    float depth = 0., s = 34.;
    vec3 q = p;
    for (int k = 0; k < CLOUD_LIGHT_STEPS; k++) {
      q += uLightDir * s;
      depth += cloudDensity(q, lod + float(k) * .5, k < 2) * s;
      s *= 2.1;
    }
    depth *= THICK;
    float direct = exp(-depth) * cloudPhase(c, 1.) + .52 * exp(-depth * .3) * cloudPhase(c, .55) + .3 * exp(-depth * .09) * cloudPhase(c, .25);
    // Thin edges scatter less than the depth behind them.
    direct *= mix(1., 1. - exp(-(depth + d * 24. * THICK) * 2.2), .35) * 1.35;
    float h = clamp((p.y - BASE) / (TOP - BASE), 0., 1.);
    vec3 sky = uAmbient * mix(.55, 1.15, sqrt(h));
    return uLight * direct * 3.1 + sky + uFlash * vec3(1.6, 1.8, 2.4) * exp(-depth * .1);
  }`;

const MARCH = /* glsl */ `
  varying vec2 vUv;
  #define cameraPosition uEye
  ${SCENE_GLSL}
  ${AIR_GLSL}
  ${CLOUD_GLSL}
  uniform sampler2D uHistory;
  uniform mat4 uPreviousView;
  uniform vec3 uMoved;
  uniform float uFrame, uKeep;

  void main() {
    vec3 ray = viewRay(vUv);
    float stretch = length(ray);
    vec3 dir = ray / stretch;
    float reach = sceneDepth(vUv) * stretch;
    // Whatever is this close is a jet. March past it, so that nothing smears round its edges.
    if (reach < 90.) reach = 1e6;
    // Golden-ratio steps through time visit every offset evenly within a few frames.
    float noise = fract(dither(gl_FragCoord.xy) + mod(uFrame, 64.) * .61803399);
    float c = dot(dir, uLightDir);

    // ── Shadows in the haze ──
    vec3 lost = vec3(0.);
    float span = min(reach, 24000.), before = 0.;
    vec3 glow = uAirR * .0596831 * (1. + c * c), dust = vec3(uAirM * .9 * mix(lobe(c, .76), .0795775, .15));
    vec3 thick = vec3(0.);
    for (int i = 0; i < SHAFT_STEPS; i++) {
      float x = (float(i) + noise) / float(SHAFT_STEPS);
      float t = span * x * sqrt(x) , dt = t - before;
      before = t;
      vec3 p = uEye + dir * t;
      float hr = exp(-max(p.y, 0.) / 8000.), hm = exp(-max(p.y, 0.) / 1200.);
      thick += (uAirR * hr + uAirM * hm) * dt;
      float dark = 1. - sunVisibility(p);
      lost += exp(-thick) * dark * (glow * hr + dust * hm) * dt;
    }
    vec3 light = -lost * uLight * 1.25;
    // Never take away more than the haze put there.
    vec3 haze = airLight(dir) * (1. - airTransmittance(dir * span));
    light = max(light, -haze * .88);

    // ── Clouds ──
    float through = 1., where = min(reach, 5000.);
    float a = (BASE - uEye.y) / dir.y, b = (TOP - uEye.y) / dir.y;
    float t0 = max(0., min(a, b)), t1 = max(a, b);
    if (uEye.y > BASE && uEye.y < TOP) t0 = 0.;
    t1 = min(t1, min(reach, 42000.));
    if (t1 > t0 && uCloudCover > .02) {
      vec3 sum = vec3(0.);
      float mean = 0., weight = 0.;
      // The random start covers a whole stride, or some heights would never be sampled.
      float t = t0 + noise * (40. + t0 * .036) * 1.3;
      // Long strides through clear air. On reaching a cloud, go back and look closer.
      int misses = 9;
      for (int i = 0; i < CLOUD_STEPS; i++) {
        if (t > t1 || through < .015) break;
        float stride = 40. + t * .036, ds = misses > 5 ? stride * 1.3 : stride * .55;
        vec3 p = uEye + dir * t;
        float lod = max(0., log2(t / 2600.));
        float d = cloudDensity(p, lod, t < 20000.);
        if (d > .001 && misses > 5) {
          t = max(t0 + noise * stride * .55, t - stride * .75);
          misses = 0;
          continue;
        }
        if (d > .001) {
          misses = 0;
          // Fade the most distant clouds into the haze.
          d *= smoothstep(42000., 26000., t);
          float pass = exp(-d * THICK * ds);
          vec3 s = cloudGlow(p, c, lod, d) * (1. - pass) * through;
          sum += s;
          mean += t * (1. - pass) * through;
          weight += (1. - pass) * through;
          through *= pass;
          t += ds;
        } else {
          misses++;
          t += ds;
        }
      }
      if (weight > 0.) {
        where = mean / weight;
        // The air in front of the clouds.
        vec3 clear = airTransmittance(dir * where);
        sum = sum * clear + airLight(dir) * (1. - clear) * (1. - through);
        light = light * mix(through, 1., .5) + sum;
      }
    }

    vec4 now = vec4(light, through);
    // Blend with earlier frames, found again from where the cloud was seen then.
    vec4 old = uPreviousView * vec4(dir * where + uMoved, 1.);
    vec2 at = old.xy / old.w * .5 + .5;
    vec2 e = abs(at - .5);
    bool seen = old.w > 0. && max(e.x, e.y) < .5;
    vec4 past = texture2D(uHistory, at);
    gl_FragColor = seen && uKeep > 0. ? mix(now, past, uKeep) : now;
    if (any(isnan(gl_FragColor)) || any(isinf(gl_FragColor))) gl_FragColor = vec4(0., 0., 0., 1.);
  }`;

/** Lays the marched light over the full-size picture without bleeding across edges. */
const COMPOSITE = /* glsl */ `
  varying vec2 vUv;
  #define cameraPosition uEye
  ${SCENE_GLSL}
  ${AIR_GLSL}
  ${CLOUD_GLSL}
  uniform sampler2D uScene, uVolume;
  uniform vec2 uVolumeSize;
  uniform vec4 uHeat[2];
  uniform vec2 uHeatInfo;
  uniform float uAspect;

  void main() {
    float z = sceneDepth(vUv);
    vec2 uv = vUv;
    // Hot exhaust bends the light behind it.
    for (int k = 0; k < 2; k++) {
      vec2 from = uHeat[k].xy, along = uHeat[k].zw - from, d = vUv - from;
      along.x *= uAspect; d.x *= uAspect;
      float len = max(length(along), 1e-4);
      float x = dot(d, along) / (len * len), y = length(d - along * clamp(x, 0., 1.));
      float inside = smoothstep(1., .2, y / (uHeatInfo.y * (.4 + x * 1.3))) * smoothstep(-.02, .1, x) * smoothstep(1., .45, x);
      if (inside > 0. && uHeatInfo.x > 0. && z > 20.) {
        vec2 q = vUv * vec2(uAspect, 1.) * 46. + vec2(0., -uTime * 9.);
        vec2 wobble = vec2(sin(q.x * 1.7 + q.y * 2.3 + uTime * 21.), cos(q.y * 2.9 - q.x * 1.1 + uTime * 27.)) + .5 * vec2(sin(q.y * 6.1 - uTime * 43.), cos(q.x * 7.3 + uTime * 39.));
        vec2 shifted = vUv + wobble * inside * uHeatInfo.x * .0017;
        if (sceneDepth(shifted) > 20.) uv = shifted;
      }
    }
    vec3 color = texture2D(uScene, uv).rgb;
    vec3 ray = viewRay(vUv);
    float stretch = length(ray);
    if (z * stretch < 90.) {
      // Close to the camera: only the fog we are flying through.
      vec3 p = uEye + ray * z * .5;
      float d = cloudDensity(p, 0., true);
      if (d > 0.) {
        float pass = exp(-d * THICK * z * stretch);
        color = color * pass + cloudGlow(p, dot(ray / stretch, uLightDir), 1., d) * (1. - pass);
      }
      gl_FragColor = vec4(color, 1.);
      return;
    }
    vec2 st = vUv * uVolumeSize - .5, i = floor(st), f = st - i;
    vec4 sum = vec4(0.);
    float total = 0.;
    for (int k = 0; k < 4; k++) {
      vec2 o = vec2(k & 1, k >> 1), at = (i + o + .5) / uVolumeSize;
      vec2 b = mix(1. - f, f, o);
      float near = sceneDepth(at);
      if (near < 90.) near = 1e5;
      float w = b.x * b.y / (.004 + abs(near - min(z, 1e5)) / min(z, 1e5)) + 1e-5;
      sum += texture2D(uVolume, at) * w;
      total += w;
    }
    sum /= total;
    gl_FragColor = vec4(max(vec3(0.), color * sum.a + sum.rgb), 1.);
  }`;

export interface ViewUniforms {
  uDepth: { value: Texture | null };
  uLinear: { value: Vector3 };
  uEye: { value: Vector3 };
  uRight: { value: Vector3 };
  uUp: { value: Vector3 };
  uForward: { value: Vector3 };
}

export class Volumetrics {
  private targets: WebGLRenderTarget[] = [];
  private march: ScreenPass;
  private composite: ScreenPass;
  private frame = 0;
  private fresh = true;
  readonly heat = [new Vector4(), new Vector4()];
  readonly heatInfo = new Vector2();

  constructor(view: ViewUniforms, shape: Texture, high: boolean) {
    const defines = { SHAFT_STEPS: high ? 26 : 12, CLOUD_STEPS: high ? 88 : 40, CLOUD_LIGHT_STEPS: high ? 5 : 3 };
    const shared = { ...worldUniforms, ...view, uShape: { value: shape }, uOvercast: { value: 0 } };
    this.march = new ScreenPass(
      MARCH,
      { ...shared, uHistory: { value: null }, uPreviousView: { value: null }, uMoved: { value: new Vector3() }, uFrame: { value: 0 }, uKeep: { value: 0 } },
      { defines },
    );
    this.composite = new ScreenPass(
      COMPOSITE,
      { ...shared, uScene: { value: null }, uVolume: { value: null }, uVolumeSize: { value: new Vector2() }, uHeat: { value: this.heat }, uHeatInfo: { value: this.heatInfo }, uAspect: { value: 1 } },
      { defines },
    );
  }

  resize(width: number, height: number, scale: number) {
    for (const t of this.targets) t.dispose();
    this.targets = [0, 1].map(() => createTarget(width * scale, height * scale, { type: HalfFloatType }));
    this.composite.uniforms.uAspect.value = width / height;
    this.fresh = true;
  }

  /** Forget earlier frames, after a cut. */
  reset() {
    this.fresh = true;
  }

  render(renderer: WebGLRenderer, scene: Texture, out: WebGLRenderTarget, previousView: Matrix4, moved: Vector3, flash: number) {
    const [to, from] = this.frame++ % 2 ? this.targets : [this.targets[1], this.targets[0]];
    const m = this.march.uniforms;
    m.uHistory.value = from.texture;
    m.uPreviousView.value = previousView;
    m.uMoved.value.copy(moved);
    m.uFrame.value = this.frame;
    m.uKeep.value = this.fresh ? 0 : flash > 0.02 ? 0.6 : 0.91;
    this.fresh = false;
    this.march.render(renderer, to);
    const c = this.composite.uniforms;
    c.uScene.value = scene;
    c.uVolume.value = to.texture;
    c.uVolumeSize.value.set(to.width, to.height);
    this.composite.render(renderer, out);
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    this.march.dispose();
    this.composite.dispose();
  }
}
