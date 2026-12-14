import { readFileSync } from "node:fs";
import type { PharmacyRoute } from "../../src/hub/features/pharmacy/model.ts";
import { prepareArtwork } from "../../src/hub/features/pharmacy/seal-graphics.ts";
import type { IssuedSeal, Verification } from "../../supabase/functions/prescription-verification/contract.ts";

export const origin = "https://thelivingroom.vet";

export function testResources() {
  return {
    origin,
    writer: new Uint8Array(readFileSync(new URL(import.meta.resolve("zxing-wasm/writer/zxing_writer.wasm")))),
    mark: new Uint8Array(readFileSync(new URL("../../public/brand/living-room-vet-mark.svg", import.meta.url))),
  };
}
export function testArtwork() {
  return prepareArtwork(testResources());
}

// Fictional reference, deliberately unissued. No clinical text goes in the QR.
export function printedSeal(route: PharmacyRoute): IssuedSeal {
  return {
    status: {
      version: 1, actor_id: route.actor_id, authorization_id: route.authorization_id,
      seal: { id: "386ea82c-0101-4000-8000-000000000001", event_id: route.events[0]?.id,
        issued_at: "2026-10-17T18:30:01Z", revoked_at: null, check_count: 0, last_checked_at: null },
    },
    url: origin + "/rx#rx1." + "7f2b9e08".repeat(6), code: "0123487659",
  };
}

export const verifiedRecord: Verification = {
  version: 1, reference: "abcd1234", seal_reference: "589eaf01", prior_checks: 1, checked_at: "2026-12-13T01:00:00Z",
  signed_at: "2026-12-12T22:00:00Z", issued_at: "2026-12-12T22:30:00Z",
  starts_on: "2026-12-12", expires_on: "2026-12-12", patient_name: "Synthetic Dog", species: "Dog",
  owner_name: "Example Owner", prescriber_name: "Dr. Example", license_state: "CO", license_number: "TEST",
  practice_name: "Example Practice", practice_phone: "(303) 555-0100", medication: "Sample", strength: "Example",
  form: "Example", route: "Example", directions: "Synthetic directions.", quantity_per_fill: "1.000",
  unit: "units", refills_authorized: 0,
};
