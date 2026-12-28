import { Matrix4, Vector3 } from 'three';

/** What the camera crew is doing right now. Written by the camera director, read by the film pipeline. */
export const film = {
  /** Set for one frame when the picture jumps to a new place. */
  cut: true,
  /** 0..1 of the way to a 2.39:1 frame. */
  bars: 0,
  /** 0 clear, 1 black. */
  fade: 0,
  /** Distance in focus, metres, and how shallow the focus is (0 for everything sharp). */
  focus: 100,
  aperture: 0,
  /** The jet being filmed. It moves with the camera, so it must not blur like the ground. */
  jet: { shown: false, matrix: new Matrix4(), size: new Vector3() },
  /** Hot air behind it: start and end of each plume in the world. */
  plumes: [
    { from: new Vector3(), to: new Vector3() },
    { from: new Vector3(), to: new Vector3() },
  ],
  heat: 0,
};
