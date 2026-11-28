import React from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  LayoutDashboard,
  ClipboardCheck,
  Bell,
  ArrowUpRight,
} from 'lucide-react';
import { WatermarkLogo } from '../components/brand/HandovaMark';
import { motion } from 'framer-motion';

const nextSteps = [
  {
    icon: ClipboardCheck,
    title: 'Submission recorded',
    description: 'Your property details and uploaded media have been received.',
  },
  {
    icon: Bell,
    title: 'Publication checks',
    description: 'If your account or listing requires review, we will check the submitted information before publication.',
  },
  {
    icon: ArrowUpRight,
    title: 'Marketplace visibility',
    description: 'Once your listing is active, prospective tenants and buyers can find it on Handova.',
  },
];

export const ListingSuccess: React.FC = () => {
  return (
    <div className="min-h-screen bg-ink flex items-center justify-center px-4 py-10 sm:p-6 relative overflow-hidden">
      <WatermarkLogo className="absolute -right-32 -bottom-32 opacity-[0.04] pointer-events-none" />

      <motion.main
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: 'easeOut' }}
        className="relative w-full max-w-2xl bg-[#111419] border border-white/[0.08] rounded-2xl sm:rounded-3xl overflow-hidden"
      >
        <div className="h-1 w-full bg-gradient-to-r from-gold/40 via-gold to-gold/40" />

        <div className="p-6 sm:p-9 lg:p-10">
          <div className="flex items-start gap-4 sm:gap-5">
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-gold/10 border border-gold/20 text-gold flex items-center justify-center flex-shrink-0">
              <CheckCircle2 size={27} strokeWidth={1.8} />
            </div>

            <div className="min-w-0 pt-0.5">
              <p className="text-[10px] sm:text-[11px] uppercase tracking-[0.18em] text-gold/75 font-semibold mb-2">
                Listing submission
              </p>
              <h1 className="font-serif text-[27px] sm:text-3xl text-paper leading-tight mb-2">
                Submission received
              </h1>
              <p className="text-sm sm:text-[15px] text-paper/55 leading-relaxed max-w-xl">
                Your property details have been received. Your listing may be published immediately or require a review, depending on your account and listing status.
              </p>
            </div>
          </div>

          <div className="mt-8 rounded-xl border border-white/[0.08] bg-black/15 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3 mb-2">
              <p className="text-[11px] uppercase tracking-[0.14em] text-paper/45 font-semibold">
                What happens next
              </p>
              <span className="text-[10px] text-paper/35 font-medium">
                Listing process
              </span>
            </div>

            <div className="divide-y divide-white/[0.07]">
              {nextSteps.map((step, index) => {
                const Icon = step.icon;

                return (
                  <div key={step.title} className="flex gap-3.5 py-4 first:pt-3 last:pb-1">
                    <div className="w-9 h-9 rounded-xl bg-white/[0.04] border border-white/[0.07] flex items-center justify-center text-gold/80 flex-shrink-0">
                      <Icon size={17} strokeWidth={1.8} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-[10px] tabular-nums text-paper/30">
                          0{index + 1}
                        </span>
                        <h2 className="text-[13px] sm:text-sm text-paper font-semibold">
                          {step.title}
                        </h2>
                      </div>
                      <p className="text-xs sm:text-[13px] text-paper/45 leading-relaxed">
                        {step.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-5 flex items-start gap-2.5 text-xs text-paper/45 leading-relaxed">
            <Bell size={15} className="text-gold/70 flex-shrink-0 mt-0.5" />
            <p>
              Check your dashboard for the current status of your listing. We will notify you if further information or action is required.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-8">
            <Link
              to="/dashboard"
              className="flex items-center justify-center gap-2 min-h-[50px] rounded-xl font-semibold text-sm text-ink bg-gold hover:bg-gold-dark transition-colors"
            >
              <LayoutDashboard size={17} />
              View dashboard
            </Link>

            <Link
              to="/listings"
              className="flex items-center justify-center gap-2 min-h-[50px] rounded-xl font-semibold text-sm text-paper/75 border border-white/[0.12] hover:bg-white/[0.04] hover:text-paper transition-colors"
            >
              Explore properties
            </Link>
          </div>
        </div>
      </motion.main>
    </div>
  );
};
