// Posting straight to QuickBooks Online: an interface only. There is no token
// storage and no HTTP here, and the handler never uses it unless a poster is
// supplied AND PAYROLL_QBO_POSTING_ENABLED is "true". Today none is supplied.
//
// What a real poster will need before it can be written:
//   Secrets
//     QBO_CLIENT_ID, QBO_CLIENT_SECRET   from the clinic's own Intuit developer app
//     QBO_ENVIRONMENT                    "sandbox" or "production"
//     QBO_TOKEN_KEY                      base64, 32 bytes, to encrypt stored tokens
//   Steps
//     1. Register the redirect address with Intuit and ask for the accounting scope only.
//     2. An administrator starts the connection; keep a random `state` value and check it on return.
//     3. Swap the one-time code for tokens on the server; keep the company id (realmId) with them.
//     4. Store both tokens encrypted. The refresh token changes: save the new one in the same
//        transaction, one refresh at a time, or the connection is lost.
//     5. Link every posting role to an account id (AccountMapping.accounts[role].id).
//     6. Send requests with `requestid` set to the entry's idempotency key; retry with the same body.
//     7. Record the returned id against the entry, and offer Disconnect, which revokes the token.

import type { JournalEntry } from "../accounting/index.ts";
import type { QboJournalEntryBody, QboPurchaseBody, QboRequest } from "../accounting/index.ts";
import { qboJournalEntryRequest } from "../accounting/index.ts";

export interface QboPosted {
  /** QuickBooks' own id for the record. */
  id: string;
  /** True when this request id had already been posted. */
  alreadyPosted: boolean;
}

export interface QboPoster {
  post(request: QboRequest<QboJournalEntryBody | QboPurchaseBody>): Promise<QboPosted>;
}

export function postEntry(poster: QboPoster, entry: JournalEntry): Promise<QboPosted> {
  return poster.post(qboJournalEntryRequest(entry));
}

/** For tests: remembers what it was given and answers a repeated request id with the first result. */
export class FakeQboPoster implements QboPoster {
  requests: QboRequest<QboJournalEntryBody | QboPurchaseBody>[] = [];
  post(request: QboRequest<QboJournalEntryBody | QboPurchaseBody>): Promise<QboPosted> {
    const at = this.requests.findIndex((r) => r.requestId === request.requestId);
    if (at >= 0) return Promise.resolve({ id: `fake-${at + 1}`, alreadyPosted: true });
    this.requests.push(request);
    return Promise.resolve({ id: `fake-${this.requests.length}`, alreadyPosted: false });
  }
}
