/**
 * Every wall of the city from one material. Windows are not textures: for each
 * pixel of glass the shader follows the line of sight into a room behind it
 * (interior mapping), finds the wall, floor, ceiling or furniture it meets, and
 * lights that by day through the window and by night with a lamp.
 */
import { BoxGeometry, InstancedBufferAttribute, InstancedBufferGeometry, MeshStandardMaterial } from 'three';
import { extendMaterial } from '../render/worldShading.ts';
import { CITY } from '../environment/layout.ts';
import { cityPlan } from './cityPlan.ts';

export function cityBoxes() {
  const boxes = cityPlan().buildings.flat();
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const g = new InstancedBufferGeometry();
  g.index = box.index;
  g.setAttribute('position', box.getAttribute('position'));
  g.setAttribute('normal', box.getAttribute('normal'));
  g.setAttribute('uv', box.getAttribute('uv'));
  const place = new Float32Array(boxes.length * 3);
  const size = new Float32Array(boxes.length * 3);
  const kind = new Float32Array(boxes.length * 2);
  boxes.forEach((b, i) => {
    place.set([b.x, b.bottom, b.z], i * 3);
    size.set([b.w, b.top - b.bottom, b.d], i * 3);
    kind.set([b.style, b.seed], i * 2);
  });
  g.setAttribute('aPlace', new InstancedBufferAttribute(place, 3));
  g.setAttribute('aSize', new InstancedBufferAttribute(size, 3));
  g.setAttribute('aKind', new InstancedBufferAttribute(kind, 2));
  g.instanceCount = boxes.length;
  return g;
}

export const HASH_GLSL = /* glsl */ `
  float hash1(vec3 p) { p = fract(p * vec3(.1031, .1130, .1369)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }`;

const PARS = /* glsl */ `
  varying vec3 vPlace, vSize, vLocal, vFace;
  varying vec2 vKind;
  ${HASH_GLSL}
  // How much of a pixel falls between a and b.
  float span(float x, float a, float b, float w) { return clamp((x - a) / w + .5, 0., 1.) - clamp((x - b) / w + .5, 0., 1.); }

  /** What is seen in a room of a given size through a point on its window. d.z points inwards. */
  vec3 room(vec3 size, vec3 o, vec3 d, vec3 id, float lit, vec3 lamp, float office) {
    vec3 t3 = (step(vec3(0.), d) * size - o) / (abs(d) + 1e-4) * sign(d + 1e-6);
    float t = min(t3.x, min(t3.y, t3.z));
    vec3 h = o + d * t;
    float a = hash1(id), b = hash1(id + 7.1), c = hash1(id + 3.3);
    vec3 paint = mix(vec3(.62, .6, .56), office > .5 ? vec3(.5, .56, .6) : mix(vec3(.66, .5, .36), vec3(.42, .5, .44), b), c * .8);
    vec3 color;
    if (t == t3.y) {
      color = d.y > 0. ? vec3(.7) : mix(vec3(.2, .14, .09), vec3(.2, .22, .25), office);
    } else if (t == t3.z) {
      color = paint;
      // A door or a picture, or shelves in an office.
      float x = h.x / size.x;
      if (b > .5) color *= mix(1., .35, step(.62, x) * step(x, .86) * step(h.y, size.y * .72));
      else color = mix(color, vec3(a, c, b) * .6, step(.25, x) * step(x, .62) * step(size.y * .4, h.y) * step(h.y, size.y * .72));
    } else color = paint * .82;
    // Furniture and people as cut-outs standing at two depths.
    for (int k = 0; k < 2; k++) {
      float z = size.z * (k == 0 ? .34 + .1 * a : .72), tk = z / d.z;
      if (tk > t) continue;
      vec3 f = o + d * tk;
      float slot = floor(f.x / 1.15 + a * 5.), s = hash1(id + vec3(slot, float(k), 1.7)), within = fract(f.x / 1.15 + a * 5.);
      float top = s > .82 ? 1.72 : s > .34 ? .55 + s * .7 : 0.;
      if (s > .82) top *= step(abs(within - .5), f.y > 1.45 ? .1 : .19);
      if (f.y < top) { color = mix(vec3(.12, .1, .09), vec3(b, a, c) * .5, .5) ; h = f; t = tk; break; }
    }
    float far = h.z / size.z;
    vec3 day = uAmbient * (.8 * exp(-far * 2.6) + .04);
    vec3 up = vec3(size.x * .5, size.y - .15, size.z * .45) - h;
    vec3 night = lamp * lit * (.35 + 1.5 / (1. + dot(up, up) * .22));
    vec3 seen = color * (day + night);
    // The lamp itself.
    if (t == t3.y && d.y > 0.) seen += lamp * lit * 2.4 * step(abs(h.x / size.x - .5), .22) * step(abs(far - .45), office > .5 ? .3 : .08);
    return seen;
  }`;

/** Works out what covers this spot of wall, before three.js lights it. */
const WALL = /* glsl */ `
  float style = floor(vKind.x + .5), seed = vKind.y;
  vec3 N = normalize(vFace), glow = vec3(0.);
  float rough = .85, metal = 0., open = 1.;
  vec3 paint = vec3(.4);
  float grime = texture2D(uCloudMap, (vPlace.xz + vLocal.xz + vLocal.y * .7) / 97.).a;
  float height = vPlace.y + vLocal.y - ${CITY.height}.;
  if (abs(N.y) > .5) {
    // Roofs: gravel, tar or grass inside a parapet.
    vec2 e = vSize.xz * .5 - abs(vLocal.xz);
    float rim = min(e.x, e.y);
    vec3 deck = seed < .18 ? vec3(.07, .11, .035) : seed < .5 ? vec3(.2, .19, .18) : vec3(.33, .32, .3);
    paint = deck * (.7 + .6 * grime) * mix(1., .55, smoothstep(.75, .35, rim) * smoothstep(.0, .34, rim));
    paint = mix(paint, vec3(.42), step(rim, .32));
    rough = .95;
  } else {
    vec3 T = vec3(N.z, 0., -N.x);
    float W = abs(T.x) * vSize.x + abs(T.z) * vSize.z, H = vSize.y;
    vec2 q = vec2(dot(vLocal, T) + W * .5, vLocal.y), px = max(fwidth(q), vec2(1e-3));
    vec3 sight = normalize(vAerial);
    vec3 d = vec3(dot(sight, T), sight.y, max(-dot(sight, N), .02));

    // Room size, panes per room, window edges (left, right, bottom, top) and wall colour.
    float wide = 4.5, panes = 3., storey = 3.7; vec4 win = vec4(.02, .98, .07, .97);
    float office = 1., glassy = 0., share = .42;
    vec3 tint = vec3(.32, .42, .46);
    if (style < .5) {
      glassy = 1.;
      paint = vec3(.09, .1, .11); rough = .35; metal = .7;
      tint = seed < .3 ? vec3(.2, .36, .42) : seed < .6 ? vec3(.3, .4, .5) : seed < .8 ? vec3(.44, .4, .32) : vec3(.3, .46, .4);
    } else if (style < 1.5) {
      wide = 5.4; win = vec4(.01, .99, .3, .86); glassy = .45;
      paint = mix(vec3(.55, .53, .48), vec3(.36, .37, .38), step(.5, seed));
    } else if (style < 2.5) {
      wide = 3.1; panes = 1.; win = vec4(.26, .74, .24, .8); storey = 3.3; office = 0.; share = .46;
      vec3 a = mix(vec3(.3, .1, .065), vec3(.42, .24, .15), fract(seed * 7.));
      // Courses of brick, gone before they could shimmer.
      vec2 b = q / vec2(.25, .085); b.x += .5 * mod(floor(b.y), 2.);
      float joint = max(step(.92, fract(b.x)), step(.86, fract(b.y))) * smoothstep(.06, .02, px.y);
      paint = mix(a * (.8 + .4 * hash1(vec3(floor(b), 1.)) * smoothstep(.12, .04, px.y) + .2 * grime), vec3(.36, .33, .3), joint * .7);
    } else if (style < 3.5) {
      wide = 2.9; panes = 1.; win = vec4(.28, .72, .14, .82); storey = 3.8;
      paint = mix(vec3(.5, .45, .36), vec3(.42, .42, .4), fract(seed * 5.)) * (.8 + .35 * grime);
      // Piers between the windows, and a cornice at the top.
      paint *= .78 + .3 * smoothstep(.0, .12, abs(fract(q.x / (W / max(1., round(W / wide)))) - .5) - .32);
    } else if (style < 4.5) {
      wide = 4.4; panes = 2.; win = vec4(.08, .92, .05, .84); storey = 3.1; office = 0.; share = .5;
      paint = mix(vec3(.66, .63, .57), vec3(.52, .5, .5), fract(seed * 3.));
    } else if (style < 5.5) {
      wide = 9.; panes = 4.; storey = 9.; win = vec4(.14, .86, .62, .8); share = .2;
      paint = mix(vec3(.38, .42, .44), vec3(.5, .36, .24), step(.6, seed)) * (.86 + .16 * sin(q.x * 14.) * smoothstep(.16, .05, px.x));
      rough = .55; metal = .35;
    } else if (style < 6.5) {
      win = vec4(2.); paint = vec3(.3, .31, .31) * (.75 + .35 * step(.5, fract(q.y / .42)) * smoothstep(.25, .08, px.y) + .12); metal = .2; rough = .6;
    } else {
      win = vec4(2.); paint = mix(vec3(.55, .09, .05), vec3(.6), step(.5, fract(height / 12.)));
    }

    float rooms = max(1., floor(W / wide + .5)), floors = max(1., floor(H / storey + .5));
    vec2 cell = vec2(W / rooms, H / floors), g = q / cell, id = floor(g), f = g - id, w = px / cell;
    // Shops along the street.
    bool shop = vPlace.y < ${CITY.height}.5 && id.y < .5 && style < 4.5 && win.x < 1.5 && H > 8.;
    if (shop) { win = vec4(.05, .95, .06, .7); panes = 1.; share = .8; glassy *= .4; }
    float pane = fract(f.x * panes), pw = w.x * panes;
    float clear = span(f.x, win.x, win.y, w.x) * span(f.y, win.z, win.w, w.y);
    float bars = panes > 1.5 || glassy > .9 ? 1. - span(pane, .035, .965, pw) : 0.;
    float mean = (win.y - win.x) * (win.w - win.z) * .93;
    float blurry = smoothstep(.35, 1.1, max(w.x, w.y));
    clear = win.x > 1.5 ? 0. : mix(clear * (1. - bars), mean, blurry);

    if (clear > .003) {
      vec3 key = vec3(id + floor(seed * 911.), dot(N, vec3(1., 2., 3.)) + floor(vPlace.x));
      float a = hash1(key), b = hash1(key + 5.7);
      // Lights go on and off through the evening, floor by floor in offices.
      float evening = smoothstep(.15, .7, uNight), late = office > .5 ? hash1(vec3(id.y, seed * 77., 2.)) * .5 : 0.;
      float on = max(evening * smoothstep(-.04, .04, share - a * .8 - late * .5), .1 * step(b, .12));
      vec3 lamp = mix(vec3(1., .55, .22), office > .5 ? vec3(.72, .86, 1.) : vec3(1., .72, .4), b * b) * .7;
      if (shop) lamp *= 1.7;
      vec3 size = vec3(cell, shop ? 6. : 3.6 + 3. * b), o = vec3(f * cell, 0.);
      vec3 seen = room(size, o, d, key, on, lamp, office);
      // Curtains, or blinds drawn part of the way.
      float drawn = hash1(key + 1.9);
      float blind = office > .5 ? smoothstep(.0, .02, f.y - (win.w - (win.w - win.z) * max(0., drawn * 1.7 - .9))) : step(abs(f.x - .5), 9.) * smoothstep(.02, .0, .5 * (win.y - win.x) * (1. - .55 * step(.35, drawn) * drawn) - abs(f.x - .5));
      if (shop) blind = 0.;
      vec3 cloth = mix(vec3(.6, .57, .5), vec3(.5, .3, .22), office > .5 ? 0. : b * .8);
      seen = mix(seen, cloth * (uAmbient * .8 + lamp * on * .7), blind * .92);
      vec3 usual = vec3(.3) * uAmbient * .35 + lamp * .55 * evening * share * .55;
      seen = mix(seen, usual, blurry);
      // Coated glass reflects more, and every pane hangs a little differently.
      float mirrorlike = mix(.12, .62, glassy);
      glow = seen * (1. - mirrorlike) * mix(.85, .5, glassy) * clear;
      paint = mix(paint, tint, clear);
      metal = mix(metal, mirrorlike, clear);
      rough = mix(rough, .045, clear);
      open = 1. - clear;
      vec2 tilt = (vec2(hash1(vec3(floor(g.x * panes), id.y, seed * 99.)), hash1(vec3(id.y, floor(g.x * panes), seed * 55.))) - .5) * .022 * (1. - blurry) * clear;
      N = normalize(N + T * tilt.x + vec3(0., tilt.y, 0.));
    }
    if (style > 3.5 && style < 4.5) {
      // Balcony slabs and their rails.
      float slab = span(f.y, .0, .06, w.y), rail = span(f.y, .06, .33, w.y) * step(.4, hash1(vec3(id.x, seed * 31., 4.)));
      paint = mix(paint, vec3(.62), slab);
      metal = mix(metal, .1, rail * .6); rough = mix(rough, .25, rail * .5);
      glow *= 1. - rail * .55;
    }
    if (shop) {
      float sign = span(f.y, .76, .93, w.y), s = hash1(vec3(id.x, seed * 41., 9.));
      vec3 hue = .5 + .5 * cos(6.2831 * (s + vec3(0., .33, .67)));
      // Lettering, as strokes on a small grid that fades out with distance.
      vec2 at = vec2(f.x * cell.x / .42, (f.y - .78) / .13);
      vec3 stroke = vec3(floor(fract(at.x) * 4.), floor(at.y * 5.), floor(at.x) + id.x * 40.);
      float inside = step(.12, f.x) * step(f.x, .5 + .4 * s) * step(0., at.y) * step(at.y, 1.) * step(stroke.x, 2.5) * step(.12, hash1(vec3(stroke.z, 3., seed * 19.)));
      float letter = mix(inside * step(.42, hash1(stroke + seed * 7.)), .35, smoothstep(.05, .16, px.x));
      vec3 board = mix(hue * .22 + .03, vec3(.05), step(.6, s));
      paint = mix(paint, mix(board, vec3(.75), letter), sign);
      glow += mix(hue * hue, vec3(1., .85, .62), step(.6, s)) * sign * (.03 + .97 * letter) * (.02 + uNight * 1.1) * step(.2, s);
    }
    paint *= mix(1., .72, smoothstep(5., 0., height) * (1. - clear));
    // Street lamps reach the lowest floors.
    glow += paint * open * vec3(1., .62, .3) * uNight * .2 * exp(-height / 7.);
  }
  rough = mix(rough, rough * .55, uWet * .6);
  diffuseColor.rgb = paint;`;

export function facadeMaterial() {
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  return extendMaterial(material, 'facade', {}, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aPlace, aSize; attribute vec2 aKind;\nvarying vec3 vPlace, vSize, vLocal, vFace; varying vec2 vKind;')
      .replace('#include <begin_vertex>', 'vLocal = position * aSize; vPlace = aPlace; vSize = aSize; vKind = aKind; vFace = normal;\nvec3 transformed = vLocal + aPlace;');
    s.fragmentShader = s.fragmentShader
      // The air functions come with the fog chunk, and the rooms need them.
      .replace('#include <fog_pars_fragment>', `#include <fog_pars_fragment>\n${PARS}`)
      .replace('#include <map_fragment>', WALL)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metal;')
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.;\nvec3 normal = normalize((viewMatrix * vec4(N, 0.)).xyz);\nvec3 nonPerturbedNormal = normal;')
      .replace('#include <normal_fragment_maps>', '')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += glow;')
      .replace(
        '#include <aomap_fragment>',
        // Between buildings only part of the sky is in view.
        'float canyon = abs(vFace.y) > .5 ? 1. : mix(.42, 1., smoothstep(-6., 60., height));\nreflectedLight.indirectDiffuse *= canyon;\nreflectedLight.indirectSpecular *= mix(canyon, 1., .4);',
      );
  });
}


