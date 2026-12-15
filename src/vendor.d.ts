/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare module "*.css";

declare module "*three.module.js" {
  export * from "three";
}

declare module "*GLTFLoader.js" {
  import type * as THREE from "three";
  export class GLTFLoader {
    load(
      url: string,
      onLoad: (gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }) => void,
      onProgress?: (ev: ProgressEvent) => void,
      onError?: (err: unknown) => void
    ): void;
    loadAsync(url: string): Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>;
  }
}

declare module "*SkeletonUtils.js" {
  import type * as THREE from "three";
  export function clone(source: THREE.Object3D): THREE.Object3D;
}

declare module "*lyria_score_b64.js" {
  export const LYRIA_SCORE_BPM: number;
  export function decodeLyriaScoreArrayBuffer(): Promise<ArrayBuffer>;
}
