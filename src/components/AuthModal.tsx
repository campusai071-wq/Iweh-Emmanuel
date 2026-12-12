import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, LogIn, ShieldCheck, Brain, Zap, Globe, Mail, ArrowRight, Loader2, Lock, Eye, EyeOff, RefreshCw, CheckCircle2, UserPlus, User, ShieldAlert } from 'lucide-react';
import { stringify } from '../services/utils';
import { UserProfile, UserRole } from '../types';
import { auth, googleProvider } from '../services/firebaseConfig';
// @ts-ignore
import { signInWithPopup, sendPasswordResetEmail, createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithCredential, GoogleAuthProvider, updateProfile } from "firebase/auth";
import { initializeUserProfile } from '../services/userService';
import { trackReferral } from '../services/userService';
import { trackSignUp } from '../services/analytics';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { initGoogleOneTap } from '../services/googleOneTapService';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (email: string, role?: UserRole) => void;
  initialMode?: 'login' | 'signup' | 'reset';
}

const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, onSuccess, initialMode = 'login' }) => {
  const [mode, setMode] = useState<'login' | 'reset' | 'signup'>(initialMode);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
    }
  }, [isOpen, initialMode]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<UserRole>('Pre-Admission');
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isIframe, setIsIframe] = useState(false);

  useEffect(() => {
    try {
      setIsIframe(window.self !== window.top);
    } catch (e) {
      setIsIframe(true);
    }

    if (isOpen) {
      initGoogleOneTap({
        onSuccess: (email) => {
          onSuccess(email);
          onClose();
        }
      });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email) return;
    setIsLoading(true);

    try {
      if (mode === 'reset') {
        if (auth) {
          await sendPasswordResetEmail(auth, email);
          setResetSent(true);
        } else {
          // Simulation delay
          await new Promise(r => setTimeout(r, 1500));
          setResetSent(true);
        }
        return;
      }

      if (mode === 'signup') {
        if (!displayName || !password || !confirmPassword) {
          setError("All secure fields are required.");
          setIsLoading(false);
          return;
        }
        if (!agreedToTerms) {
          setError("You must acknowledge the Terms and Privacy Protocol.");
          setIsLoading(false);
          return;
        }
        if (password !== confirmPassword) {
          setError("Passwords must match identically.");
          setIsLoading(false);
          return;
        }
        
        if (auth) {
          const userCred = await createUserWithEmailAndPassword(auth, email, password);
          if (displayName && userCred.user) {
            try {
              await updateProfile(userCred.user, { displayName });
            } catch (pErr) {
              console.warn("Failed to update auth profile displayName:", pErr);
            }
          }
          await initializeUserProfile(userCred.user, role, { displayName, email });
          
          // GA4 Event: sign_up
          trackSignUp({ method: 'email_password', role: role, user_id: userCred.user?.uid });

          const referralCode = localStorage.getItem('campusai_referral_code');
          if (referralCode && userCred.user) {
            await trackReferral(referralCode, userCred.user.uid);
            localStorage.removeItem('campusai_referral_code');
          }
          
          onSuccess(email, role);
          onClose();
        } else {
          const mockDB = JSON.parse(localStorage.getItem('campusai_mock_db') || '{}');
          mockDB[email] = { password, displayName, role };
          trackSignUp({ method: 'demo_email', role: role });
          try {
            localStorage.setItem('campusai_mock_db', stringify(mockDB));
          } catch (e) {
            console.error("Failed to stringify mockDB:", mockDB);
            throw e;
          }
          setTimeout(() => { onSuccess(email, role); onClose(); }, 1500);
        }
        return;
      }

      if (auth) {
        const userCred = await signInWithEmailAndPassword(auth, email, password);
        await initializeUserProfile(userCred.user, undefined, { email });
        onSuccess(email);
        onClose();
      } else {
        const mockDB = JSON.parse(localStorage.getItem('campusai_mock_db') || '{}');
        const userRecord = mockDB[email];
        if (userRecord && userRecord.password === password) {
          setTimeout(() => { onSuccess(email, userRecord.role); onClose(); }, 1200);
        } else {
          setError("Access Denied: Check token or verification status.");
        }
      }
    } catch (err: any) {
      if (err.code === 'auth/permission-denied-on-the-service') {
        setError("Authentication service blocked (403): Enable Identity Toolkit API and check API key restrictions in Google Cloud Console.");
      } else if (err.code === 'auth/unauthorized-domain') {
        setError("Domain not authorized in Firebase Authentication. Add this domain in Firebase Console → Authentication → Settings.");
      } else {
        setError(err.message || "An authentication protocol error occurred.");
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    
    if (mode === 'signup' && !agreedToTerms) {
      setError("Protocol Sync Blocked: Please acknowledge the Terms and Privacy Protocol before synchronizing your Google profile.");
      return;
    }

    try {
      if (auth) {
        let userCred;

        if (Capacitor.isNativePlatform()) {
          // Use Capacitor Firebase Authentication plugin for Android/iOS
          const result = await FirebaseAuthentication.signInWithGoogle();
          const credential = GoogleAuthProvider.credential(result.credential?.idToken);
          userCred = await signInWithCredential(auth, credential);
        } else {
          // Use standard Web Popup
          userCred = await signInWithPopup(auth, googleProvider);
        }
        
        if (mode === 'signup' && userCred?.user) {
          trackSignUp({ method: 'google', role: role, user_id: userCred.user.uid });
        }
        
        const referralCode = localStorage.getItem('campusai_referral_code');
        if (referralCode && userCred.user) {
          await trackReferral(referralCode, userCred.user.uid);
          localStorage.removeItem('campusai_referral_code');
        }
        
        await initializeUserProfile(userCred.user, mode === 'signup' ? role : undefined, {
          displayName: userCred.user.displayName || undefined,
          email: userCred.user.email || undefined,
          photoURL: userCred.user.photoURL || undefined
        });
        
        onSuccess(userCred.user?.email || 'google-auth-user');
        onClose();
      } else {
        setError("Cloud link temporarily restricted: Firebase Auth not initialized.");
      }
    } catch (err: any) {
      if (err.code === 'auth/cancelled-popup-request') {
        console.warn("Auth popup cancelled by user.");
        return;
      }
      console.error("Auth Failure:", err);
      
      const isPopupBlocked = err.code === 'auth/popup-blocked' || err.message?.includes('popup-blocked') || err.message?.includes('popupBlocked');
      
      if (err.code === 'auth/permission-denied-on-the-service') {
        setError(
          "Google Sign-In blocked (403): Identity Toolkit API access is denied for this Firebase API key or domain. Check API key restrictions in Google Cloud Console."
        );
      } else if (err.code === 'auth/unauthorized-domain') {
        setError(
          "This domain is not authorized in Firebase Auth. Add this domain under Firebase Console → Authentication → Settings → Authorized domains."
        );
      } else if (isPopupBlocked) {
        setError(
          "Popup Blocked: Your browser blocked the authentication popup. Please click below to open CampusAI in a new tab to complete sign-in, or enable popups in your browser settings."
        );
      } else {
        setError(`Synchronization Failed: ${err.message || 'Unknown protocol error'}.`);
      }
    }
  };

  const switchMode = (newMode: 'login' | 'reset' | 'signup') => {
    setError(null);
    setResetSent(false);
    setMode(newMode);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[250] flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            className="absolute inset-0 bg-black/80 backdrop-blur-md cursor-pointer pointer-events-auto"
          />
          <motion.div
            initial={{ scale: 0.9, y: 20, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: 0.9, y: 20, opacity: 0 }}
            onClick={(e) => e.stopPropagation()}
            className="relative bg-white dark:bg-gray-900 w-full max-w-md rounded-[32px] md:rounded-[48px] overflow-y-auto max-h-[90vh] no-scrollbar shadow-2xl p-8 md:p-10 text-center z-10"
          >
            {/* Direct Close Button in Top Right */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              aria-label="Close"
              className="absolute top-5 right-5 z-50 w-10 h-10 flex items-center justify-center rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-500 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white transition-all cursor-pointer shadow-sm hover:scale-105 active:scale-95 pointer-events-auto border border-gray-200/50 dark:border-gray-700/50"
            >
              <X size={20} className="stroke-[2.5]" />
            </button>

            <div className="mb-8 relative z-10">
              <div className="relative w-16 h-16 md:w-20 md:h-20 mx-auto">
                <div className={`w-full h-full ${mode === 'reset' ? 'bg-orange-500' : mode === 'signup' ? 'bg-emerald-500' : 'bg-blue-600'} rounded-[28px] flex items-center justify-center text-white shadow-xl transition-colors duration-500 relative z-10`}>
                  {mode === 'reset' ? <RefreshCw size={36} className={isLoading ? 'animate-spin' : ''} /> : mode === 'signup' ? <UserPlus size={36} /> : <Brain size={36} />}
                </div>
                <motion.div
                  animate={{ rotate: 360 }}
                  transition={{ duration: 8, repeat: Infinity, ease: "linear" }}
                  className={`absolute inset-0 border-2 border-dashed ${mode === 'reset' ? 'border-orange-400/30' : mode === 'signup' ? 'border-emerald-400/30' : 'border-blue-400/30'} rounded-[32px] -m-2 pointer-events-none z-0`}
                />
              </div>
            </div>

            <h3 className="text-2xl md:text-3xl font-black text-gray-900 dark:text-white mb-2">
              {mode === 'login' ? 'Scholar Portal' : mode === 'signup' ? 'Join the Fleet' : 'Reset Access'}
            </h3>
            <p className="text-gray-500 dark:text-slate-300 font-medium mb-8 leading-relaxed text-xs md:text-sm px-4 font-sans">
              {mode === 'login' ? 'Authenticate to unlock the 2027 Cycle & 2026 Decision Engine.' : mode === 'signup' ? 'Create your profile to synchronize your 2027 admission journey.' : 'We will dispatch a secure recovery signal to your email.'}
            </p>

            {error && (
              <div className="flex flex-col gap-2 px-5 py-3.5 bg-red-50 dark:bg-red-950/20 text-red-500 rounded-[24px] text-xs font-bold border border-red-100 dark:border-red-900/30 text-left mb-6 max-w-sm mx-auto font-sans">
                <div className="flex items-start gap-2">
                  <ShieldAlert size={14} className="mt-0.5 shrink-0 text-red-500" />
                  <span className="leading-snug">{error}</span>
                </div>
                {(error.includes("Blocked") || error.includes("new tab") || error.includes("sandbox")) && (
                  <button
                    type="button"
                    onClick={() => window.open(window.location.href, '_blank')}
                    className="mt-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-[10px] font-black uppercase tracking-wider transition-all w-fit flex items-center gap-1.5 shadow-md hover:shadow-lg hover:scale-[1.02] active:scale-[0.98]"
                  >
                    Open in New Tab <ArrowRight size={12} />
                  </button>
                )}
              </div>
            )}

            {!error && isIframe && (
              <div className="mb-6 p-4 bg-blue-50 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/20 rounded-[24px] text-left max-w-sm mx-auto font-sans">
                <p className="text-[11px] font-bold text-blue-700 dark:text-cyan-400 mb-1 flex items-center gap-1.5 font-mono">
                  <Globe size={12} className="animate-pulse" /> PREVIEW IFRAME SYSTEM
                </p>
                <p className="text-[10px] text-gray-500 dark:text-slate-300 leading-normal mb-2.5">
                  Google popups are blocked inside iframes by browsers. For a seamless experience with Google login, open general CampusAI in a new tab.
                </p>
                <button
                  type="button"
                  onClick={() => window.open(window.location.href, '_blank')}
                  className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-[9px] font-black uppercase tracking-wider transition-all inline-flex items-center gap-1.5 shadow-sm hover:scale-[1.01] active:scale-[0.99]"
                >
                  Open in New Tab <ArrowRight size={10} />
                </button>
              </div>
            )}

            <AnimatePresence mode="wait">
              {resetSent ? (
                <motion.div initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} className="p-8 bg-orange-50 dark:bg-orange-950/20 border border-orange-200 dark:border-orange-800 rounded-[32px] mb-8">
                  <div className="relative w-16 h-16 mx-auto mb-4">
                    <div className="absolute inset-0 bg-orange-500/20 rounded-full animate-ping"></div>
                    <div className="relative w-full h-full bg-orange-500 text-white rounded-full flex items-center justify-center shadow-lg"><RefreshCw size={24} /></div>
                  </div>
                  <p className="text-sm font-black text-orange-900 dark:text-orange-300 uppercase tracking-tight">Signal Dispatched!</p>
                  <p className="text-[10px] text-orange-600 dark:text-orange-400/60 mt-2 leading-relaxed">Check your verified inbox for the recovery link. It expires in 60 minutes.</p>
                  <button onClick={() => switchMode('login')} className="mt-6 px-6 py-2 bg-gray-900 dark:bg-white dark:text-gray-900 text-white rounded-full text-[9px] font-black uppercase tracking-widest shadow-xl">Back to Login</button>
                </motion.div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-4 mb-8">
                  <div className="space-y-3">
                    {mode === 'signup' && (
                      <div className="relative group">
                        <User className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-emerald-500 transition-colors" size={18} />
                        <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Full Name" required className="w-full pl-14 pr-6 py-4 md:py-5 bg-gray-50 dark:bg-gray-800 border-2 border-transparent focus:border-emerald-500 rounded-[24px] outline-none font-bold text-sm text-gray-900 dark:text-white transition-all" />
                      </div>
                    )}
                    {mode === 'signup' && (
                      <div className="relative group">
                        <ShieldCheck className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-emerald-500 transition-colors" size={18} />
                        <label htmlFor="userRole" className="sr-only">Select User Role</label>
                        <select 
                          id="userRole"
                          value={role} 
                          onChange={(e) => setRole(e.target.value as UserRole)}
                          className="w-full pl-14 pr-6 py-4 md:py-5 bg-gray-50 dark:bg-gray-800 border-2 border-transparent focus:border-emerald-500 rounded-[24px] outline-none font-bold text-sm text-gray-900 dark:text-white transition-all appearance-none"
                        >
                          <option value="Pre-Admission">Pre-Admission Student</option>
                          <option value="In-Campus">In-Campus Student</option>
                          <option value="Graduate/Alumni">Graduate / Alumni</option>
                          <option value="School/Institution">School / Institution</option>
                        </select>
                      </div>
                    )}
                    <div className="relative group">
                      <Mail className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-blue-500 transition-colors" size={18} />
                      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email Address" required className="w-full pl-14 pr-6 py-4 md:py-5 bg-gray-50 dark:bg-gray-800 border-2 border-transparent focus:border-blue-500 rounded-[24px] outline-none font-bold text-sm text-gray-900 dark:text-white transition-all" />
                    </div>
                    {mode !== 'reset' && (
                      <div className="relative group">
                        <Lock className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-blue-500 transition-colors" size={18} />
                        <input type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Security Key" required className="w-full pl-14 pr-14 py-4 md:py-5 bg-gray-50 dark:bg-gray-800 border-2 border-transparent focus:border-blue-500 rounded-[24px] outline-none font-bold text-sm text-gray-900 dark:text-white transition-all" />
                        <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)} className="absolute right-5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-blue-500 transition-colors">{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
                      </div>
                    )}
                    {mode === 'signup' && (
                      <div className="flex items-start gap-3 px-4 py-2 mb-2">
                        <input 
                          id="terms" 
                          type="checkbox" 
                          checked={agreedToTerms} 
                          onChange={(e) => setAgreedToTerms(e.target.checked)} 
                          className="mt-1 w-4 h-4 bg-gray-50 border-gray-200 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer" 
                        />
                        <label htmlFor="terms" className="text-[9px] font-medium text-gray-500 text-left leading-relaxed cursor-pointer">
                          I certify that I have reviewed and agree to the <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('campusai_open_legal', { detail: 'terms' }))} className="text-emerald-600 font-bold hover:underline">Terms of Service</button> and <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('campusai_open_legal', { detail: 'privacy' }))} className="text-emerald-600 font-bold hover:underline">Privacy Policy</button> of Campus AI.
                        </label>
                      </div>
                    )}
                  </div>

                  <div className="flex justify-between items-center px-2">
                    {mode === 'login' ? (
                      <button type="button" onClick={() => switchMode('reset')} className="text-[10px] font-black uppercase text-blue-600 dark:text-cyan-400 tracking-widest hover:underline">Forgot Access Key?</button>
                    ) : (
                      <button type="button" onClick={() => switchMode('login')} className="text-[10px] font-black uppercase text-blue-600 dark:text-cyan-400 tracking-widest hover:underline">Return to Hub</button>
                    )}
                    {mode === 'login' && <button type="button" onClick={() => switchMode('signup')} className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400 tracking-widest hover:underline">New Scholar?</button>}
                  </div>

                  <button type="submit" disabled={isLoading} className={`w-full py-5 ${mode === 'reset' ? 'bg-orange-600' : mode === 'signup' ? 'bg-emerald-600' : 'bg-blue-600'} text-white rounded-[24px] font-black text-xs uppercase tracking-[0.2em] shadow-xl flex items-center justify-center gap-3 active:scale-95 transition-all disabled:opacity-50`}>
                    {isLoading ? <Loader2 className="animate-spin" size={18} /> : mode === 'login' ? 'Authenticate' : mode === 'signup' ? 'Register' : 'Dispatch Link'}
                  </button>
                </form>
              )}
            </AnimatePresence>

            <div className="relative mb-8">
              <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-gray-100 dark:border-gray-800"></div></div>
              <div className="relative flex justify-center text-[8px] font-black uppercase tracking-[0.4em]"><span className="bg-white dark:bg-gray-900 px-4 text-gray-400">Master Sync</span></div>
            </div>

            <button 
              onClick={handleGoogleLogin} 
              className={`w-full py-4 ${mode === 'signup' && !agreedToTerms ? 'bg-gray-100 dark:bg-gray-800/50 text-gray-400 cursor-not-allowed' : 'bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'} rounded-[20px] font-black text-[10px] uppercase tracking-[0.2em] flex items-center justify-center gap-4 transition-all shadow-sm`}
            >
              <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className={`w-4 h-4 bg-white p-0.5 rounded-full ${mode === 'signup' && !agreedToTerms ? 'grayscale opacity-50' : ''}`} alt="G" />
              {mode === 'signup' && !agreedToTerms ? 'Awaiting Protocol Consent' : 'Sync with Google'}
            </button>

            {/* Explicit Cancel & Dismiss Button */}
            <div className="mt-4 pt-1">
              <button 
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                className="w-full py-3.5 px-4 text-xs font-black uppercase tracking-wider text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white rounded-2xl hover:bg-gray-100 dark:hover:bg-gray-800/80 transition-all flex items-center justify-center gap-2 cursor-pointer border border-dashed border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 active:scale-[0.99]"
              >
                <span>Cancel & Return</span>
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default AuthModal;