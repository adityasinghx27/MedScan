
import {
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";
import { auth, googleProvider } from "../firebaseConfig.ts";
import { User } from "../types.ts";

// Helper to convert Firebase user to our App User
const mapFirebaseUser = (firebaseUser: any): User => ({
  uid: firebaseUser.uid,
  email: firebaseUser.email,
  displayName: firebaseUser.displayName || firebaseUser.phoneNumber || 'User',
  photoURL: firebaseUser.photoURL,
  isGuest: false,
  joinedAt: firebaseUser.metadata.creationTime ? new Date(firebaseUser.metadata.creationTime).getTime() : Date.now()
});

// Popup sign-in often fails on mobile browsers and in-app webviews
// (popup blocked, storage partitioned, or unsupported environment).
// In those cases fall back to the redirect flow instead of dead-ending.
const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/cancelled-popup-request',
  'auth/operation-not-supported-in-this-environment',
  'auth/web-storage-unsupported',
  'auth/internal-error',
]);

// In the Android app (TWA / standalone display mode) the popup flow opens
// the Firebase auth handler in a separate Custom Tab where the opener
// handshake never completes — the user just sees a blank/black page and no
// error is thrown, so the popup fallback below never triggers. Use the
// redirect flow directly there; it is safe because authDomain is our own
// origin (www.medilq.xyz), so no third-party storage partitioning applies.
const isStandaloneApp = (): boolean => {
  if (typeof window === "undefined") return false;
  const standalone =
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    (window.navigator as any).standalone === true;
  const fromAndroidApp = document.referrer.startsWith("android-app://");
  return Boolean(standalone || fromAndroidApp);
};

export const loginWithGoogle = async (): Promise<void> => {
  if (!auth || !googleProvider) throw new Error("Firebase Auth not initialized");
  if (isStandaloneApp()) {
    await signInWithRedirect(auth, googleProvider);
    return;
  }
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (error: any) {
    const code = error?.code || '';
    console.error('Google sign-in popup failed:', code, error?.message);
    if (POPUP_FALLBACK_CODES.has(code)) {
      await signInWithRedirect(auth, googleProvider);
      return;
    }
    throw error;
  }
};

export const handleRedirectResult = async (): Promise<void> => {
  if (!auth) return;
  // Completes a signInWithRedirect flow when the user returns to the app.
  // onAuthStateChanged picks up the signed-in user afterwards.
  await getRedirectResult(auth);
};

export const logout = async (): Promise<void> => {
  if (auth) await signOut(auth);
  localStorage.removeItem('mediScan_is_guest');
  window.location.reload();
};

export const subscribeToAuthChanges = (callback: (user: User | null) => void) => {
  if (!auth) {
    callback(null);
    return () => {};
  }
  
  return onAuthStateChanged(auth, (firebaseUser) => {
    if (firebaseUser) {
      callback(mapFirebaseUser(firebaseUser));
    } else {
      callback(null);
    }
  });
};
