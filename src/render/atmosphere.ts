/**
 * Sky and air, after Hillaire, "A Scalable and Production Ready Sky and
 * Atmosphere Rendering Technique" (2020).
 *
 * Small lookup textures hold how much light crosses the atmosphere, how much is
 * scattered more than once, and finally what the whole sky looks like from the
 * camera. Rayleigh scattering off air makes the sky and distant mountains blue
 * and sunsets red. Mie scattering off haze makes the glow round the sun.
 */
import { Color, RepeatWrapping, Vector3, type WebGLRenderer } from 'three';
import { createTarget, ScreenPass } from './gpu.ts';

/** Irradiance of the unfiltered sun, in the scene's own light units. */
export const SUN_IRRADIANCE = new Color(10, 9.7, 9.3);

const GROUND = 6360;
const TOP = 6460;
const RAYLEIGH = [5.802e-3, 13.558e-3, 33.1e-3];
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
const MIE_SCATTER = 3.996e-3;
const MIE_EXTINCT = 4.44e-3;

/** Distances here are kilometres from the centre of the planet. */
const MEDIUM = /* glsl */ `
  #define PI 3.14159265
  const float GROUND = ${GROUND}., TOP = ${TOP}.;
  uniform float uHaze;
  void medium(float h, out vec3 rayleigh, out float mie, out vec3 extinction) {
    rayleigh = vec3(${RAYLEIGH}) * exp(-h / 8.);
    float d = exp(-h / 1.2) * uHaze;
    mie = ${MIE_SCATTER} * d;
    extinction = rayleigh + ${MIE_EXTINCT} * d + vec3(${OZONE}) * max(0., 1. - abs(h - 25.) / 15.);
  }
  // Distance along a ray to a sphere, or -1.
  float hit(float r, float mu, float R, bool far) {
    float b = r * mu, d = b * b - r * r + R * R;
    if (d < 0.) return -1.;
    float t = far ? -b + sqrt(d) : -b - sqrt(d);
    return t >= 0. ? t : -1.;
  }`;

const TRANSMITTANCE_LOOKUP = /* glsl */ `
  uniform sampler2D uTransmittance;
  vec3 transmittance(float r, float mu) {
    const float H = ${Math.sqrt(TOP ** 2 - GROUND ** 2)};
    float rho = sqrt(max(0., r * r - GROUND * GROUND));
    float d = max(0., -r * mu + sqrt(max(0., r * r * (mu * mu - 1.) + TOP * TOP)));
    float near = TOP - r, far = rho + H;
    return texture2D(uTransmittance, vec2((d - near) / (far - near), rho / H)).rgb;
  }
  // Sunlight arriving at a point: filtered by the air, and gone behind the planet.
  vec3 sunlight(float r, float mu) {
    float horizon = -sqrt(max(0., 1. - (GROUND / r) * (GROUND / r)));
    return transmittance(r, mu) * smoothstep(-.012, .012, mu - horizon);
  }`;

const SKY_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  ${MEDIUM}
  ${TRANSMITTANCE_LOOKUP}
  uniform sampler2D uMulti;
  uniform vec3 uSunDir, uMoonDir, uSunLight, uMoonLight, uOvercastColor;
  uniform float uAltitude, uOvercast;
  float rayleighPhase(float c) { return .0596831 * (1. + c * c); }
  float miePhase(float c) {
    const float g = .8;
    return .1193662 * (1. - g * g) * (1. + c * c) / ((2. + g * g) * pow(1. + g * g - 2. * g * c, 1.5));
  }
  vec3 multi(float h, float mu) { return texture2D(uMulti, vec2(.5 + .5 * mu, h / (TOP - GROUND))).rgb; }
  void main() {
    float v = vUv.y * 2. - 1.;
    float elevation = sign(v) * v * v * PI * .5;
    float azimuth = (vUv.x - .5) * 2. * PI;
    vec3 dir = vec3(cos(elevation) * cos(azimuth), sin(elevation), cos(elevation) * sin(azimuth));
    float r = GROUND + max(uAltitude, .002);
    float ground = hit(r, dir.y, GROUND, false);
    float reach = ground > 0. ? ground : hit(r, dir.y, TOP, true);
    float cs = dot(dir, uSunDir), cm = dot(dir, uMoonDir);
    float ray = rayleighPhase(cs), haze = miePhase(cs), rayMoon = rayleighPhase(cm), hazeMoon = miePhase(cm);
    vec3 light = vec3(0.), through = vec3(1.);
    float before = 0.;
    const int N = 40;
    for (int i = 0; i < N; i++) {
      // Short steps near the eye, where the air is thickest.
      float x = (float(i) + 1.) / float(N);
      float t = reach * x * x, dt = t - before, at = before + dt * .4;
      before = t;
      vec3 p = vec3(0., r, 0.) + dir * at;
      float pr = length(p), h = max(0., pr - GROUND);
      vec3 up = p / pr, scatterR, extinct;
      float scatterM;
      medium(h, scatterR, scatterM, extinct);
      float ms = dot(up, uSunDir), mm = dot(up, uMoonDir);
      vec3 s = uSunLight * (sunlight(pr, ms) * (scatterR * ray + scatterM * haze) + multi(h, ms) * (scatterR + scatterM))
             + uMoonLight * (sunlight(pr, mm) * (scatterR * rayMoon + scatterM * hazeMoon) + multi(h, mm) * (scatterR + scatterM));
      vec3 step = exp(-extinct * dt);
      light += through * (s - s * step) / extinct;
      through *= step;
    }
    // Under cloud the dome is a soft grey, brighter overhead than at the horizon.
    vec3 cloud = uOvercastColor * mix(.72, 1.15, smoothstep(-.1, .9, dir.y));
    gl_FragColor = vec4(mix(light, cloud, uOvercast), 1.);
  }`;

/** Reads the sky texture by direction. Used by every material through the haze. */
export const SKY_LOOKUP = /* glsl */ `
  uniform sampler2D uSkyView;
  vec3 skyRadiance(vec3 d) {
    float e = asin(clamp(d.y, -1., 1.));
    return texture2D(uSkyView, vec2(atan(d.z, d.x) * .15915494 + .5, .5 + .5 * sign(e) * sqrt(abs(e) * .63661977))).rgb;
  }`;

export class Atmosphere {
  readonly uniforms = {
    uHaze: { value: 1 },
    uSunDir: { value: new Vector3(0, 1, 0) },
    uMoonDir: { value: new Vector3(0, -1, 0) },
    uSunLight: { value: SUN_IRRADIANCE.clone() },
    uMoonLight: { value: new Color(0, 0, 0) },
    uOvercastColor: { value: new Color(0, 0, 0) },
    uOvercast: { value: 0 },
    uAltitude: { value: 0.5 },
  };
  private transmittance = createTarget(256, 64);
  private multi = createTarget(32, 32);
  readonly sky = createTarget(384, 192, { wrapS: RepeatWrapping });
  private haze = -1;

  private transmittancePass = new ScreenPass(
    /* glsl */ `
    varying vec2 vUv;
    ${MEDIUM}
    void main() {
      const float H = ${Math.sqrt(TOP ** 2 - GROUND ** 2)};
      float rho = H * vUv.y, r = sqrt(rho * rho + GROUND * GROUND);
      float near = TOP - r, far = rho + H, d = near + vUv.x * (far - near);
      float mu = d == 0. ? 1. : clamp((H * H - rho * rho - d * d) / (2. * r * d), -1., 1.);
      vec3 depth = vec3(0.);
      const int N = 40;
      for (int i = 0; i < N; i++) {
        float t = d * (float(i) + .5) / float(N);
        vec3 a, e; float m;
        medium(sqrt(r * r + t * t + 2. * r * mu * t) - GROUND, a, m, e);
        depth += e * d / float(N);
      }
      gl_FragColor = vec4(exp(-depth), 1.);
    }`,
    { uHaze: this.uniforms.uHaze },
  );

  private multiPass = new ScreenPass(
    /* glsl */ `
    varying vec2 vUv;
    ${MEDIUM}
    ${TRANSMITTANCE_LOOKUP}
    void main() {
      float mu = vUv.x * 2. - 1., r = GROUND + max(.01, vUv.y * (TOP - GROUND));
      vec3 sun = vec3(sqrt(max(0., 1. - mu * mu)), mu, 0.);
      vec3 second = vec3(0.), again = vec3(0.);
      const int D = 64, N = 20;
      for (int k = 0; k < D; k++) {
        // Directions spread evenly over the sphere by the golden angle.
        float y = 1. - (float(k) + .5) * 2. / float(D), a = float(k) * 2.3999632;
        vec3 dir = vec3(cos(a) * sqrt(1. - y * y), y, sin(a) * sqrt(1. - y * y));
        float ground = hit(r, y, GROUND, false), reach = ground > 0. ? ground : hit(r, y, TOP, true);
        vec3 through = vec3(1.);
        for (int i = 0; i < N; i++) {
          float dt = reach / float(N);
          vec3 p = vec3(0., r, 0.) + dir * dt * (float(i) + .5);
          float pr = length(p);
          vec3 sr, e; float sm;
          medium(max(0., pr - GROUND), sr, sm, e);
          vec3 s = sr + sm, step = exp(-e * dt);
          second += through * (s * sunlight(pr, dot(p / pr, sun)) * .0795775) * (1. - step) / e;
          again += through * s * (1. - step) / e;
          through *= step;
        }
        if (ground > 0.) {
          vec3 n = normalize(vec3(0., r, 0.) + dir * ground);
          second += through * sunlight(GROUND + .01, dot(n, sun)) * max(0., dot(n, sun)) * .25 / PI;
        }
      }
      gl_FragColor = vec4(second / float(D) / (1. - again / float(D)), 1.);
    }`,
    { uHaze: this.uniforms.uHaze, uTransmittance: { value: this.transmittance.texture } },
  );

  private skyPass = new ScreenPass(SKY_FRAGMENT, {
    ...this.uniforms,
    uTransmittance: { value: this.transmittance.texture },
    uMulti: { value: this.multi.texture },
  });

  update(renderer: WebGLRenderer, altitude: number) {
    this.uniforms.uAltitude.value = Math.max(0, altitude) / 1000;
    if (Math.abs(this.haze - this.uniforms.uHaze.value) > 0.02) {
      this.haze = this.uniforms.uHaze.value;
      this.transmittancePass.render(renderer, this.transmittance);
      this.multiPass.render(renderer, this.multi);
    }
    this.skyPass.render(renderer, this.sky);
  }

  dispose() {
    for (const t of [this.transmittance, this.multi, this.sky]) t.dispose();
    for (const p of [this.transmittancePass, this.multiPass, this.skyPass]) p.dispose();
  }
}

/** How much of each colour survives the trip from the sun to a point, on the CPU. */
export function sunTransmittance(elevation: number, altitude: number, haze: number, out = new Color()) {
  const r = GROUND + Math.max(altitude, 0) / 1000;
  const mu = Math.sin(elevation);
  const horizon = -Math.sqrt(Math.max(0, 1 - (GROUND / r) ** 2));
  if (mu < horizon - 0.012) return out.setRGB(0, 0, 0);
  const reach = -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + TOP * TOP));
  const depth = [0, 0, 0];
  const N = 32;
  let before = 0;
  for (let i = 1; i <= N; i++) {
    const t = reach * (i / N) ** 2;
    const at = (t + before) / 2;
    const h = Math.max(0, Math.sqrt(r * r + at * at + 2 * r * mu * at) - GROUND);
    for (let c = 0; c < 3; c++)
      depth[c] += (RAYLEIGH[c] * Math.exp(-h / 8) + MIE_EXTINCT * haze * Math.exp(-h / 1.2) + OZONE[c] * Math.max(0, 1 - Math.abs(h - 25) / 15)) * (t - before);
    before = t;
  }
  const edge = Math.min(1, Math.max(0, (mu - horizon + 0.012) / 0.024));
  return out.setRGB(Math.exp(-depth[0]) * edge, Math.exp(-depth[1]) * edge, Math.exp(-depth[2]) * edge);
}
