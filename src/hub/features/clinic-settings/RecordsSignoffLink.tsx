import { Link } from "react-router-dom";
import { recordsSignoffId } from "./records-signoff";

/** Beside a records package that cannot be confirmed until the practice signs off. */
export function RecordsSignoffLink() {
  return (
    <Link className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4"
      to={`/hub/clinic-settings#${recordsSignoffId}`}>
      See the sign-off and who can give it
    </Link>
  );
}
