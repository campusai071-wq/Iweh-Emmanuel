import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore, initializeFirestore, setLogLevel, doc, getDocFromServer } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import firebaseConfig from '../../firebase-applet-config.json';
declare var process: any;

let localFirebaseConfig = null;
if (typeof window !== 'undefined') {
  try {
    const stored = localStorage.getItem('campusai_firebase');
    if (stored) {
      localFirebaseConfig = JSON.parse(stored);
    }
  } catch (e) {
    console.error("Failed to parse local firebase config:", e);
  }
}

const resolvedFirebaseConfig = localFirebaseConfig || {
  apiKey: import.meta.env?.VITE_FIREBASE_API_KEY || (firebaseConfig as any)?.apiKey || "",
  authDomain: import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN || (firebaseConfig as any)?.authDomain || "",
  projectId: import.meta.env?.VITE_FIREBASE_PROJECT_ID || (firebaseConfig as any)?.projectId || "",
  storageBucket: import.meta.env?.VITE_FIREBASE_STORAGE_BUCKET || (firebaseConfig as any)?.storageBucket || "",
  messagingSenderId: import.meta.env?.VITE_FIREBASE_MESSAGING_SENDER_ID || (firebaseConfig as any)?.messagingSenderId || "",
  appId: import.meta.env?.VITE_FIREBASE_APP_ID || (firebaseConfig as any)?.appId || "",
  firestoreDatabaseId: import.meta.env?.VITE_FIREBASE_DATABASE_ID || (firebaseConfig as any)?.firestoreDatabaseId || "(default)"
};

export const GOOGLE_CLIENT_ID = import.meta.env?.VITE_GOOGLE_CLIENT_ID || "839188766880-3mp5ipa6d34vl7kics86rnhgk0sg6fh1.apps.googleusercontent.com";

export const MASTER_CONFIG = {
  FLUTTERWAVE_PUBLIC_KEY: import.meta.env?.VITE_FLUTTERWAVE_PUBLIC_KEY || "",
  GOOGLE_CLIENT_ID,
  FIREBASE: resolvedFirebaseConfig
};
export const hasLocalFirebase = !!localFirebaseConfig;

const configNode = MASTER_CONFIG.FIREBASE as any;
export const firestoreDatabaseId = configNode.firestoreDatabaseId || "(default)";
const { firestoreDatabaseId: _, ...standardConfig } = configNode;

const app = getApps().length > 0 ? getApp() : initializeApp(standardConfig);
export const auth = getAuth(app);

// Suppress benign connection logs and offline notifications in console
try {
  setLogLevel('silent');
} catch (e) {}

// Resilient Firestore initialization conforming to Firebase Skill guidelines
// Uses experimentalAutoDetectLongPolling instead of experimentalForceLongPolling to avoid connection dropouts
let firestoreInstance: any;
try {
  firestoreInstance = initializeFirestore(app, {
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true
  }, firestoreDatabaseId);
} catch (e) {
  firestoreInstance = getFirestore(app, firestoreDatabaseId);
}

export const db = firestoreInstance;
export const googleProvider = new GoogleAuthProvider();
export const storage = getStorage(app);

export async function testFirestoreConnection(): Promise<void> {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes('permission denied on the service')) {
      console.warn(
        `[CampusAI Firebase] Cloud Firestore service is blocked or disabled for project "${configNode.projectId}". Enable Cloud Firestore API and check API key restrictions in Google Cloud Console.`
      );
    } else if (msg.includes('the client is offline')) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

// Only probe connection in local development to avoid 1 uncached server read on every production page load
if (typeof window !== 'undefined' && import.meta.env?.DEV) {
  void testFirestoreConnection();
}

