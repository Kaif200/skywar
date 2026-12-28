/**
 * Where everything sits, in metres. +x is east, -z is north, sea level is y = 0.
 * Shared by the game, the terrain generator and the data the server uses, so it
 * must not import anything that needs a browser.
 */
export const WORLD_SIZE = 26000;
export const PLAY_RADIUS = 13500;

/** Detailed ground: 12.7 m per sample over the whole playable area. Heights are stored in 5 cm steps. */
export const NEAR = { size: WORLD_SIZE, res: 2048, min: -200, max: -200 + 65535 * 0.05 };
/** Coarse ground to the horizon: about 203 m per sample over 208 km. */
export const FAR = { size: 208000, res: 1024, min: -200, max: 4300 };
/** Water flow, sediment, sky visibility and moisture, 25 m per sample. */
export const MAPS = { size: WORLD_SIZE, res: 1024 };

export interface LandingPad {
  id: 'airbase' | 'carrier';
  name: string;
  x: number;
  z: number;
  height: number;
  /** Compass heading of the strip, radians. */
  heading: number;
  length: number;
  width: number;
}

export const AIRBASE: LandingPad = {
  id: 'airbase', name: 'Port Ansel', x: -2600, z: 2700, height: 32, heading: 0, length: 2400, width: 60,
};
export const CARRIER: LandingPad = {
  id: 'carrier', name: 'CV Meridian', x: -10400, z: 1500, height: 21, heading: 0.35, length: 340, width: 62,
};
export const PADS = [AIRBASE, CARRIER];

/** The city of Ansel. A square grid of cells whose west edge is a quay on the open sea. */
export const CITY = { name: 'Ansel', x: -5700, z: 3900, height: 9, cells: 84, cell: 22 };
export const CITY_SIZE = CITY.cells * CITY.cell;
export const CITY_WEST = CITY.x - CITY_SIZE / 2;

/** Position relative to a strip: `along` its heading, `cross` to its right. */
export function padCoords(pad: LandingPad, x: number, z: number) {
  const dx = x - pad.x;
  const dz = z - pad.z;
  const s = Math.sin(pad.heading);
  const c = Math.cos(pad.heading);
  return { along: dx * s - dz * c, cross: dx * c + dz * s };
}
