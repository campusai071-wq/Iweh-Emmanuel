import React, { useEffect, useState } from 'react';
// @ts-ignore
import { useFlutterwave } from 'flutterwave-react-v3';
import { onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';

// Manual definition for closePaymentModal since the library export fails in Vite
const closePaymentModal = () => {
  const checkout = document.getElementsByName('checkout');
  if (checkout && checkout.length > 0) {
    checkout[0].setAttribute('style', 'display:none;');
  }
};
import { auth, googleProvider, MASTER_CONFIG } from '../services/firebaseConfig';
import { getAuthHeaders } from '../lib/authHeaders';
import PremiumSuccessModal from './PremiumSuccessModal';
import PremiumExplanationModal from './PremiumExplanationModal';

const PremiumChannelBanner: React.FC = () => {
  const [showPremiumModal, setShowPremiumModal] = useState(false);
  const [showExplanationModal, setShowExplanationModal] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(() => auth.currentUser);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
    });
    return () => unsubscribe();
  }, []);
  
  const publicKey = MASTER_CONFIG.FLUTTERWAVE_PUBLIC_KEY || '';
  const currentUid = currentUser?.uid || '';

  const premiumFwConfig = {
    public_key: publicKey,
    tx_ref: `channel-${currentUid || 'guest'}-${Date.now()}`,
    amount: 500,
    currency: 'NGN',
    payment_options: 'card,mobilemoney,ussd',
    customer: {
      email: currentUser?.email || 'student@campusai.com.ng',
      phone_number: '',
      name: currentUser?.displayName || 'CampusAI Student',
    },
    meta: {
      uid: currentUid,
      productType: 'channel',
    },
    customizations: {
      title: 'CampusAI Premium',
      description: 'Daily admission alerts & briefings',
      logo: 'https://campusai.com.ng/favicon.svg',
    },
  };
  
  const handlePremiumPayment = useFlutterwave(premiumFwConfig);

  const handleProceedToPayment = async () => {
    setStatusError(null);
    if (!auth.currentUser) {
      try {
        const cred = await signInWithPopup(auth, googleProvider);
        setCurrentUser(cred.user);
        setStatusError('Account signed in. Click Continue to Payment to open checkout.');
      } catch (err: any) {
        setStatusError(err?.message || 'Sign in with Google is required before joining Premium.');
      }
      return;
    }

    if (!publicKey) {
      setStatusError('Payment checkout is currently unavailable (missing public gateway key).');
      return;
    }

    setShowExplanationModal(false);
    handlePremiumPayment({
      callback: async (response: any) => {
        if (response.status === "successful") {
          try {
            const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
            const verifyRes = await fetch('/api/verify-payment', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                transaction_id: response.transaction_id,
                tx_ref: response.tx_ref || premiumFwConfig.tx_ref,
                type: 'channel',
              }),
            });
            const verifyData = await verifyRes.json();
            if (verifyRes.ok && verifyData.success) {
              setShowPremiumModal(true);
            } else {
              setStatusError(verifyData.error || 'Payment could not be verified. Please contact support with your transaction reference.');
            }
          } catch (err: any) {
            setStatusError(err?.message || 'Unable to verify payment right now. Please try again.');
          }
        } else {
          setStatusError('Payment was not completed.');
        }
        closePaymentModal();
      },
      onClose: () => {}
    });
  };

  return (
    <>
      <div className="fixed bottom-[84px] md:bottom-0 left-0 right-0 z-[150] bg-gray-900/95 dark:bg-gray-900 border-t border-white/10 p-4 flex items-center justify-between gap-4 backdrop-blur-xl shadow-[0_-10px_40px_rgba(0,0,0,0.5)]">
        <div className="flex-grow min-w-0">
          <p className="text-white text-[10px] sm:text-xs font-bold truncate">Get daily admission alerts — Join Premium for ₦500</p>
          {statusError && (
            <p className="text-red-400 text-[10px] font-semibold truncate mt-0.5">{statusError}</p>
          )}
        </div>
        <button 
          onClick={() => {
            setStatusError(null);
            setShowExplanationModal(true);
          }}
          className="px-5 py-2.5 bg-cyan-500 text-white rounded-xl font-black text-[10px] md:text-[11px] uppercase tracking-widest hover:bg-cyan-600 transition-all shrink-0 shadow-lg shadow-cyan-500/20 active:scale-95"
        >
          Join Now
        </button>
      </div>
      <PremiumSuccessModal isOpen={showPremiumModal} onClose={() => setShowPremiumModal(false)} />
      <PremiumExplanationModal 
        isOpen={showExplanationModal} 
        onClose={() => setShowExplanationModal(false)}
        onProceed={handleProceedToPayment}
      />
    </>
  );
};

export default PremiumChannelBanner;
