import { motion } from "framer-motion";
import { Link } from "react-router-dom";
import { PageHero, Reveal } from "../../components/ui";
import { PRIVACY_REQUEST_URL, PRIVACY_SUPPORT_EMAIL } from "../../lib/privacyNotice";

interface LegalSection {
  h: string;
  body: string[];
}

const CONTENT: Record<
  "terms" | "privacy" | "refund",
  { kicker: string; title: string; sub: string; updated: string; sections: LegalSection[] }
> = {
  terms: {
    kicker: "Legal",
    title: "Terms of Service",
    sub: "The agreement between you and Datevra. Written in plain language, because fine print shouldn't need a translator.",
    updated: "Last updated: 1 October 2026",
    sections: [
      {
        h: "1. Who can join",
        body: [
          "Datevra is strictly for adults. You must be at least 18 years old to create an account, and we may ask you to verify your age. Accounts found to belong to minors are removed immediately.",
          "You may hold only one account, registered with accurate personal details and genuine photographs of yourself. Impersonation, fake profiles and misleading information are grounds for removal.",
        ],
      },
      {
        h: "2. Your account & conduct",
        body: [
          "You are responsible for keeping your login credentials confidential. Notify us immediately at our support email if you suspect unauthorised access.",
          "Our community guidelines apply everywhere on Datevra: be respectful, obtain consent, never harass, threaten or exploit anyone, and never post explicit, hateful or illegal content. Violations may lead to warnings, restrictions or permanent removal.",
        ],
      },
      {
        h: "3. Membership & payments",
        body: [
          "Datevra offers paid monthly memberships — Select (₹499 + ₹89.82 GST = ₹588.82), Signature (₹799 + ₹143.82 GST = ₹942.82) and Privé (₹1,199 + ₹215.82 GST = ₹1,414.82) — which enhance profile visibility, matchmaking priority and access to selected experiences. Online payment checkout is temporarily paused while Datevra transitions to a new payment provider.",
          "Before every purchase you will see a clear confirmation explaining what membership does and does not include. Membership never guarantees a match, a relationship, commitment, a date, curated-date selection, or any particular romantic outcome. Fees are non-transferable.",
        ],
      },
      {
        h: "4. Matching, messaging & curated experiences",
        body: [
          "A match is created only when both members express mutual interest. Messaging is available only between matched members. Compatibility scores are computed transparently from stated preferences and imply no psychological certainty.",
          "Curated date experiences are arranged by our team. Applying is free; selection is manual, subject to eligibility and safety review, and never guaranteed. Confirmed bookings may carry experience fees, communicated clearly before payment.",
        ],
      },
      {
        h: "5. Safety & moderation",
        body: [
          "We provide blocking, reporting and profile moderation tools. We review every report with human moderators and may remove content or accounts that threaten member safety. We cooperate with law enforcement where legally required.",
          "Datevra is not liable for the actions of members you meet through the platform. Always follow our Safety Centre guidance: meet in public, tell someone your plans, and trust your instincts.",
        ],
      },
      {
        h: "6. Termination",
        body: [
          "You may delete your account at the bottom of Profile; deletion removes your profile and personal data per our Privacy Policy. We may suspend or terminate accounts that breach these terms, with or without notice for serious safety violations.",
        ],
      },
      {
        h: "7. Governing law",
        body: [
          "These terms are governed by the laws of India. Disputes will first be addressed through good-faith discussion with our support team, and thereafter through the courts of competent jurisdiction in India.",
        ],
      },
    ],
  },
  privacy: {
    kicker: "Legal",
    title: "Privacy Policy",
    sub: "What we collect, how we use it, and your choices under India’s Digital Personal Data Protection Act, 2023 (DPDP Act), and applicable rules.",
    updated: "Last updated: 26 December 2026",
    sections: [
      {
        h: "1. What data we collect",
        body: [
          "Account and sign-in data: your name, email, phone number, age, gender, city, authentication information, and Google sign-in information when you use that option.",
          "Profile data: your main photo and gallery photos, matching preferences, bio, interests, hobbies, and details you choose to share. New members must provide a main profile photo and two gallery photos before accessing member features.",
          "Activity and transactions: likes, matches, messages, bookings, membership details, payment references (UTR), payment proof images, reports and blocks. Technical data includes device, visitor and session information used for operating the service and preventing abuse.",
        ],
      },
      {
        h: "2. Why we use your data",
        body: [
          "We use your account data for authentication, communications and customer support. We display profile information and photos to enable discovery and matching, and use your preferences to find eligible profiles. Messages, bookings and payment details are processed to provide the services you request.",
          "We process activity and technical information for service reliability, security, fraud prevention, moderation and legal obligations. When you register, you can read this notice before filling in your details. New members explicitly agree to the processing described here when completing photo setup.",
          "If you choose not to provide the information needed for a service, or withdraw consent to processing necessary to provide it, we may be unable to provide that service.",
        ],
      },
      {
        h: "3. Who can access your data",
        body: [
          "Eligible members can see your discovery profile. Profile photos are stored using public image links, so anyone who obtains an image link may be able to view or copy that photo. Do not upload images or personal details you do not want others to see. We do not include your private contact and payment details in public profiles.",
          "Authorised Datevra staff and service providers process information needed to operate the platform, including Supabase (authentication, database and storage), Vercel (hosting), email providers, and Google sign-in if selected. When you submit a payment proof, its screenshot may be sent to Google Gemini to check the payment reference and amount. Booking information is shared as needed to arrange the booking. Authorities may receive information where required by law.",
        ],
      },
      {
        h: "4. Your data rights under the DPDP Act",
        body: [
          "Subject to the applicable provisions of the DPDP Act and rules, you can request access to a summary of your personal data and its processing, information about sharing, correction or completion of inaccurate data, and erasure of data that is no longer needed or required by law.",
          "You may withdraw your consent and request that processing based on it stop. You can also nominate someone to exercise your rights in the event of your death or incapacity, as provided by applicable law. Withdrawal does not affect the lawfulness of processing carried out before withdrawal.",
          "Use the profile editor to correct your profile, Privacy settings to manage visibility, or Delete account at the bottom of Profile. For access, correction, withdrawal, erasure, nomination or a grievance, email " + PRIVACY_SUPPORT_EMAIL + " from your registered email address and describe the request. We may need to verify your identity. You can also contact us if you have not completed registration.",
        ],
      },
      {
        h: "5. Security and retention",
        body: [
          "We use encrypted connections and database access restrictions to protect personal information. No service can guarantee absolute security. Please protect your credentials and report suspected misuse.",
          "We retain information as needed for the stated purposes and applicable legal obligations. Delete account is at the bottom of Profile. Payment, transaction, security and other records may need to be retained to meet legal obligations or resolve disputes; request information about retained data through our privacy contact.",
          "Datevra is for adults aged 18 and over. Contact our support team if you believe that a child’s personal data has been collected.",
        ],
      },
      {
        h: "6. Privacy contact and grievances",
        body: [
          "For questions about processing personal data, to exercise your rights, or to raise a grievance, email " + PRIVACY_SUPPORT_EMAIL + " with the subject Datevra privacy request. Please do not include passwords, OTPs or unnecessary sensitive data.",
          "If a grievance is not resolved after using our grievance process, you may approach the Data Protection Board of India in accordance with the applicable provisions and procedures of the DPDP Act.",
        ],
      },
    ],
  },
  refund: {
    kicker: "Legal",
    title: "Refund Policy",
    sub: "Clear, fair and honest — when you get your money back, and how.",
    updated: "Last updated: 1 October 2026",
    sections: [
      {
        h: "1. Membership refunds",
        body: [
          "If you purchase a membership (Select ₹499 + ₹89.82 GST = ₹588.82, Signature ₹799 + ₹143.82 GST = ₹942.82, Privé ₹1,199 + ₹215.82 GST = ₹1,414.82) and have not used any paid benefits, you may request a full refund of the amount paid, including GST, within 7 days of purchase. 'Unused' means no priority matching boosts applied, no exclusive experience applications submitted under the plan, and no premium support tickets raised.",
          "After 7 days, or once paid benefits have been used, membership fees are non-refundable. Cancelling stops future billing; your membership remains active until the end of the paid period.",
        ],
      },
      {
        h: "2. Curated experience payments",
        body: [
          "Fees paid for confirmed curated experiences are refundable in full if Datevra cancels the evening. If you cancel at least 72 hours before the scheduled date and time, you receive a full refund; cancellations within 72 hours are non-refundable, as venues and arrangements are already committed.",
          "Applying for an experience is always free. You only pay when a booking is confirmed with you.",
        ],
      },
      {
        h: "3. How to request a refund",
        body: [
          "Write to our support email with your registered email address, the payment reference and the reason for your request. We acknowledge every request within 2 business days.",
          "Approved refunds are processed to the original payment method within 7–10 business days where applicable.",
        ],
      },
      {
        h: "4. What this policy doesn't cover",
        body: [
          "Refunds don't apply to outcomes: membership and experiences never guarantee matches, dates, selection or romantic results, and dissatisfaction with romantic outcomes is not grounds for a refund. Fraudulent refund claims may lead to account review.",
        ],
      },
    ],
  },
};

export default function Legal({ slug }: { slug: "terms" | "privacy" | "refund" }) {
  const c = CONTENT[slug];
  const links: { slug: "terms" | "privacy" | "refund"; label: string }[] = [
    { slug: "terms", label: "Terms" },
    { slug: "privacy", label: "Privacy" },
    { slug: "refund", label: "Refunds" },
  ];

  return (
    <div className="overflow-x-clip">
      <PageHero kicker={c.kicker} title={c.title} sub={c.sub}>
        <p className="mt-6 text-xs text-mist/70">{c.updated}</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {links.map((l) => (
            <Link
              key={l.slug}
              to={`/${l.slug}`}
              className={`rounded-full px-5 py-2.5 min-h-[44px] inline-flex items-center text-xs transition-colors ${
                l.slug === slug
                  ? "bg-champagne/15 text-champagne border border-champagne/40"
                  : "text-mist hover:text-ivory border border-white/10"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </div>
      </PageHero>

      <section className="max-w-3xl mx-auto px-4 sm:px-5 pb-20 sm:pb-24">
        <div className="space-y-4">
          {c.sections.map((s, i) => (
            <Reveal key={s.h} delay={Math.min(i * 0.04, 0.3)}>
              <motion.article
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-40px" }}
                className="glass rounded-3xl p-5 sm:p-7 md:p-8"
              >
                <h2 className="font-display text-xl md:text-2xl text-ivory">{s.h}</h2>
                <div className="mt-4 space-y-3">
                  {s.body.map((p, j) => (
                    <p key={j} className="text-[0.95rem] text-ivory-dim/85 leading-relaxed">
                      {p}
                    </p>
                  ))}
                </div>
              </motion.article>
            </Reveal>
          ))}
        </div>

        {slug === "privacy" && (
          <Reveal className="text-center mt-8">
            <a href={PRIVACY_REQUEST_URL} className="btn-gold inline-flex items-center min-h-[44px] rounded-full px-6 py-3 text-sm font-semibold">Submit a privacy request by email</a>
          </Reveal>
        )}
        <Reveal className="text-center mt-12">
          <p className="text-sm text-ivory-dim/80">
            Questions about these terms?{" "}
            <Link to="/contact" className="text-champagne hover:text-rosegold transition-colors">
              Talk to us
            </Link>
            .
          </p>
        </Reveal>
      </section>
    </div>
  );
}
