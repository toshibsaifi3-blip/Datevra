import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { PageHero, Reveal, SectionHead, Badge } from "../../components/ui";
import { SubscriptionComparisonTable } from "../../components/SubscriptionComparisonTable";
import { PLANS, MEMBERSHIP_DISCLAIMER } from "../../data/seed";
import { formatInrPaise, getMembershipPriceBreakdown } from "../../lib/membershipPricing";

export default function MembershipPublic() {
  return (
    <div className="relative overflow-x-clip">
      {/* dreamy ambience */}
      <div className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 h-[28rem] w-[60rem] max-w-[120vw] rounded-full bg-burgundy/25 blur-[140px] animate-aura-shift" />
      {[6, 20, 44, 68, 82, 94].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute text-champagne/25 animate-twinkle z-0"
          style={{ left: `${left}%`, top: `${120 + i * 130}px`, animationDelay: `${i * 0.6}s`, fontSize: `${9 + (i % 3) * 4}px` }}
        >
          ✦
        </span>
      ))}

      <PageHero
        kicker="Membership"
        title="Choose how you're seen"
        sub="Monthly memberships that elevate your visibility and priority — with complete honesty about what money can and cannot buy."
      />

      {/* Pricing cards */}
      <section className="relative max-w-6xl mx-auto px-4 sm:px-5 py-10 sm:py-14">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-y-7 md:gap-6 items-stretch">
          {PLANS.map((p, i) => {
            const elite = p.id === "elite";
            const price = getMembershipPriceBreakdown(p.price);
            return (
              <Reveal key={p.id} delay={i * 0.1} className="h-full">
                <motion.div
                  whileHover={{ y: -10 }}
                  transition={{ type: "spring", stiffness: 260, damping: 22 }}
                  className={`relative rounded-[2rem] p-6 sm:p-8 h-full flex flex-col ${
                    elite
                      ? "glass-strong glow-border card-hover"
                      : "glass card-hover"
                  }`}
                >
                  <div className="absolute inset-0 rounded-[2rem] overflow-hidden pointer-events-none">
                    <div
                      className={`absolute inset-0 bg-gradient-to-b ${
                        elite
                          ? "from-champagne/15 via-rosegold/5 to-transparent"
                          : "from-white/[0.04] to-transparent"
                      }`}
                    />
                  </div>
                  {elite && (
                    <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 z-10 whitespace-nowrap">
                      <Badge tone="gold">✦ Most coveted</Badge>
                    </div>
                  )}
                  <div className="relative flex-1 flex flex-col">
                    <p className="text-[0.68rem] uppercase tracking-[0.28em] text-rosegold">
                      {p.tagline}
                    </p>
                    <h3 className={`font-display text-3xl mt-1 ${elite ? "text-gradient-gold" : "text-ivory"}`}>
                      {p.name}
                    </h3>
                    <p className="text-sm text-mist mt-1.5 leading-relaxed">{p.description}</p>
                    <p className="mt-6">
                      <span className="font-display text-4xl sm:text-5xl text-gradient-gold font-semibold">
                        {formatInrPaise(price.basePaise)}
                      </span>
                      <span className="text-mist text-sm"> /month excl. GST</span>
                    </p>
                    <p className="mt-1 text-xs text-champagne/90">+ 18% GST at checkout</p>
                    <div className="mt-3 rounded-xl border border-white/10 bg-black/10 px-3 py-2.5 space-y-1.5 text-xs text-mist">
                      <div className="flex items-center justify-between gap-3">
                        <span>Plan price (excl. GST)</span>
                        <span className="text-ivory-dim">{formatInrPaise(price.basePaise)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span>GST (18%)</span>
                        <span className="text-ivory-dim">{formatInrPaise(price.gstPaise)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 border-t border-white/10 pt-1.5 text-ivory">
                        <span>Total payable</span>
                        <span className="font-semibold">{formatInrPaise(price.totalPaise)}</span>
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-mist/75">{p.badge}</p>
                    <div className="ornament-divider my-6 max-w-[10rem]">
                      <span className="text-sm">✦</span>
                    </div>
                    <ul className="space-y-2.5 text-[0.92rem] text-ivory-dim/90 flex-1">
                      {p.features.map((f) => {
                        const isLeadIn = f.startsWith("Everything in ");
                        return isLeadIn ? (
                          <li key={f} className="text-xs uppercase tracking-[0.16em] text-champagne font-medium pt-0.5 pb-1">
                            {f}
                          </li>
                        ) : (
                          <li key={f} className="flex gap-2.5">
                            <span className="text-rosegold shrink-0">✦</span>
                            <span className="min-w-0 break-words">{f}</span>
                          </li>
                        );
                      })}
                    </ul>
                    <Link
                      to="/register"
                      className={`mt-8 rounded-full px-8 py-3.5 min-h-[44px] inline-flex items-center justify-center text-sm font-semibold text-center ${
                        elite ? "btn-gold" : "btn-ghost"
                      }`}
                    >
                      Choose {p.name}
                    </Link>
                  </div>
                </motion.div>
              </Reveal>
            );
          })}
        </div>

        <Reveal className="mt-10 text-center">
          <p className="text-sm text-ivory-dim/80">
            Billed monthly · pay using UPI · cancel anytime
          </p>
          <p className="mt-2 text-xs text-mist/70">
            Plan prices are shown before GST. 18% GST is added to the amount payable.
          </p>
          <p className="mt-4 max-w-3xl mx-auto text-xs text-mist/80 leading-relaxed border border-champagne/20 rounded-2xl px-6 py-4 bg-white/[0.02]">
            {MEMBERSHIP_DISCLAIMER}
          </p>
        </Reveal>
      </section>

      {/* Comparison table */}
      <section className="relative max-w-5xl mx-auto px-4 sm:px-5 py-12 sm:py-16">
        <SectionHead
          kicker="Compare"
          title="Every plan, side by side"
          sub="Exactly what each membership includes — nothing hidden, nothing exaggerated."
        />
        <Reveal className="mt-10">
          <SubscriptionComparisonTable />
        </Reveal>

        <Reveal className="text-center mt-12">
          <Link to="/register" className="btn-gold rounded-full px-8 sm:px-10 py-3.5 sm:py-4 min-h-[44px] w-full sm:w-auto inline-flex items-center justify-center text-base font-semibold">
            Join Datevra today
          </Link>
          <p className="mt-4 text-xs text-mist/70">
            Memberships can be unlocked using UPI checkout or an official Datevra Privilege Pass after bank verification.
          </p>
        </Reveal>
      </section>
    </div>
  );
}
