import { ProcedureAuthorizations } from "../procedure-authorizations";
import { DecisionTextDelivery } from "./DecisionTextDelivery";

interface Props { appointmentId: string; petId: string; clientId: string }

/** Keep signer verification, issued links, SMS permission and receipts identical at every entry point. */
export function VisitFormDelivery(props: Props) {
  return <ProcedureAuthorizations {...props} renderDelivery={request =>
    <DecisionTextDelivery key={request.id} family="authorization" grantId={request.id}
      petId={request.petId} clientId={request.clientId} recipientName={request.recipientName} />} />;
}
