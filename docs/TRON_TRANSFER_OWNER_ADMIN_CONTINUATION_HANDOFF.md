# TRON Transfer Owner Admin — continuation handoff and completion tracker

> **Purpose:** This file is the durable context for continuing the existing TRON Transfer Owner Admin project in a new ChatGPT conversation. Read this file and `docs/OWNER_SPONSOR_WALLET_ARCHITECTURE.md` first. Do not ask the user to repeat requirements already recorded here.

## 1. Project identity and hard constraints

- Repository: `MyTeleProject2026/trc20-usdt-token-cloner`
- Existing production branch to update directly: `ui/modern-crypto-dashboard-theme`
- Frontend: existing Render Static Site `tron-transfer`, URL `https://tron-transfer.onrender.com`
- Backend: existing Render Web Service `tron-transfer-resource-api`
- Production network: TRON Mainnet only.
- Token: existing custom TRC-20 token `TRӾ`, six decimals. Preserve the current contract and on-chain state.
- Database: existing Neon production database. Do not create a replacement database or modify production records without a reviewed migration, backup and restore evidence.
- User explicitly requested direct commits to the existing branch: do not create a new branch or pull request for this work.
- Do not create a replacement application, repository or Render service.
- Do not add fake exchange features. The UI redesign must represent only capabilities already implemented in this application.
- No transaction should be signed or broadcast without explicit transaction-specific confirmation, fresh Mainnet preflight and durable operation persistence.

## 2. User's exact desired authentication and signing experience

The user has explicitly approved migrating the Owner and Sponsor signing identities to a protected server-side KMS/HSM signing service, with Owner Admin as the only application login and explicit confirmation for every transaction.

Required experience:

1. User signs into Owner Admin once.
2. The same authenticated platform session can open every authorized Owner and Sponsor workspace.
3. Workspace switching must not ask for a second account login, wallet connect, local vault unlock, or separate wallet password.
4. Existing Owner and Sponsor wallet addresses, balances, contract permissions and resource-delegation identities must remain independent.
5. Owner Admin authorization determines which application operations may be requested; it does not merge the on-chain accounts.
6. Backend signing selects the fixed Owner or Sponsor signing key based on server-side role/operation authorization. The browser cannot choose a KMS key or claim an arbitrary signer.
7. Every write operation displays an exact review and requires explicit final confirmation by the operator.
8. The correct existing wallet pays its own fees. Do not silently redirect transaction fees.
9. No silent/background blanket signing. An authenticated Owner Admin session is not approval for arbitrary transaction content.
10. No private keys, seed phrases, Owner Admin password, vault password or AWS credentials in localStorage/sessionStorage, GitHub, browser payloads, ordinary logs or source code.

## 3. Key technical point for KMS migration

AWS KMS supports imported asymmetric secp256k1 key material using `ECC_SECG_P256K1`. This allows preserving existing TRON addresses by importing the existing private key material into a KMS key created for external key material. Do not generate new KMS keypairs for existing wallets, because new public keys mean new TRON addresses.

KMS ECDSA signing output must be converted to TRON's 65-byte recoverable signature form. The backend must derive/verify the recovery byte and verify that the signature recovers to the exact existing configured Owner or Sponsor address. This adapter is not implemented yet and must be covered by cryptographic known-answer tests before it is connected to broadcast routes.

AWS references:
- https://docs.aws.amazon.com/kms/latest/developerguide/importing-keys.html
- https://docs.aws.amazon.com/kms/latest/developerguide/importing-keys-conceptual.html
- https://docs.aws.amazon.com/kms/latest/APIReference/API_CreateKey.html

The imported asymmetric key material is permanently associated with that KMS key and cannot be replaced with different material. Plan offline encrypted recovery, KMS key policy, IAM least privilege, CloudTrail audit, key disablement and a tested recovery procedure before production cutover.

## 4. Actual existing source architecture inspected

Branch source at commit `ebff578ebfb7502a6fa45e0dfd4a95cd7bfcd14a` includes:

- `Frontend-Tron-Transfer/resource-api/owner-wallet-auth-api.mjs`: Owner wallet session and paired Sponsor session-group issuance. It can create both session cookies when the configured Sponsor identity is enrolled and matches.
- `Frontend-Tron-Transfer/resource-api/sponsor-wallet-auth-api.mjs`: Sponsor role session lifecycle, including Sponsor session creation paired to the Owner session group.
- `Frontend-Tron-Transfer/resource-api/managed-wallet-identities.mjs`: currently reports signer custody as `encrypted-local-owner-vault` and `encrypted-local-sponsor-vault`.
- `Frontend-Tron-Transfer/src/managed-wallet-auth-client.mjs`: separate role clients and role-specific cookies/CSRF handling.
- `Frontend-Tron-Transfer/src/lib/device-wallet-vault.mjs`, `owner-wallet-vault.mjs`, `sponsor-wallet-vault.mjs`: browser-local encrypted vault/device key logic.
- `Frontend-Tron-Transfer/resource-api/owner-operation-api.mjs`: Owner operations currently accept a client-signed transaction, verify signer/intent/permission, persist signed operation state, broadcast and reconcile.
- `Frontend-Tron-Transfer/resource-api/sponsor-api.mjs` and `sponsor-engine.mjs`: Sponsor execution currently expects a local Sponsor signature; the ledger persists signed payload and transaction ID before broadcast and has pause/idempotency/reconciliation protections.
- `Frontend-Tron-Transfer/resource-api/trax-deployment-api.mjs`: existing deployment preparation/verification workflow; inspect its exact confirmation/signing path before KMS integration.
- `Frontend-Tron-Transfer/resource-api/wallet-signer-acceptance-api.mjs`: verifies local key control through a sign-only challenge; it does not perform a transaction or broadcast.
- `Frontend-Tron-Transfer/resource-api/server.js`: wires the existing Owner/Sponsor authentication APIs, Owner operations, Sponsor API, deployment API and signer acceptance API.

Important: paired Owner/Sponsor application sessions are already partly present. That does not mean the application is fully unified or that server-side signing exists. Browser-local signing remains active until the KMS migration is implemented and accepted.

## 5. Current branch repair committed in this continuation

A real runtime bug reported by the user was inspected against the actual production branch.

Error observed:
- Sponsor workspace UI showed a runtime failure involving `setOwnerAdminCsrfToken is not defined`.
- Source file: `Frontend-Tron-Transfer/src/SponsorWalletManager.jsx`.
- Root cause: code referenced the Owner Admin CSRF setter, but the matching React state declaration was missing.

Committed repair:
- Added `const [ownerAdminCsrfToken, setOwnerAdminCsrfToken] = useState('')`.
- Added a regression assertion to `Frontend-Tron-Transfer/tests/sponsor-workspace-runtime.test.mjs`.

Commits on the existing production branch:
- Runtime fix commit: `ea95810261d6b7a0d9294cb4b86527fdeba1f485`
- Regression test commit / branch head at time of architecture documentation: `ebff578ebfb7502a6fa45e0dfd4a95cd7bfcd14a`

The associated GitHub Actions runs were still in progress when this handoff was written. Re-check the current branch head and latest CI/frontend/uptime workflow results before claiming that the repair has passed or deployed.

No KMS keys were created or imported. No production AWS credentials were configured. No Mainnet transaction was signed or broadcast by this repair.

## 6. Screenshot findings and UI requirements

The user provided mobile screenshots showing the existing Owner and Sponsor application interfaces.

Observed UI surfaces:
- Sponsor workspace top menu: Overview, Resources, Automation, Activity.
- Sponsor wallet overview with refresh, lock, logout and replace controls.
- Sponsor wallet receive/deposit address, copy action, TRONSCAN link and refresh-deposits action.
- Sponsor Activity shows backend password session status, Mainnet network, security events, durable PostgreSQL ledger count, resource history and recent chain transaction records.
- Owner Portfolio shows separate native TRX, custom TRӾ and official USDT TRC20 balances; no verified TRӾ market quote; combined USD valuation withheld when no verified quote exists.
- Owner deposits display the configured Owner address and confirmed incoming native TRX/official USDT records.
- Owner Transfer tab includes sign-only acceptance, TRӾ Mainnet contract address, fee-limit input and existing TRX transfer review action.
- Owner More workspace lists existing functions: Deploy & verify, Owner issuance, External credits, Batch credits, Emergency pause, Minting authorization, Withdraw, Credit history, Ownership transfer, External balance lookup.
- Deployment readiness screen displays artifact/ledger checks, execution gate, Mainnet Energy/Bandwidth/fee fallback, read-only preflight and controls for check readiness, refresh resources, prepare deployment and verify contract state.

Observed errors/status:
- Sponsor live refresh returned HTTP 429. A 429 means the live read was rate-limited; do not represent old balances as fresh. Existing client cooldown mitigation may exist in later commits; diagnose upstream provider rate limits and confirm Retry-After handling.
- Owner Admin screenshot showed `Owner Admin session unavailable` and `setOwnerAdminCsrfToken is not defined`; the missing setter is now patched in the current branch. Re-test actual session restoration after CI/deployment.
- Deployment readiness screenshot showed owner native balance `0.000070 TRX`, Energy required with margin `1,301,089`, available Energy `0`, estimated bandwidth `6,906 bytes`, largest single available quota `600`, estimated TRX fallback `137.014900 TRX`, and both Energy/Bandwidth shortfalls. It explicitly stated read-only check, no persisted transaction, no signature requested and no broadcast attempted. This is a hard deployment blocker until a fresh preflight passes.
- Do not infer exact current balances/resources from old screenshots. Re-read live Mainnet data at the time of acceptance.
- Owner portfolio showed live quote unavailable and no verified TRӾ market quote. Do not infer TRӾ price from native TRX or invent a combined portfolio valuation.

UI target:
- Redesign the entire existing application in a consistent premium crypto-exchange style, using a cohesive dark graphite/black base, warm gold accent, readable neutral text and polished controls.
- Redesign the sidebar, top section menu, mobile navigation, workspace switcher, all existing Owner and Sponsor pages, nested pages, forms, tables, operation review, confirmations, status/error/loading/empty states and responsive mobile layouts.
- Each existing page should have its own clear information hierarchy and end-to-end flow, similar in polish and usability to major exchange dashboards, but only expose current implemented application functions.
- Do not add trading, conversion, generic exchange deposits/withdrawals, price claims, liquidity or other features not supported by the existing backend.
- Every visible button must call a real existing handler or a newly implemented backend capability. No decorative/fake-live controls.
- Preserve transaction review, explicit confirmation, real API data, ledger state and Mainnet safety gates.

## 7. Required completion stages

### Stage 1 — KMS preparation and identity preservation
- Confirm AWS account/region and who controls KMS key policies.
- Define Render-to-AWS workload identity/credential delivery securely.
- Prepare existing Owner and Sponsor private key material offline. Never send it through ChatGPT, GitHub or source files.
- Create separate `ECC_SECG_P256K1` `SIGN_VERIFY` KMS keys with external/imported material.
- Import each existing wallet key independently.
- Verify public key/address equivalence for both current TRON Mainnet addresses.
- Define key recovery, backup, expiry/disable alarms, IAM least privilege and CloudTrail.
- Do not enable KMS signing before independent address verification.

### Stage 2 — KMS TRON signer adapter
- Add AWS SDK dependency in Resource API.
- Implement a server-only KMS client with fixed role-to-key ARN mapping.
- Implement transaction digest calculation and exact transaction binding.
- Convert KMS DER ECDSA signature to TRON 65-byte recoverable signature.
- Verify the recovered address and transaction ID match the expected existing wallet and persisted unsigned transaction.
- Add cryptographic known-answer tests and negative tests for wrong role, wrong key, wrong digest, invalid DER, high-S normalization, wrong recovery ID, expiry, timeout, duplicate request and unavailable KMS.
- Disabled-by-default configuration; fail closed on missing config or any verification mismatch.

### Stage 3 — single Owner Admin session and authorization
- Consolidate UI authentication state into one Owner Admin session context.
- Keep secure server-side Owner/Sponsor role grants and operation-level authorization.
- Remove Sponsor separate login and ordinary local vault unlock prompts only after server-side signing is available and accepted.
- Workspace navigation must not generate new credentials or ask the user to reconnect wallets.
- Keep CSRF, origin checks, expiry, revocation, audit and rate limiting.
- Prove Owner Admin session can access authorized Sponsor workspace but cannot exceed configured permissions.

### Stage 4 — integrate KMS across all existing write paths
- Owner contract operations and issuance.
- TRӾ deploy/verify preparation and confirmation.
- External and batch credits.
- Emergency pause and minting authorization.
- Ownership transfer.
- Existing native TRX/USDT withdrawals and transfers.
- Sponsor stake/unstake, withdraw, delegate/undelegate and existing Sponsor transfers.
- Any other existing operation that currently expects local signed transaction.
- Every route must load a persisted prepared transaction, revalidate it, require explicit confirmation, sign using the fixed role KMS key, verify the recovered signer and exact intent, persist signed bytes/txID before broadcast, broadcast once and reconcile solidified receipt.
- No generic arbitrary-digest signing endpoint accessible to browser clients.

### Stage 5 — full UI redesign and acceptance
- Inspect every route and component from the current branch tree.
- Redesign each existing page and nested action in a consistent exchange-style layout.
- Preserve the actual data sources, API contracts, operation handlers and confirmation semantics.
- Test all navigation and buttons on mobile and desktop.
- Fix all runtime errors and all 429/5xx handling; do not hide provider outages by showing stale data as current.
- Test Owner/Sponsor session restoration, workspace switching, logout, revocation and recovery.
- Run all frontend, Resource API, contract and repository CI suites.

### Stage 6 — production release
- Verify exact production commit.
- Verify Neon database identity, backup and restore.
- Configure KMS and Render secrets using secure dashboard/role mechanisms.
- Perform read-only KMS address acceptance before any signing.
- Keep Mainnet write gates disabled until security review and resource preflight pass.
- Enable writes in controlled operation families with explicit user authorization.
- Verify signed transaction persistence, one-time broadcast, transaction ID and solidified Mainnet receipt.
- Confirm both existing Render services deployed and healthy.
- Keep rollback/recovery procedure ready. Do not remove old local vault recovery until KMS cutover has been accepted.

## 8. Current blockers / do not claim completed

- KMS AWS account/region/role configuration is not supplied or connected in this chat.
- Existing Owner/Sponsor private keys have not been imported into KMS.
- KMS signing adapter and TRON recoverable signature conversion are not implemented.
- Owner/Sponsor transaction endpoints still rely on local signed transaction payloads.
- Full single-login UI cleanup is not accepted.
- All existing Owner/Sponsor pages have not been manually browser-tested.
- Complete page-by-page exchange-style redesign is not finished.
- Latest CI/deployment status for the CSRF setter repair must be checked.
- Live resource 429 issue needs current provider diagnosis.
- Deployment readiness previously failed for insufficient Energy/Bandwidth/TRX; fresh live preflight required.
- No Mainnet KMS signing/broadcast acceptance has been performed.

## 9. Instructions to the next ChatGPT conversation

Start by reading:
1. `docs/TRON_TRANSFER_OWNER_ADMIN_CONTINUATION_HANDOFF.md` (this file).
2. `docs/OWNER_SPONSOR_WALLET_ARCHITECTURE.md`.

Then:
- Inspect the current head of `ui/modern-crypto-dashboard-theme`; do not assume the commit listed here is still latest.
- Check latest GitHub Actions results and Render service deployment status.
- Continue direct implementation on this same branch. Do not create another branch or PR.
- Make source changes in small, testable commits; run tests after each backend/security change.
- Never expose or request private keys, seed phrases, vault passwords, AWS credentials or other secrets in chat.
- Do not say KMS signing is complete until both addresses are verified, every transaction path is integrated, signature conversion tests pass, security review passes and production acceptance is recorded.
- Do not remove the local vault or enable Mainnet write gates before rollback, key recovery and KMS acceptance are proven.
- Keep the TRӾ contract and all existing on-chain state unchanged.


## 10. Further direct implementation added after this handoff was first written

The existing production branch now also contains a KMS signer foundation:

- `Frontend-Tron-Transfer/resource-api/kms-tron-signer.mjs`
- `Frontend-Tron-Transfer/resource-api/tests/kms-tron-signer.test.mjs`
- `@aws-sdk/client-kms` declared in `Frontend-Tron-Transfer/resource-api/package.json`
- Resource API syntax-check command includes the new signer module.
- Resource API README now describes the adapter and explicitly states it is not active in transaction routes.

The adapter is disabled unless `TRON_KMS_SIGNING_ENABLED=true`, requires separate Owner/Sponsor key ARNs, checks KMS key type/usage/algorithm, derives the public-key address and compares it to the configured existing TRON identity, validates txID against SHA-256(raw_data_hex), requests KMS ECDSA signing over the 32-byte digest, parses DER, normalizes low-S, and tests recovery IDs until the signature recovers to the configured TRON address. It returns a TRON 65-byte recoverable signature only after that check.

**This is not yet the complete KMS migration.** It is not called by Owner operation confirmation, TRӾ deployment, or Sponsor transaction submission. No KMS keys/credentials exist in production from this work. Existing browser-local signing remains active. Do not enable `TRON_KMS_SIGNING_ENABLED`.

The adapter currently depends on the existing frontend package's `ethers` dependency for public-key/signature recovery and the Resource API's new AWS SDK KMS dependency. Confirm CI resolves both dependencies in the Render build environment. Cryptographic KMS known-answer tests against a real test key, integration into every transaction path, and independent security review are still required.

Updated commits after the earlier runtime repair:
- KMS adapter: `ce3edf05a80b36a80e2d35511eb6618805f8f866`
- Resource API dependency/check: `735d02d4563562bfbd3d2882a44d5f08743c8486`
- KMS unit tests: `51c75d49891aa8892c6e48cbfc3d694e2cd71f53`
- distinct-key enforcement: `4f35a088c89e913ee9fffab3a0a48f82b144e6ce`
- distinct-key regression test: `558649ba3dbb1ea408a88ae54ad0682fc1426657`
- Resource API README status: `be9641dd66562c124fe8e42b54e043d0c7f595ff`

Before continuing, inspect the current branch head because additional documentation commits may have advanced it.


## 11. Focused exchange-workspace redesign changes (2026-11-28)

Direct commits on the existing production branch:
- `04a64ff4a67af8e4c37daae1e3b8150fa0201e6d` — Owner workspace now renders page-specific headings/descriptions and breadcrumbs; shared contract/fee configuration is progressively disclosed in a collapsible settings panel; local signer acceptance is limited to Deploy & Verify and Portfolio rather than repeated on every operation page.
- `bfbc3889dc77c23923fc6f290523019e75687952` — black/graphite and orange exchange visual layer for focused page headings, network status, compact advanced settings and responsive mobile layout.
- `4bddc328dcc50523447d9f365b19aca5e3650ec7` — removed duplicate Sponsor internal tab bar; added a compact Sponsor page context label and use the shared sidebar/mobile navigation.
- `02a4325e881614a51f3a76ee00612ba05dddc5d8` — Sponsor context visual styling.
- `74b093c35fb05586bc75d415869a49f264d78d96` — KMS signer now requires both Owner and Sponsor key ARNs and rejects a shared key.
- `d3fc29f1ca3dd6e611d4515469be91e1d9355934` — added regression coverage for missing and shared KMS key configuration.
- `f860905ffc8dbce5725b4929c90f3534a7d373f4` and `6808c7f897b8d20835507f3abc58bf2083212fce` — frontend tests updated to assert the new focused page structure and single shared Sponsor navigation.

The existing route IDs and existing operation handlers were preserved. This is an incremental visual/workspace refactor, not a complete page-by-page rebuild of every nested operation form. The shared Owner contract/fee configuration is now collapsed by default except on Deploy & Verify; operators can expand it where necessary.

The frontend CI run before the test expectation update failed because two tests asserted the removed generic Owner heading and duplicate Sponsor tab bar. Those assertions were updated to match the new UI. Verify the latest workflow after these commits before claiming the frontend build passes.

**Still not complete / not safe to release as final acceptance:**
- KMS signer remains a foundation only and is not wired into Owner confirm or Sponsor submit endpoints. Existing local vault signing remains the active path.
- KMS keys and Render workload identity have not been provisioned. Keep `TRON_KMS_SIGNING_ENABLED` unset/false.
- Owner Admin login still requires the independent local vault/device recovery path where the browser device key is absent or an old vault needs one-time migration. Sponsor vault recovery remains separate where needed.
- All Sponsor operations still use local Sponsor signing and existing Sponsor session semantics; a single Owner login does not magically remove the cryptographic Sponsor key boundary.
- The Sponsor page-specific content still needs a dedicated design pass beyond its duplicate-tab removal.
- Owner Withdraw currently contains both native TRX and official USDT subflows; they still need separate focused sub-pages without changing their underlying handlers.
- Full screenshot-driven desktop/mobile review and browser QA across every route remain outstanding.
- Production acceptance still requires all latest frontend/API CI, live service deployment checks, read-only Mainnet preflight, database durability/restore acceptance, and independent security review. No Mainnet transaction is to be initiated as a test.


## 12. Direct production-branch continuation — 2026-11-28

All changes below were committed directly to the existing branch `ui/modern-crypto-dashboard-theme`; no replacement branch or PR was created for this work.

### 12.1 Current UI implementation

- Owner mobile primary navigation now has five destinations in the requested order: Home, Deploy, Monitor, Assets, Profile. Sponsor mobile navigation remains its own Overview, Resources, Activity, and More pattern.
- Desktop sidebar continues to expose grouped existing Owner and Sponsor routes. The top workspace switch now uses compact Owner/Sponsor icon controls.
- Home now uses a compact AETHERIA overview launcher instead of rendering the entire monitoring dashboard as one long page. It presents status-backed launch cards for Multi-Hub Observability, Service Topology, MCP Execution Router, Live Infrastructure, Mainnet Connection, TRON Mainnet Resource Hub, Render Telemetry, External Uptime, Confirmed Chain Activity, and Function Return Bus. Selecting a card opens Live Monitor.
- Live Monitor now has nine focused section tabs and only renders the selected section: Service Topology, MCP Execution Router, Live Infrastructure, Mainnet Connection, TRON Mainnet Resource Hub, Render Telemetry, External Uptime, Confirmed Chain Activity, Function Return Bus. All telemetry continues to use the existing read-only Resource API and polling logic.
- Assets is now labelled as a distinct workspace. Its launcher opens the existing Deposits, Withdrawals, Credit History, Ownership Transfer and External Balance pages. Deposit history is rendered on its own route instead of occupying the Assets overview.
- Deploy & Verify now has shortcut cards to the existing Owner Issuance, External Credits, Batch Credits, Emergency Pause and Minting Authorization pages.
- Owner Admin authentication modal now uses the graphite/ember exchange visual language. The actual authentication/signing architecture has not been changed by styling.
- Native TRX and Official USDT withdrawals remain separate pages, with their existing transaction handlers and safety checks.
- Sponsor still uses its own independent workspace routes and only mounts the selected page. The existing Sponsor ledger and authorization checks are retained.

### 12.2 Sponsor rate-limit repair

- `SponsorWalletManager.jsx` now preserves HTTP 429/503 status and Retry-After metadata instead of replacing the error with a generic Error.
- Manual and automatic refresh attempts are paused for a bounded 15–300 second cooldown after 429/503, preventing refresh loops from amplifying provider rate limits.
- The current production-branch source already declares and initializes `ownerAdminCsrfToken` and `setOwnerAdminCsrfToken` in the Sponsor component. The previously reported undefined-setter diagnostic is not present in the current source. Confirm the deployed Render build is on the current branch commit before treating an old browser error as a current source defect.
- The old `Cannot access 'ln' before initialization` Sponsor diagnostic is not present as an `ln` binding in the current SponsorWalletManager source. Recheck the exact deployed bundle and browser console if it recurs.

### 12.3 Main asset valuation rule — preserve safety

- Native TRX, official USDT and TRӾ quantities remain separate.
- TRӾ has no verified market quote. Do not infer a TRӾ price from native TRX or display a synthetic combined USD total when TRӾ holdings are non-zero.
- The Assets UI may show verified reference valuations for native TRX and USDT, but must preserve the no-verified-TRӾ-quote disclosure.

### 12.4 Direct commits in this continuation

- `a45abddd66503689a46b0693729c0c6ac4faca2c` — add Owner Monitor and Profile routes and compact workspace switch.
- `0476bea73fc9b9edff9592687123bf652a6726c6` — five primary Owner mobile tabs.
- `41ff067c3e9204ad0f49b9c8c0c9ff42adf34633` — compact Home status launchers and nine focused Monitor tabs.
- `799487b66126c25f7bcbda766f25ae9e06d697a0`, `ef490c3db30c73aa8d0f41065dc079b316ea2310`, `fa22a5fad18a0c225d1395d322a8d13b8ce39889` — responsive overview and Monitor section styles/selector repairs.
- `9f91961cc330d111b7599deae351696dad7bcf51` — dedicated Deposits route.
- `d3a3d1e0c3c977986057a28c7bb66687ed3d2cae` — Assets shortcut launcher and route wiring.
- `de9138e1985f801dbf224747c8a8a2c57763c0c5` — responsive Assets shortcut styling.
- `d3e4730944bd1208337801d01563feff9f301e07` — Sponsor 429/503 cooldown implementation.
- `cc6488c4f6a083194ef87d2a0a46f80ca049242c`, `dd5a39ee685dc87a9949c5eeccb6c41d5a1d9e2a`, `2a07505e1400242b95309a61d0f3aea730d43b53`, `414a8f4dfc1337da3de07e8c29dbdcfd3c163052` — regression tests updated for the new navigation and focused workspaces.
- `c10584cd8776a2d384758ce45fb0352f9bf01d61` — fixed an Owner route conditional JSX build error found by CI.
- `6a0d93ccb03530edcf8da28d82d419465effa0c7`, `5b4fea77e94bb85b8953907ebb31bf6077fbe229` — Deploy & Verify shortcut cards and responsive styling.
- `020077151b93837a3a282b482a410df62dedeafb` — premium Owner Admin login styling.

### 12.5 CI observations

- A frontend build failure occurred after the first route refactor because of a missing JSX expression terminator in `App.jsx`; it was fixed in `c10584c`.
- A later frontend workflow completed successfully on `5b4fea7`; the run reported all 200 frontend tests passing and the production build succeeding.
- The latest commit at the time this section was written is `0200771`; its CI/frontend/uptime workflows must be checked again before claiming the latest source revision is green.
- No Mainnet transaction, deployment, withdrawal, staking, delegation, signing or broadcast was initiated by these changes.

### 12.6 Pull-request cleanup

- PR #314 (Owner Admin session error / Sponsor refresh throttling / premium exchange UI) was closed as superseded after its relevant Sponsor cooldown behavior and visual treatment were implemented directly on the production branch.
- PR #303 (older institutional-fintech workspace redesign) was closed as superseded by the newer direct exchange-style workspace work.
- Their head branches were not deleted: the available GitHub connection in this session exposes branch listing/creation and pull-request updates but no branch deletion operation. Do not claim those refs were deleted.
- Other open PRs were preserved pending individual source comparison. In particular, do not close/delete the Owner/Sponsor managed-identity migration, Owner database identity, Sponsor ledger bootstrap, Sponsor render-isolation, or proxy-aware rate-limit work without proving the changes are already incorporated.

## 13. Remaining six-stage production completion plan

### Stage 1 — Unified Owner Admin application authorization

Partly implemented: Owner login can establish paired Owner/Sponsor application sessions. Not complete: Sponsor workspace still retains separate vault lifecycle UI and local key unlock dependencies. The desired end state is one Owner Admin application session with role-scoped Owner/Sponsor permissions, no workspace re-login, and no separate wallet unlock when the managed signing service is fully provisioned.

### Stage 2 — Role-separated server-side signing

Not complete. `kms-tron-signer.mjs` exists and has DER parsing, low-S normalization, public-key/address verification, role-specific key ARN checks and signature-recovery validation. It is not wired into Owner operation confirmation, TRӾ deployment confirmation or Sponsor submit/broadcast. The current active paths remain local Owner/Sponsor vault signing.

Required before enabling KMS:
1. Provision two distinct AWS KMS asymmetric secp256k1 keys.
2. Import the existing Owner and Sponsor private-key material into their respective KMS keys so the existing TRON addresses are preserved; do not generate replacement keys.
3. Verify each KMS public key derives to the configured on-chain address.
4. Configure least-privilege Render workload identity/IAM, CloudTrail audit and role-specific environment configuration.
5. Integrate KMS signing into each operation after exact transaction review, explicit transaction-specific confirmation, fresh preflight and durable intent persistence.
6. Add cryptographic known-answer tests, signature-recovery tests, replay/idempotency tests and failure/reconciliation tests.
7. Keep `TRON_KMS_SIGNING_ENABLED` disabled until all gates pass. Do not fall back silently to a different wallet or key.

This cannot be honestly marked complete from source changes alone; the existing private key material, AWS account/KMS provisioning and Render IAM configuration are external prerequisites.

### Stage 3 — Complete exchange-style desktop/mobile redesign

Partly implemented: compact Home, five Owner mobile destinations, nine focused Monitor tabs, Assets launcher, Deploy shortcuts, separate Sponsor navigation and premium login styling. Remaining: full screenshot-driven review of every Owner and Sponsor page, consistent top bar/sidebar responsive states, tables/forms/detail panels, profile/security layout and page-specific mobile interaction testing.

### Stage 4 — Guided one-operation-at-a-time workflows

Partly implemented: existing TRX and USDT withdrawal pages are separate; deposit is separate; existing token operations are routed to their own pages; deployment has existing readiness/preflight/confirmation/verification gates. Remaining: present deployment as distinct Configure → Review → Preflight → Confirm → Execute → Verify screens, and apply the same staged layout to each existing Sponsor write operation without changing backend transaction semantics.

### Stage 5 — Browser QA and production deployment verification

Pending for the latest commit. Required: desktop and mobile browser tests, login/session restoration tests, Sponsor route crash regression tests, 429 cooldown tests, keyboard/focus tests, visual checks at common breakpoints, Render deploy commit verification and live read-only endpoint checks. Never use a Mainnet transaction as a smoke test.

### Stage 6 — Final acceptance and repository cleanup

Pending. Reconcile every open PR against the production branch before closing it; remove only proven duplicate/unneeded branches after confirming no PR depends on them and no unique unmerged work would be lost. The currently available GitHub integration cannot delete branch refs, so use GitHub UI or a separately authorized branch-delete tool for that operation. Retain security, dependency and recovery history. Complete final security review, DB backup/restore proof, Mainnet read-only readiness, contract verification and TRONSCAN checks.

**Acceptance rule:** Do not call the platform production-ready until Stages 1–6 are evidenced by code, passing tests, verified deployment, external key custody configuration, and browser acceptance. Keep Mainnet writes locked until the relevant deployment and operation gates pass.


### 12.7 Latest verification snapshot after documentation commit `915a3849`

- GitHub CI: **success** on `915a3849fc5087c35c21d1c8929491e54b384791`.
- Frontend build/tests and uptime probe: **success** on immediately preceding code commit `020077151b93837a3a282b482a410df62dedeafb`; frontend tests passed and production build completed.
- Uptime probe on `915a3849`: frontend HTTP 200; Resource API health HTTP 200; Owner resource read HTTP 200; TronScan HTTP 200; Sponsor readiness HTTP 200; owner/sponsor sign-only endpoints correctly returned unauthenticated HTTP 401; runtime, uptime history and Render metrics passed. One probe failed only because the Mainnet RPC provider-health endpoint returned HTTP 200 after 5,040 ms, exceeding the probe's latency threshold. Both Tatum and TronGrid reported the same block height. Treat this as a latency warning, not an RPC outage.
- Live Owner resource snapshot: Energy available 0; free Bandwidth 600; staked/delegated Bandwidth 0. Mainnet deployment remains blocked.
- Live Sponsor readiness: database and durable ledger checks passed, but wallet enrollment and both signer-acceptance checks were false; writes remain paused and transaction execution is unavailable/disabled. Do not enable Sponsor writes or Mainnet broadcast.
- Render deploy revision was not independently checked because the Render connection lists multiple workspaces and requires the user to confirm which workspace to inspect. Ask the user to confirm the production Tron Transfer workspace before reading deployment details.

### 12.8 Branch/PR cleanup status

- Closed as superseded: PR #314 and PR #303.
- Their branch refs remain in GitHub because this session's GitHub connector does not expose branch deletion. Do not state they were deleted.
- Other open PRs remain intentionally untouched pending per-PR reconciliation; do not mass-close dependency, security, managed-wallet identity or Sponsor ledger work without reviewing their diffs.


### 12.9 Final verification after the latest handoff update

- Latest handoff/documentation commit: `33b4269628bf11c4fab57101b91bdfe0467174f2`.
- GitHub CI: **success** on that exact commit.
- Production uptime probe: **success** on that exact commit.
- The prior single provider-health latency miss did not recur in the next scheduled probe. Continue monitoring the Mainnet provider-health endpoint; do not treat a transient latency pass as a permanent SLA.
- Frontend source code did not change after the frontend build/test success on `0200771`; subsequent commits in this sequence only updated handoff documentation.


## 14. Render production workspace verification — 2026-11-28

The user explicitly authorized inspection and use of **Sam's workspace** (`tea-d9q4rhtbedkc73b3dsfg`). The two production services were found in that workspace and inspected through Render.

### 14.1 Live services and deployed commit

| Service | Render ID | URL | Branch | Latest deploy |
|---|---|---|---|---|
| `tron-transfer` | `srv-dblmrad6e07s739cs2lg` | `https://tron-transfer.onrender.com` | `ui/modern-crypto-dashboard-theme` | `81064fe4ce3e83044c8acf91ababcf685b4925ac`, status `live` |
| `tron-transfer-resource-api` | `srv-dbrjpq56e07s73bueevg` | `https://tron-transfer-resource-api.onrender.com` | `ui/modern-crypto-dashboard-theme` | `81064fe4ce3e83044c8acf91ababcf685b4925ac`, status `live` |

Both services have automatic deploy enabled on commits. Both latest deployments completed successfully. The frontend is a Static Site publishing `Frontend-Tron-Transfer/dist`. The API is a Node web service in Singapore with `/health` as its configured health-check path.

### 14.2 Runtime and database observations

- No application-level error log entries were returned for the Resource API in the inspected interval `2026-11-28T02:38:00Z` to `02:48:31Z`.
- **Correction (2026-11-28): Tron Transfer uses Neon, not Render PostgreSQL, as its application database.** The earlier Render Postgres entries below are unrelated workspace resources and must not be treated as the active Tron Transfer database. Do not migrate Tron Transfer data to Render Postgres.
- Verified Neon organization: `Tron Transfer Resources` (`org-fancy-queen-75517323`).
- Verified Neon project: `Tron Transfer Resources Database` (`super-water-26874320`), AWS `us-east-2`, PostgreSQL 18.7.
- Verified protected Neon production branch: `production` (`br-proud-mud-bexgns9g`). It is ready and is not the Neon default branch. The separate default branch is `implementation-validation-2026-11-23` (`br-quiet-dust-bejcl1kt`); do not assume default means production.
- The production branch contains the Owner Admin schema migration ledger, deployment ledger, Owner operations, Sponsor operations/control, wallet accounts, wallet auth audit, recovery tokens, wallet sessions, and Neon Auth tables. Read-only checks returned 12 recorded schema migrations; current row counts were Owner operations 0, Sponsor operations 1, wallet accounts 2, wallet sessions 73.
- Neon read-only SQL successfully connected to the production branch as `neondb_owner`; current database reports `Tron Transfer Resource Database ` (trailing space), server version `18.7 (3190d2f)`. The hosted Render MCP's inability to query a Render Postgres instance is irrelevant to the app's Neon database connectivity.
- The Resource API source selects Sponsor DB URLs in this order: `SPONSOR_DATABASE_URL_POOLED`, `SPONSOR_DATABASE_URL`, `DATABASE_URL_POOLED`, `DATABASE_URL`, then `OWNER_ADMIN_DATABASE_URL`; Owner/Sponsor wallet-auth APIs use `OWNER_ADMIN_DATABASE_URL` first, falling back to the selected Sponsor DB URL. The code explicitly identifies `.neon.tech` hosts as Neon and prefers the pinned direct Neon URL for wallet auth/migrations. Production Render environment values were not exposed or read during this check, so the exact runtime env-var value and branch target still require a safe fingerprint comparison (never print the URL/password).
- The latest API runtime error query was empty. The historical log stream contains build/test output labelled at error level (including test assertions and an earlier Vite syntax failure); those are historical build logs, not current runtime exceptions. The current deployment is live.

### 14.3 Authentication and signer reality check

- `setOwnerAdminCsrfToken` is declared with `useState` in the current `SponsorWalletManager.jsx`, and its call sites are present. The previously reported undefined setter is not reproduced by the current production-branch source.
- The current `SponsorWalletManager.jsx` contains no `ln` identifier binding. GitHub's repository search for the exact `Cannot access 'ln' before initialization` diagnostic returned no matching source result. Treat that screenshot diagnostic as an old deployed bundle or an unresolved runtime/import dependency until reproduced against the latest live bundle; do not claim the root cause is fixed solely by source inspection.
- Current Owner and Sponsor authentication APIs issue role-scoped sessions, including a paired Sponsor session after Owner authentication. This is application-session pairing, not server-side transaction signing.
- `OwnerWalletAccess.jsx`, `SponsorWalletManager.jsx`, `trax-deployment-api.mjs`, and `sponsor-engine.mjs` still rely on separate encrypted local wallet vaults for transaction signing.
- `kms-tron-signer.mjs` is a tested helper but is not imported/wired into the Owner operation API, TRӾ deployment API or Sponsor engine. No KMS signing is enabled or claimed.
- The backend-managed wallet identity PR that proposed reading raw private keys from Render environment variables was explicitly not merged. Preserve the current no-server-plaintext-private-key design until the separate KMS custody architecture is implemented and externally provisioned.

### 14.4 Pull request cleanup completed

Closed after confirming that their relevant safe changes are already in the production branch, or that the proposal was superseded:

- #314 and #303 — older UI/Sponsor redesigns (closed in the previous continuation).
- #271 — wallet-auth database connection selection already incorporated.
- #248 — guarded Sponsor ledger bootstrap already incorporated.
- #244 — Sponsor render error boundary already incorporated.
- #240 — proxy-aware Sponsor rate limiting already incorporated; the newer Sponsor cooldown is also present.
- #261 — closed without merging the raw private-key-in-Render-env identity proposal; the production design target is distinct Owner/Sponsor KMS custody.

Other open PRs remain pending individual review. They include security, dependency, resource, and older product proposals; do not mass-close them without diff reconciliation.

### 14.5 External prerequisites still blocking final acceptance

1. Move the Sponsor ledger off the expiring Free Postgres plan to a durable, backed-up production plan; verify backups and perform a restore test. Do not delete or replace the current database before a migration/backup/restore plan is accepted.
2. Provide two separate AWS KMS secp256k1 signing keys and least-privilege Render-to-AWS identity. Verify public-key-derived TRON addresses against the existing Owner and Sponsor addresses before any signing integration.
3. Wire the KMS signer into Owner operations, TRӾ deployment and Sponsor operations with exact-intent checks, durable transaction IDs, explicit user confirmation, idempotency, signer/permission checks and solidified receipt reconciliation.
4. Complete migration away from local encrypted browser vaults only after both role-specific KMS paths are verified. Do not silently fall back to a local or alternate wallet after cutover.
5. Reproduce and test the old Sponsor `ln` TDZ diagnostic on the latest production bundle with browser console/source maps if it recurs.
6. Complete screenshot-based page-by-page desktop/mobile acceptance for every Owner and Sponsor route, including operation review/preflight/confirm/execute/verify states.
7. Verify the live production database connection, backup/restore, session revocation, and KMS acceptance from the Resource API runtime. The hosted MCP's database network restriction prevents direct SQL inspection from this session.
8. Reconcile remaining open PRs and delete obsolete branch refs only after proving no unique commits are lost. The current GitHub tool set in this session has no branch-delete operation.

**Current release status:** frontend and Resource API are deployed and CI/uptime probes passed, but the app is **not yet final production-accepted for Mainnet writes**. Keep Sponsor writes, Owner operations and TRӾ deployment behind their existing readiness gates. No Mainnet transaction was signed or broadcast during this verification.


### 14.6 Latest post-cleanup verification — commit `1eae47ee`

- GitHub CI completed successfully on `1eae47ee0aa68d59901ff6cd6adca193684b7ed6`.
- Production uptime probe completed successfully on the same commit.
- Render frontend `tron-transfer` completed deploy `dep-dc54368jo6nc73cdcbdg` with status `live` on that commit.
- Render Resource API `tron-transfer-resource-api` completed deploy `dep-dc54368jo6nc73cdcahg` with status `live` on that commit.
- Both services remain on `ui/modern-crypto-dashboard-theme` with automatic deploy enabled.
- These checks verify the code revision and service availability, not KMS key provisioning, database backup/restore, browser visual acceptance, or permission to execute Mainnet transactions.


### 14.7 Neon database correction and live verification — 2026-11-28

This section supersedes any earlier handoff wording that described Render PostgreSQL as the Tron Transfer application database.

**Authoritative application database:** Neon project `super-water-26874320`, organization `org-fancy-queen-75517323`, protected branch `br-proud-mud-bexgns9g` named `production`. Region `aws-us-east-2`; PostgreSQL `18.7 (3190d2f)`. The production branch is ready. The Neon default branch is a separate implementation-validation branch and is not the production branch.

**Direct read-only Neon verification:** connected to the protected `production` branch successfully, queried database identity, listed the production tables, inspected migration table schema and read migration records and ledger row counts. Twelve migrations are recorded, including shared Owner/Sponsor session groups, Sponsor arbitrary TRX transfer, Owner native TRX withdrawal, signer acceptance audit, Owner USDT withdrawal, Sponsor operations ledger, wallet recovery and TRӾ deployment ledger.

Observed row counts at verification time: Owner operations 0; Sponsor operations 1; wallet accounts 2; wallet sessions 73. These are point-in-time observations, not a claim that every wallet or transaction workflow is accepted.

**Runtime configuration contract from source:**
- Sponsor DB selection checks `SPONSOR_DATABASE_URL_POOLED`, `SPONSOR_DATABASE_URL`, `DATABASE_URL_POOLED`, `DATABASE_URL`, then `OWNER_ADMIN_DATABASE_URL`.
- Owner and Sponsor wallet-auth DB selection prefers `OWNER_ADMIN_DATABASE_URL`, falling back to the Sponsor DB selector.
- Neon hostnames ending `.neon.tech` are explicitly identified as provider `neon`.
- The source prefers the pinned direct `OWNER_ADMIN_DATABASE_URL` for wallet-auth/migration identity verification and rejects Neon transaction-pooler URLs for migration execution.

**Remaining database acceptance work (Neon, not Render Postgres):**
1. In Render service environment configuration, confirm the effective `OWNER_ADMIN_DATABASE_URL` and Sponsor database URL point to the intended Neon project and protected `production` branch. Compare a one-way host/project/branch identity fingerprint only; never print or log credentials.
2. Confirm the deployed Resource API actually connects to that Neon production branch and passes the application's database identity check.
3. Verify Neon backup/PITR retention and complete a documented restore drill on a temporary Neon branch, then retain evidence. Existing Neon restore/acceptance branches and snapshots are present; their existence alone is not a fresh restore acceptance.
4. Keep all schema migrations on the existing guarded migration path: verified backup, successful restore test, pinned expected database identity fingerprint, explicit migration acknowledgement, ordered checksums and required-table/constraint checks.
5. Do not create a Render PostgreSQL replacement, move production records, change Neon branch routing, or delete existing Neon branches/snapshots as part of this correction.

No production schema or data was changed during this read-only verification.


## 2026-11-28 implementation continuation — exchange UI and runtime diagnostics

Production branch remains `ui/modern-crypto-dashboard-theme`. The following source changes were committed directly to this branch; no new branch or PR was created.

### Implemented in this pass

- Unified the Owner, Sponsor, and Mainnet observability surfaces on a graphite/black and warm-gold exchange theme. The affected stylesheets are `src/owner-admin-redesign.css`, `src/sponsor-wallet.css`, and `src/aetheria-mcp-mesh.css`.
- Kept the existing desktop sidebar, workspace switcher, top menu, and mobile bottom navigation. Owner mobile primary labels now read Home, Deploy & Verify, Live Monitor, Assets, and Profile.
- Added Owner native TRX and official USDT withdrawal stages: existing network/asset context, recipient address, amount, then the existing durable operation review and exact confirmation path.
- Added full-screen Owner withdrawal receipt detail views and Sponsor activity receipt views. Receipt status is displayed from recorded operation data; an unverified or pending operation is not represented as complete.
- Replaced the Sponsor write-operation browser confirmation dialogs with an in-app, full-screen approval surface for the three existing guarded stages: initial operation intent, exact unsigned transaction preparation, and exact local-signing approval. The local Sponsor signer and API persistence/broadcast gates remain unchanged.
- Added Owner and Sponsor render-boundary display for React component traces and JavaScript error stacks, including clearing stale diagnostics on retry.
- Enabled frontend production source maps to make the minified Sponsor runtime stack trace mappable to original source.
- Added regression coverage for Sponsor callback initialization order, Owner/Sponsor diagnostic traces, shared theme tokens, Owner route metadata, withdrawal stages/receipts, Sponsor receipt views, Sponsor approval stages, mobile navigation labels, and observability theme consistency.

### Deployment and automated verification at commit `2bbe2e6904cc0afb3ee2ef75e5094335a0d95c07`

- Frontend Render service `tron-transfer`: Live.
- Resource API Render service `tron-transfer-resource-api`: Live.
- Frontend workflow: Passed.
- Main CI: Passed, including security/dependency audit, regression tests, isolated PostgreSQL integration tests, Mainnet resource API read tests, frontend build, and contract compilation.
- Production uptime probe: Passed.

Both services use the existing repository and production branch. No production Neon schema or records were changed in this UI pass. Neon PostgreSQL remains the application database; Render PostgreSQL is not the application database.

### Sponsor `Cannot access 'ln' before initialization` status

The current `SponsorWalletManager.jsx` source initializes `recordSecurityEvent` before the paired Sponsor auto-restore effect and its dependency list. A scan of that component's hook dependency lists found no dependency referring to a later declaration. The exact production `ln` exception has **not** yet been reproduced from an authenticated browser stack, so it must not be reported as root-cause-fixed.

The Sponsor and Owner error boundaries now display both component and JavaScript stacks. Production source maps are enabled so the next captured stack can be mapped to its original source location. The service worker is network-only and does not cache application bundles.

### Still outstanding — do not mark complete

1. Reproduce the Sponsor TDZ exception using the captured production JavaScript stack and fix the exact mapped source defect.
2. Complete authenticated desktop and mobile browser acceptance across every Owner and Sponsor route, including navigation, form validation, review, cancellation, pending status, receipt and history interactions.
3. Finish page-by-page visual and interaction standardization for every existing section; this pass establishes the shared theme and updates the withdrawal and Sponsor approval/receipt flows, but is not a claim that every workflow is fully redesigned.
4. Complete the remaining supported write-operation guided screens where the existing operation contract supports them; do not invent unsupported memo fields or exchange functions. Current TRX/USDT withdrawal intents carry recipient and amount; they do not submit a transfer memo/note.
5. Complete managed-signing production acceptance. Current transaction signing remains on the independent local Owner/Sponsor encrypted vaults; no KMS/HSM managed signer was provisioned in this pass. Preserve separate role keys and explicit transaction-level approval.
6. Complete real-browser vault migration/restoration acceptance and production recovery/backup drills. Automated vault tests use isolated fixtures and do not migrate a user's browser vault.

No TRON Mainnet transaction, signing, broadcast, deployment, stake, delegation, withdrawal, or transfer was initiated during this pass.

## 11. November 28, 2026 — latest continuation work

Latest verified source revision before this handoff update:
- Branch: `ui/modern-crypto-dashboard-theme`
- Commit: `997ac9f424890e92f7c504aa6879b7eb9a021b8b`
- Repository: `MyTeleProject2026/trc20-usdt-token-cloner`

Direct commits added in this continuation:
- `35d55c0` — normalized remaining legacy Owner/Sponsor surfaces to graphite/gold using a final application-wide theme layer.
- `d9de028` — corrected Sponsor Activity's wallet-connection line so it reports the independent Sponsor role session only when the local Sponsor wallet is unlocked; it no longer displays a hard-coded authenticated claim while locked.
- `644732d` — added regression coverage for theme normalization and truthful Sponsor session status.
- `997ac9f` — corrected the new regression fixture to read its CSS file using Node's `readFile` API.

Validation on `997ac9f`:
- GitHub Main CI: completed successfully. Dependency audit, security/regression/isolated PostgreSQL integration tests, Resource API test suite, frontend build and contract compilation all passed.
- Frontend workflow: completed successfully; frontend regression suite and production build passed.
- Production uptime probe: completed successfully.
- Existing Render frontend service `srv-dblmrad6e07s739cs2lg`: Live on `997ac9f`.
- Existing Render Resource API service `srv-dbrjpq56e07s73bueevg`: Live on `997ac9f`.
- Render workspace: `Sam's workspace` (`tea-d9q4rhtbedkc73b3dsfg`).

Sponsor runtime exception status:
- The old reported `recordSecurityEvent` temporal-dead-zone explanation does not match the currently inspected source: the callback is declared before the paired Sponsor restore effect and its dependency array.
- The Sponsor error boundary now retains and displays both React component trace and JavaScript error stack; production source maps are enabled.
- No exact `ln` source location has yet been supplied or reproduced in a browser in this continuation. Do not claim the Sponsor crash is fixed until the captured stack is mapped or the failure is reproduced and corrected.
- No browser automation/browser session tool was available during this continuation. Manual authenticated desktop/mobile acceptance remains outstanding.

Latest UI refinements:
- Shared graphite/gold palette now overrides residual navy/blue legacy surfaces across sidebar, top bar, network badge, Owner and Sponsor cards, forms, tables, buttons, error diagnostics, mobile nav and mobile sheet.
- Owner/Sponsor feature routes and handlers were not changed by this CSS pass.
- Sponsor Activity now reports `Authenticated · independent Sponsor role session` only when a wallet is unlocked, otherwise `Not authenticated · wallet locked`.

Remaining completion gates:
1. Capture and map the actual Sponsor JavaScript stack for `Cannot access 'ln' before initialization`; fix the source-level cause and add a focused regression test.
2. Run authenticated browser acceptance through Owner and all Sponsor routes, including mobile navigation, session restore/expiry/revocation and operation review/receipt screens.
3. Complete page-by-page UI and interaction audit; verify every visible control has a real handler and accurate loading/error/empty states.
4. Finish the explicitly documented AWS KMS/HSM migration only after the user provisions/authorizes AWS account, region, workload identity and offline key import. Current signing remains independent browser-local Owner/Sponsor signing; do not represent managed signing as complete.
5. Verify any remaining production Neon migration/restore requirements read-only first; no production data or wallet keys were modified by this UI continuation.
6. Keep Mainnet writes behind existing preflight, durable-ledger and explicit transaction confirmation gates. No transaction was signed or broadcast during this continuation.

Continue directly on this same branch and the same two Render services. Do not create a branch or PR. Do not request wallet private keys, seed phrases, passwords or cloud credentials in chat.


## 2026-11-29 continuation — deployment repair and current acceptance state

Latest direct production-branch revision:
- Commit: `33fdf50ea15bbdc762890c340be600f450476127`
- Branch: `ui/modern-crypto-dashboard-theme`
- Both existing Render services use this same repository and branch.

### Build failure traced and repaired

The frontend deployment for `f5415c7d3dfe7607ba40e01a8c0e17a300ea5470` failed because regression tests still asserted the old Sponsor navigation/page identifiers. The current application source exposes Sponsor Home, Assets, Stake 2.0, Provide, and Activity, with four mobile primary destinations (Home, Stake 2.0, Provide, Assets) plus More. The stale test fixtures expected a three-tab Sponsor navigation and an obsolete `sponsor-overview` section ID.

Updated:
- `Frontend-Tron-Transfer/tests/sponsor-workspace-runtime.test.mjs`
- `Frontend-Tron-Transfer/tests/aetheria-mcp-mesh.test.mjs`
- `Frontend-Tron-Transfer/tests/trax-admin-navigation.test.mjs`

The updated route assertions now match the current route-conditioned Sponsor sections. The navigation fixtures assert the four current Sponsor primary destinations.

### Latest verification

- Frontend Render deployment: `live` on `33fdf50`.
- Resource API Render deployment: `live` on `33fdf50`.
- Frontend suite: 218 passed, 0 failed, 0 cancelled.
- Resource API suite: 300 passed, 0 failed, 1 skipped.
- Resource API `node --check` validation: build successful.
- No production Neon records or schema were changed.
- No Mainnet transaction was signed or broadcast.

### KMS status correction

The branch contains `resource-api/kms-tron-signer.mjs` and the AWS KMS SDK dependency. The adapter performs role-specific key configuration checks, public-key-to-TRON-address verification, DER ECDSA parsing, low-S normalization, recoverable-signature construction, and exact unsigned transaction ID/raw-data binding.

However, this adapter is not integrated into the active Owner/Sponsor transaction APIs: `server.js` has no KMS signer wiring, Owner operation API still requires a locally signed transaction, Sponsor engine still uses the local Sponsor signer, and `managed-wallet-identities.mjs` still reports `encrypted-local-owner-vault` / `encrypted-local-sponsor-vault`. No AWS KMS key ARNs or workload identity have been configured and `TRON_KMS_SIGNING_ENABLED` has not been enabled. Do not describe managed signing as implemented or production accepted.

### Remaining acceptance gates — still open

1. Sponsor temporal-dead-zone `ln` runtime error: exact source-level cause remains unproven. The user currently reports Sponsor pages are working. No authenticated browser stack/component trace has been provided, so do not invent a root cause.
2. Full route/component/action audit: static route and regression coverage is improved, but authenticated browser interaction coverage across every Owner/Sponsor action remains incomplete.
3. Full exchange-style UI: the final graphite/gold cascade and dedicated Sponsor routes are deployed, but page-by-page visual acceptance and remaining operation/detail layout refinement remain open.
4. Guided write flows: Owner native TRX/official USDT withdrawals have dedicated stages and receipt views; Sponsor writes have explicit in-app approval stages and receipts. Audit every other supported write operation individually; do not add unsupported memo fields or fake exchange features.
5. Desktop/mobile acceptance: automated tests/builds pass, but manual authenticated desktop and mobile browser acceptance has not been completed in this continuation.
6. Managed signing and production acceptance: KMS adapter exists but is not wired into the live operation paths; AWS identity, two imported existing keys, public-address equivalence, cryptographic known-answer acceptance, security review, and controlled cutover remain outstanding.

### Safety

No wallet identities or private key material were changed. No production database migration, TRON Mainnet signing, broadcast, deployment, stake, delegation, or withdrawal was initiated. Continue directly on the same production branch and existing two Render services. Never request wallet secrets or cloud credentials in chat.


## 2026-11-29 continuation update — route/operation contracts and KMS hardening

Latest verified source revision before this handoff update: `20d8e14281681f29ebc25bbe6f9195407829d0a9`.

### Direct source changes in this continuation

1. `Frontend-Tron-Transfer/resource-api/kms-tron-signer.mjs`
   - KMS role configuration now requires both configured existing Owner and Sponsor TRON address identities before either role can be configured.
   - Both address strings must pass the TRON Base58 address shape check.
   - Owner and Sponsor identities must be distinct regardless of which role is being configured.
   - Existing two distinct KMS ARN requirement remains.
   - The signing feature remains explicitly disabled unless `TRON_KMS_SIGNING_ENABLED=true`; no live key ARNs or AWS credentials were added.

2. `Frontend-Tron-Transfer/resource-api/tests/kms-tron-signer.test.mjs`
   - Added fail-closed tests for missing Owner identity, missing Sponsor identity, and identical Owner/Sponsor addresses.
   - Added a positive recoverable-signature test using an isolated deterministic test key and digest. It verifies the resulting 65-byte TRON signature recovers to the exact corresponding TRON address.
   - Render build logs confirmed the new KMS identity-isolation and signature-recovery tests passed.

3. `Frontend-Tron-Transfer/tests/owner-sponsor-acceptance-contract.test.mjs`
   - Added route coverage checks for all currently declared Owner and Sponsor pages.
   - Added Owner workflow checks for durable operation preparation, exact confirmation phrase + intent hash, confirmation claim, fresh Mainnet preflight, signer verification, durable ledger lifecycle, and solidified transaction reconciliation.
   - Added Sponsor workflow checks for prepared/reserved operation state, explicit confirmation, pause guard, signed-payload persistence before broadcast, and solidified verification.
   - Added final-theme load-order, responsive-surface and reduced-motion checks.
   - Render frontend build logs confirmed these new tests passed.

### Deployment verification for source revision `20d8e14281681f29ebc25bbe6f9195407829d0a9`

- Owner Admin frontend Render deployment: `live` (deployment `dep-dc5k260473hc73arr25g`).
- Resource API Render deployment: `live` (deployment `dep-dc5k260473hc73arr190`).
- Frontend build logs: 218 tests passed, 0 failed; Vite production build completed and site was reported live.
- The new Owner/Sponsor route and write-operation contract tests passed.
- Resource API build logs show all six KMS adapter tests, including the new exact-address recovery test, passed; `npm run check` completed and Render reported Build successful.

### Acceptance status must remain truthful

The code and deployment work above is not equivalent to completing all six production acceptance gates.

- Exact Sponsor `ln` runtime exception: still not reproduced. User reports Sponsor currently works. No authenticated failing stack has been observed, so no root cause is asserted.
- Full route/component/action audit: static route and operation contract checks added; full authenticated interaction audit across every button/action remains outstanding.
- Complete exchange-style visual redesign: final graphite/gold layer is deployed and tested for load order/responsive coverage, but visual pixel review and full replacement of all legacy component styling are not accepted as complete.
- Guided write workflows: Owner and Sponsor write paths have existing explicit confirmation and durable receipt/reconciliation controls, and are now guarded by acceptance contract tests. Each individual supported write type still needs authenticated end-to-end browser acceptance.
- Desktop/mobile browser acceptance: not performed in an authenticated browser in this continuation. Automated source/build tests are not a substitute.
- Managed signing/production acceptance: KMS adapter is hardened and tested but remains disconnected from Owner/Sponsor transaction routes. Active routes still use local-vault/client signing. No AWS KMS keys have been imported, no Render workload identity/IAM permissions configured, and no production KMS cutover approved.

### External prerequisites for the remaining production gates

- KMS migration requires a secure offline process controlled by the wallet/key custodian to import the exact existing Owner and Sponsor secp256k1 keys into separate AWS KMS keys, then verify public-key/address equivalence. Never paste keys or AWS credentials into ChatGPT, GitHub, source code or Render build logs.
- Production KMS integration must be implemented behind a default-off server-side gate and accepted with the existing transaction ledgers, pause checks, idempotency, exact confirmation and solidified receipt reconciliation preserved. Do not turn on the KMS feature flag merely because the adapter tests pass.
- Browser acceptance requires an authenticated test operator session and an actual desktop/mobile browser session. No authenticated browser session was available to this continuation.

No Neon production records, wallet key material, TRӾ contract state, or TRON Mainnet transaction state were changed by this continuation.


## 2026-11-29 continuation — direct Render API endpoint configuration

The existing Render frontend static site and Resource API service were inspected directly in the existing workspace. Both services remain attached to the existing repository and production branch; no replacement service, database, repository or branch was created.

### Direct configuration change

The frontend static site now has both public build-time Resource API endpoint overrides set to the existing Resource API origin:

- `VITE_RESOURCE_API_URL=https://tron-transfer-resource-api.onrender.com`
- `VITE_RESOURCE_API_BASE_URL=https://tron-transfer-resource-api.onrender.com`

Reason: the AETHERIA monitoring component reads `VITE_RESOURCE_API_URL`, while the TRӾ Mainnet helper reads `VITE_RESOURCE_API_BASE_URL`. Both now resolve to the same existing Resource API service. The Render update used merge semantics; it did not replace or expose other environment settings. The frontend rebuilt and Render reported the environment-update deployment Live at `dep-dc5kafui0phs73e2uin0`. Its build log reported 223 frontend tests passed, 0 failed, followed by a successful Vite production build and the static site live message.

The Resource API already allows the exact frontend origin `https://tron-transfer.onrender.com` in its CORS origin set. No new API CORS origin or broad wildcard was added. No backend environment variables or secret values were changed.

### Six-stage tracker after this configuration pass

1. **Sponsor `ln` runtime exception — OPEN / not reproduced.** The current Sponsor component source has the previously missing `ownerAdminCsrfToken` state setter. The distinct `Cannot access 'ln' before initialization` failure still has no captured authenticated browser stack in this continuation. Do not infer that the earlier missing-setter fix proves the separate TDZ exception was fixed.
2. **Owner/Sponsor route, component and action audit — PARTIAL.** Static route and operation contract tests pass, but authenticated action-by-action browser audit remains outstanding.
3. **Exchange-style frontend redesign — PARTIAL.** The graphite/gold responsive design layer and workspace navigation are deployed; full page-by-page visual review and removal/consolidation of remaining legacy styling are not accepted as complete.
4. **Guided workflow for every supported write operation — PARTIAL.** Existing Owner/Sponsor confirmation and durable-ledger controls plus dedicated withdrawal/receipt surfaces are covered by static tests. Each supported operation still needs authenticated end-to-end browser acceptance.
5. **Desktop/mobile browser acceptance — OPEN.** Automated frontend tests/build and Render deployment are not substitutes for real authenticated desktop/mobile browser sessions. No browser automation session was available in this pass.
6. **Managed signing and production acceptance — OPEN.** The KMS adapter remains disconnected from the active Owner/Sponsor operation APIs. No AWS KMS key material, key ARNs, workload identity or IAM permissions were configured. Existing local-vault signing remains active; the KMS feature remains default-off. Do not request private keys, mnemonics, passwords or cloud credentials through chat.

### Safety and deployment notes

- Both existing Render services were already Live on commit `e59e50cebfaa3ba213a62be4428da378ab8d5062`; the frontend environment-update deployment is also Live.
- The Resource API CORS allowlist and existing service URL are already aligned with the frontend origin.
- The frontend build emitted a large-chunk advisory; the build itself succeeded. Code splitting remains a separate performance improvement, not a deployment blocker.
- No Neon production data/schema, TRӾ contract state, Owner/Sponsor wallet identity, key material or TRON Mainnet transaction state was changed.
- No Mainnet transaction was signed or broadcast.


## 2026-11-29 continuation — gated KMS integration wired into Owner and Sponsor flows

Latest implementation revision before this handoff note: `9dd4258dce12b61186e1866e9b00d1d035c27f6d`.

### Implemented in the existing production branch

1. `resource-api/server.js`
   - Instantiates the KMS adapter lazily only when `TRON_KMS_SIGNING_ENABLED=true`.
   - Uses AWS SDK default credential resolution; no AWS credentials or private keys are accepted in HTTP payloads.
   - Injects the same adapter into Owner operation and Sponsor resource APIs.

2. `resource-api/owner-operation-api.mjs`
   - Adds a KMS server-signing branch to the existing Owner operation confirmation endpoint.
   - KMS is selected only when the explicit feature flag is true, the adapter exists, and both Owner/Sponsor KMS identities pass configuration validation.
   - With KMS enabled but unavailable/misconfigured, confirmation returns a fail-closed service error; it does not fall back to a client-supplied signature.
   - The existing Owner intent hash, exact confirmation phrase, atomic confirmation claim, fresh Mainnet preflight, recovered-address/permission verification, durable signed payload journal, one broadcast attempt and solidified receipt reconciliation remain in the existing sequence.

3. `resource-api/sponsor-api.mjs`
   - Adds the corresponding KMS branch to Sponsor operation submission.
   - It still requires the Sponsor-authenticated operation reference, an existing prepared transaction, Sponsor ledger durability, current database identity, the write-control row lock/pause check, the existing engine submit protocol, signed-payload persistence before broadcast and solidified reconciliation.
   - KMS-enabled submission without a configured signer is rejected; no client-signing fallback is allowed.

4. `src/TRXMainnetPanel.jsx` and `src/SponsorWalletManager.jsx`
   - Owner confirmation re-reads the durable operation and signing mode immediately before approval. It requests a local signature only in client-local mode; KMS mode sends the same explicit approval without a client-signed transaction.
   - Sponsor refreshes server signing status before the final approval prompt and clearly distinguishes local signing from server-side Sponsor KMS signing. It sends a client signature only in client-local mode.
   - Existing wallet session authentication and operation-specific confirmation remain in place.

5. `resource-api/kms-tron-signer.mjs`
   - Validates both distinct TRON wallet addresses, both distinct key ARNs, and now requires both key ARNs to be in the same AWS Region.
   - If no explicit `AWS_REGION`/`AWS_DEFAULT_REGION` is supplied, the adapter derives its SDK Region from the configured KMS ARN.
   - Checks the KMS key's `ECC_SECG_P256K1` spec, `SIGN_VERIFY` usage and `ECDSA_SHA_256` algorithm; obtains the public key and independently derives its TRON address before signing.
   - Recomputes the transaction ID from the exact `raw_data_hex`, signs that digest, parses the DER ECDSA signature, recovers the TRON signer address, and rejects a mismatch before returning a signed transaction.

6. Tests
   - Added Owner and Sponsor API tests for KMS signing, fail-closed behavior, and durable signed-payload persistence before broadcast.
   - Added an adapter cryptographic test with isolated test keys for both roles and exact digest/address verification.
   - Added same-Region validation coverage. These are test keys only; they are not production wallet material.

### AWS KMS key-import facts and required secure provisioning

AWS documentation confirms that asymmetric key material can be imported into AWS KMS, including `ECC_SECG_P256K1` (secp256k1). Imported asymmetric key material must be supplied in a compatible RFC 5915 / PKCS#8 DER representation. Create each KMS key with `Origin=EXTERNAL`, `KeySpec=ECC_SECG_P256K1`, `KeyUsage=SIGN_VERIFY`, and `SigningAlgorithms=[ECDSA_SHA_256]`. Owner and Sponsor require two separate keys in the same AWS Region. The KMS adapter verifies that the imported public key derives to the already-configured wallet address before it will sign.

This is an offline key-custodian operation, not a chat operation. Export/convert the existing Owner and Sponsor private keys only within the custodian-controlled secure environment; wrap each key using the KMS import token/public key; import the wrapped material; retain an independently protected recovery copy under the custodian's key-management policy; and compare each KMS public-key-derived TRON address against the existing wallet address before permitting any signing. Do not put plaintext key material, import tokens, wrapping files, AWS credentials, passwords or mnemonics in GitHub, Render logs, tickets, or ChatGPT.

The Resource API uses the AWS SDK default credential provider chain. Production IAM must grant only `kms:GetPublicKey` and `kms:Sign` against the two exact key ARNs, and the deployed workload must receive those permissions through an approved secure AWS credential mechanism. No IAM policy, role trust, access key, key ARN, or imported key material was provisioned by this code-only continuation.

### Deployment and acceptance state

- The API integration and UI integration are committed on the existing branch; no new repository, branch, service or database was created.
- Render's preceding integration build reported **307 tests passed, 0 failed, 1 skipped**; the frontend build reported **223 tests passed, 0 failed**. Those logs include the Owner KMS confirmation test, Sponsor KMS submit/persist-before-broadcast test, and exact KMS digest/public-address test.
- The latest follow-up source revision adds strict same-Region KMS validation and its regression test; its new deployments must be checked separately before treating that revision as deployed.
- `TRON_KMS_SIGNING_ENABLED` remains off/unset. No production KMS call, Mainnet signature, broadcast, wallet import, database migration, or wallet identity change was performed.

### Six-stage tracker after this implementation

1. **Sponsor `ln` runtime exception — OPEN / not reproduced.** Exact authenticated browser stack remains unavailable.
2. **Owner/Sponsor route/component/action audit — PARTIAL.** Static contracts and operation-level API tests are expanded; authenticated browser action audit is still required.
3. **Exchange-style frontend redesign — PARTIAL.** Existing deployed theme and navigation remain; full page-by-page visual acceptance is outstanding.
4. **Guided write workflows — PARTIAL.** KMS-aware Owner/Sponsor confirmation modes are implemented; each supported write type still needs authenticated end-to-end acceptance.
5. **Desktop/mobile browser acceptance — OPEN.** Automated build/tests are not browser acceptance.
6. **Managed signing/production acceptance — IMPLEMENTATION PARTIAL; ACTIVATION BLOCKED.** Adapter is now wired into Owner and Sponsor operation paths and covered by injected-signer tests. Production still requires secure import of the two exact existing wallet keys, independent address verification, AWS workload credentials and least-privilege IAM, real KMS signing known-answer acceptance, security review, and controlled activation. Keep the feature flag off until all of those gates pass.

No production wallet keys, database records/schema, TRӾ contract state, or TRON Mainnet transaction state were changed.
