
import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from './firebase-applet-config.json';

// On the production domain, use www.medilq.xyz as the authDomain so the
// Google sign-in screen shows our own domain instead of the Firebase one.
// The /__/auth/* handler is proxied to Firebase via a Vercel rewrite, and
// https://www.medilq.xyz/__/auth/handler is registered as an authorized
// redirect URI on the OAuth web client. Previews/localhost keep the
// default Firebase authDomain so they don't break.
const PRODUCTION_HOSTS = ['www.medilq.xyz', 'medilq.xyz'];
const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
const authDomain = PRODUCTION_HOSTS.includes(hostname)
  ? 'www.medilq.xyz'
  : firebaseConfig.authDomain;

const app = initializeApp({ ...firebaseConfig, authDomain });
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId); // Needed when dealing with Enterprise DB
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
