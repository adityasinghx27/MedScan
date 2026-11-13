# MediIQ Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership Isolation**: Every user document (`/users/{userId}`) and all subcollections (`/users/{userId}/reminders/{reminderId}`, `/users/{userId}/scanHistory/{scanId}`, `/users/{userId}/familyMembers/{memberId}`, `/users/{userId}/cabinet/{itemId}`, `/users/{userId}/chatMessages/{messageId}`, `/users/{userId}/private/{docId}`) are strictly owned by `request.auth.uid == userId`. No user can read, list, create, update, or delete another user's health data.
2. **Verified Authentication Gate**: All read/write operations require `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation**: User email addresses and payment transaction IDs (`txnId`) live strictly inside `/users/{userId}/private/info` and are never exposed on public paths.
4. **Immutable Ownership & Temporal Integrity**: `uid`/`userId` and `createdAt`/`serverCreatedAt` are immutable once created and strictly validated against `request.auth.uid` and `request.time`.
5. **Path & Payload Bounding**: All document IDs must satisfy `^[a-zA-Z0-9_\-]+$` with length <= 128. Every string and array field has strict `.size()` bounds and allowed key allowlists (`hasAll` + `hasOnly` on create; `affectedKeys().hasOnly(...)` on update).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read**: `get(/users/userA)` with `auth = null`.
2. **Cross-User Read**: `get(/users/userA/scanHistory/scan1)` authenticated as `userB`.
3. **Cross-User List**: `list(/users/userA/reminders)` authenticated as `userB`.
4. **Unverified Email Write**: `set(/users/userA)` where `auth.uid == "userA"` and `auth.token.email_verified == false`.
5. **Identity Spoofing on Create**: `create(/users/userA/reminders/r1)` with `{ userId: "userB", ... }`.
6. **Shadow / Ghost Field Injection**: `create(/users/userA)` with `{ uid: "userA", displayName: "A", isPremium: false, isAdmin: true, createdAt: serverTimestamp, updatedAt: serverTimestamp }`.
7. **Timestamp Forgery on Create**: `create(/users/userA/chatMessages/m1)` with `createdAt` set to a client-chosen past timestamp instead of `request.time`.
8. **Immutable Field Mutation on Update**: `update(/users/userA/reminders/r1)` attempting to change `userId` or `serverCreatedAt`.
9. **Resource Exhaustion / 1MB String Poisoning**: `create(/users/userA/chatMessages/m1)` with `content` exceeding 12,000 characters.
10. **Invalid Path ID Injection**: `create(/users/userA/cabinet/bad$id..)` with characters outside `^[a-zA-Z0-9_\-]+$`.
11. **Unbounded Array Injection**: `create(/users/userA/reminders/r1)` with `customDays` containing > 7 elements.
12. **Type Poisoning on Update**: `update(/users/userA/familyMembers/f1)` setting `ageGroup: 12345` or invalid enum value `"alien"`.
