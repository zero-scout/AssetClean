/** Cocos Creator 3.8 can resolve a TMX before it has made sprite frames for
 * newly dropped PNGs. Describe both sub-assets explicitly on first import. */
export function cocosImageMeta(name: string, width: number, height: number) {
  const uuid = newUuid();
  const textureId = "6c48a",
    frameId = "f9941";
  const texture = uuid + "@" + textureId,
    frame = uuid + "@" + frameId;
  const x = width / 2,
    y = height / 2;
  return JSON.stringify(
    {
      ver: "1.0.27",
      importer: "image",
      imported: true,
      uuid,
      files: [".json", ".png"],
      userData: { type: "sprite-frame", fixAlphaTransparencyArtifacts: false, hasAlpha: true, redirect: texture },
      subMetas: {
        [textureId]: {
          importer: "texture",
          uuid: texture,
          displayName: name,
          id: textureId,
          name: "texture",
          ver: "1.0.22",
          imported: true,
          files: [".json"],
          subMetas: {},
          userData: {
            wrapModeS: "clamp-to-edge",
            wrapModeT: "clamp-to-edge",
            imageUuidOrDatabaseUri: uuid,
            isUuid: true,
            visible: false,
            minfilter: "nearest",
            magfilter: "nearest",
            mipfilter: "none",
            anisotropy: 0,
          },
        },
        [frameId]: {
          importer: "sprite-frame",
          uuid: frame,
          displayName: name,
          id: frameId,
          name: "spriteFrame",
          ver: "1.0.12",
          imported: true,
          files: [".json"],
          subMetas: {},
          userData: {
            trimThreshold: 1,
            trimType: "none",
            rotated: false,
            offsetX: 0,
            offsetY: 0,
            trimX: 0,
            trimY: 0,
            width,
            height,
            rawWidth: width,
            rawHeight: height,
            borderTop: 0,
            borderBottom: 0,
            borderLeft: 0,
            borderRight: 0,
            packable: false,
            pixelsToUnit: 100,
            pivotX: 0.5,
            pivotY: 0.5,
            meshType: 0,
            isUuid: true,
            imageUuidOrDatabaseUri: texture,
            atlasUuid: "",
            vertices: {
              rawPosition: [-x, -y, 0, x, -y, 0, -x, y, 0, x, y, 0],
              indexes: [0, 1, 2, 2, 1, 3],
              uv: [0, height, width, height, 0, 0, width, 0],
              nuv: [0, 0, 1, 0, 0, 1, 1, 1],
              minPos: [-x, -y, 0],
              maxPos: [x, y, 0],
            },
          },
        },
      },
    },
    null,
    2,
  );
}

function newUuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
