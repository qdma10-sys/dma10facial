# Security Specification — Catraca Facial

## 1. Data Invariants
1. Every `/people/{personId}` and `/logs/{logId}` document MUST belong to an authenticated, email-verified user via `ownerId == request.auth.uid` (unless operated on by the verified bootstrapped admin `qdma10@gmail.com`).
2. `ownerId` and `createdAt` are immutable after document creation (`incoming().ownerId == existing().ownerId`, `incoming().createdAt == existing().createdAt`).
3. Server timestamps (`request.time`) are strictly enforced for `createdAt` on create and `updatedAt` on create/update.
4. `embedding` arrays in `/people/{personId}` are bounded (`size >= 64 && size <= 512`) with numeric element check.
5. `AccessLog.event` is strictly enumerated to `'LIBERADO'` or `'BLOQUEADO'`.
6. Document IDs are hardened (`^[a-zA-Z0-9_\-]+$`, max 128 chars) and every string field has strict `.size()` bounds.
7. List queries MUST evaluate `resource.data.ownerId == request.auth.uid || isAdmin()` at the rule layer (no blanket `allow list: if isSignedIn()`).

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Unauthenticated Create**: Create `/people/p_1` with `request.auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Create `/people/p_1` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Admin Email Spoof**: Read/write another user's `/people/p_other` with `email: 'qdma10@gmail.com'` and `email_verified: false` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: Create `/people/p_1` with `ownerId: 'victim_uid'` != `request.auth.uid` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection**: Create `/people/p_1` with valid fields plus ghost field `isAdmin: true` -> `PERMISSION_DENIED`.
6. **Oversized ID Poisoning**: Create `/people/` + 200-char ID or invalid chars (`p/1`) -> `PERMISSION_DENIED`.
7. **Embedding Array Bloat**: Create `/people/p_1` with 2000-element `embedding` array -> `PERMISSION_DENIED`.
8. **Type Poisoning on Update**: Update `blocked` from `false` to `'yes'` (string instead of bool) -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Create `/people/p_1` with `createdAt` set to a forged past timestamp != `request.time` -> `PERMISSION_DENIED`.
10. **Immortal Field Mutation**: Update `/people/p_1` attempting to change `ownerId` or `createdAt` -> `PERMISSION_DENIED`.
11. **Invalid Enum Event**: Create `/logs/l_1` with `event: 'ADMIN_BYPASS'` -> `PERMISSION_DENIED`.
12. **Blanket List Scraping**: List `/people` or `/logs` without `where('ownerId', '==', uid)` across other users' documents -> `PERMISSION_DENIED`.
