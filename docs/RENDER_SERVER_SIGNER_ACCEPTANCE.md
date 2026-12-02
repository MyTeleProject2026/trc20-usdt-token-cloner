# Render server-side Owner and Sponsor signer

This implementation uses the existing Render Resource API process and the existing Neon database. It does not require AWS KMS.

## Secret configuration

The Resource API service must have two independent secret environment variables already provisioned:

- `TRON_OWNER_PRIVATE_KEY` — the existing Owner wallet private key
- `SPONSOR_MAINNET_PRIVATE_KEY` — the existing Sponsor wallet private key

The matching public addresses remain the existing application configuration:

- `TRON_OWNER_ADDRESS` (or the existing Owner address alias)
- `SPONSOR_MAINNET_ADDRESS`

Do not paste either private key into ChatGPT, GitHub, source files, build arguments, browser storage, or Neon. Keep both values as Render secret environment variables on the Resource API service only. Do not copy them to the frontend service.

## Explicit activation and mutual exclusion

`TRON_RENDER_SIGNING_ENABLED` is the transaction-signer selection flag. Leave it unset or set to `false` while validating the deployment. For cryptographic acceptance without enabling transaction signing, set the separate `TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED=true` flag. This exposes only the authenticated synthetic-digest identity checks; the acceptance-only adapter is not passed to Owner, Sponsor, or deployment transaction APIs and has no `signPreparedTransaction` method. After both role checks pass and release gates are independently reviewed, transaction signing may be enabled separately with `TRON_RENDER_SIGNING_ENABLED=true`.

`TRON_KMS_SIGNING_ENABLED` must not be `true` at the same time. Conflicting signer modes fail closed. No automatic fallback from a configured managed signer to browser-local signing is allowed.

The implementation derives both public addresses from their respective private keys at runtime and requires:
- both key values to be valid secp256k1 private keys;
- Owner and Sponsor private keys to be different;
- each derived TRON address to match its already-configured wallet address;
- Owner and Sponsor wallet addresses to be different.

Only the selected role key is used to sign a transaction for that role.

## Authenticated identity checks and Neon audit

After deploying the source, authenticate using the corresponding role session and call:

- `GET /api/wallet-auth/owner/signer-identity`
- `GET /api/wallet-auth/sponsor/signer-identity`

Each route requires the corresponding authenticated role session and role-specific CSRF header (`x-owner-csrf-token` for Owner, `x-csrf-token` for Sponsor). It independently derives the relevant wallet address, compares it with the configured/enrolled role identity, signs a fresh synthetic digest with the role key, and verifies ECDSA recovery to that same address. The synthetic digest is not a TRON transaction. The route records the address, source, verification type, synthetic digest and signature-recovery result in a `signer_acceptance_verified` success event through the existing Owner or Sponsor wallet-auth audit adapter in Neon. Checks are rate-limited per role session, and the endpoint fails closed if the audit cannot be durably recorded.

The response contains only the public role, address, digest and verification time, plus `signatureRecoveryVerified: true`, `transactionCreated: false`, `transactionSigned: false` and `broadcast: false` indicators. The synthetic signature itself is not returned or stored. It never returns the private key, signature, or key bytes.

## Transaction safeguards

The signer only signs the exact transaction digest derived from the prepared transaction's `raw_data_hex`. It verifies the transaction ID, recovers the signature to the expected role address, and preserves the original transaction bytes.

Existing controls remain independent and mandatory:
- Owner managed-session and CSRF checks, explicit operation confirmation, allowlisted operation, fresh Mainnet preflight, resource/fee checks, idempotency, and Neon ledger transitions.
- Sponsor managed-session and CSRF checks, explicit operation intent, Neon pause-row lock, idempotency, fresh resource/balance preflight, signed-payload persistence before any broadcast attempt, and solidified receipt reconciliation.
- TRӾ deployment artifact pinning, explicit confirmation, fresh resource checks, durable signed record, and its separate transaction-specific broadcast approval.

Enabling the signer flag alone does not release Owner operation, Sponsor transaction, or TRӾ deployment execution gates. Keep the existing execution/broadcast flags and Sponsor Neon pause state unchanged during acceptance.

## Test boundary

The automated Render signer tests use generated test-only private keys and mocked transaction data. They verify role separation, address matching, exact transaction digest, signature recovery, and fail-closed behavior. They do not submit a transaction to a TRON node and do not broadcast.

The authenticated identity routes can verify actual Render secrets and persist acceptance evidence to Neon without signing a transaction. Use `TRON_RENDER_SIGNER_ACCEPTANCE_ENABLED=true` with `TRON_RENDER_SIGNING_ENABLED=false` and `TRON_KMS_SIGNING_ENABLED=false` for this isolated acceptance mode. Actual production acceptance remains pending until both routes succeed against the deployed Resource API. No production wallet identity is replaced.
