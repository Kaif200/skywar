import { Color, Vector3 } from 'three';
import type { Weather } from '../game/scenarios.ts';
import { SUN_IRRADIANCE, sunTransmittance } from '../render/atmosphere.ts';
import { clamp, damp, lerp, smoothstep } from '../utils/math.ts';

/** Light and weather, updated once per frame and read by everything that draws. */
export const daylight = {
  /** Where the sun and moon really are, even below the horizon. */
  sunDir: new Vector3(0, 1, 0),
  moonDir: new Vector3(0, -1, 0),
  /** Whichever of the two lights the scene. */
  lightDir: new Vector3(0, 1, 0),
  /** Its irradiance after crossing the air and any cloud. */
  light: new Color(),
  moonLight: new Color(),
  /** Mean radiance of the sky, for things lit by all of it at once. */
  ambient: new Color(),
  overcastColor: new Color(),
  night: 0,
  /** Share of the sky covered by cloud, and how solid the grey layer above is. */
  cover: 0.4,
  overcast: 0,
  /** Haze in the lower air, relative to a clear day. */
  haze: 1,
  /** 0 dry, 1 soaked. */
  wetness: 0,
  wind: 6,
  flash: 0,
  exposure: 0.3,
};

const WEATHER: Record<Weather, { cover: number; overcast: number; haze: number; wetness: number; wind: number }> = {
  clear: { cover: 0.32, overcast: 0, haze: 1.6, wetness: 0.12, wind: 5 },
  cloudy: { cover: 0.56, overcast: 0.12, haze: 2.6, wetness: 0.35, wind: 8 },
  storm: { cover: 0.9, overcast: 0.86, haze: 9, wetness: 1, wind: 15 },
};

const MOON = new Color(0.058, 0.07, 0.094);
const tint = new Color();

export function updateDaylight(hour: number, weather: Weather, altitude: number, dt: number, snap = false) {
  const d = daylight;
  const angle = ((hour - 6) / 12) * Math.PI;
  d.sunDir.set(Math.cos(angle), Math.sin(angle), 0.42).normalize();
  // The moon rides opposite the sun but keeps to the southern sky.
  d.moonDir.set(-Math.cos(angle), -Math.sin(angle) * 0.8 + 0.12, 0.5).normalize();

  const w = WEATHER[weather];
  const rate = snap ? 1000 : 0.5;
  d.cover = damp(d.cover, w.cover, rate, dt);
  d.overcast = damp(d.overcast, w.overcast, rate, dt);
  d.haze = damp(d.haze, w.haze, rate, dt);
  d.wetness = damp(d.wetness, w.wetness, rate, dt);
  d.wind = damp(d.wind, w.wind, rate, dt);

  const elevation = Math.asin(d.sunDir.y);
  const moonElevation = Math.asin(d.moonDir.y);
  d.night = 1 - smoothstep(-0.2, 0.03, elevation);
  const throughCloud = 1 - d.overcast * 0.93;

  d.moonLight.copy(MOON).multiplyScalar(d.night);
  const sun = sunTransmittance(elevation, altitude, d.haze * 0.6, tint).multiply(SUN_IRRADIANCE);
  const sunPower = sun.r + sun.g + sun.b;
  // Hand over from sun to moon while neither is bright enough to notice.
  if (sunPower > 0.02 || elevation > -0.02) {
    d.lightDir.copy(d.sunDir);
    d.light.copy(sun);
  } else {
    d.lightDir.copy(d.moonDir);
    d.light.copy(d.moonLight).multiplyScalar(smoothstep(-0.02, -0.12, elevation) * smoothstep(0.02, 0.2, moonElevation));
  }
  d.light.multiplyScalar(throughCloud);

  d.flash = Math.max(0, d.flash - dt * 4.5);
  if (weather === 'storm' && Math.random() < dt * 0.14) d.flash = 1;

  // Sky brightness falls off smoothly through twilight, long after the sun has set.
  const twilight = Math.exp(-Math.max(0, -elevation) * 26);
  const sky = 0.62 * smoothstep(-0.3, 0.55, elevation) * twilight + 0.0045 * d.night;
  const warm = smoothstep(0.35, 0.02, Math.abs(elevation));
  d.ambient.setRGB(sky * lerp(0.62, 0.95, warm), sky * lerp(0.82, 0.86, warm), sky * lerp(1.18, 0.98, warm));
  const grey = 0.52 * smoothstep(-0.16, 0.6, elevation) + 0.0055 * d.night + d.flash * 0.9;
  d.overcastColor.setRGB(grey * 0.94, grey, grey * 1.07);
  d.ambient.lerp(d.overcastColor, d.overcast);

  // Exposure follows the light like an eye or a camera would, but not all the way,
  // so dusk still reads as dusk and night as night.
  const lit = Math.max(0, d.lightDir.y);
  const key = (0.2126 * d.light.r + 0.7152 * d.light.g + 0.0722 * d.light.b) * (0.3 + 0.7 * lit) + d.ambient.g * 2.6;
  d.exposure = damp(d.exposure, clamp(1.42 / (key + 0.022) ** 0.72, 0.18, 9) * lerp(1, 0.6, d.night), snap ? 1000 : 1.6, dt);
}
