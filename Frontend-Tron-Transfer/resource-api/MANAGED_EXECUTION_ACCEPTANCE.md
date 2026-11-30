# Managed Owner/Sponsor Execution Acceptance

Status: feature-branch acceptance record. This document describes the unified application-session and Render-managed signer architecture. It does not authorize production activation, Mainnet broadcasting, merging, or deployment.

## Architecture under review

- The Owner login issues the single `tron_app_session` HttpOnly cookie and `tron_app_csrf` readable CSRF cookie.
- The application session has an eight-hour absolute expiry in Neon. Every authenticated request checks the stored token hash, `revoked_at IS NULL`, `expires_at > now()`, and the enabled Owner account.
- Mutating routes require a CSRF header whose SHA-256 digest matches the session row and an Origin in the API allowlist.
- Sponsor workspace authentication delegates to the same Owner application-session verifier. It separately checks the Owner address, the configured Sponsor address, identity separation, and the enabled Sponsor enrollment row. Sponsor login is retired; Sponsor workspace logout does not revoke the application session.
- Owner operation and deployment routes accept only the Owner session/address. Sponsor operations use the Sponsor adapter, which maps the same application session to the separately enrolled Sponsor address. The Owner and Sponsor private keys remain distinct Render-only secrets.
- No private key is stored in Neon, sent to the browser, or accepted in an API request.
- A user action initiates an operation. After that, backend signing and the single broadcast attempt are automatic only if every independent gate is enabled. There is no separate password prompt or second confirmation step in the managed execution path.

## CI and non-broadcast signer acceptance

Latest feature-branch head: `edbc746082cb2e8a5ca8b3a8e232e3e0cb81970e`. The three latest GitHub Actions workflows passed on this head:

- Tron Transfer Frontend: [run 46445555210](https://github.com/MyTeleProject2026/trc20-usdt-token-cloner/actions/runs/46445555210)
- TRӾ Owner Admin Frontend CI: [run 46445555093](https://github.com/MyTeleProject2026/trc20-usdt-token-cloner/actions/runs/46445555093)
- CI: [run 46445555061](https://github.com/MyTeleProject2026/trc20-usdt-token-cloner/actions/runs/46445555061)

The Render signer unit tests use separate Owner and Sponsor test keys, derive the two TRON addresses independently, sign a synthetic SHA-256 challenge, and recover each signature to its expected address. They assert that no transaction is created and no broadcast occurs. The HTTP signer-acceptance route additionally requires the correct role's authenticated application-session mapping and CSRF proof, then records a durable audit event without storing the signature or private key.

These are automated test-key acceptance results. They do not prove that the actual production Render secrets have passed the live signer-acceptance route. That live test must be run separately against the deployed Resource API with the real Owner and Sponsor secrets configured. The acceptance route is sign-only and does not broadcast.

## Session and authorization review

Source-reviewed controls:

- Eight-hour absolute session expiry is persisted in Neon; expired and revoked rows are rejected.
- Owner login revokes prior Owner/Sponsor session rows before issuing the new application session.
- Owner logout requires CSRF and allowed Origin, revokes the current application session group, and clears application and legacy cookies.
- Sponsor logout requires CSRF but deliberately retains the application session.
- Sponsor session resolution requires a valid Owner application session, matching Owner address, distinct configured Owner/Sponsor identities, and the Sponsor enrollment address.
- Owner operation and deployment adapters require the Owner session and exact configured Owner address.
- Sponsor operation adapters require the Sponsor mapping and its independent address binding.
- CSRF validation uses constant-time token comparison after hashing and exact Origin allowlisting.

This is a source and automated-test review, not a completed independent penetration test. Before production activation, run browser-level tests for expiry, logout, revoked-session rejection, invalid/missing CSRF, disallowed Origin, role crossover, and session reuse across both workspaces.

## Render configuration checklist

Configure these only on the existing **Resource API Web Service**, never in frontend build variables, GitHub Actions output, or browser storage. Do not paste secret values into source control or support chats.

### Signer identities and secrets

- `TRON_RENDER_SIGNING_ENABLED`: may be `true` only for the isolated sign-only acceptance test after both keys and addresses have been verified. It does not enable transaction execution by itself.
- `TRON_OWNER_ADDRESS`: existing Owner TRON Mainnet address.
- `TRON_OWNER_PRIVATE_KEY`: Owner private key, Render secret only.
- `SPONSOR_MAINNET_ADDRESS`: existing Sponsor TRON Mainnet address.
- `SPONSOR_MAINNET_PRIVATE_KEY`: Sponsor private key, Render secret only.
- Verify the derived Owner address matches `TRON_OWNER_ADDRESS`, the derived Sponsor address matches `SPONSOR_MAINNET_ADDRESS`, and both addresses and private keys are distinct.
- `TRON_KMS_SIGNING_ENABLED`: leave unset or `false`. AWS KMS is not part of this architecture.
- Do not enable signing acceptance until the real secret values are configured and the service is running the reviewed feature build.

### Neon database identity and ledgers

- `OWNER_ADMIN_DATABASE_URL`: direct Neon PostgreSQL endpoint used for Owner Admin migrations and the pinned canonical database identity.
- `SPONSOR_DATABASE_URL` and/or `SPONSOR_DATABASE_URL_POOLED`: Sponsor runtime database endpoint(s), if configured. Runtime and canonical direct endpoints must resolve to the same approved logical database.
- `OWNER_ADMIN_EXPECTED_DATABASE_IDENTITY_SHA256`: independently calculated SHA-256 fingerprint of canonical hostname, port, database name, and database role. Never derive this from a password or print a connection URL.
- Verify every applied migration version/checksum against the current migration source before enabling any release gate.
- Migration commands require a direct Neon endpoint, the database identity pin, an explicit migration acknowledgement, and verified backup/restore evidence. Do not run migrations against the production branch as part of this acceptance exercise.

### Mandatory execution locks during testing

Keep every execution/release switch disabled. Use explicit `false` values or leave flags unset where the code requires exact `true`; leave acknowledgement strings unset.

| Variable / control | Testing value |
|---|---|
| `TRON_MANAGED_AUTO_EXECUTION_ENABLED` | `false` |
| `OWNER_OPERATION_EXECUTION_ENABLED` | `false` |
| `OWNER_OPERATION_MAINNET_ACK` | unset |
| `SPONSOR_TRANSACTION_ENGINE_ENABLED` | `false` |
| `SPONSOR_MAINNET_BROADCAST_ENABLED` | `false` |
| `SPONSOR_WRITES_RELEASE_ENABLED` | `false` |
| Neon `tron_transfer_sponsor_control.writes_paused` | `true` |
| `TRAX_DEPLOYMENT_EXECUTION_ENABLED` | `false` |
| `TRAX_DEPLOYMENT_MAINNET_ACK` | unset |

The following durability attestations must remain unset or `false` until the corresponding backup and restore evidence is actually verified. Setting these flags is an operator attestation, not a backup mechanism:

- Sponsor: `SPONSOR_LEDGER_DURABLE`, `SPONSOR_LEDGER_BACKUP_VERIFIED`, `SPONSOR_LEDGER_RESTORE_TESTED`
- Owner operations: `OWNER_OPERATION_LEDGER_DURABLE`, `OWNER_OPERATION_LEDGER_BACKUP_VERIFIED`, `OWNER_OPERATION_LEDGER_RESTORE_TESTED`
- TRӾ deployment: `TRAX_DEPLOYMENT_LEDGER_DURABLE`, `TRAX_DEPLOYMENT_LEDGER_BACKUP_VERIFIED`, `TRAX_DEPLOYMENT_LEDGER_RESTORE_TESTED`

Other Sponsor policy limits (reserve, staking, top-up and fee caps) must be explicitly reviewed before any future release. None of them substitutes for the execution locks above.

## Current Neon verification observations — 2026-11-30

Read-only checks were made against Neon project `Tron Transfer Resources Database`:

- Production branch `br-proud-mud-bexgns9g` is `ready` and protected.
- Daily automatic snapshots are scheduled at 03:00 UTC with 35-day retention. The latest listed production snapshot is `snap-tiny-flower-begeifq3`, created 2026-11-30 03:03:02 UTC.
- Production has 12 migration-ledger rows. All 12 checksums were independently recomputed from the current feature-branch SQL migration files and matched the production ledger exactly, including `20261128_shared_owner_sponsor_session_groups.sql`. The live session table contains the nullable UUID `session_group_id` column and the active-group index.
- The exact schema-fingerprint SQL from the feature branch migration runner returns `affaf989f3f11eb410ed016f4eafa9ef327654b5a41ffeb905d204037097c6e5` on production, matching the current source constant.
- The existing restore branch `br-dawn-butterfly-beel3xrt` was restored from the 2026-11-26 snapshot. It has 11 migration rows, lacks the `20261128_shared_owner_sponsor_session_groups.sql` row and `session_group_id` column, and returns the older fingerprint `d791bd80a73d966365e717ac7f72e1525f4df1c2fac1d0096c2f8aea5c5ad8ea`. It is therefore not a valid restore acceptance for the current production schema.
- A new restore from the latest 2026-11-30 snapshot was attempted without finalizing or replacing production. Neon rejected creation because the project is at its root-branch limit. No branch was deleted and no production data or schema was changed.
- The production Sponsor control row currently reports `writes_paused=false`. This is not an acceptable testing/acceptance posture. It was not changed because production is being kept untouched pending your review and approval.

Consequently, production schema identity is verified against source, and daily snapshot scheduling is present, but current-schema restore acceptance is **blocked** until Neon branch capacity permits an isolated restore drill. Sponsor write pause is also an outstanding production safety blocker.

## Release decision

Do not merge, deploy, enable execution flags, change the production Sponsor control row, or broadcast Mainnet transactions as part of this review. Before release:

1. Select the correct Render workspace and inspect the existing Resource API service configuration without exposing secret values.
2. Verify the actual Owner and Sponsor Render signer secrets independently using the sign-only acceptance endpoint.
3. Confirm all execution switches are disabled and the Sponsor ledger is paused.
4. Create an isolated restore of the latest production snapshot after resolving Neon branch capacity; compare schema fingerprint, all migration versions/checksums, required tables/indexes, and control state.
5. Re-run CI on the final commit and complete an independent security review.
6. Present the final acceptance evidence for explicit approval before merge or deployment.


## Isolated staging database — 2026-12-01

A dedicated Neon staging branch and a separate empty PostgreSQL database were created without deleting or modifying any existing branch:

- Project: `super-water-26874320` (Tron Transfer Resources Database)
- Branch: `tron-transfer-owner-admin-staging-2026-12-01` (`br-patient-sea-befwdxqf`)
- Parent: protected production branch `br-proud-mud-bexgns9g`
- Compute: 0.25 CU minimum/maximum, 300-second suspend timeout
- Database: `tron_transfer_staging`, owned by `neondb_owner`

The branch itself is a copy-on-write clone of production. To avoid using copied production records in the staging application, the staging service must connect only to the separate, initially empty `tron_transfer_staging` database. The existing first database on the branch must not be used by staging.

All 12 ordered SQL migrations from the feature branch were applied to `tron_transfer_staging` in one transaction. The staging migration ledger was then independently checked against SHA-256 digests recomputed from the exact current feature-branch migration file contents: **12 of 12 checksums match**. Required Owner, Sponsor, deployment, pending-owner and signer-audit tables exist. The `session_group_id` UUID column exists. The Sponsor control row is `writes_paused=true` with reason `schema-bootstrap-requires-explicit-cutover`.

Read-only row-count checks confirmed zero rows in the staging wallet-account, wallet-session, wallet-auth-audit, Owner operation, TRӾ deployment, Sponsor operation, pending-owner session, pending-owner acceptance, and recovery-token tables. The only initial application data is the required Sponsor pause-control row and the migration ledger.

The Neon integration's connection-string retrieval action was unavailable in this session. A least-privilege `read_write` database role could not be created because the connected Neon database context is pinned to `neondb_owner`; the tool rejected role creation with a requirement to connect without the pinned role. No elevated `neon_superuser` role was created. Consequently, no staging database URL was added to Render and the staging Resource API is not yet connected to this database.

A staging snapshot/restore drill was attempted. Neon rejected snapshots of the non-root staging branch, and a restore of the latest production snapshot into a new root branch was rejected because the project root-branch limit is still exceeded. No existing branch was deleted, no restore was finalized, and production remains unchanged. A current-schema backup/restore acceptance therefore remains blocked.

## Staging signer and application-session acceptance — 2026-12-01

The existing CI suite includes:
- Owner login creates exactly one `tron_app_session` and one application CSRF cookie, with no Sponsor session cookie or Sponsor password mirroring.
- Sponsor workspace authorization maps the same Owner application session to the enrolled Sponsor identity; standalone Sponsor login is retired.
- Session expiration and revocation, CSRF proof, Origin allowlisting, and role/address binding tests.
- Render signer tests using separate dedicated test keys (Owner key `0x11…11`, Sponsor key `0x22…22`), with independently derived test addresses, synthetic digest signing, signature recovery, and assertions that no transaction is created or broadcast.
- Signer-acceptance audit tests requiring durable audit success and failing closed when audit persistence is unavailable.

These automated tests passed in the three latest CI runs above. They use test keys and test addresses, **not** the production Owner/Sponsor addresses supplied by the operator. They do not establish that the production Render private keys match those production addresses.

The live staging Resource API acceptance route has not been executed: the staging service has no test-only signer secrets or connected staging database, and no authenticated application-session cookie was provisioned. The live Render signer checks remain pending. Do not place production private keys in staging. If a staging live signer check is required, generate two separate test-only keypairs, configure their derived test addresses and private keys directly as Render staging secrets, and use a dedicated staging Owner Admin login. Never reuse the production Owner or Sponsor keys for this test.

All staging execution flags remain false, including Render signing, managed auto execution, Owner operation execution, Sponsor transaction engine/broadcast/release, and TRӾ deployment execution. No Mainnet transaction was created or broadcast.
