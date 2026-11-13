import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db } from '../firebaseConfig.ts';
import type {
  CabinetItem,
  ChatMessage,
  FamilyMember,
  MedicineData,
  Reminder,
  ScanHistoryItem,
  User,
} from '../types.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

const sanitizeId = (rawId: string): string => {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `id_${Date.now()}`;
};

const truncate = (val: string | undefined | null, maxLength: number, fallback = ''): string => {
  const str = (val ?? fallback).toString();
  return str.length > maxLength ? str.slice(0, maxLength) : str;
};

const stripUndefined = <T extends Record<string, unknown>>(obj: T): Record<string, unknown> => {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
};

export async function ensureUserProfile(user: User): Promise<void> {
  const userPath = `users/${user.uid}`;
  const privatePath = `users/${user.uid}/private/info`;

  try {
    const userRef = doc(db, 'users', user.uid);
    const snap = await getDoc(userRef);

    const safeDisplayName = truncate(user.displayName || 'MediIQ User', 120, 'MediIQ User');
    const safePhotoUrl = user.photoURL ? truncate(user.photoURL, 500) : undefined;

    if (!snap.exists()) {
      const payload = stripUndefined({
        uid: user.uid,
        displayName: safeDisplayName,
        photoURL: safePhotoUrl,
        isPremium: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(userRef, payload);
    } else {
      const payload = stripUndefined({
        displayName: safeDisplayName,
        photoURL: safePhotoUrl,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(userRef, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  try {
    const privateRef = doc(db, 'users', user.uid, 'private', 'info');
    const privateSnap = await getDoc(privateRef);
    const safeEmail = user.email ? truncate(user.email, 254) : undefined;

    if (!privateSnap.exists()) {
      const payload = stripUndefined({
        uid: user.uid,
        email: safeEmail,
        updatedAt: serverTimestamp(),
      });
      await setDoc(privateRef, payload);
    } else if (safeEmail) {
      await updateDoc(privateRef, {
        email: safeEmail,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, privatePath);
  }
}

export async function setUserPremiumFirestore(
  uid: string,
  isPremium: boolean,
  txnId?: string
): Promise<void> {
  const userPath = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      isPremium: Boolean(isPremium),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }

  if (txnId) {
    const privatePath = `users/${uid}/private/info`;
    try {
      const privateRef = doc(db, 'users', uid, 'private', 'info');
      const snap = await getDoc(privateRef);
      const safeTxn = truncate(txnId, 120);
      if (snap.exists()) {
        await updateDoc(privateRef, {
          txnId: safeTxn,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privateRef, {
          uid,
          txnId: safeTxn,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

export function subscribeUserProfile(
  uid: string,
  onPremiumChange: (isPremium: boolean) => void
): Unsubscribe {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snapshot) => {
      if (snapshot.exists()) {
        const data = snapshot.data();
        onPremiumChange(Boolean(data.isPremium));
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export function subscribeReminders(
  uid: string,
  onData: (items: Reminder[]) => void
): Unsubscribe {
  const path = `users/${uid}/reminders`;
  const q = query(collection(db, 'users', uid, 'reminders'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: Reminder[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: data.id || d.id,
          medicineName: data.medicineName,
          dose: data.dose,
          time: data.time,
          foodContext: data.foodContext,
          repeat: data.repeat,
          customDays: Array.isArray(data.customDays) ? data.customDays : [],
          soundType: data.soundType,
          customSoundData: data.customSoundData,
          voiceTone: data.voiceTone,
          voiceGender: data.voiceGender,
          active: Boolean(data.active),
          snoozedUntil: data.snoozedUntil ?? null,
          createdAt: Number(data.createdAt || Date.now()),
        };
      });
      items.sort((a, b) => b.createdAt - a.createdAt);
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function upsertReminder(uid: string, reminder: Reminder): Promise<void> {
  const id = sanitizeId(reminder.id);
  const path = `users/${uid}/reminders/${id}`;
  const ref = doc(db, 'users', uid, 'reminders', id);

  try {
    const existing = await getDoc(ref);
    const mutableFields = stripUndefined({
      medicineName: truncate(reminder.medicineName, 160, 'Medicine'),
      dose: truncate(reminder.dose, 80, '1 unit'),
      time: truncate(reminder.time, 10, '09:00'),
      foodContext: reminder.foodContext,
      repeat: reminder.repeat,
      customDays: Array.isArray(reminder.customDays)
        ? reminder.customDays.filter((n) => typeof n === 'number').slice(0, 7)
        : [],
      soundType: truncate(reminder.soundType, 32, 'default'),
      voiceTone: reminder.voiceTone ? truncate(reminder.voiceTone, 32) : undefined,
      voiceGender: reminder.voiceGender,
      active: Boolean(reminder.active),
      snoozedUntil: reminder.snoozedUntil ?? null,
      customSoundData:
        reminder.customSoundData && reminder.customSoundData.length <= 500000
          ? reminder.customSoundData
          : undefined,
      updatedAt: serverTimestamp(),
    });

    if (!existing.exists()) {
      await setDoc(ref, {
        ...mutableFields,
        id,
        userId: uid,
        createdAt: Number(reminder.createdAt || Date.now()),
        serverCreatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteReminderDoc(uid: string, reminderId: string): Promise<void> {
  const id = sanitizeId(reminderId);
  const path = `users/${uid}/reminders/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'reminders', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeScanHistory(
  uid: string,
  onData: (items: ScanHistoryItem[]) => void
): Unsubscribe {
  const path = `users/${uid}/scanHistory`;
  const q = query(collection(db, 'users', uid, 'scanHistory'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: ScanHistoryItem[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: data.id || d.id,
          timestamp: Number(data.timestamp || Date.now()),
          medicineName: data.medicineName,
          data: data.data as MedicineData,
        };
      });
      items.sort((a, b) => b.timestamp - a.timestamp);
      onData(items.slice(0, 20));
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function addScanHistoryDoc(uid: string, item: ScanHistoryItem): Promise<void> {
  const id = sanitizeId(item.id);
  const path = `users/${uid}/scanHistory/${id}`;
  try {
    const cleanMedData = stripUndefined(item.data as unknown as Record<string, unknown>);
    await setDoc(doc(db, 'users', uid, 'scanHistory', id), {
      id,
      userId: uid,
      medicineName: truncate(item.medicineName, 160, 'Medicine'),
      timestamp: Number(item.timestamp || Date.now()),
      data: cleanMedData,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function clearScanHistoryDocs(uid: string): Promise<void> {
  const path = `users/${uid}/scanHistory`;
  try {
    const q = query(collection(db, 'users', uid, 'scanHistory'), where('userId', '==', uid));
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeFamilyMembers(
  uid: string,
  onData: (items: FamilyMember[]) => void
): Unsubscribe {
  const path = `users/${uid}/familyMembers`;
  const q = query(collection(db, 'users', uid, 'familyMembers'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: FamilyMember[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: data.id || d.id,
          name: data.name,
          ageGroup: data.ageGroup,
          gender: data.gender,
          isPregnant: Boolean(data.isPregnant),
          isBreastfeeding: Boolean(data.isBreastfeeding),
          language: data.language,
          avatar: data.avatar,
        };
      });
      items.sort((a, b) => (a.id === 'me' ? -1 : b.id === 'me' ? 1 : a.name.localeCompare(b.name)));
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function upsertFamilyMember(uid: string, member: FamilyMember): Promise<void> {
  const id = sanitizeId(member.id);
  const path = `users/${uid}/familyMembers/${id}`;
  const ref = doc(db, 'users', uid, 'familyMembers', id);
  try {
    const existing = await getDoc(ref);
    const mutableFields = {
      name: truncate(member.name, 80, 'Member'),
      ageGroup: member.ageGroup,
      gender: member.gender,
      isPregnant: Boolean(member.isPregnant),
      isBreastfeeding: Boolean(member.isBreastfeeding),
      language: member.language,
      avatar: truncate(member.avatar, 16, '🧑'),
      updatedAt: serverTimestamp(),
    };

    if (!existing.exists()) {
      await setDoc(ref, {
        ...mutableFields,
        id,
        userId: uid,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, mutableFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteFamilyMemberDoc(uid: string, memberId: string): Promise<void> {
  const id = sanitizeId(memberId);
  const path = `users/${uid}/familyMembers/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'familyMembers', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeCabinet(
  uid: string,
  onData: (items: CabinetItem[]) => void
): Unsubscribe {
  const path = `users/${uid}/cabinet`;
  const q = query(collection(db, 'users', uid, 'cabinet'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: CabinetItem[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: data.id || d.id,
          medicineName: data.medicineName,
          expiryDate: data.expiryDate,
          addedAt: Number(data.addedAt || Date.now()),
          notes: data.notes,
          isExpired: Boolean(data.isExpired),
        };
      });
      items.sort((a, b) => b.addedAt - a.addedAt);
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function addCabinetItemDoc(uid: string, item: CabinetItem): Promise<void> {
  const id = sanitizeId(item.id);
  const path = `users/${uid}/cabinet/${id}`;
  try {
    const payload = stripUndefined({
      id,
      userId: uid,
      medicineName: truncate(item.medicineName, 160, 'Medicine'),
      expiryDate: truncate(item.expiryDate, 20, '2099-12-31'),
      addedAt: Number(item.addedAt || Date.now()),
      notes: item.notes ? truncate(item.notes, 500) : undefined,
      isExpired: Boolean(item.isExpired),
      createdAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'users', uid, 'cabinet', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCabinetItemDoc(uid: string, itemId: string): Promise<void> {
  const id = sanitizeId(itemId);
  const path = `users/${uid}/cabinet/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cabinet', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearExpiredCabinetDocs(uid: string, expiredIds: string[]): Promise<void> {
  const path = `users/${uid}/cabinet`;
  if (expiredIds.length === 0) return;
  try {
    const batch = writeBatch(db);
    expiredIds.forEach((rawId) => {
      batch.delete(doc(db, 'users', uid, 'cabinet', sanitizeId(rawId)));
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeChatMessages(
  uid: string,
  onData: (items: ChatMessage[]) => void
): Unsubscribe {
  const path = `users/${uid}/chatMessages`;
  const q = query(collection(db, 'users', uid, 'chatMessages'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: ChatMessage[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: data.id || d.id,
          role: data.role,
          content: data.content,
          timestamp: Number(data.timestamp || Date.now()),
          mode: data.mode,
          groundingLinks: Array.isArray(data.groundingLinks) ? data.groundingLinks : undefined,
        };
      });
      items.sort((a, b) => a.timestamp - b.timestamp);
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function addChatMessageDoc(uid: string, message: ChatMessage): Promise<void> {
  const id = sanitizeId(message.id);
  const path = `users/${uid}/chatMessages/${id}`;
  try {
    const cleanLinks =
      Array.isArray(message.groundingLinks) && message.groundingLinks.length > 0
        ? message.groundingLinks.slice(0, 15).map((l) => ({
            title: truncate(l.title, 200, 'Source'),
            uri: truncate(l.uri, 500, ''),
            type: l.type === 'maps' ? 'maps' : 'web',
            ...(l.snippet ? { snippet: truncate(l.snippet, 300) } : {}),
          }))
        : undefined;

    const payload = stripUndefined({
      id,
      userId: uid,
      role: message.role,
      content: truncate(message.content, 12000, '...'),
      timestamp: Number(message.timestamp || Date.now()),
      mode: message.mode ? truncate(message.mode, 40) : undefined,
      groundingLinks: cleanLinks,
      createdAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'users', uid, 'chatMessages', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function clearChatMessagesDocs(uid: string): Promise<void> {
  const path = `users/${uid}/chatMessages`;
  try {
    const q = query(collection(db, 'users', uid, 'chatMessages'), where('userId', '==', uid));
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
