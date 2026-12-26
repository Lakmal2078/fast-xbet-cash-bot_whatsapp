# Domain Glossary — `bot-whatsapp`

Canonical domain terms and invariants for the WhatsApp 1xBet Cash Bot. Use these names consistently across modules, tests, and architecture reviews.

## Core Domain Concepts

- **User**: A WhatsApp customer identified by `jid`. Owns language preference (`si` | `en`), `PrivacyPreference`, welcome cooldown (`24h`), and optional saved bank details (`saved_bank`).
- **PrivacyPreference**: Allowed values are strictly `'standard'` and `'delete'` (two-step confirmation via `CONFIRM_PRIVACY_DELETE` hard-deletes all user rows atomically). `'minimal'` is not a supported preference.
- **Deposit**: A customer cash-in submission backed by a payment **Slip** image and a `1xBet Player ID` (5–12 digits).
  - Status lifecycle: `AI_REVIEW` | `MANUAL_REVIEW` → `PENDING` (once Player ID attached, unless `MANUAL_REVIEW`) → `APPROVED` | `REJECTED`.
  - Soft-deletion (`is_deleted = 1`) hides a deposit from active lists while preserving audit history.
  - Admin `approve` / `reject` transitions are only valid from open statuses (`PENDING`, `AI_REVIEW`, `MANUAL_REVIEW`) on non-deleted records.
- **Slip**: A payment receipt image submitted by a customer. Deduplicated by SHA-256 `image_hash` (exact image) and normalized `Reference` (24-hour window blocks re-submission; cross-user match forces `MANUAL_REVIEW` and admin alert).
- **Reference**: A bank transaction identifier normalized by trimming, removing all whitespace, lowercasing, and requiring length ≥ 4.
- **Withdrawal**: A customer cash-out request submitted either via interactive menu (`AWAITING_WITHDRAW`) or legacy CLI (`WITHDRAW ...`). Both entry points persist to `withdrawals`.
  - A user may hold at most one `PENDING` withdrawal at a time (spam guard).
  - Status lifecycle: `PENDING` → `CANCELLED` (user self-cancel) | `REJECTED` (admin with optional reason) | `APPROVED` (admin without payout reference) | `COMPLETED` (admin with payout reference).
  - Admin `approve` / `reject` transitions are only valid from `PENDING`.
- **ConversationState**: Short-lived per-user step (`SELECT_BANK`, `AWAITING_SLIP`, `AWAITING_ID`, `AWAITING_WITHDRAW`, `CONFIRM_PRIVACY_DELETE`, `GUIDE_TOPIC`) with an expiry timestamp enforced by the store.
