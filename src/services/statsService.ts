import { db } from './dbService';
import { getApiUrl } from './utils';
import { collection, query, orderBy, getDocs, limit } from 'firebase/firestore';

const STATS_COLLECTION = 'calculation_stats';

export const incrementDailyCalculation = async () => {
  try {
    await fetch(getApiUrl('/api/stats/track'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'simple_calculation' })
    });
  } catch (e) {
    console.error("Error incrementing calculation stats:", e);
  }
};

export const getDailyCalculationCounts = async (limitDays: number = 30) => {
    if (!db) return [];
    
    try {
        const q = query(collection(db, STATS_COLLECTION), orderBy('date', 'desc'), limit(limitDays));
        const snap = await getDocs(q);
        const stats: { date: string; count: number }[] = [];
        snap.forEach((docSnap) => {
            stats.push({ date: docSnap.id, count: docSnap.data().count });
        });
        return stats.reverse();
    } catch (e) {
        console.error("Error fetching calculation stats:", e);
        return [];
    }
};
