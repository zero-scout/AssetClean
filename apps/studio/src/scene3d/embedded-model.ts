import { LoadingManager, TextureLoader } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { checkGlb } from "./assets";

/** Embedded textures use local images. ImageBitmapLoader fetches blob URLs,
 * which would require relaxing the site's connect-src policy. */
export async function readEmbeddedModel(data: ArrayBuffer) {
  checkGlb(data);
  const manager = new LoadingManager();
  manager.setURLModifier(url => {
    if (!url.startsWith("blob:")) throw Error("仅支持内嵌贴图的 GLB");
    return url;
  });
  const loader = new GLTFLoader(manager).register(parser => {
    parser.textureLoader = new TextureLoader(manager);
    return { name: "assetclean-local-images" };
  });
  return (await loader.parseAsync(data, "")).scene;
}
