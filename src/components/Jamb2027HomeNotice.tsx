import React from 'react';
import { Sparkles, CheckCircle2, ArrowRight, ShieldCheck, Globe, MapPin } from 'lucide-react';

export default function Jamb2027HomeNotice() {
  return (
    <div className="container mx-auto px-4 md:px-8 my-8 relative z-20">
      <div className="bg-gradient-to-br from-blue-950/90 via-slate-900 to-emerald-950/90 border-2 border-emerald-500/30 rounded-3xl p-6 sm:p-8 shadow-2xl relative overflow-hidden">
        {/* Glow Effects */}
        <div className="absolute -right-16 -top-16 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -left-16 -bottom-16 w-64 h-64 bg-blue-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 space-y-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-black text-xs uppercase tracking-wider">
                <Sparkles size={14} className="text-emerald-400 animate-pulse" /> JAMB 2027 Portal Update
              </span>
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-blue-500/20 text-cyan-300 font-bold text-xs border border-blue-500/30">
                <Globe size={13} /> Home Pre-Registration Active
              </span>
            </div>
            <span className="text-xs text-rose-300/90 font-semibold">
              🎄 Holiday Early Prep • 2026/2027 Session
            </span>
          </div>

          <div className="space-y-2">
            <h3 className="text-xl sm:text-2xl md:text-3xl font-black text-white tracking-tight">
              Register Online First, Complete Biometrics at CBT Center
            </h3>
            <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-3xl">
              JAMB has introduced a seamless home-based pre-registration system. Candidates can now fill out preliminary application details online at <strong className="text-cyan-300">prereg.jamb.gov.ng</strong> before visiting an accredited Computer-Based Test (CBT) center for mandatory biometric capture and final verification.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 pt-2">
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-cyan-400 font-black text-xs">
                <span className="w-5 h-5 rounded-full bg-cyan-500/20 flex items-center justify-center text-[11px]">1</span>
                <span>NIN & Profile Code</span>
              </div>
              <p className="text-xs text-slate-300 leading-normal">
                Send <code className="text-cyan-300 font-mono">NIN [11-digit NIN]</code> to <strong>55019</strong> or <strong>66019</strong> to receive your unique 10-digit profile code.
              </p>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-cyan-400 font-black text-xs">
                <span className="w-5 h-5 rounded-full bg-cyan-500/20 flex items-center justify-center text-[11px]">2</span>
                <span>Purchase e-PIN</span>
              </div>
              <p className="text-xs text-slate-300 leading-normal">
                Obtain your official JAMB e-PIN through approved banks or authorized payment platforms before pre-registration.
              </p>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-emerald-400 font-black text-xs">
                <span className="w-5 h-5 rounded-full bg-emerald-500/20 flex items-center justify-center text-[11px]">3</span>
                <span>Online Pre-Reg</span>
              </div>
              <p className="text-xs text-slate-300 leading-normal">
                Log into <strong>prereg.jamb.gov.ng</strong> from home to auto-fill NIMC biodata, select courses, and review subject combinations.
              </p>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-purple-400 font-black text-xs">
                <span className="w-5 h-5 rounded-full bg-purple-500/20 flex items-center justify-center text-[11px]">4</span>
                <span>CBT Biometric Capture</span>
              </div>
              <p className="text-xs text-slate-300 leading-normal">
                Visit an accredited CBT center with your pre-registration summary for mandatory fingerprint & photo capture.
              </p>
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-4">
            <a
              href="https://prereg.jamb.gov.ng"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-5 py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-lg shadow-emerald-600/30 transition-all cursor-pointer"
            >
              <span>Visit Official JAMB Pre-Reg Portal</span>
              <ArrowRight size={14} />
            </a>

            <div className="flex items-center gap-2 text-xs text-slate-400">
              <ShieldCheck size={15} className="text-emerald-400" />
              <span>Verified JAMB 2027 / 2028 Academic Session Intelligence</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
