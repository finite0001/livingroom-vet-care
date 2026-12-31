import { Outlet } from "react-router-dom";
import { TwoStepNotice } from "@/hub/features/account/TwoStepPrompt";

/** Payroll pages that save: says so, once, when this sign-in still needs its code. */
export function TwoStepLayout() {
  return (
    <>
      <div className="mx-auto w-full max-w-6xl px-4 pt-4 empty:hidden md:px-6">
        <TwoStepNotice />
      </div>
      <Outlet />
    </>
  );
}
