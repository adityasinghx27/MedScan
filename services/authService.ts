
import { signInWithPopup, signOut, onAuthStateChanged } from "firebase/auth";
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

export const loginWithGoogle = async (): Promise<void> => {
  if (!auth || !googleProvider) throw new Error("Firebase Auth not initialized");
  await signInWithPopup(auth, googleProvider);
};

export const handleRedirectResult = async (): Promise<void> => {
  // Not used in popup flow, but kept for compatibility
  return Promise.resolve();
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
