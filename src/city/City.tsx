import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { BoxGeometry, type Group, Mesh } from 'three';
import { CITY, CITY_SIZE } from '../environment/layout.ts';
import { LAYER } from '../render/reflections.ts';
import { cityBoxes, facadeMaterial } from './facade.ts';
import { carGeometry, carMaterial, lampGeometry, lampMaterial } from './cityProps.ts';
import { streetMaterial } from './streets.ts';

const DEEP = 24;

/** The city of Ansel. Its small things are only drawn when the camera is near enough to see them. */
export function City({ high }: { high: boolean }) {
  const near = useRef<Group>(null);
  const parts = useMemo(() => {
    const slab = new Mesh(new BoxGeometry(CITY_SIZE, DEEP, CITY_SIZE).translate(CITY.x, CITY.height - DEEP / 2, CITY.z), streetMaterial());
    const walls = new Mesh(cityBoxes(), facadeMaterial());
    const lamps = new Mesh(lampGeometry(), lampMaterial());
    const cars = new Mesh(carGeometry(high ? 700 : 300), carMaterial());
    slab.receiveShadow = true;
    for (const m of [walls, lamps, cars]) m.frustumCulled = false;
    lamps.layers.set(LAYER.detail);
    cars.layers.set(LAYER.detail);
    return { slab, walls, lamps, cars };
  }, [high]);
  useEffect(
    () => () => {
      for (const m of Object.values(parts)) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
    [parts],
  );
  useFrame(({ camera }) => {
    near.current!.visible = Math.hypot(camera.position.x - CITY.x, camera.position.y, camera.position.z - CITY.z) < 5200;
  });
  return (
    <>
      <primitive object={parts.slab} />
      <primitive object={parts.walls} />
      <group ref={near}>
        <primitive object={parts.lamps} />
        <primitive object={parts.cars} />
      </group>
    </>
  );
}
