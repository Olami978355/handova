import React from 'react';
import { Shield, Search, Key, CheckCircle, Users, Target, Heart } from 'lucide-react';

const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-ink pt-24 pb-20" style={font}>

      {/* Hero */}
      <div className="max-w-4xl mx-auto px-5 text-center mb-20">
        <div className="text-[11px] font-bold text-gold uppercase tracking-widest mb-4">About Us</div>
        <h1 className="text-[36px] lg:text-[48px] font-black text-paper leading-tight mb-6">
          A smarter way to navigate<br />
          <span className="text-gold">real estate marketplace</span>
        </h1>
        <p className="text-[16px] text-paper/50 leading-relaxed max-w-2xl mx-auto">
          We built Handova because we were tired of seeing Nigerians lose their hard-earned money to property scams, 
          ghost landlords, and Omonile stress. There had to be a better way.
        </p>
      </div>

      {/* Mission */}
      <div className="max-w-6xl mx-auto px-5 mb-20">
        <div className="bg-ink border border-gold/25 rounded-2xl p-8 lg:p-12">
          <div className="flex items-center gap-3 mb-6">
            <Target className="w-6 h-6 text-gold" />
            <span className="text-[11px] font-bold text-gold uppercase tracking-widest">Our Mission</span>
          </div>
          <h2 className="text-[28px] font-black text-paper mb-4 max-w-2xl">
            To make renting and letting property in Nigeria safe, transparent, and stress-free for everyone.
          </h2>
          <p className="text-[14px] text-paper/50 leading-relaxed max-w-2xl">
            Whether you are a tenant looking for your first apartment in Lagos, a landlord in Abuja wanting guaranteed 
            payments, or an agent in Port Harcourt building a portfolio — Handova gives you the tools and protection 
            you need to transact with confidence.
          </p>
        </div>
      </div>

      {/* Problem we solve */}
      <div className="max-w-6xl mx-auto px-5 mb-20">
        <div className="text-center mb-10">
          <h2 className="text-[28px] font-black text-paper mb-3">The problem we solve</h2>
          <p className="text-[14px] text-paper/45 max-w-xl mx-auto">
            The Nigerian rental market has long been broken. We are fixing it.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              emoji: '😤',
              problem: 'Fake listings',
              solution: 'Landlords and agents submit a NIN document and one supporting government-issued ID for internal review before listing.',
            },
            {
              emoji: '💸',
              problem: 'Money lost to scams',
              solution: 'Use supported payment flows, clear transaction records, and documented agreements when proceeding with a property deal.',
            },
            {
              emoji: '🏚️',
              problem: 'Properties not as described',
              solution: 'Our inspection fee system ensures you physically see the property before committing to pay rent.',
            },
          ].map(({ emoji, problem, solution }) => (
            <div key={problem} className="bg-ink border border-white/6 rounded-2xl p-6">
              <div className="text-3xl mb-4">{emoji}</div>
              <h3 className="text-[16px] font-bold text-gold mb-3">{problem}</h3>
              <p className="text-[13px] text-paper/50 leading-relaxed">{solution}</p>
            </div>
          ))}
        </div>
      </div>

      {/* How it works */}
      <div className="max-w-6xl mx-auto px-5 mb-20">
        <div className="text-center mb-10">
          <h2 className="text-[28px] font-black text-paper mb-3">How Handova works</h2>
          <p className="text-[14px] text-paper/45">Three simple steps to your new home</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              step: '01',
              icon: Search,
              title: 'Find & Inspect',
              desc: 'Browse verified listings, pay a small inspection fee, and physically visit the property before committing.',
              color: '#D4AF37',
            },
            {
              step: '02',
              icon: Shield,
              title: 'Make Your Payment',
              desc: 'Once the terms are agreed and the required agreement is in place, use the supported payment flow and review the payment details before proceeding.',
              color: '#D4AF37',
            },
            {
              step: '03',
              icon: Key,
              title: 'Keep Track of Your Deal',
              desc: 'Keep your agreement and transaction details accessible on Handova as you complete the property deal.',
              color: '#D4AF37',
            },
          ].map(({ step, icon: Icon, title, desc, color }) => (
            <div key={step} className="bg-ink border border-white/6 rounded-2xl p-6 relative overflow-hidden">
              <div className="absolute top-4 right-4 text-[40px] font-black text-paper/4">{step}</div>
              <div
                className="w-12 h-12 rounded-xl flex items-center justify-center mb-5"
                style={{ background: `${color}15`, border: `1px solid ${color}25` }}
              >
                <Icon className="w-6 h-6" style={{ color }} />
              </div>
              <h3 className="text-[16px] font-bold text-paper mb-3">{title}</h3>
              <p className="text-[13px] text-paper/50 leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Values */}
      <div className="max-w-6xl mx-auto px-5 mb-20">
        <div className="text-center mb-10">
          <h2 className="text-[28px] font-black text-paper mb-3">What we stand for</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {[
            { icon: Shield, title: 'Security First', desc: 'We provide supported payment processing and transaction records. Payments to property owners are handled through the applicable payment settlement arrangements.' },
            { icon: CheckCircle, title: 'Identity-Reviewed Listings', desc: 'Landlords and agents submit a NIN document and one supporting government-issued ID for internal review before listing. No anonymous listings.' },
            { icon: Users, title: 'Community Trust', desc: 'We help tenants, landlords, and agents build more transparent property relationships through identity review, documented agreements, and platform tools.' },
            { icon: Heart, title: 'Built for Nigerians', desc: 'We understand the Nigerian market — from agency fees to inspection wahala. We built Handova to solve real Nigerian problems with real solutions.' },
          ].map(({ icon: Icon, title, desc }) => (
            <div key={title} className="bg-ink border border-white/6 rounded-2xl p-6 flex gap-4">
              <div className="w-10 h-10 bg-gold/15 rounded-xl flex items-center justify-center flex-shrink-0">
                <Icon className="w-5 h-5 text-gold" />
              </div>
              <div>
                <h3 className="text-[14px] font-bold text-paper mb-2">{title}</h3>
                <p className="text-[13px] text-paper/50 leading-relaxed">{desc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* CTA */}
      <div className="max-w-3xl mx-auto px-5 text-center">
        <div className="bg-ink border border-gold/25 rounded-2xl p-10">
          <h2 className="text-[24px] font-black text-paper mb-4">Ready to rent safely?</h2>
          <p className="text-[14px] text-paper/45 mb-8">
            Join thousands of Nigerians already using Handova to find and let properties without the stress.
          </p>
          <div className="flex gap-3 justify-center">
            <a
              href="/listings"
              className="bg-gold text-black px-6 py-3 rounded-xl font-bold text-[14px] hover:bg-[#e0b030] transition-colors"
            >
              Browse Properties
            </a>
            <a
              href="/signup"
              className="bg-white/5 text-paper px-6 py-3 rounded-xl font-bold text-[14px] hover:bg-white/8 transition-colors border border-white/8"
            >
              Create Account
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}