import { degrees, grayscale, rgb, type PDFPage, type PDFFont } from "pdf-lib";
import { prepareZXingModule, writeBarcode, ZXING_WASM_SHA256, ZXING_WASM_VERSION } from "zxing-wasm/writer";

// The approved website mark and the already locked local ZXing encoder.
// Keep both local. Never let the writer resolve a remote fallback.
const markHash = "960d1d148ae498049bb5f667846c488e7292a897d4882639e6ec18863ef5b2de";
const wasmHash = "af26f895fe471d23cb2d742bc3eca0695dbecb4ea6bad9b92eba3763ec505941";
const forest = rgb(34 / 255, 73 / 255, 46 / 255);
const gold = rgb(155 / 255, 137 / 255, 79 / 255);
interface Path { d: string; green: boolean }
export interface SealResources {
  origin: string;
  mark: Uint8Array<ArrayBuffer>;
  writer: Uint8Array<ArrayBuffer>;
}
export interface SealArtwork { origin: string; paths: readonly Path[] }

async function digest(data: Uint8Array<ArrayBuffer>) {
  const value = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join("");
}

export async function prepareArtwork({ origin, mark, writer }: SealResources): Promise<SealArtwork> {
  if (ZXING_WASM_VERSION !== "3.1.5" || ZXING_WASM_SHA256 !== wasmHash ||
      await digest(writer) !== wasmHash || await digest(mark) !== markHash) {
    throw new Error("The original prescription assets could not be verified.");
  }
  const paths = Array.from(new TextDecoder().decode(mark).matchAll(
    /<path fill="(#22492E|#9B894F)" fill-rule="nonzero" d="([^"]+)"/g,
  ), m => ({ green: m[1] === "#22492E", d: m[2] }));
  if (paths.length !== 14) throw new Error("The practice mark could not be loaded.");
  await prepareZXingModule({ overrides: {
    wasmBinary: writer, locateFile: () => "about:blank",
  }, fireImmediately: true });
  return { origin, paths };
}

let ready: Promise<SealArtwork> | undefined;
export function localArtwork(): Promise<SealArtwork> {
  return ready ??= import("./seal-resources.ts").then(m => m.readLocalResources()).then(prepareArtwork)
    .catch(error => { ready = undefined; throw error; });
}

// Use a separate vector seal. The QR symbol is never overprinted or tinted.
export function drawPracticeSeal(page: PDFPage, font: PDFFont, art: SealArtwork) {
  const x = 78, y = 716;
  page.drawCircle({ x, y, size: 36.5, borderColor: forest, borderWidth: 1.15 });
  page.drawCircle({ x, y, size: 34.1, borderColor: gold, borderWidth: 0.6 });
  page.drawCircle({ x, y, size: 24.5, borderColor: gold, borderWidth: 0.45 });
  for (const side of [-1, 1]) page.drawCircle({ x: x + side * 29.2, y, size: 1.35, color: gold });
  function arc(word: string, above: boolean, spread: number) {
    const radius = above ? 26.9 : 31.3;
    const size = 6.3;
    for (const [i, c] of Array.from(word).entries()) {
      const angle = ((i / (word.length - 1) - 0.5) * spread) * Math.PI / 180;
      const tilt = above ? -angle : angle;
      const half = font.widthOfTextAtSize(c, size) / 2;
      page.drawText(c, { font, size, color: forest, rotate: degrees(tilt * 180 / Math.PI),
        x: x + radius * Math.sin(angle) - half * Math.cos(tilt),
        y: y + (above ? 1 : -1) * radius * Math.cos(angle) - half * Math.sin(tilt) });
    }
  }
  arc("LIVING ROOM VET", true, 151);
  arc("PRESCRIPTION", false, 123);
  // Original SVG viewBox 309 57 582 407, centered on the same ring.
  const scale = 42 / 582;
  for (const path of art.paths) {
    page.drawSvgPath(path.d, { x: x - 600 * scale, y: y + 260.5 * scale,
      scale, color: path.green ? forest : gold });
  }
}

export async function drawVerificationCode(page: PDFPage, url: string) {
  const { symbol, error } = await writeBarcode(url, {
    format: "QRCode", options: "ecLevel=Q", withQuietZones: false, withHRT: false,
  });
  const { data, width: n, height } = symbol;
  if (error || n < 21 || n > 73 || (n - 21) % 4 !== 0 || n !== height || data.length !== n * n ||
      data[0] !== 0 || data.some(value => value !== 0 && value !== 255)) {
    throw new Error("The verification code could not be printed.");
  }
  // Vector runs preserve sharp edges on paper with a white four-module
  // margin on every side. No image upload, URL annotation or tracking pixel.
  const paths: string[] = [];
  for (let row = 0; row < n; row++) {
    let column = 0;
    while (column < n) {
      if (data[row * n + column] !== 0) { column++; continue; }
      const start = column;
      while (column < n && data[row * n + column] === 0) column++;
      paths.push(`M${start} ${row}H${column}V${row + 1}H${start}Z`);
    }
  }
  const scale = 102 / (n + 8);
  page.drawSvgPath(paths.join(" "), { x: 36 + 4 * scale, y: 133 - 4 * scale, scale, color: grayscale(0) });
}
