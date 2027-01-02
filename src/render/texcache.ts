/**
 * The city is drawn in chunks that come and go as the player drives, and each
 * chunk asks for the same painted textures. Paint each one once and share it.
 */
import * as T from "./textures";

export { SHOP_NAMES, painter } from "./textures";

const cache = new Map<string, unknown>();
function once<A extends unknown[], R>(name: string, make: (...a: A) => R): (...a: A) => R {
  return (...a: A) => {
    const key = `${name}:${JSON.stringify(a)}`;
    if (!cache.has(key)) cache.set(key, make(...a));
    return cache.get(key) as R;
  };
}

export const asphalt = once("asphalt", T.asphalt);
export const facade = once("facade", T.facade);
export const snowGround = once("snowGround", T.snowGround);
export const roofTexture = once("roofTexture", T.roofTexture);
export const storefronts = once("storefronts", T.storefronts);
export const signAtlas = once("signAtlas", T.signAtlas);
export const radial = once("radial", T.radial);

/** Load the AI-made picture into a shared texture only the first time it is asked for. */
const arted = new WeakSet<object>();
export const useArt: typeof T.useArt = (map, ...rest) => {
  if (arted.has(map)) return;
  arted.add(map);
  T.useArt(map, ...rest);
};
