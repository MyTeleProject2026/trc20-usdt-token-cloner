import { createHash, timingSafeEqual, randomBytes, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import pg from 'pg'
import { walletAuthDatabaseConnectionString } from './sponsor-api.mjs'
import { normalizePostgresTlsMode } from './scripts/sponsor-ledger-database-identity.mjs'
import { createManagedWalletIdentityReport } from './managed-wallet-identities.mjs'
import {
  hashWalletPassword, verifyWalletPassword, validateWalletPassword,
  createWalletSessionSecrets, hashWalletSessionToken,
} from './managed-wallet-auth-crypto.mjs'

const { Pool } = pg
const SESSION_MS = 8 * 60 * 60 * 1000
const COOKIE = 'tron_owner_session'
const CSRF_COOKIE = 'tron_owner_csrf'

function digest(value) { return createHash('sha256').update(value).digest('hex') }
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const x = Buffer.from(a); const y = Buffer.from(b)
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}
function cookieValue(req, name) {
  const header = String(req.headers.cookie || '')
  const item = header.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))
  return item ? decodeURIComponent(item.slice(name.length + 1)) : ''
}
async function body(req) {
  const chunks = []; let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw Object.assign(new Error('request-too-large'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    return parsed
  } catch { throw Object.assign(new Error('invalid-json'), { status: 400 }) }
}
function setSessionCookies(res, token, csrf, sponsorToken = '', sponsorCsrf = '') {
  const cookies = [
    COOKIE + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=28800',
    CSRF_COOKIE + '=' + encodeURIComponent(csrf) + '; Path=/; Secure; SameSite=None; Max-Age=28800',
  ]
  if (sponsorCsrf) cookies.push(
    'tron_sponsor_session=' + encodeURIComponent(sponsorToken) + '; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=28800',
    'tron_sponsor_csrf=' + encodeURIComponent(sponsorCsrf) + '; Path=/; Secure; SameSite=None; Max-Age=28800',
  )
  res.setHeader('set-cookie', cookies)
}
function clearSessionCookies(res) {
  res.setHeader('set-cookie', [
    COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0',
    CSRF_COOKIE + '=; Path=/; Secure; SameSite=None; Max-Age=0',
    'tron_sponsor_session=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0',
    'tron_sponsor_csrf=; Path=/; Secure; SameSite=None; Max-Age=0',
  ])
}

function createLoginRateLimiter({ limit = 10, windowMs = 15 * 60_000, maxBuckets = 5000 } = {}) {
  const buckets = new Map()
  return req => {
    const forwarded = typeof req.headers?.['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'].trim() : ''
    const remote = typeof req.socket?.remoteAddress === 'string' ? req.socket.remoteAddress : ''
    const ip = isIP(forwarded) ? forwarded : (isIP(remote) ? remote : 'unknown')
    const now = Date.now()
    let bucket = buckets.get(ip)
    if (!bucket || now - bucket.startedAt >= windowMs) {
      if (buckets.size >= maxBuckets) {
        for (const [key, value] of buckets) if (now - value.startedAt >= windowMs) buckets.delete(key)
        if (buckets.size >= maxBuckets && !buckets.has(ip)) return false
      }
      bucket = { startedAt: now, count: 0 }
      buckets.set(ip, bucket)
    }
    if (bucket.count >= limit) return false
    bucket.count += 1
    return true
  }
}

export function createOwnerWalletAuthApi({ env = process.env, database, send, allowedOrigins = ['https://tron-transfer.onrender.com', 'http://localhost:5173', 'http://127.0.0.1:5173'], identityReport }) {
  let pool = database || null
  function getPool() {
    if (pool) return pool
    const connection = walletAuthDatabaseConnectionString(env)
    if (!connection) return null
    pool = new Pool({ connectionString: normalizePostgresTlsMode(connection), connectionTimeoutMillis: 8000, query_timeout: 8000, statement_timeout: 7000, idleTimeoutMillis: 30000, max: 3, application_name: 'tron-transfer-wallet-auth' })
    pool.on('error', error => process.stderr.write('Owner wallet auth database error: ' + String(error?.code || 'unknown') + '\\n'))
    return pool
  }
  const identity = () => identityReport || createManagedWalletIdentityReport({ env })
  const allowLoginAttempt = createLoginRateLimiter()
  const allowRecoveryAttempt = createLoginRateLimiter({ limit: 3 })
  async function audit(db, type, outcome, metadata = {}) {
    await db.query('INSERT INTO public.tron_transfer_wallet_auth_audit (wallet_role,event_type,outcome,metadata) VALUES ($1,$2,$3,$4::jsonb)', ['owner', type, outcome, JSON.stringify(metadata)])
  }
  async function issueSession(db, res, passwordVerifier = null) {
    const secret = createWalletSessionSecrets()
    const sponsorSecret = createWalletSessionSecrets()
    const sessionGroupId = randomUUID()
    const client = typeof db.connect === 'function' ? await db.connect() : db
    const ownsClient = client !== db
    let sponsorAuthorized = false
    let sponsorAddress = ''
    try {
      await client.query('BEGIN')
      await client.query('INSERT INTO public.tron_transfer_wallet_sessions (wallet_role,token_hash,csrf_hash,session_group_id,expires_at) VALUES ($1,$2,$3,$4,now()+interval \'8 hours\')', ['owner', secret.tokenHash, secret.csrfHash, sessionGroupId])
      const report = identity()
      if (report?.identitiesDistinct && report?.sponsor?.ready
        && report?.owner?.ready && report.sponsor.address !== report.owner.address) {
        const sponsorResult = await client.query("SELECT wallet_address FROM public.tron_transfer_wallet_accounts WHERE wallet_role='sponsor' AND enabled=true")
        sponsorAddress = String(sponsorResult.rows?.[0]?.wallet_address || '')
        sponsorAuthorized = Boolean(sponsorAddress && sponsorAddress === report.sponsor.address)
      }
      if (sponsorAuthorized) {
        const sponsorPasswordHash = passwordVerifier?.password_hash || passwordVerifier?.passwordHash
        const sponsorPasswordSalt = passwordVerifier?.password_salt || passwordVerifier?.passwordSalt
        const sponsorPasswordAlgorithm = passwordVerifier?.password_algorithm || passwordVerifier?.passwordAlgorithm || 'scrypt'
        const sponsorPasswordParams = passwordVerifier?.password_params || passwordVerifier?.passwordParams || {}
        if (sponsorPasswordHash && sponsorPasswordSalt) {
          await client.query("UPDATE public.tron_transfer_wallet_accounts SET password_hash=$1,password_salt=$2,password_algorithm=$3,password_params=$4::jsonb,failed_attempts=0,locked_until=NULL,password_changed_at=now(),updated_at=now() WHERE wallet_role='sponsor' AND enabled=true", [
            sponsorPasswordHash, sponsorPasswordSalt, sponsorPasswordAlgorithm,
            JSON.stringify(sponsorPasswordParams),
          ])
        }
        await client.query('INSERT INTO public.tron_transfer_wallet_sessions (wallet_role,token_hash,csrf_hash,session_group_id,expires_at) VALUES ($1,$2,$3,$4,now()+interval \'8 hours\')', ['sponsor', sponsorSecret.tokenHash, sponsorSecret.csrfHash, sessionGroupId])
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      if (ownsClient) client.release()
    }
    setSessionCookies(res, secret.sessionToken, secret.csrfToken, sponsorAuthorized ? sponsorSecret.sessionToken : '', sponsorAuthorized ? sponsorSecret.csrfToken : '')
    return { csrfToken: secret.csrfToken, sponsorAuthorized, expiresInSeconds: SESSION_MS / 1000 }
  }
  async function authenticate(req, db, requireCsrf = false) {
    const token = cookieValue(req, COOKIE)
    const tokenHash = hashWalletSessionToken(token)
    if (!tokenHash) return null
    const result = await db.query(`SELECT s.session_id,s.csrf_hash,s.session_group_id,a.wallet_address
      FROM public.tron_transfer_wallet_sessions s
      JOIN public.tron_transfer_wallet_accounts a USING(wallet_role)
      WHERE s.wallet_role='owner' AND s.token_hash=$1 AND s.revoked_at IS NULL
        AND s.expires_at>now() AND a.enabled=true`, [tokenHash])
    const session = result.rows[0]
    if (!session) return null
    if (requireCsrf) {
      const csrf = req.headers['x-owner-csrf-token'] || req.headers['x-csrf-token']
      if (!safeEqual(digest(String(csrf || '')), session.csrf_hash)
        || !allowedOrigins.includes(String(req.headers.origin || ''))) return null
    }
    await db.query('UPDATE public.tron_transfer_wallet_sessions SET last_seen_at=now() WHERE session_id=$1', [session.session_id])
    return { address: session.wallet_address, sessionId: session.session_id, csrfHash: session.csrf_hash, tokenHash, sessionGroupId: session.session_group_id || null }
  }

  return {
    // Persist only the public identity and session metadata for a successful
    // sign-only check. Never store the message, signature, nonce, or key material.
    async recordSignerAcceptance({ address, sessionId, verifiedAt, source = 'local-wallet-signature', verificationType = 'local-wallet-sign-message', signatureRecoveryVerified = false, signingTestDigest = '' }) {
      const db = getPool()
      if (!db || !address || sessionId == null) return false
      await audit(db, 'signer_acceptance_verified', 'success', {
        address: String(address),
        sessionId: String(sessionId),
        verifiedAt: String(verifiedAt || new Date().toISOString()),
        source: String(source || 'local-wallet-signature').slice(0, 64),
        verificationType: String(verificationType || 'local-wallet-sign-message').slice(0, 80),
        signatureRecoveryVerified: signatureRecoveryVerified === true,
        signingTestDigest: /^[0-9a-f]{64}$/i.test(String(signingTestDigest || '')) ? String(signingTestDigest).toLowerCase() : null,
      })
      return true
    },
    // Internal in-process verifier for Owner transaction routes. Session tokens
    // remain in HttpOnly cookies; callers receive only the enrolled address and
    // session identifier after optional CSRF/Origin validation.
    async authenticateRequest(req, { requireCsrf = false } = {}) {
      const db = getPool()
      if (!db) return null
      return authenticate(req, db, requireCsrf)
    },
    async handle(req, res, url, origin) {
      if (url.pathname !== '/api/wallet-auth/owner' && !url.pathname.startsWith('/api/wallet-auth/owner/')) return false
      const db = getPool()
      if (!db) { send(res, 503, { success: false, error: 'WALLET_AUTH_DATABASE_UNAVAILABLE' }, origin); return true }
      try {
        if (url.pathname === '/api/wallet-auth/owner/status' && req.method === 'GET') {
          const result = await db.query("SELECT wallet_address FROM public.tron_transfer_wallet_accounts WHERE wallet_role='owner' AND enabled=true")
          const enrolledAddress = String(result.rows[0]?.wallet_address || '')
          const configuredOwnerAddress = String(identity()?.owner?.address || env.TRON_OWNER_ADDRESS || env.TRON_OWNER_WALLET_ADDRESS || '')
          const identityMatches = Boolean(configuredOwnerAddress && (!enrolledAddress || enrolledAddress === configuredOwnerAddress))
          send(res, 200, {
            success: true,
            enrolled: Boolean(enrolledAddress),
            ownerAddress: configuredOwnerAddress || null,
            identityMatches,
            network: 'TRON Mainnet',
          }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/enroll' && req.method === 'POST') {
          const input = await body(req)
          const bootstrap = String(env.TRON_OWNER_ENROLLMENT_TOKEN || '')
          const presented = String(req.headers['x-owner-enrollment-token'] || '')
          const initialPassword = String(env.TRON_OWNER_INITIAL_PASSWORD || '')
          const initialPasswordValid = initialPassword.length >= 12 && safeEqual(initialPassword, String(input.currentPassword || ''))
          const tokenValid = bootstrap.length >= 32 && safeEqual(bootstrap, presented)
          if (!initialPasswordValid && !tokenValid) {
            await audit(db, 'enrollment_rejected', 'denied')
            send(res, 403, { success: false, error: 'OWNER_ENROLLMENT_NOT_AUTHORIZED' }, origin); return true
          }
          const report = identity()
          if (!report.owner.ready || !report.sponsor.ready || !report.identitiesDistinct) { send(res, 503, { success: false, error: 'OWNER_SPONSOR_IDENTITY_SEPARATION_REQUIRED' }, origin); return true }
          if (!validateWalletPassword(input.password)) { send(res, 400, { success: false, error: 'PASSWORD_POLICY_FAILED', minimumLength: 8 }, origin); return true }
          const verifier = await hashWalletPassword(input.password)
          const client = await db.connect()
          try {
            await client.query('BEGIN')
            const existing = await client.query("SELECT 1 FROM public.tron_transfer_wallet_accounts WHERE wallet_role='owner' FOR UPDATE")
            if (existing.rowCount) {
              await client.query('ROLLBACK')
              await audit(db, 'enrollment_rejected', 'denied', { reason: 'already-enrolled' })
              send(res, 409, { success: false, error: 'OWNER_ALREADY_ENROLLED' }, origin); return true
            }
            await client.query(`INSERT INTO public.tron_transfer_wallet_accounts
              (wallet_role,wallet_address,password_hash,password_salt,password_algorithm,password_params)
              VALUES ('owner',$1,$2,$3,'scrypt',$4::jsonb)`, [report.owner.address, verifier.passwordHash, verifier.passwordSalt, JSON.stringify(verifier.passwordParams)])
            await client.query('COMMIT')
          } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
          await audit(db, 'enrollment_succeeded', 'success')
          const session = await issueSession(db, res, verifier)
          send(res, 201, { success: true, enrolled: true, role: 'owner', address: report.owner.address, session }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/login' && req.method === 'POST') {
          if (!allowLoginAttempt(req)) { send(res, 429, { success: false, error: 'LOGIN_RATE_LIMITED', retryAfterSeconds: 900 }, origin); return true }
          const input = await body(req)
          const configuredEmail = 'trontokenstudio@admin.com'
          const presentedEmail = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
          if (!presentedEmail || presentedEmail !== configuredEmail) {
            await audit(db, 'login_failed', 'denied', { reason: 'email-mismatch' })
            send(res, 401, { success: false, error: 'INVALID_CREDENTIALS_OR_LOCKED' }, origin); return true
          }
          const result = await db.query("SELECT * FROM public.tron_transfer_wallet_accounts WHERE wallet_role='owner' AND enabled=true")
          const account = result.rows[0]
          if (!account || (account.locked_until && Date.parse(account.locked_until) > Date.now())) {
            send(res, 401, { success: false, error: 'INVALID_CREDENTIALS_OR_LOCKED' }, origin); return true
          }
          const valid = await verifyWalletPassword(input.password, {
            passwordHash: account.password_hash, passwordSalt: account.password_salt,
            passwordAlgorithm: account.password_algorithm, passwordParams: account.password_params,
          })
          if (!valid) {
            const failed = await db.query(`UPDATE public.tron_transfer_wallet_accounts
              SET failed_attempts=failed_attempts+1,
                locked_until=CASE WHEN failed_attempts+1>=5 THEN now()+interval '15 minutes' ELSE locked_until END,
                updated_at=now() WHERE wallet_role='owner' RETURNING failed_attempts`)
            await audit(db, 'login_failed', 'denied')
            if (failed.rows[0]?.failed_attempts >= 5) await audit(db, 'account_locked', 'denied')
            send(res, 401, { success: false, error: 'INVALID_CREDENTIALS_OR_LOCKED' }, origin); return true
          }
          await db.query("UPDATE public.tron_transfer_wallet_accounts SET failed_attempts=0,locked_until=NULL,last_authenticated_at=now(),updated_at=now() WHERE wallet_role='owner'")
          await db.query("UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now() WHERE wallet_role IN ('owner','sponsor') AND revoked_at IS NULL")
          const session = await issueSession(db, res, account)
          await audit(db, 'login_succeeded', 'success')
          send(res, 200, { success: true, role: 'owner', address: account.wallet_address, session }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/session' && req.method === 'GET') {
          const session = await authenticate(req, db)
          if (!session) { send(res, 401, { success: false, error: 'SESSION_REQUIRED' }, origin); return true }
          // Reuse the current readable CSRF proof when it still matches the session;
          // issue a new proof only when the browser cookie is missing or stale.
          const existingCsrf = cookieValue(req, CSRF_COOKIE)
          const csrfMatches = existingCsrf && safeEqual(digest(existingCsrf), session.csrfHash)
          const csrfToken = csrfMatches ? existingCsrf : randomBytes(32).toString('base64url')
          if (!csrfMatches) await db.query('UPDATE public.tron_transfer_wallet_sessions SET csrf_hash=$2 WHERE session_id=$1', [session.sessionId, digest(csrfToken)])
          res.setHeader('set-cookie', 'tron_owner_csrf=' + encodeURIComponent(csrfToken) + '; Path=/; Secure; SameSite=None; Max-Age=28800')
          send(res, 200, { success: true, role: 'owner', address: session.address, csrfToken }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/sessions' && req.method === 'GET') {
          const session = await authenticate(req, db)
          if (!session) { send(res, 401, { success: false, error: 'SESSION_REQUIRED' }, origin); return true }
          const result = await db.query(`
            SELECT session_id,created_at,last_seen_at,expires_at,
              (session_id=$1) AS current
            FROM public.tron_transfer_wallet_sessions
            WHERE wallet_role='owner' AND revoked_at IS NULL AND expires_at>now()
            ORDER BY last_seen_at DESC LIMIT 50
          `, [session.sessionId])
          send(res, 200, { success: true, sessions: result.rows || [] }, origin); return true
        }
        const revokeSessionMatch = url.pathname.match(/^\/api\/wallet-auth\/owner\/sessions\/([0-9]+)\/revoke$/)
        if (revokeSessionMatch && req.method === 'POST') {
          const session = await authenticate(req, db, true)
          if (!session) { send(res, 401, { success: false, error: 'SESSION_REQUIRED' }, origin); return true }
          const targetId = Number(revokeSessionMatch[1])
          if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === Number(session.sessionId)) {
            send(res, 400, { success: false, error: 'CANNOT_REVOKE_CURRENT_SESSION' }, origin); return true
          }
          const revoked = await db.query(`
            UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now()
            WHERE revoked_at IS NULL AND (
              session_id=$1 AND wallet_role='owner'
              OR session_group_id=(SELECT session_group_id FROM public.tron_transfer_wallet_sessions WHERE session_id=$1 AND wallet_role='owner')
            )
            RETURNING session_id
          `, [targetId])
          if (revoked.rowCount) await audit(db, 'session_revoked', 'success', { scope: 'single-session' })
          send(res, 200, { success: true, revoked: Boolean(revoked.rowCount) }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/sessions/revoke-others' && req.method === 'POST') {
          const session = await authenticate(req, db, true)
          if (!session) { send(res, 401, { success: false, error: 'SESSION_REQUIRED' }, origin); return true }
          const revoked = await db.query(`
            UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now()
            WHERE revoked_at IS NULL AND session_id<>$1 AND (
              wallet_role='owner'
              OR session_group_id IN (
                SELECT session_group_id FROM public.tron_transfer_wallet_sessions
                WHERE wallet_role='owner' AND session_id<>$1 AND session_group_id IS NOT NULL
              )
            )
            RETURNING session_id
          `, [session.sessionId])
          for (const _row of (revoked.rows || [])) await audit(db, 'session_revoked', 'success', { scope: 'other-session' })
          send(res, 200, { success: true, revokedCount: revoked.rowCount || 0 }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/password/change' && req.method === 'POST') {
          const session = await authenticate(req, db, true)
          if (!session) { send(res, 401, { success: false, error: 'SESSION_REQUIRED' }, origin); return true }
          const input = await body(req)
          if (!validateWalletPassword(input.newPassword)) { send(res, 400, { success: false, error: 'PASSWORD_POLICY_FAILED', minimumLength: 8 }, origin); return true }
          const accountResult = await db.query("SELECT * FROM public.tron_transfer_wallet_accounts WHERE wallet_role='owner' AND enabled=true")
          const account = accountResult.rows?.[0]
          const currentValid = account && await verifyWalletPassword(input.currentPassword, {
            passwordHash: account.password_hash, passwordSalt: account.password_salt,
            passwordAlgorithm: account.password_algorithm, passwordParams: account.password_params,
          })
          if (!currentValid) { send(res, 401, { success: false, error: 'CURRENT_PASSWORD_INVALID' }, origin); return true }
          const verifier = await hashWalletPassword(input.newPassword)
          const client = await db.connect()
          try {
            await client.query('BEGIN')
            await client.query(`
              UPDATE public.tron_transfer_wallet_accounts
              SET password_hash=$1,password_salt=$2,password_algorithm='scrypt',
                  password_params=$3::jsonb,password_changed_at=now(),
                  failed_attempts=0,locked_until=NULL,updated_at=now()
              WHERE wallet_role='owner'
            `, [verifier.passwordHash, verifier.passwordSalt, JSON.stringify(verifier.passwordParams)])
            await client.query("UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now() WHERE wallet_role IN ('owner','sponsor') AND revoked_at IS NULL")
            await audit(client, 'password_changed', 'success', { source: 'authenticated-change' })
            await client.query('COMMIT')
          } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
          const nextSession = await issueSession(db, res, verifier)
          send(res, 200, { success: true, passwordChanged: true, session: nextSession }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/recover' && req.method === 'POST') {
          if (!allowedOrigins.includes(String(req.headers.origin || ''))) { send(res, 403, { success: false, error: 'ORIGIN_NOT_ALLOWED' }, origin); return true }
          if (!allowRecoveryAttempt(req)) { send(res, 429, { success: false, error: 'RECOVERY_RATE_LIMITED', retryAfterSeconds: 900 }, origin); return true }
          const input = await body(req)
          const recoveryToken = String(input.recoveryToken || '')
          if (recoveryToken.length < 32 || recoveryToken.length > 256
            || !validateWalletPassword(input.newPassword)) {
            send(res, 400, { success: false, error: 'RECOVERY_INPUT_INVALID', minimumPasswordLength: 8 }, origin); return true
          }
          const verifier = await hashWalletPassword(input.newPassword)
          const tokenHash = digest(recoveryToken)
          const client = await db.connect()
          try {
            await client.query('BEGIN')
            const tokenResult = await client.query(`
              SELECT recovery_token_id FROM public.tron_transfer_wallet_recovery_tokens
              WHERE wallet_role='owner' AND token_hash=$1 AND consumed_at IS NULL AND expires_at>now()
              FOR UPDATE
            `, [tokenHash])
            if (!tokenResult.rows?.[0]) {
              await client.query('ROLLBACK')
              send(res, 401, { success: false, error: 'RECOVERY_TOKEN_INVALID_OR_EXPIRED' }, origin); return true
            }
            await client.query('UPDATE public.tron_transfer_wallet_recovery_tokens SET consumed_at=now() WHERE recovery_token_id=$1', [tokenResult.rows[0].recovery_token_id])
            const accountUpdate = await client.query(`
              UPDATE public.tron_transfer_wallet_accounts
              SET password_hash=$1,password_salt=$2,password_algorithm='scrypt',
                  password_params=$3::jsonb,password_changed_at=now(),
                  failed_attempts=0,locked_until=NULL,updated_at=now()
              WHERE wallet_role='owner' AND enabled=true
              RETURNING wallet_address
            `, [verifier.passwordHash, verifier.passwordSalt, JSON.stringify(verifier.passwordParams)])
            if (!accountUpdate.rowCount) throw Object.assign(new Error('OWNER_ACCOUNT_NOT_AVAILABLE'), { status: 503 })
            await client.query("UPDATE public.tron_transfer_wallet_accounts SET password_hash=$1,password_salt=$2,password_algorithm='scrypt',password_params=$3::jsonb,failed_attempts=0,locked_until=NULL,password_changed_at=now(),updated_at=now() WHERE wallet_role='sponsor' AND enabled=true", [verifier.passwordHash, verifier.passwordSalt, JSON.stringify(verifier.passwordParams)])
            await client.query("UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now() WHERE wallet_role IN ('owner','sponsor') AND revoked_at IS NULL")
            await audit(client, 'password_changed', 'success', { source: 'one-time-recovery-token' })
            await client.query('COMMIT')
          } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
          clearSessionCookies(res)
          send(res, 200, { success: true, passwordRecovered: true, sessionsRevoked: true }, origin); return true
        }
        if (url.pathname === '/api/wallet-auth/owner/logout' && req.method === 'POST') {
          const session = await authenticate(req, db, true)
          if (session) {
            // Revoke only the Owner/Sponsor pair created by this Owner Admin login.
            // Unrelated device sessions remain independently manageable.
            if (session.sessionGroupId) {
              await db.query('UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now() WHERE session_group_id=$1 AND revoked_at IS NULL', [session.sessionGroupId])
            } else {
              await db.query("UPDATE public.tron_transfer_wallet_sessions SET revoked_at=now() WHERE session_id=$1 AND wallet_role='owner' AND revoked_at IS NULL", [session.sessionId])
            }
            await audit(db, 'session_revoked', 'success')
          }
          clearSessionCookies(res)
          send(res, 200, { success: true, loggedOut: true }, origin); return true
        }
        send(res, 405, { success: false, error: 'METHOD_NOT_ALLOWED' }, origin); return true
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 503
        const diagnosticCode = typeof error?.code === 'string' && /^[A-Z0-9_]{2,32}$/.test(error.code) ? error.code : (status === 400 ? 'INVALID_REQUEST' : 'DATABASE_QUERY_FAILED')
        if (status >= 500) process.stderr.write('Owner wallet auth request failed: ' + diagnosticCode + '\\n')
        send(res, status, { success: false, error: status === 400 ? 'INVALID_REQUEST' : 'WALLET_AUTH_UNAVAILABLE', diagnosticCode }, origin)
        return true
      }
    },
  }
}
