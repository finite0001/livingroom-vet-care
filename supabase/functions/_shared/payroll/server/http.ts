// The shared front door for every payroll server function: off unless switched
// on, one allowed origin, a signed-in person who has passed two-step sign-in,
// a small JSON body, and answers that never carry more than last four digits.

import { PostingBlockedError } from "../accounting/index.ts";
import type { PayrollErrorResponse, PayrollProblem } from "./api-types.ts";
import type { PayrollGateway } from "./db.ts";
import { DbRefusal, TWO_STEP_MESSAGE } from "./db.ts";
import type { FieldKeyring } from "./crypto.ts";
import { FieldCryptoError } from "./crypto.ts";
import { ShapeError, UUID } from "./shape.ts";

export interface PayrollCaller {
  actorId: string;
  /** Assurance level from the verified session: "aal2" after two-step sign-in. */
  aal: string | null;
  gateway: PayrollGateway;
}

/** What is written to the function log. Codes only: no names, amounts, ids of people or message text. */
export interface PayrollLogEvent {
  fn: string;
  status: number;
  code: string;
}

export interface PayrollDependencies {
  /** PAYROLL_INHOUSE_ENABLED and this function's own flag are both exactly "true". */
  enabled: boolean;
  origin: string | null;
  authenticate(token: string): Promise<PayrollCaller | null>;
  now(): Date;
  log(event: PayrollLogEvent): void;
}
export interface KeyedDependencies extends PayrollDependencies {
  /** Throws FieldCryptoError when the keys are not set up. */
  keyring(): FieldKeyring;
}

export type RefusalItem = PayrollProblem;

/** An answer of "no" with a message that is safe to show. */
export class Refusal extends Error {
  status: number;
  code: string;
  problems: RefusalItem[];
  constructor(status: number, code: string, message: string, problems: RefusalItem[] = []) {
    super(message);
    this.name = "Refusal";
    this.status = status;
    this.code = code;
    this.problems = problems;
  }
}

export type Body = Record<string, unknown>;
/** A request from one of the clinic's own scheduled jobs. Nobody is signed in. */
export interface WorkerRequest {
  body: Body;
  gateway: PayrollGateway;
  today: string;
}
/** For a function a scheduled job may call. */
export interface WorkerEntry {
  /** The database connection when the request carries a server credential, otherwise null. */
  authenticate(request: Request): PayrollGateway | null;
  /** When its request is larger than a person's. */
  maxBodyBytes?: number;
  /** What the job gets while the function is off, when the scheduler reads the status (SWITCHED_OFF_STATUS). */
  offStatus?: number;
  run(request: WorkerRequest): Promise<object>;
}
export interface PayrollRequest {
  body: Body;
  caller: PayrollCaller;
  /** Today in America/Denver, YYYY-MM-DD. */
  today: string;
  now: Date;
}

const MAX_BODY_BYTES = 8192;

export function denverDate(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Last line of defence: hides Social Security numbers and any run of 5 or more digits, leaving record ids and dates alone. */
export function safeText(message: string): string {
  return message
    .slice(0, 1000)
    .split(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\d{3}[- ]\d{2}[- ]\d{4}/g, "[hidden]").replace(/\d{5,}/g, "[hidden]")))
    .join("");
}

/** Runs an engine step. Its plain-sentence errors become a refusal; nothing else about the error leaves. */
export function explain<T>(code: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof Refusal) throw error;
    if (error instanceof PostingBlockedError) throw new Refusal(409, error.code, error.message);
    if (error instanceof Error && error.constructor === Error) throw new Refusal(409, code, error.message);
    throw error;
  }
}

export function requireId(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !UUID.test(value)) throw new Refusal(400, "BAD_REQUEST", "The request is not valid. Refresh and try again.");
  return value;
}

/** Refuses unknown fields without repeating them. */
export function onlyKeys(body: Body, allowed: string[]): void {
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new Refusal(400, "BAD_REQUEST", "The request is not valid. Refresh and try again.");
}

export async function requirePayManager(caller: PayrollCaller): Promise<void> {
  const access = await caller.gateway.access();
  if (access.staffId !== caller.actorId || !access.payManager) throw new Refusal(403, "NOT_ALLOWED", "Only a pay manager can do this.");
}

async function readBody(request: Request, maxBytes: number): Promise<Body> {
  const bad = () => new Refusal(400, "BAD_REQUEST", "The request is not valid. Refresh and try again.");
  const reader = request.body?.getReader();
  if (!reader) throw bad();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Refusal(413, "TOO_LARGE", "The request is too large.");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(all));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw bad();
    return parsed as Body;
  } catch {
    throw bad(); // JSON.parse messages can repeat the input
  }
}

/** A dependency answered, but with an error this shell knows how to word. */
function toRefusal(error: unknown): Refusal {
  if (error instanceof Refusal) return error;
  if (error instanceof DbRefusal) return new Refusal(error.status, error.code, error.message);
  if (error instanceof ShapeError) return new Refusal(503, "DATA_NOT_UNDERSTOOD", "Payroll records are not in the expected form. Do not retry; ask for help.");
  if (error instanceof FieldCryptoError) return new Refusal(error.code === "INVALID_VALUE" ? 400 : error.code === "KEYS_NOT_SET_UP" ? 503 : 409, error.code, error.message);
  return new Refusal(500, "UNEXPECTED", "Something went wrong. Check the saved records before trying again.");
}

export function createPayrollHandler(fn: string, deps: PayrollDependencies, run: (request: PayrollRequest) => Promise<object>, worker?: WorkerEntry) {
  return async (request: Request): Promise<Response> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      Vary: "Origin",
    };
    if (deps.origin) {
      headers["Access-Control-Allow-Origin"] = deps.origin;
      headers["Access-Control-Allow-Headers"] = "authorization,apikey,content-type,x-client-info";
      headers["Access-Control-Allow-Methods"] = "POST";
    }
    const log = (status: number, code: string) => {
      try {
        deps.log({ fn, status, code });
      } catch { /* a log failure must not change the answer */ }
    };
    const refuse = (refusal: Refusal) => {
      log(refusal.status, refusal.code);
      const problems = refusal.problems.map((p) => ({ ...p, message: safeText(p.message), about: p.about === null ? null : safeText(p.about) }));
      const answer: PayrollErrorResponse = { error: safeText(refusal.message), code: refusal.code, ...(problems.length > 0 ? { problems } : {}) };
      return new Response(JSON.stringify(answer), { status: refusal.status, headers });
    };

    // A browser always sends its origin, so a page can never take the job's path.
    const byJob = worker !== undefined && request.method === "POST" && request.headers.get("origin") === null;
    if (!deps.enabled || !deps.origin) return refuse(new Refusal(byJob && worker.offStatus && worker.authenticate(request) ? worker.offStatus : 503, "SWITCHED_OFF", "In-house payroll is switched off."));
    const finish = async (work: (body: Body, now: Date) => Promise<object>, maxBytes = MAX_BODY_BYTES) => {
      try {
        const now = deps.now();
        const answer = JSON.stringify(await work(await readBody(request, maxBytes), now));
        log(200, "OK");
        return new Response(answer, { status: 200, headers });
      } catch (error) {
        return refuse(toRefusal(error));
      }
    };
    if (byJob) {
      const gateway = worker.authenticate(request);
      if (gateway) return finish((body, now) => worker.run({ body, gateway, today: denverDate(now) }), worker.maxBodyBytes);
    }
    if (request.headers.get("origin") !== deps.origin) return refuse(new Refusal(403, "WRONG_ORIGIN", "Open payroll from the staff app."));
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "POST") return refuse(new Refusal(405, "WRONG_METHOD", "This address only accepts POST."));
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) return refuse(new Refusal(401, "SIGN_IN", "Sign in again."));
    let caller: PayrollCaller | null;
    try {
      caller = await deps.authenticate(token);
    } catch {
      return refuse(new Refusal(503, "SIGN_IN_UNAVAILABLE", "Sign-in could not be checked. Try again in a few minutes."));
    }
    if (!caller) return refuse(new Refusal(401, "SIGN_IN", "Sign in again."));
    if (caller.aal !== "aal2") return refuse(new Refusal(403, "TWO_STEP_NEEDED", TWO_STEP_MESSAGE));
    const signedIn = caller;
    return finish((body, now) => run({ body, caller: signedIn, today: denverDate(now), now }));
  };
}
