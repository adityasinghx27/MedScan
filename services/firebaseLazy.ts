// Firebase (444KB) ko main bundle se bahar rakhta hai: pehle screen dikhti
// hai, Firebase chunk uske baad load hota hai. Guest user ko bhi jaldi UI milti hai.
type AnyFn = (...args: any[]) => any;
const authMod = () => import('./authService.ts');
const fsMod = () => import('./firestoreService.ts');
const wrapAsync = (load: () => Promise<any>, name: string): AnyFn =>
  async (...args: any[]) => (await load())[name](...args);
const wrapSub = (load: () => Promise<any>, name: string): AnyFn =>
  (...args: any[]) => {
    let unsub: (() => void) | null = null; let cancelled = false;
    load().then((m) => { if (!cancelled) unsub = m[name](...args); }).catch(() => {});
    return () => { cancelled = true; unsub?.(); };
  };
export const subscribeToAuthChanges = wrapSub(authMod, 'subscribeToAuthChanges');
export const loginWithGoogle = wrapAsync(authMod, 'loginWithGoogle');
export const logout = wrapAsync(authMod, 'logout');
export const handleRedirectResult = wrapAsync(authMod, 'handleRedirectResult');
export const addCabinetItemDoc = wrapAsync(fsMod, 'addCabinetItemDoc');
export const addChatMessageDoc = wrapAsync(fsMod, 'addChatMessageDoc');
export const addScanHistoryDoc = wrapAsync(fsMod, 'addScanHistoryDoc');
export const clearChatMessagesDocs = wrapAsync(fsMod, 'clearChatMessagesDocs');
export const clearExpiredCabinetDocs = wrapAsync(fsMod, 'clearExpiredCabinetDocs');
export const clearScanHistoryDocs = wrapAsync(fsMod, 'clearScanHistoryDocs');
export const deleteCabinetItemDoc = wrapAsync(fsMod, 'deleteCabinetItemDoc');
export const deleteFamilyMemberDoc = wrapAsync(fsMod, 'deleteFamilyMemberDoc');
export const deleteReminderDoc = wrapAsync(fsMod, 'deleteReminderDoc');
export const ensureUserProfile = wrapAsync(fsMod, 'ensureUserProfile');
export const upsertFamilyMember = wrapAsync(fsMod, 'upsertFamilyMember');
export const upsertReminder = wrapAsync(fsMod, 'upsertReminder');
export const upsertDiaryDoc = wrapAsync(fsMod, 'upsertDiaryDoc');
export const deleteDiaryDoc = wrapAsync(fsMod, 'deleteDiaryDoc');
export const testFirestoreConnection = wrapAsync(fsMod, 'testFirestoreConnection');
export const subscribeCabinet = wrapSub(fsMod, 'subscribeCabinet');
export const subscribeChatMessages = wrapSub(fsMod, 'subscribeChatMessages');
export const subscribeFamilyMembers = wrapSub(fsMod, 'subscribeFamilyMembers');
export const subscribeReminders = wrapSub(fsMod, 'subscribeReminders');
export const subscribeScanHistory = wrapSub(fsMod, 'subscribeScanHistory');
export const subscribeDiary = wrapSub(fsMod, 'subscribeDiary');
