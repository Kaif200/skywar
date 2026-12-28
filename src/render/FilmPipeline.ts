/**
 * Draws one frame of the film, in this order:
 *
 *   sky and light tables → reflections → the world (HDR) → clouds and light beams
 *   → fire, smoke and vapour → motion blur or focus → bloom → colour grade → print
 */
import {
  Data3DTexture, DepthTexture, FloatType, LinearFilter, Matrix4, type PerspectiveCamera, RGBAFormat, type Scene, UnsignedByteType,
  Vector2, Vector3, type WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import type { Weather } from '../game/scenarios.ts';
import { daylight } from '../environment/daylight.ts';
import { clamp, clamp01, damp } from '../utils/math.ts';
import { Atmosphere } from './atmosphere.ts';
import { createCloudNoise, type CloudNoise } from './cloudNoise.ts';
import { EnvironmentLight } from './environmentLight.ts';
import { film } from './filmState.ts';
import { createTarget, ScreenPass } from './gpu.ts';
import { bakeLook, directedLook, type GradeSetting, type LookId, LOOKS } from './grade.ts';
import { DEVELOP, FOCUS, MOTION_BLUR, PRINT, SHRINK, SPREAD, STREAK, VELOCITY } from './lens.ts';
import { LAYER, PlanarReflection } from './reflections.ts';
import { WorldShadows } from './shadowField.ts';
import { type ViewUniforms, Volumetrics } from './volumetrics.ts';
import { airSwitch, installWorldShading, worldUniforms } from './worldShading.ts';

export interface FilmSettings {
  high: boolean;
  grade: GradeSetting;
  grain: boolean;
  motionBlur: boolean;
}

export interface Conditions {
  hour: number;
  weather: Weather;
}

/** Uniforms for glowing and smoky things, which test depth themselves so that they can fade out softly. */
export const effectUniforms = {
  uDepth: { value: null as DepthTexture | null },
  uLinear: { value: new Vector3() },
  uPixel: { value: new Vector2() },
};
export const EFFECT_GLSL = /* glsl */ `
  uniform highp sampler2D uDepth;
  uniform vec3 uLinear;
  uniform vec2 uPixel;
  /** Distance along the view axis to whatever solid thing is behind this pixel. */
  float behind() { return uLinear.y / ((uLinear.z > .5 ? texture2D(uDepth, gl_FragCoord.xy * uPixel).r : 2. * texture2D(uDepth, gl_FragCoord.xy * uPixel).r - 1.) + uLinear.x); }`;

const TABLE = 33;
const LEVELS = 6;

/** Measures how long the graphics card works on each frame, where the browser allows it. */
class GpuClock {
  ms = 0;
  private gl: WebGL2RenderingContext;
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private waiting: WebGLQuery[] = [];
  private open: WebGLQuery | null = null;

  constructor(renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }
  begin() {
    if (!this.ext || this.waiting.length > 5) return;
    this.open = this.gl.createQuery();
    if (this.open) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.open);
  }
  end() {
    const { gl, ext } = this;
    if (!ext) return;
    if (this.open) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      this.waiting.push(this.open);
      this.open = null;
    }
    while (this.waiting.length && gl.getQueryParameter(this.waiting[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.waiting.shift()!;
      const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT) && ms > 0 && ms < 400) this.ms = this.ms ? this.ms * 0.9 + ms * 0.1 : ms;
    }
  }
}

export class FilmPipeline {
  readonly view: ViewUniforms = {
    uDepth: { value: null }, uLinear: effectUniforms.uLinear, uEye: { value: new Vector3() },
    uRight: { value: new Vector3() }, uUp: { value: new Vector3() }, uForward: { value: new Vector3() },
  };
  /** Internal resolution relative to the screen. */
  scale = 1;
  readonly clock: GpuClock;
  private renderer: WebGLRenderer;
  private settings: FilmSettings;
  private atmosphere = new Atmosphere();
  private noise: CloudNoise;
  private volumetrics: Volumetrics;
  private shadows: WorldShadows;
  private environment: EnvironmentLight;
  private reflection: PlanarReflection | null;

  private main!: WebGLRenderTarget;
  private lit!: WebGLRenderTarget;
  private spare!: WebGLRenderTarget;
  private speed!: WebGLRenderTarget;
  private down: WebGLRenderTarget[] = [];
  private up: WebGLRenderTarget[] = [];
  private streaks: WebGLRenderTarget[] = [];
  private print!: WebGLRenderTarget;
  private screen = new Vector2();
  private size = new Vector2();

  private velocity: ScreenPass;
  private blur: ScreenPass;
  private focus: ScreenPass;
  private shrink = new ScreenPass(SHRINK, { uFrom: { value: null }, uTexel: { value: new Vector2() }, uFirst: { value: 0 } });
  private spread = new ScreenPass(SPREAD, { uFrom: { value: null }, uSame: { value: null }, uTexel: { value: new Vector2() }, uShare: { value: 0.6 } });
  private streak = new ScreenPass(STREAK, { uFrom: { value: null }, uStep: { value: new Vector2() }, uThreshold: { value: 0 } });
  private develop: ScreenPass;
  private finish: ScreenPass;

  private tables = new Map<LookId, Data3DTexture>();
  private lookNow: LookId | null = null;
  private lookNext: LookId | null = null;
  private lookMix = 0;
  private time = 0;
  private slow = 0;
  private settle = 1.5;
  private ceiling = 1;

  private viewProjection = new Matrix4();
  private previousView = new Matrix4();
  private previousEye = new Vector3();
  private previousJet = new Matrix4();
  private moved = new Vector3();
  private tmp = new Matrix4();
  private drawn = false;

  constructor(renderer: WebGLRenderer, scene: Scene, settings: FilmSettings) {
    installWorldShading();
    this.renderer = renderer;
    this.settings = settings;
    this.clock = new GpuClock(renderer);
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    scene.fog = airSwitch;
    const { high } = settings;

    this.noise = createCloudNoise(renderer, high ? 128 : 64);
    this.volumetrics = new Volumetrics(this.view, this.noise.shape, high);
    this.shadows = new WorldShadows(renderer, high);
    this.environment = new EnvironmentLight(renderer);
    this.reflection = high ? new PlanarReflection(0.5) : null;
    worldUniforms.uSkyView.value = this.atmosphere.sky.texture;
    worldUniforms.uCloudMap.value = this.noise.map;

    this.velocity = new ScreenPass(VELOCITY, {
      ...this.view, uPreviousView: { value: this.previousView }, uMoved: { value: this.moved }, uShutter: { value: 1 },
      uToJet: { value: new Matrix4() }, uPreviousJet: { value: new Matrix4() }, uJetSize: { value: new Vector3() },
    });
    this.blur = new ScreenPass(MOTION_BLUR, { uScene: { value: null }, uVelocity: { value: null }, uSize: { value: this.size } }, { defines: { BLUR_STEPS: 12 } });
    this.focus = new ScreenPass(FOCUS, { ...this.view, uScene: { value: null }, uSize: { value: this.size }, uFocus: { value: new Vector2() } });
    this.develop = new ScreenPass(DEVELOP, {
      uScene: { value: null }, uBloom: { value: null }, uHalo: { value: null }, uStreak: { value: null }, uLookA: { value: null }, uLookB: { value: null },
      uExposure: { value: 1 }, uLookMix: { value: 0 }, uTableSize: { value: TABLE }, uBloomShare: { value: 0.05 }, uHalation: { value: 0 }, uStreaks: { value: 0 },
      uAberration: { value: 0.0035 }, uAspect: { value: 1 }, uVignette: { value: 0.22 },
    });
    this.finish = new ScreenPass(PRINT, {
      uFrom: { value: null }, uTexel: { value: new Vector2() }, uScreen: { value: this.screen }, uGrain: { value: 0 }, uFilmFrame: { value: 0 },
      uBars: { value: 0 }, uFade: { value: 0 }, uSharpen: { value: 0.06 },
    });
  }

  configure(settings: FilmSettings) {
    this.settings = settings;
  }

  /** `width` and `height` are the canvas's own pixels. */
  resize(width: number, height: number) {
    if (this.screen.x === width && this.screen.y === height) return;
    this.screen.set(width, height);
    this.ceiling = Math.min(1, Math.sqrt((this.settings.high ? 2560 * 1440 : 1280 * 720) / (width * height)));
    this.scale = Math.min(this.scale, this.ceiling);
    this.allocate();
  }

  private allocate() {
    this.release();
    const w = Math.max(320, Math.round((this.screen.x * this.scale) / 2) * 2);
    const h = Math.max(180, Math.round((this.screen.y * this.scale) / 2) * 2);
    this.size.set(w, h);
    const depthTexture = new DepthTexture(w, h, FloatType);
    this.main = createTarget(w, h, { depthBuffer: true, depthTexture, samples: this.settings.high ? 4 : 0 });
    this.lit = createTarget(w, h);
    this.spare = createTarget(w, h);
    this.speed = createTarget(w / 2, h / 2);
    this.print = createTarget(w, h, { type: UnsignedByteType });
    for (let k = 0; k < LEVELS; k++) this.down.push(createTarget(w >> (k + 1), h >> (k + 1)));
    for (let k = 0; k < LEVELS - 1; k++) this.up.push(createTarget(w >> (k + 1), h >> (k + 1)));
    this.streaks = [0, 1].map(() => createTarget(w >> 3, h >> 2));
    this.view.uDepth.value = effectUniforms.uDepth.value = depthTexture;
    effectUniforms.uPixel.value.set(1 / w, 1 / h);
    this.volumetrics.resize(w, h, this.settings.high ? 0.5 : 0.34);
    this.reflection?.resize(w, h);
    this.drawn = false;
  }

  private release() {
    for (const t of [this.main, this.lit, this.spare, this.speed, this.print, ...this.down, ...this.up, ...this.streaks]) t?.dispose();
    this.main?.depthTexture?.dispose();
    this.down = [];
    this.up = [];
    this.streaks = [];
  }

  private table(id: LookId) {
    let t = this.tables.get(id);
    if (!t) {
      t = new Data3DTexture(bakeLook(LOOKS[id], TABLE), TABLE, TABLE, TABLE);
      t.format = RGBAFormat;
      t.type = FloatType;
      t.minFilter = t.magFilter = LinearFilter;
      t.needsUpdate = true;
      this.tables.set(id, t);
    }
    return t;
  }

  private chooseLook(dt: number, conditions: Conditions) {
    const { grade } = this.settings;
    // A saved setting may name a look that no longer exists.
    const want = grade !== 'directed' && grade in LOOKS ? grade : directedLook(conditions.hour, conditions.weather);
    if (!this.lookNow || !this.drawn) {
      this.lookNow = want;
      this.lookNext = null;
    } else if (!this.lookNext && want !== this.lookNow) {
      this.lookNext = want;
      this.lookMix = 0;
    }
    if (this.lookNext && (this.lookMix += dt / 1.6) >= 1) {
      this.lookNow = this.lookNext;
      this.lookNext = null;
    }
    const a = LOOKS[this.lookNow];
    const b = this.lookNext ? LOOKS[this.lookNext] : a;
    const k = this.lookNext ? this.lookMix : 0;
    const u = this.develop.uniforms;
    u.uLookA.value = this.table(this.lookNow);
    u.uLookB.value = this.table(this.lookNext ?? this.lookNow);
    u.uLookMix.value = k;
    return { grain: a.grain + (b.grain - a.grain) * k, halation: a.halation + (b.halation - a.halation) * k };
  }

  /** Trades sharpness for smoothness when frames take too long, and back again when there is room. */
  private adapt(dt: number) {
    this.settle -= dt;
    const { ms } = this.clock;
    // Frames can also be late because the page is in the background or something else is busy.
    // Only blame the picture when drawing it takes up most of the time.
    const blame = ms ? ms > Math.max(12, dt * 600) : dt < 0.09;
    this.slow = damp(this.slow, dt > 1 / 45 && blame ? 1 : 0, 2, dt);
    if (this.settle > 0) return;
    const late = this.slow > 0.5;
    const early = this.slow < 0.05 && (!ms || ms < 11);
    let next = this.scale;
    if (late) next = this.scale * (ms ? clamp(Math.sqrt(13 / ms), 0.75, 0.92) : 0.88);
    else if (early && this.scale < this.ceiling) next = this.scale * 1.1;
    next = clamp(next, Math.min(0.5, this.ceiling), this.ceiling);
    // Without a clock, going up is a guess, so wait longer before trying.
    this.settle = late ? 1.2 : ms ? 2.5 : 8;
    if (Math.abs(next - this.scale) < 0.03) return;
    this.scale = next;
    this.allocate();
  }

  private syncWorld(dt: number) {
    const w = worldUniforms;
    const d = daylight;
    this.time += dt;
    w.uTime.value = this.time;
    w.uAirM.value = 4.44e-6 * d.haze;
    w.uCloudCover.value = d.cover;
    w.uCloudDrift.value.x -= d.wind * 1.6 * dt;
    w.uCloudDrift.value.y -= d.wind * 0.5 * dt;
    w.uFlash.value = d.flash;
    w.uNight.value = d.night;
    w.uWet.value = d.wetness;
    const a = this.atmosphere.uniforms;
    a.uHaze.value = d.haze;
    a.uSunDir.value.copy(d.sunDir);
    a.uMoonDir.value.copy(d.moonDir);
    a.uMoonLight.value.copy(d.moonLight);
    a.uOvercast.value = d.overcast;
    a.uOvercastColor.value.copy(d.overcastColor);
  }

  private syncView(camera: PerspectiveCamera) {
    const { view } = this;
    const m = camera.matrixWorld.elements;
    const p = camera.projectionMatrix.elements;
    view.uEye.value.copy(camera.position);
    view.uRight.value.set(m[0], m[1], m[2]).divideScalar(p[0]);
    view.uUp.value.set(m[4], m[5], m[6]).divideScalar(p[5]);
    view.uForward.value.set(-m[8], -m[9], -m[10]);
    view.uLinear.value.set(p[10], p[14], camera.reversedDepth ? 1 : 0);
    // Positions are kept relative to the camera, which leaves room for detail far from the origin.
    this.tmp.copy(camera.matrixWorldInverse).setPosition(0, 0, 0);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, this.tmp);
  }

  render(scene: Scene, camera: PerspectiveCamera, dt: number, conditions: Conditions) {
    const { renderer: r, view, settings } = this;
    this.adapt(dt);
    this.clock.begin();
    camera.updateMatrixWorld();
    // three.js only switches a camera to reversed depth once it is used.
    if (r.capabilities.reversedDepthBuffer && !camera.reversedDepth) {
      (camera as unknown as { _reversedDepth: boolean })._reversedDepth = true;
      camera.updateProjectionMatrix();
    }

    this.syncWorld(dt);
    this.atmosphere.update(r, camera.position.y);
    this.shadows.update(r, daylight.lightDir);
    this.environment.update(scene);
    this.syncView(camera);
    if (film.cut || !this.drawn) {
      this.previousView.copy(this.viewProjection);
      this.previousEye.copy(camera.position);
      this.previousJet.copy(film.jet.matrix);
      this.volumetrics.reset();
    }
    this.moved.copy(camera.position).sub(this.previousEye);

    this.reflection?.render(r, scene, camera);

    r.shadowMap.needsUpdate = true;
    camera.layers.set(LAYER.world);
    camera.layers.enable(LAYER.detail);
    r.setRenderTarget(this.main);
    r.clear();
    r.render(scene, camera);

    this.aimHeat(camera);
    this.volumetrics.render(r, this.main.texture, this.lit, this.previousView, this.moved, daylight.flash);

    camera.layers.set(LAYER.effects);
    r.setRenderTarget(this.lit);
    r.render(scene, camera);
    camera.layers.set(LAYER.world);
    camera.layers.enable(LAYER.detail);

    let now = this.lit;
    let other = this.spare;
    const swap = (pass: ScreenPass) => {
      pass.uniforms.uScene.value = now.texture;
      pass.render(r, other);
      [now, other] = [other, now];
    };
    if (film.aperture > 0.01) {
      this.focus.uniforms.uFocus.value.set(film.focus, film.aperture);
      swap(this.focus);
    }
    if (settings.motionBlur && this.drawn && !film.cut) {
      const u = this.velocity.uniforms;
      const { jet } = film;
      // The path from a point now, through the jet, to where that point was a frame ago.
      const eye = this.tmp.makeTranslation(camera.position.x, camera.position.y, camera.position.z);
      const toJet = (u.uToJet.value as Matrix4).copy(jet.matrix).invert().multiply(eye);
      const back = new Matrix4().makeTranslation(-this.previousEye.x, -this.previousEye.y, -this.previousEye.z);
      (u.uPreviousJet.value as Matrix4).copy(this.previousView).multiply(back.multiply(this.previousJet)).multiply(toJet);
      u.uJetSize.value.copy(jet.size).multiplyScalar(jet.shown ? 1 : 0);
      // A 180 degree shutter at 24 frames a second, whatever the actual frame rate.
      u.uShutter.value = clamp(1 / 48 / Math.max(dt, 1 / 240), 0.2, 2.2);
      this.velocity.render(r, this.speed);
      this.blur.uniforms.uVelocity.value = this.speed.texture;
      swap(this.blur);
    }

    this.glow(now);
    const looks = this.chooseLook(dt, conditions);
    const u = this.develop.uniforms;
    u.uScene.value = now.texture;
    u.uBloom.value = this.up[0].texture;
    u.uHalo.value = this.up[1].texture;
    u.uStreak.value = this.streaks[1].texture;
    u.uExposure.value = daylight.exposure;
    u.uHalation.value = looks.halation * 0.07;
    u.uStreaks.value = settings.high ? 0.03 : 0;
    u.uAspect.value = this.screen.x / this.screen.y;
    this.develop.render(r, this.print);

    const f = this.finish.uniforms;
    f.uFrom.value = this.print.texture;
    f.uTexel.value.set(1 / this.size.x, 1 / this.size.y);
    f.uGrain.value = settings.grain ? looks.grain : 0;
    f.uFilmFrame.value = Math.floor(performance.now() / (1000 / 24));
    const frame = this.screen.x / 2.39;
    f.uBars.value = this.screen.y / 2 - clamp01(film.bars) * Math.max(0, (this.screen.y - frame) / 2);
    f.uFade.value = clamp01(film.fade);
    this.finish.render(r, null);

    this.previousView.copy(this.viewProjection);
    this.previousEye.copy(view.uEye.value);
    this.previousJet.copy(film.jet.matrix);
    film.cut = false;
    this.drawn = true;
    this.clock.end();
  }

  /** Finds where the hot exhaust sits on screen. */
  private aimHeat(camera: PerspectiveCamera) {
    const v = new Vector3();
    film.plumes.forEach((p, i) => {
      const spot = this.volumetrics.heat[i];
      v.copy(p.from).project(camera);
      spot.x = v.x * 0.5 + 0.5;
      spot.y = v.y * 0.5 + 0.5;
      v.copy(p.to).project(camera);
      spot.z = v.x * 0.5 + 0.5;
      spot.w = v.y * 0.5 + 0.5;
    });
    const away = film.plumes[0].from.distanceTo(camera.position);
    this.volumetrics.heatInfo.set(film.jet.shown && away < 140 ? film.heat : 0, (camera.projectionMatrix.elements[5] * 1.1) / Math.max(away, 4));
  }

  private glow(from: WebGLRenderTarget) {
    const { renderer: r, shrink, spread, streak, down, up } = this;
    let source = from;
    for (let k = 0; k < LEVELS; k++) {
      shrink.uniforms.uFrom.value = source.texture;
      shrink.uniforms.uTexel.value.set(1 / source.width, 1 / source.height);
      shrink.uniforms.uFirst.value = k === 0 ? 1 : 0;
      shrink.render(r, down[k]);
      source = down[k];
    }
    for (let k = LEVELS - 2; k >= 0; k--) {
      const small = k === LEVELS - 2 ? down[k + 1] : up[k + 1];
      spread.uniforms.uFrom.value = small.texture;
      spread.uniforms.uSame.value = down[k].texture;
      spread.uniforms.uTexel.value.set(1 / small.width, 1 / small.height);
      spread.uniforms.uShare.value = 0.62;
      spread.render(r, up[k]);
    }
    const s = streak.uniforms;
    s.uFrom.value = down[1].texture;
    s.uThreshold.value = 5 / daylight.exposure;
    s.uStep.value.set(2 / down[1].width, 0);
    streak.render(r, this.streaks[0]);
    s.uFrom.value = this.streaks[0].texture;
    s.uThreshold.value = 0;
    s.uStep.value.set(9 / down[1].width, 0);
    streak.render(r, this.streaks[1]);
  }

  dispose() {
    this.release();
    for (const t of this.tables.values()) t.dispose();
    for (const p of [this.velocity, this.blur, this.focus, this.shrink, this.spread, this.streak, this.develop, this.finish]) p.dispose();
    this.atmosphere.dispose();
    this.noise.dispose();
    this.volumetrics.dispose();
    this.shadows.dispose();
    this.environment.dispose();
    this.reflection?.dispose();
  }
}
