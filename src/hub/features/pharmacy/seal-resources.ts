import writerUrl from "zxing-wasm/writer/zxing_writer.wasm?url";
import type { SealResources } from "./seal-graphics.ts";

async function asset(path: string, expected: number): Promise<Uint8Array<ArrayBuffer>> {
  const url = new URL(path, window.location.href);
  if (url.origin !== window.location.origin) throw new Error("Only local seal resources may be used.");
  const response = await fetch(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !response.body) throw new Error("Missing local seal resource.");
  const reader = response.body.getReader();
  const data = new Uint8Array(expected);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      data.set(value, offset);
      offset += value.length;
    }
    if (offset !== expected) throw new Error("Unexpected seal resource size.");
    return data;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function readLocalResources(): Promise<SealResources> {
  const [mark, writer] = await Promise.all([
    asset("/brand/living-room-vet-mark.svg", 12266),
    asset(writerUrl, 647500),
  ]);
  return { origin: window.location.origin, mark, writer };
}
