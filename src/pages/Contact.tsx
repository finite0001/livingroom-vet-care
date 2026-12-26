import { targetWindowInSentence } from "@/config/practice";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import { mentionsSelfHarm } from "@/config/crisis-support";
import { CrisisSupport } from "@/shared/CrisisSupport";
import { useEffect, useRef, useState } from "react";
import { usePublicRouteMetadata } from "@/hooks/use-page-title";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import { TurnstileChallenge } from "@/features/contact/TurnstileChallenge";
import {
  contactRequest,
  contactPhoneError,
  contactVerification,
  clearContactPointer,
  saveContactPointer,
  newContactPointer,
  readContactPointer,
  submitDefinitelyNotSaved,
} from "@/features/contact/contact-request";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  SMS_CONSENT_LEAD,
  SMS_CONSENT_PRIVACY_LABEL,
  SMS_CONSENT_PRIVACY_PATH,
  SMS_CONSENT_TERMS_LABEL,
  SMS_CONSENT_TERMS_PATH,
  smsConsentPhoneError,
} from "@/features/contact/sms-consent";
import ScrollReveal from "@/components/ScrollReveal";
import { Link } from "react-router-dom";
import { ArrowRight, MapPin, Clock, Send, Car, CheckCircle, Phone, Mail } from "lucide-react";
import { z } from "zod";

const contactSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be under 100 characters"),
  email: z
    .string()
    .trim()
    .email("Please enter a valid email address")
    .max(255, "Email must be under 255 characters"),
  phone: z
    .string()
    .trim()
    .max(20, "Phone number is too long")
    .optional()
    .or(z.literal("")),
  subject: z
    .string()
    .trim()
    .min(1, "Subject is required")
    .max(200, "Subject must be under 200 characters"),
  message: z
    .string()
    .trim()
    .min(1, "Message is required")
    .max(2000, "Message must be under 2000 characters"),
  sms_consent: z.boolean(),
});

interface ContactFormData {
  name: string;
  email: string;
  phone: string;
  subject: string;
  message: string;
  sms_consent: boolean;
}

// In the order they appear, so an error moves to the first one on the page.
const fieldOrder = ["name", "email", "subject", "phone", "message"] as const;

interface Notice {
  text: string;
  /** Finish the sentence with ", or call (number)." */
  offerCall?: boolean;
}

const uncertainNotice: Notice = {
  text: "We couldn't confirm your message arrived. Tap Check again",
  offerCall: true,
};

const emptyForm: ContactFormData = {
  name: "",
  email: "",
  phone: "",
  subject: "",
  message: "",
  sms_consent: false,
};

const Contact = () => {
  const {
    anyStageOpen, clinicStage, practice, practiceAddress, practiceMapsUrl, practiceLaunchStatement, practicePhoneHref, visitButtonLabel, visitTypes,
  } = usePracticeFacts();
  usePublicRouteMetadata("/contact");
  const [formData, setFormData] = useState<ContactFormData>(emptyForm);
  const [errors, setErrors] = useState<
    Partial<Record<keyof ContactFormData, string>>
  >({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pointer, setPointer] = useState(
    () => readContactPointer() ?? newContactPointer(),
  );
  const [token, setToken] = useState("");
  const [challengeVersion, setChallengeVersion] = useState(0);
  const [hasPending, setHasPending] = useState(
    () => !!readContactPointer(),
  );
  const [locked, setLocked] = useState(false);
  // About an earlier message, found when the page opens: shown above the form.
  const [earlierNotice, setEarlierNotice] = useState("");
  // The result of the visitor's last tap: shown beside the buttons they used.
  const [notice, setNotice] = useState<Notice | null>(null);
  const [sent, setSent] = useState(false);
  // Checked on this page only: the message is still sent as written, and nothing is recorded.
  const showSupport = mentionsSelfHarm(`${formData.subject} ${formData.message}`);
  const [supportAfterSending, setSupportAfterSending] = useState(false);
  const thanksRef = useRef<HTMLHeadingElement>(null);
  const focusForm = useRef(false);
  const problemField = useRef<string | null>(null);
  const endpoint = import.meta.env.VITE_CONTACT_INTAKE_URL ?? "";
  const verification = contactVerification(
    endpoint,
    import.meta.env.VITE_CONTACT_TURNSTILE_SITE_KEY ?? "",
  );
  const [checking, setChecking] = useState(
    () => !!readContactPointer(),
  );
  const acknowledge = () => {
    clearContactPointer();
    setPointer(newContactPointer());
    setToken("");
    setHasPending(false);
    setLocked(false);
    setSupportAfterSending(showSupport);
    setFormData(emptyForm);
    setErrors({});
    setNotice(null);
    setEarlierNotice("");
    setSent(true);
  };
  // After the messages are on the page: they move everything below them, which would
  // stop a scroll that had already started and leave the field off the screen.
  useEffect(() => {
    const field = problemField.current && document.getElementById(problemField.current);
    problemField.current = null;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center", behavior: "instant" });
  }, [errors]);
  useEffect(() => {
    if (sent) thanksRef.current?.focus();
    else if (focusForm.current) {
      focusForm.current = false;
      document.getElementById("name")?.focus();
    }
  }, [sent]);
  useEffect(() => {
    const saved = readContactPointer();
    if (!saved) return;
    let alive = true;
    contactRequest(endpoint, saved)
      .then((received) => {
        if (!alive) return;
        if (received) {
          setHasPending(false);
          clearContactPointer();
          setPointer(newContactPointer());
          setEarlierNotice(
            "We have your earlier message. This is not a confirmed appointment.",
          );
        } else
          setEarlierNotice(
            "We don't have your earlier message yet. To send it again, enter the same details.",
          );
      })
      .catch(() => {
        if (alive)
          setEarlierNotice(
            "We couldn't confirm your earlier message arrived. Tap Check again before sending it again.",
          );
      })
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [endpoint]);
  const checkReceipt = async () => {
    setChecking(true);
    setEarlierNotice("");
    try {
      if (await contactRequest(endpoint, pointer)) acknowledge();
      else
        setNotice({
          text: "We don't have your message yet. Send the same message again; it will only be saved once",
          offerCall: true,
        });
    } catch {
      setNotice({
        text: "We couldn't check right now. Try again in a moment",
        offerCall: true,
      });
    } finally {
      setChecking(false);
    }
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name as keyof ContactFormData]) {
      setErrors((prev) => ({ ...prev, [name]: undefined }));
    }
  };

  const handleSmsConsent = (checked: boolean) => {
    setFormData((prev) => ({ ...prev, sms_consent: checked }));
    if (!checked && errors.phone)
      setErrors((prev) => ({ ...prev, phone: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    const result = contactSchema.safeParse(formData);
    const phoneError = smsConsentPhoneError(formData) ?? contactPhoneError(formData.phone);
    if (!result.success || phoneError) {
      const fieldErrors: Partial<Record<keyof ContactFormData, string>> = {};
      if (!result.success)
        result.error.issues.forEach((issue) => {
          const field = issue.path[0] as keyof ContactFormData;
          if (!fieldErrors[field]) fieldErrors[field] = issue.message;
        });
      if (phoneError && !fieldErrors.phone) fieldErrors.phone = phoneError;
      setErrors(fieldErrors);
      setIsSubmitting(false);
      const firstError = fieldOrder.find((name) => fieldErrors[name]);
      problemField.current = firstError ?? null;
      return;
    }

    if (!saveContactPointer(pointer)) {
      setNotice({
        text: hasPending
          ? "Your browser blocked this page from saving, so we did not send it again. We still can't confirm your earlier message. Tap Check again"
          : "Your browser blocked this page from saving. Nothing was sent, and your details are still here. Allow site storage, try another browser",
        offerCall: true,
      });
      setIsSubmitting(false);
      return;
    }

    const earlierAttemptUncertain = hasPending;
    setNotice(null);
    setEarlierNotice("");
    try {
      setHasPending(true);
      setLocked(true);
      if (
        !(await contactRequest(
          endpoint,
          pointer,
          {
            name: result.data.name!,
            email: result.data.email!,
            subject: result.data.subject!,
            message: result.data.message!,
            phone: result.data.phone || null,
            sms_consent: result.data.sms_consent,
          },
          verification === "turnstile" ? token : undefined,
        ))
      )
        throw new Error("Receipt not confirmed");
      acknowledge();
    } catch (error) {
      setToken("");
      setChallengeVersion((v) => v + 1);
      if (submitDefinitelyNotSaved(error) && !earlierAttemptUncertain) {
        // Nothing was saved, so the details can be edited. The next send keeps
        // this request reference, so the server can still never save it twice.
        clearContactPointer();
        setHasPending(false);
        setLocked(false);
        setNotice({
          text: "Your message was not sent. Please try again in a few minutes",
          offerCall: true,
        });
      } else setNotice(uncertainNotice);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main id="main-content" className="flex-grow overflow-x-clip">
        {/* Hero */}
        <section className="pt-32 pb-16 bg-cream">
          <div className="container">
            <div className="max-w-3xl">
              <p className="text-primary font-medium mb-3 animate-fade-up motion-reduce:animate-none">
                Get in Touch
              </p>
              <h1
                className="font-heading text-4xl sm:text-5xl lg:text-6xl font-bold text-foreground mb-6 animate-fade-up motion-reduce:animate-none"
                style={{ animationDelay: "0.1s" }}
              >
                We'd Love to{" "}
                <span className="text-gradient-warm">Hear From You</span>
              </h1>
              <p
                className="text-lg text-muted-foreground leading-relaxed animate-fade-up motion-reduce:animate-none"
                style={{ animationDelay: "0.2s" }}
              >
                {practiceLaunchStatement} Tell us whether you are interested in{" "}
                {visitTypes}.
              </p>
            </div>
          </div>
        </section>

        {/* Contact Form + Info */}
        <section id="contact-form" className="py-12 md:py-20 bg-background scroll-mt-24">
          <div className="container">
            <div className="grid grid-cols-1 lg:grid-cols-5 gap-12">
              {/* Form */}
              <ScrollReveal variant="fadeLeft" className="lg:col-span-3">
                <Card variant="warm" className="h-full">
                  <CardContent className="p-8 sm:p-10">
                    {sent ? (
                      <div className="flex flex-col items-start gap-4">
                        <CheckCircle className="h-10 w-10 text-sage-dark" aria-hidden="true" />
                        <h2
                          ref={thanksRef}
                          tabIndex={-1}
                          className="scroll-mt-28 font-heading text-2xl font-bold text-foreground focus:outline-none"
                        >
                          Thank you. We have your message.
                        </h2>
                        <p className="text-muted-foreground">
                          We'll reply by email or phone. This is not a confirmed appointment.
                        </p>
                        {supportAfterSending && <CrisisSupport tone="concern" />}
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            focusForm.current = true;
                            setSent(false);
                          }}
                        >
                          Send another message
                        </Button>
                      </div>
                    ) : (
                    <>
                    <h2 className="font-heading text-2xl font-bold text-foreground mb-6">
                      {visitButtonLabel}
                    </h2>
                    <p className="mb-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm font-medium text-foreground">
                      This form is not monitored for emergencies. {practice.emergencyInstructions}
                    </p>
                    <p className="text-sm text-muted-foreground mb-6">
                      Submitting this form requests follow-up; it is not a confirmed appointment. Please avoid including medical records or sensitive payment information.{" "}
                      <Link to="/privacy" className="text-primary underline underline-offset-2">How we use your details</Link>
                    </p>
                    <form onSubmit={handleSubmit} className="space-y-5">
                      {earlierNotice && <p role="status">{earlierNotice}</p>}
                      {!endpoint && (
                        <p role="alert">
                          The online request form is not available yet.
                        </p>
                      )}
                      <fieldset
                        disabled={isSubmitting || checking || locked}
                        className="space-y-5"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                          <div className="space-y-2">
                            <Label htmlFor="name">
                              Name <span className="text-destructive">*</span>
                            </Label>
                            <Input
                              id="name"
                              name="name"
                              value={formData.name}
                              onChange={handleChange}
                              placeholder="Your name"
                              aria-invalid={!!errors.name}
                              aria-describedby={
                                errors.name ? "name-error" : undefined
                              }
                              className={
                                errors.name ? "border-destructive" : ""
                              }
                            />
                            {errors.name && (
                              <p
                                id="name-error"
                                className="text-destructive text-xs"
                                role="alert"
                              >
                                {errors.name}
                              </p>
                            )}
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="email">
                              Email <span className="text-destructive">*</span>
                            </Label>
                            <Input
                              id="email"
                              name="email"
                              type="email"
                              value={formData.email}
                              onChange={handleChange}
                              placeholder="you@email.com"
                              aria-invalid={!!errors.email}
                              aria-describedby={
                                errors.email ? "email-error" : undefined
                              }
                              className={
                                errors.email ? "border-destructive" : ""
                              }
                            />
                            {errors.email && (
                              <p
                                id="email-error"
                                className="text-destructive text-xs"
                                role="alert"
                              >
                                {errors.email}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                          <div className="space-y-2">
                            <Label htmlFor="subject">
                              Subject{" "}
                              <span className="text-destructive">*</span>
                            </Label>
                            <Input
                              id="subject"
                              name="subject"
                              value={formData.subject}
                              onChange={handleChange}
                              placeholder="What is this about?"
                              aria-invalid={!!errors.subject}
                              aria-describedby={
                                errors.subject ? "subject-error" : undefined
                              }
                              className={
                                errors.subject ? "border-destructive" : ""
                              }
                            />
                            {errors.subject && (
                              <p
                                id="subject-error"
                                className="text-destructive text-xs"
                                role="alert"
                              >
                                {errors.subject}
                              </p>
                            )}
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="phone">Phone (optional)</Label>
                            <Input
                              id="phone"
                              name="phone"
                              type="tel"
                              autoComplete="tel"
                              value={formData.phone}
                              onChange={handleChange}
                              placeholder="Your phone number"
                              aria-invalid={!!errors.phone}
                              aria-describedby={
                                errors.phone ? "phone-error" : undefined
                              }
                              className={
                                errors.phone ? "border-destructive" : ""
                              }
                            />
                            {errors.phone && (
                              <p
                                id="phone-error"
                                className="text-destructive text-xs"
                                role="alert"
                              >
                                {errors.phone}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-start gap-3">
                          <Checkbox
                            id="sms_consent"
                            checked={formData.sms_consent}
                            onCheckedChange={(checked) =>
                              handleSmsConsent(checked === true)
                            }
                            className="mt-0.5"
                          />
                          <Label
                            htmlFor="sms_consent"
                            className="text-xs font-normal leading-relaxed text-muted-foreground"
                          >
                            {SMS_CONSENT_LEAD}
                            <Link
                              to={SMS_CONSENT_PRIVACY_PATH}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary underline underline-offset-2"
                            >
                              {SMS_CONSENT_PRIVACY_LABEL}
                            </Link>{" "}
                            and{" "}
                            <Link
                              to={SMS_CONSENT_TERMS_PATH}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary underline underline-offset-2"
                            >
                              {SMS_CONSENT_TERMS_LABEL}
                            </Link>
                            .
                          </Label>
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="message">
                            Message <span className="text-destructive">*</span>
                          </Label>
                          <Textarea
                            id="message"
                            name="message"
                            value={formData.message}
                            onChange={handleChange}
                            placeholder="Tell us how we can help…"
                            rows={5}
                            aria-invalid={!!errors.message}
                            aria-describedby={
                              errors.message ? "message-error" : undefined
                            }
                            className={
                              errors.message ? "border-destructive" : ""
                            }
                          />
                          {errors.message && (
                            <p
                              id="message-error"
                              className="text-destructive text-xs"
                              role="alert"
                            >
                              {errors.message}
                            </p>
                          )}
                        </div>
                      </fieldset>
                      {showSupport && <CrisisSupport tone="concern" />}
                      {verification !== "none" && (
                        <TurnstileChallenge
                          key={`${pointer.request_id}:${challengeVersion}`}
                          requestId={pointer.request_id}
                          onToken={setToken}
                        />
                      )}
                      {notice && (
                        <p role="status" className="rounded-xl border border-border bg-background p-4 text-foreground">
                          {notice.text}
                          {notice.offerCall && practice.phone && practicePhoneHref && (
                            <>
                              , or call{" "}
                              <a href={practicePhoneHref} className="whitespace-nowrap font-medium text-primary underline underline-offset-4">
                                {practice.phone}
                              </a>
                            </>
                          )}
                          .
                        </p>
                      )}
                      <div className="flex flex-col gap-3 sm:flex-row">
                      {hasPending && (
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          disabled={isSubmitting || checking}
                          onClick={() => void checkReceipt()}
                        >
                          Check again
                        </Button>
                      )}
                      <Button
                        type="submit"
                        size="lg"
                        disabled={
                          isSubmitting ||
                          checking ||
                          verification === "unavailable" ||
                          (verification === "turnstile" && !token)
                        }
                        className="w-full sm:w-auto"
                      >
                        {isSubmitting ? "Sending…" : "Send Message"}
                        <Send className="h-4 w-4 ml-2" />
                      </Button>
                      </div>
                    </form>
                    </>
                    )}
                  </CardContent>
                </Card>
              </ScrollReveal>

              {/* Contact Info Sidebar */}
              <ScrollReveal
                variant="fadeRight"
                className="lg:col-span-2 space-y-6"
              >
                {/* Phone, Email & Address */}
                <Card variant="elevated">
                  <CardContent className="p-6 space-y-5">
                    <h3 className="font-heading text-lg font-semibold text-foreground">
                      Contact
                    </h3>
                    {practice.phone && practicePhoneHref && (
                      <a
                        href={practicePhoneHref}
                        className="flex items-center gap-3 font-medium text-foreground hover:text-primary"
                      >
                        <span className="w-10 h-10 rounded-xl bg-sage/30 flex items-center justify-center shrink-0">
                          <Phone className="h-5 w-5 text-sage-dark" />
                        </span>
                        {practice.phone}
                      </a>
                    )}
                    {practice.email && (
                      <a
                        href={`mailto:${practice.email}`}
                        className="flex items-center gap-3 font-medium text-foreground hover:text-primary break-all"
                      >
                        <span className="w-10 h-10 rounded-xl bg-sage/30 flex items-center justify-center shrink-0">
                          <Mail className="h-5 w-5 text-sage-dark" />
                        </span>
                        {practice.email}
                      </a>
                    )}
                    {!practice.phone && !practice.email && (
                      <p className="text-sm text-muted-foreground">
                        Phone and email details will be published once confirmed.
                        Please use the request form to reach the practice.
                      </p>
                    )}
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-sage/30 flex items-center justify-center shrink-0">
                        <MapPin className="h-5 w-5 text-sage-dark" />
                      </div>
                      <div>
                        <p className="text-sm text-muted-foreground">
                          {clinicStage?.status === "open" ? "Our clinic" : "Future clinic home base"}
                        </p>
                        <p className="font-medium text-foreground">
                          {practiceAddress}
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Hours */}
                <Card variant="elevated">
                  <CardContent className="p-6">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 rounded-xl bg-sage/30 flex items-center justify-center">
                        <Clock className="h-5 w-5 text-sage-dark" />
                      </div>
                      <h3 className="font-heading text-lg font-semibold text-foreground">
                        {anyStageOpen
                          ? "Hours of Operation"
                          : "Planned Hours"}
                      </h3>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {practice.hours ??
                        "Opening hours will be announced before launch."}
                    </p>
                  </CardContent>
                </Card>

              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* Map & Directions */}
        <section className="py-12 md:py-20 bg-cream">
          <div className="container">
            <ScrollReveal variant="fadeUp">
              <div className="text-center max-w-2xl mx-auto mb-12">
                <p className="text-primary font-medium mb-3">Find Us</p>
                <h2 className="font-heading text-3xl sm:text-4xl font-bold text-foreground mb-4">
                  {clinicStage?.status === "open" ? "Our Clinic" : "Our Future Clinic Home Base"}
                </h2>
                <p className="text-muted-foreground text-lg">
                  {practiceAddress}.
                  {clinicStage?.status === "planned" &&
                    ` Clinic opening planned for ${targetWindowInSentence(clinicStage.targetWindow)}; visits are not yet available.`}
                </p>
              </div>
            </ScrollReveal>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Embedded Map */}
              <ScrollReveal variant="fadeLeft" className="lg:col-span-2">
                <div className="rounded-2xl overflow-hidden shadow-elevated aspect-[16/9]">
                  <iframe
                    title={`${practice.name} location on Google Maps`}
                    src={`https://maps.google.com/maps?q=${encodeURIComponent(practiceAddress)}&output=embed`}
                    width="100%"
                    height="100%"
                    style={{ border: 0 }}
                    allowFullScreen
                    loading="lazy"
                    referrerPolicy="no-referrer-when-downgrade"
                    className="w-full h-full"
                  />
                </div>
              </ScrollReveal>

              {/* Directions */}
              <ScrollReveal variant="fadeRight">
                <Card variant="warm" className="h-full">
                  <CardContent className="p-8">
                    <div className="flex items-center gap-3 mb-6">
                      <div className="w-10 h-10 rounded-xl bg-gradient-warm flex items-center justify-center">
                        <Car className="h-5 w-5 text-primary-foreground" />
                      </div>
                      <h3 className="font-heading text-lg font-semibold text-foreground">
                        Getting Here
                      </h3>
                    </div>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      Our clinic at {practice.address.street} will be the home
                      base for both clinic visits and housecalls. Housecall
                      coverage and travel details will be confirmed before
                      scheduling. Access and parking details will be shared
                      before the clinic opens.
                    </p>
                    <a
                      href={practiceMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-6 inline-block"
                    >
                      <Button variant="outline" size="default">
                        {clinicStage?.status === "open" ? "View on Map" : "View Future Clinic Location"}
                        <ArrowRight className="h-4 w-4 ml-1" />
                      </Button>
                    </a>
                  </CardContent>
                </Card>
              </ScrollReveal>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
};

export default Contact;
