import { useEffect } from 'react';
import { getLocalProfile } from '../services/userService';
import { triggerBrowserNotification } from '../services/utils';

export const useDailyReminder = () => {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const checkAndTrigger = () => {
      const lastTrigger = localStorage.getItem('last_notification_trigger');
      const now = Date.now();
      const ONE_DAY = 24 * 60 * 60 * 1000;

      if (!lastTrigger || now - parseInt(lastTrigger) > ONE_DAY) {
        const profile = getLocalProfile();
                
        // Reminder for free daily calculation or used up status
        if (!profile.is_premium) {
           const today = new Date().toISOString().split('T')[0];
           const isNewDay = profile.daily_last_reset !== today;
           const dailyRequests = isNewDay ? 0 : (profile.daily_requests || 0);
            if (dailyRequests < 1) {
              triggerBrowserNotification(
                "CampusAI: Daily AI Analysis Ready",
                "Your 1 free daily AI admission strategy analysis is waiting for you!"
              );
            } else {
              triggerBrowserNotification(
                "CampusAI: Daily AI Analysis Used",
                "Your aggregate calculator remains free & unlimited. Activate Scholar Pack for 5 additional AI reports!"
              );
            }
        }
                
        if (profile.is_premium) {
           triggerBrowserNotification(
             "CampusAI: Scholar Pack 🎓",
             "Your Scholar Pack is active! Enjoy your premium access and features."
           );
        }
                
        localStorage.setItem('last_notification_trigger', now.toString());
      }
    };

    const timer = setTimeout(checkAndTrigger, 5000);

    return () => {
      clearTimeout(timer);
    };
  }, []);
};

