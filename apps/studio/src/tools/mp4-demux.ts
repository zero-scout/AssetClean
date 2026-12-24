/**
 * 零依赖 ISO-BMFF / MP4 视频轨道解复用器（专供浏览器 WebCodecs VideoDecoder 顺序拆帧使用）。
 * 支持标准非分片 MP4（avc1/avc3 + avcC、hvc1/hev1 + hvcC、vp09 + vpcC、av01 + av1C），
 * 完整解析 stts / ctts / stsc / stsz / stz2 / stco / co64 / stss 与 edts/elst 偏移；
 * 遇到分片 MP4（mvex/moof）、WebM、带旋转矩阵或未知编码时平滑返回 null，由 video.ts 回退至 <video> 解码。
 */

export interface Mp4Sample {
  offset: number;
  size: number;
  timestampUs: number;
  durationUs: number;
  isKey: boolean;
}

export interface Mp4VideoTrack {
  codec: string;
  description?: Uint8Array;
  width: number;
  height: number;
  durationSec: number;
  timescale: number;
  samples: Mp4Sample[];
}

interface Mp4Box {
  type: string;
  start: number;
  dataStart: number;
  end: number;
}

const MAX_SAMPLES = 5_000_000;

function fourcc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

function readUint64(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 0x100000000 + lo;
}

function readInt64(view: DataView, offset: number): number {
  const hi = view.getInt32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 0x100000000 + lo;
}

function hex2(value: number): string {
  return (value & 0xff).toString(16).padStart(2, "0").toUpperCase();
}

function dec2(value: number): string {
  return String(value).padStart(2, "0");
}

function reverseBits32(value: number): number {
  let v = value >>> 0;
  let out = 0;
  for (let i = 0; i < 32; i += 1) {
    out = (out * 2) + (v & 1);
    v >>>= 1;
  }
  return out >>> 0;
}

function readBoxes(bytes: Uint8Array, view: DataView, start: number, end: number): Mp4Box[] {
  const out: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const rawSize = view.getUint32(pos, false);
    const type = fourcc(bytes, pos + 4);
    let headerSize = 8;
    let size = rawSize;
    if (rawSize === 1) {
      if (pos + 16 > end) break;
      size = readUint64(view, pos + 8);
      headerSize = 16;
    } else if (rawSize === 0) {
      size = end - pos;
    }
    if (!Number.isSafeInteger(size) || size < headerSize || pos + size > end) break;
    out.push({ type, start: pos, dataStart: pos + headerSize, end: pos + size });
    pos += size;
  }
  return out;
}

function findBox(boxes: Mp4Box[], type: string): Mp4Box | undefined {
  for (let i = 0; i < boxes.length; i += 1) {
    if (boxes[i]!.type === type) return boxes[i];
  }
  return undefined;
}

function parseHevcCodec(entryType: string, hvcC: Uint8Array): string | null {
  if (hvcC.length < 13) return null;
  const b1 = hvcC[1]!;
  const profileSpace = (b1 >> 6) & 0x03;
  const tierFlag = (b1 >> 5) & 0x01;
  const profileIdc = b1 & 0x1f;
  const spaceStr = profileSpace === 1 ? "A" : profileSpace === 2 ? "B" : profileSpace === 3 ? "C" : "";
  const compatRaw =
    ((hvcC[2]! << 24) | (hvcC[3]! << 16) | (hvcC[4]! << 8) | hvcC[5]!) >>> 0;
  const compatHex = reverseBits32(compatRaw).toString(16).toUpperCase();
  const tier = tierFlag ? "H" : "L";
  const levelIdc = hvcC[12]!;

  // 6 字节 general_constraint_indicator_flags，去掉尾部连续 0 字节
  let lastConstraint = 5;
  while (lastConstraint > 0 && hvcC[6 + lastConstraint] === 0) {
    lastConstraint -= 1;
  }
  let constraintPart = "";
  if (hvcC[6 + lastConstraint] !== 0) {
    const parts: string[] = [];
    for (let i = 0; i <= lastConstraint; i += 1) {
      parts.push(hvcC[6 + i]!.toString(16).toUpperCase());
    }
    constraintPart = `.${parts.join(".")}`;
  }
  return `${entryType}.${spaceStr}${profileIdc}.${compatHex}.${tier}${levelIdc}${constraintPart}`;
}

function parseSampleEntryCodec(
  bytes: Uint8Array,
  view: DataView,
  entry: Mp4Box,
): { codec: string; description?: Uint8Array; width: number; height: number } | null {
  if (entry.end - entry.dataStart < 78) return null;
  const width = view.getUint16(entry.dataStart + 24, false);
  const height = view.getUint16(entry.dataStart + 26, false);
  if (width === 0 || height === 0) return null;

  const children = readBoxes(bytes, view, entry.dataStart + 78, entry.end);
  if (entry.type === "avc1" || entry.type === "avc3") {
    const avcC = findBox(children, "avcC");
    if (!avcC || avcC.end - avcC.dataStart < 4) return null;
    const description = bytes.slice(avcC.dataStart, avcC.end);
    const codec = `${entry.type}.${hex2(description[1]!)}${hex2(description[2]!)}${hex2(description[3]!)}`;
    return { codec, description, width, height };
  }

  if (entry.type === "hvc1" || entry.type === "hev1") {
    const hvcC = findBox(children, "hvcC");
    if (!hvcC || hvcC.end - hvcC.dataStart < 13) return null;
    const description = bytes.slice(hvcC.dataStart, hvcC.end);
    const codec = parseHevcCodec(entry.type, description);
    if (!codec) return null;
    return { codec, description, width, height };
  }

  if (entry.type === "vp09") {
    const vpcC = findBox(children, "vpcC");
    if (!vpcC || vpcC.end - vpcC.dataStart < 12) return null;
    const profile = bytes[vpcC.dataStart + 4]!;
    const level = bytes[vpcC.dataStart + 5]!;
    const bitDepth = (bytes[vpcC.dataStart + 6]! >> 4) & 0x0f;
    if (bitDepth === 0) return null;
    const codec = `vp09.${dec2(profile)}.${dec2(level)}.${dec2(bitDepth)}`;
    return { codec, width, height };
  }

  if (entry.type === "av01") {
    const av1C = findBox(children, "av1C");
    if (!av1C || av1C.end - av1C.dataStart < 4) return null;
    const b1 = bytes[av1C.dataStart + 1]!;
    const b2 = bytes[av1C.dataStart + 2]!;
    const seqProfile = (b1 >> 5) & 0x07;
    const seqLevel = b1 & 0x1f;
    const tier = (b2 & 0x80) !== 0 ? "H" : "M";
    const highBitDepth = (b2 & 0x40) !== 0;
    const twelveBit = (b2 & 0x20) !== 0;
    const bitDepth = highBitDepth ? (twelveBit ? 12 : 10) : 8;
    const codec = `av01.${seqProfile}.${dec2(seqLevel)}${tier}.${dec2(bitDepth)}`;
    return { codec, width, height };
  }

  return null;
}

function hasUnsupportedTrackMatrix(bytes: Uint8Array, view: DataView, tkhd: Mp4Box | undefined): boolean {
  if (!tkhd || tkhd.end - tkhd.dataStart < 4) return false;
  const ver = bytes[tkhd.dataStart]!;
  const matrixOff = tkhd.dataStart + (ver === 1 ? 52 : 40);
  if (matrixOff + 36 > tkhd.end) return false;
  const a = view.getInt32(matrixOff, false);
  const b = view.getInt32(matrixOff + 4, false);
  const c = view.getInt32(matrixOff + 12, false);
  const d = view.getInt32(matrixOff + 16, false);
  if (a === 0 && b === 0 && c === 0 && d === 0) return false;
  return b !== 0 || c !== 0 || a < 0 || d < 0;
}

function parseSampleSizes(bytes: Uint8Array, view: DataView, stblChildren: Mp4Box[]): Uint32Array | null {
  const stsz = findBox(stblChildren, "stsz");
  if (stsz) {
    if (stsz.end - stsz.dataStart < 12) return null;
    const fixedSize = view.getUint32(stsz.dataStart + 4, false);
    const sampleCount = view.getUint32(stsz.dataStart + 8, false);
    if (sampleCount === 0 || sampleCount > MAX_SAMPLES) return null;
    const sizes = new Uint32Array(sampleCount);
    if (fixedSize > 0) {
      sizes.fill(fixedSize);
      return sizes;
    }
    if (stsz.dataStart + 12 + sampleCount * 4 > stsz.end) return null;
    for (let i = 0; i < sampleCount; i += 1) {
      sizes[i] = view.getUint32(stsz.dataStart + 12 + i * 4, false);
    }
    return sizes;
  }

  const stz2 = findBox(stblChildren, "stz2");
  if (stz2) {
    if (stz2.end - stz2.dataStart < 12) return null;
    const fieldSize = bytes[stz2.dataStart + 7]!;
    const sampleCount = view.getUint32(stz2.dataStart + 8, false);
    if (sampleCount === 0 || sampleCount > MAX_SAMPLES) return null;
    const sizes = new Uint32Array(sampleCount);
    const entriesStart = stz2.dataStart + 12;
    if (fieldSize === 4) {
      const byteCount = Math.ceil(sampleCount / 2);
      if (entriesStart + byteCount > stz2.end) return null;
      for (let i = 0; i < sampleCount; i += 1) {
        const b = bytes[entriesStart + (i >> 1)]!;
        sizes[i] = (i & 1) === 0 ? (b >> 4) & 0x0f : b & 0x0f;
      }
      return sizes;
    }
    if (fieldSize === 8) {
      if (entriesStart + sampleCount > stz2.end) return null;
      for (let i = 0; i < sampleCount; i += 1) {
        sizes[i] = bytes[entriesStart + i]!;
      }
      return sizes;
    }
    if (fieldSize === 16) {
      if (entriesStart + sampleCount * 2 > stz2.end) return null;
      for (let i = 0; i < sampleCount; i += 1) {
        sizes[i] = view.getUint16(entriesStart + i * 2, false);
      }
      return sizes;
    }
  }
  return null;
}

export function parseMp4VideoTrack(input: ArrayBuffer | Uint8Array): Mp4VideoTrack | null {
  try {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.byteLength < 16) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const topBoxes = readBoxes(bytes, view, 0, bytes.byteLength);
    if (!findBox(topBoxes, "ftyp")) return null;
    // 分片 MP4（fMP4）交给 <video> 回退路径处理
    if (findBox(topBoxes, "moof")) return null;
    const moov = findBox(topBoxes, "moov");
    if (!moov) return null;

    const moovChildren = readBoxes(bytes, view, moov.dataStart, moov.end);
    if (findBox(moovChildren, "mvex")) return null;

    let movieTimescale = 0;
    let movieDuration = 0;
    const mvhd = findBox(moovChildren, "mvhd");
    if (mvhd && mvhd.end - mvhd.dataStart >= 20) {
      const ver = bytes[mvhd.dataStart]!;
      if (ver === 0) {
        movieTimescale = view.getUint32(mvhd.dataStart + 12, false);
        movieDuration = view.getUint32(mvhd.dataStart + 16, false);
      } else if (ver === 1 && mvhd.end - mvhd.dataStart >= 32) {
        movieTimescale = view.getUint32(mvhd.dataStart + 20, false);
        movieDuration = readUint64(view, mvhd.dataStart + 24);
      }
    }

    for (let t = 0; t < moovChildren.length; t += 1) {
      const trak = moovChildren[t]!;
      if (trak.type !== "trak") continue;
      const trakChildren = readBoxes(bytes, view, trak.dataStart, trak.end);
      const mdia = findBox(trakChildren, "mdia");
      if (!mdia) continue;
      const mdiaChildren = readBoxes(bytes, view, mdia.dataStart, mdia.end);
      const hdlr = findBox(mdiaChildren, "hdlr");
      if (!hdlr || hdlr.end - hdlr.dataStart < 12) continue;
      if (fourcc(bytes, hdlr.dataStart + 8) !== "vide") continue;

      // 带旋转或镜像矩阵的手机拍摄视频交给 <video> 处理以保持朝向一致
      if (hasUnsupportedTrackMatrix(bytes, view, findBox(trakChildren, "tkhd"))) return null;

      const mdhd = findBox(mdiaChildren, "mdhd");
      if (!mdhd || mdhd.end - mdhd.dataStart < 20) return null;
      const mdhdVer = bytes[mdhd.dataStart]!;
      let timescale = 0;
      let mediaDuration = 0;
      if (mdhdVer === 0) {
        timescale = view.getUint32(mdhd.dataStart + 12, false);
        mediaDuration = view.getUint32(mdhd.dataStart + 16, false);
      } else if (mdhdVer === 1 && mdhd.end - mdhd.dataStart >= 32) {
        timescale = view.getUint32(mdhd.dataStart + 20, false);
        mediaDuration = readUint64(view, mdhd.dataStart + 24);
      } else {
        return null;
      }
      if (timescale === 0) return null;

      // 解析 edts -> elst（FFmpeg 含 B 帧 MP4 常用 media_time 抵消首帧 ctts 偏移）
      let elstMediaTimeTicks = 0;
      let elstEmptyOffsetTicks = 0;
      let elstDurationSec = 0;
      const edts = findBox(trakChildren, "edts");
      if (edts) {
        const edtsChildren = readBoxes(bytes, view, edts.dataStart, edts.end);
        const elst = findBox(edtsChildren, "elst");
        if (elst && elst.end - elst.dataStart >= 8) {
          const elstVer = bytes[elst.dataStart]!;
          const entryCount = view.getUint32(elst.dataStart + 4, false);
          const entrySize = elstVer === 1 ? 20 : 12;
          if (elst.dataStart + 8 + entryCount * entrySize > elst.end) return null;
          let mediaEditSeen = false;
          let totalSegDur = 0;
          for (let i = 0; i < entryCount; i += 1) {
            const off = elst.dataStart + 8 + i * entrySize;
            const segDur = elstVer === 1 ? readUint64(view, off) : view.getUint32(off, false);
            const mediaTime = elstVer === 1 ? readInt64(view, off + 8) : view.getInt32(off + 4, false);
            const rateOff = elstVer === 1 ? off + 16 : off + 8;
            const rateInt = view.getInt16(rateOff, false);
            const rateFrac = view.getInt16(rateOff + 2, false);
            if (mediaTime === -1) {
              if (mediaEditSeen) return null;
              if (movieTimescale > 0) {
                elstEmptyOffsetTicks += (segDur * timescale) / movieTimescale;
                totalSegDur += segDur;
              }
            } else {
              if (mediaEditSeen || rateInt !== 1 || rateFrac !== 0) return null;
              mediaEditSeen = true;
              elstMediaTimeTicks = mediaTime;
              totalSegDur += segDur;
            }
          }
          if (movieTimescale > 0 && totalSegDur > 0) {
            elstDurationSec = totalSegDur / movieTimescale;
          }
        }
      }

      const minf = findBox(mdiaChildren, "minf");
      if (!minf) return null;
      const minfChildren = readBoxes(bytes, view, minf.dataStart, minf.end);
      const stbl = findBox(minfChildren, "stbl");
      if (!stbl) return null;
      const stblChildren = readBoxes(bytes, view, stbl.dataStart, stbl.end);

      const stsd = findBox(stblChildren, "stsd");
      if (!stsd || stsd.end - stsd.dataStart < 8) return null;
      const stsdCount = view.getUint32(stsd.dataStart + 4, false);
      if (stsdCount < 1) return null;
      const sampleEntries = readBoxes(bytes, view, stsd.dataStart + 8, stsd.end);
      if (sampleEntries.length === 0) return null;
      const codecInfo = parseSampleEntryCodec(bytes, view, sampleEntries[0]!);
      if (!codecInfo) return null;

      const sizes = parseSampleSizes(bytes, view, stblChildren);
      if (!sizes) return null;
      const sampleCount = sizes.length;

      // stts（解码帧时长）
      const stts = findBox(stblChildren, "stts");
      if (!stts || stts.end - stts.dataStart < 8) return null;
      const sttsCount = view.getUint32(stts.dataStart + 4, false);
      if (stts.dataStart + 8 + sttsCount * 8 > stts.end) return null;
      const durations = new Uint32Array(sampleCount);
      let durIdx = 0;
      let lastDelta = 0;
      for (let i = 0; i < sttsCount && durIdx < sampleCount; i += 1) {
        const cnt = view.getUint32(stts.dataStart + 8 + i * 8, false);
        const delta = view.getUint32(stts.dataStart + 12 + i * 8, false);
        lastDelta = delta;
        const take = Math.min(cnt, sampleCount - durIdx);
        for (let k = 0; k < take; k += 1) {
          durations[durIdx++] = delta;
        }
      }
      if (durIdx === 0) return null;
      while (durIdx < sampleCount) durations[durIdx++] = lastDelta;

      // ctts（可选，B 帧显示时间偏移）
      const ctts = findBox(stblChildren, "ctts");
      let ctos: Int32Array | null = null;
      if (ctts && ctts.end - ctts.dataStart >= 8) {
        const cttsVer = bytes[ctts.dataStart]!;
        const cttsCount = view.getUint32(ctts.dataStart + 4, false);
        if (ctts.dataStart + 8 + cttsCount * 8 > ctts.end) return null;
        ctos = new Int32Array(sampleCount);
        let ctoIdx = 0;
        for (let i = 0; i < cttsCount && ctoIdx < sampleCount; i += 1) {
          const cnt = view.getUint32(ctts.dataStart + 8 + i * 8, false);
          let offsetVal: number;
          if (cttsVer === 1) {
            offsetVal = view.getInt32(ctts.dataStart + 12 + i * 8, false);
          } else {
            const raw = view.getUint32(ctts.dataStart + 12 + i * 8, false);
            offsetVal = raw > 0x7fffffff ? raw - 0x100000000 : raw;
          }
          const take = Math.min(cnt, sampleCount - ctoIdx);
          for (let k = 0; k < take; k += 1) {
            ctos[ctoIdx++] = offsetVal;
          }
        }
      }

      // stsc（样本到 chunk 映射）
      const stsc = findBox(stblChildren, "stsc");
      if (!stsc || stsc.end - stsc.dataStart < 8) return null;
      const stscCount = view.getUint32(stsc.dataStart + 4, false);
      if (stscCount === 0 || stsc.dataStart + 8 + stscCount * 12 > stsc.end) return null;
      const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
      for (let i = 0; i < stscCount; i += 1) {
        const off = stsc.dataStart + 8 + i * 12;
        const firstChunk = view.getUint32(off, false);
        const samplesPerChunk = view.getUint32(off + 4, false);
        const descIdx = view.getUint32(off + 8, false);
        if (firstChunk === 0 || samplesPerChunk === 0 || descIdx > 1) return null;
        stscEntries.push({ firstChunk, samplesPerChunk });
      }

      // stco / co64（chunk 字节偏移）
      const stco = findBox(stblChildren, "stco");
      const co64 = findBox(stblChildren, "co64");
      let chunkOffsets: Float64Array;
      if (stco) {
        if (stco.end - stco.dataStart < 8) return null;
        const cnt = view.getUint32(stco.dataStart + 4, false);
        if (stco.dataStart + 8 + cnt * 4 > stco.end) return null;
        chunkOffsets = new Float64Array(cnt);
        for (let i = 0; i < cnt; i += 1) {
          chunkOffsets[i] = view.getUint32(stco.dataStart + 8 + i * 4, false);
        }
      } else if (co64) {
        if (co64.end - co64.dataStart < 8) return null;
        const cnt = view.getUint32(co64.dataStart + 4, false);
        if (co64.dataStart + 8 + cnt * 8 > co64.end) return null;
        chunkOffsets = new Float64Array(cnt);
        for (let i = 0; i < cnt; i += 1) {
          chunkOffsets[i] = readUint64(view, co64.dataStart + 8 + i * 8);
        }
      } else {
        return null;
      }

      // stss（可选，关键帧表；按 ISO 14496-12 缺失表示所有帧均为关键帧）
      const stss = findBox(stblChildren, "stss");
      let keyframes: Set<number> | null = null;
      if (stss) {
        if (stss.end - stss.dataStart < 8) return null;
        const cnt = view.getUint32(stss.dataStart + 4, false);
        if (stss.dataStart + 8 + cnt * 4 > stss.end) return null;
        keyframes = new Set<number>();
        for (let i = 0; i < cnt; i += 1) {
          const sampleNum = view.getUint32(stss.dataStart + 8 + i * 4, false);
          if (sampleNum > 0) keyframes.add(sampleNum - 1);
        }
      }

      const samples: Mp4Sample[] = new Array<Mp4Sample>(sampleCount);
      let sampleIdx = 0;
      let stscIdx = 0;
      let dts = 0;
      for (let chunkIdx = 0; chunkIdx < chunkOffsets.length && sampleIdx < sampleCount; chunkIdx += 1) {
        const chunkNum = chunkIdx + 1;
        while (stscIdx + 1 < stscEntries.length && stscEntries[stscIdx + 1]!.firstChunk <= chunkNum) {
          stscIdx += 1;
        }
        const spc = stscEntries[stscIdx]!.samplesPerChunk;
        let offset = chunkOffsets[chunkIdx]!;
        for (let s = 0; s < spc && sampleIdx < sampleCount; s += 1) {
          const size = sizes[sampleIdx]!;
          if (offset < 0 || offset + size > bytes.byteLength) return null;
          const dur = durations[sampleIdx]!;
          const cto = ctos ? ctos[sampleIdx]! : 0;
          const ptsTicks = dts + cto - elstMediaTimeTicks + elstEmptyOffsetTicks;
          samples[sampleIdx] = {
            offset,
            size,
            timestampUs: Math.round((ptsTicks * 1e6) / timescale),
            durationUs: Math.round((dur * 1e6) / timescale),
            isKey: keyframes === null ? true : keyframes.has(sampleIdx),
          };
          offset += size;
          dts += dur;
          sampleIdx += 1;
        }
      }
      if (sampleIdx !== sampleCount) return null;

      const samplesDurSec = dts / timescale;
      const mdhdDurSec = mediaDuration > 0 ? mediaDuration / timescale : 0;
      const mvhdDurSec = movieTimescale > 0 && movieDuration > 0 ? movieDuration / movieTimescale : 0;
      const durationSec =
        elstDurationSec > 0
          ? elstDurationSec
          : mdhdDurSec > 0
            ? mdhdDurSec
            : samplesDurSec > 0
              ? samplesDurSec
              : mvhdDurSec;
      if (!Number.isFinite(durationSec) || durationSec <= 0) return null;

      return {
        codec: codecInfo.codec,
        ...(codecInfo.description ? { description: codecInfo.description } : {}),
        width: codecInfo.width,
        height: codecInfo.height,
        durationSec,
        timescale,
        samples,
      };
    }

    return null;
  } catch {
    return null;
  }
}
