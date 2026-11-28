import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ArrowDownUp, CheckCircle2, CircleAlert, FileKey2, LockKeyhole, LogOut, RefreshCw, ShieldCheck, UnlockKeyhole, Wallet } from 'lucide-react'
import {
  createSponsorTronWeb, deriveSponsorAccount, getSavedSponsorWalletAddress, hasSavedSponsorWallet,
  removeSavedSponsorWallet, saveSponsorWalletVault, unlockSponsorWalletVault, migrateSponsorWalletVault, signSponsorTransaction,
  saveSponsorDeviceWallet, unlockSponsorDeviceWallet, hasSponsorDeviceWallet, removeSponsorDeviceWallet,
} from './sponsor-wallet-vault.mjs'
import { planSponsorResourceProvisioning } from './sponsor-resource-planner.mjs'
import { createManagedWalletAuthClient, OWNER_ADMIN_LOGIN_EMAIL } from './managed-wallet-auth-client.mjs'
import { runLocalSignerAcceptance } from './lib/local-signer-acceptance.mjs'
import './sponsor-wallet.css'
import WalletDepositPanel from './WalletDepositPanel.jsx'

const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
// Shared Mainnet Base58Check shape guard used by Owner and Sponsor session validation.
const ADDRESS_PATTERN = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
const SUN = 1_000_000
const RESOURCE_API = (import.meta.env.VITE_RESOURCE_API_URL || 'https://tron-transfer-resource-api.onrender.com').replace(/\/+$/, '')
const ACTIVITY_KEY = 'tron-transfer.sponsor-activity.v1'
const SECURITY_KEY = 'tron-transfer.sponsor-security-events.v1'
const TARGETS_KEY = 'tron-transfer.sponsor-resource-targets.v1'

function sponsorReleaseChecksPassed(status) {
  const checks = Array.isArray(status?.writesReleaseChecks) ? status.writesReleaseChecks : []
  // The visible checklist is the same server-computed release gate. Derive the
  // button state from it so a missing/stale summary boolean cannot strand an
  // otherwise-ready Owner Admin. The API independently revalidates every gate.
  return checks.length > 0 && checks.every(check => check?.state === 'passed')
}

function formatSponsorDatabaseStatus(status, payload) {
  const labels = {
    ready: 'connected',
    'not-configured': 'not configured',
    'pool-unavailable': 'connection pool unavailable',
    'schema-missing': 'ledger schema missing',
    'control-row-missing': 'ledger control row missing',
    'query-failed': 'database query failed',
    unchecked: 'checking',
  }
  if (typeof status === 'string' && labels[status]) return labels[status]
  if (payload?.databaseReady === true) return 'connected'
  if (payload?.databaseConfigured === true) return 'configured but unavailable'
  return 'not configured'
}

function formatAmount(value, digits = 6) {
  const amount = Number(value || 0) / SUN
  return Number.isFinite(amount) ? amount.toLocaleString(undefined, { maximumFractionDigits: digits }) : '—'
}

function parseTrx(value) {
  const text = String(value || '').trim()
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(text)) throw new Error('Enter a valid TRX amount with up to 6 decimal places.')
  const [whole, fraction = ''] = text.split('.')
  const sun = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  if (sun <= 0n || sun > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The TRX amount is outside the supported range.')
  return Number(sun)
}

function estimateStakeSun(resourceType, deficit, snapshot) {
  if (!Number.isSafeInteger(deficit) || deficit <= 0 || !snapshot) return null
  const limit = BigInt(resourceType === 'ENERGY' ? snapshot.totalEnergyLimit || '0' : snapshot.totalNetLimit || '0')
  const weight = BigInt(resourceType === 'ENERGY' ? snapshot.totalEnergyWeight || '0' : snapshot.totalNetWeight || '0')
  if (limit <= 0n || weight <= 0n) return null
  const numerator = BigInt(deficit) * weight * 1_000_000n * 115n
  const denominator = limit * 100n
  const result = (numerator + denominator - 1n) / denominator
  return result > 0n && result <= BigInt(Number.MAX_SAFE_INTEGER) ? result.toString() : null
}

function readSavedTarget(key, fallback) {
  try {
    const saved = JSON.parse(localStorage.getItem(TARGETS_KEY) || '{}')
    return typeof saved[key] === 'string' ? saved[key] : fallback
  } catch { return fallback }
}

function formatTokenUnits(raw, decimals = 6) {
  try {
    const units = BigInt(String(raw || '0'))
    const scale = 10n ** BigInt(decimals)
    const whole = (units / scale).toString()
    const fraction = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
    return fraction ? whole + '.' + fraction : whole
  } catch { return '0' }
}
function formatSunAsTrx(value) {
  const sun = BigInt(value)
  const whole = (sun / 1_000_000n).toString()
  const fraction = (sun % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? whole + '.' + fraction : whole
}
async function readRecentTransactions(address) {
  try {
    const response = await fetch(RESOURCE_API + '/v1/transactions/' + encodeURIComponent(address) + '?limit=20', { cache: 'no-store' })
    if (!response.ok) throw new Error('Transaction history API returned HTTP ' + response.status)
    const payload = await response.json()
    if (payload?.address !== address || payload?.network !== 'TRON Mainnet' || !Array.isArray(payload.data)) throw new Error('Transaction history API returned invalid data')
    return { available: true, data: payload.data, tokenTransfers: Array.isArray(payload.trc20Transfers) ? payload.trc20Transfers : [], tokenTransfersAvailable: payload.trc20Available === true }
  } catch { return { available: false, data: [], tokenTransfers: [], tokenTransfersAvailable: false } }
}

async function readResourceSnapshot(address, tronWeb) {
  try {
    const response = await fetch(RESOURCE_API + '/v1/resources/' + encodeURIComponent(address), { cache: 'no-store' })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const retryAfterSeconds = Math.max(1, Number(payload?.retryAfterSeconds || response.headers.get('retry-after') || 15))
      const message = typeof payload?.message === 'string' ? payload.message
        : response.status === 429
          ? 'Mainnet resource reads are busy. Wait ' + retryAfterSeconds + ' seconds before refreshing again.'
          : 'Resource API returned HTTP ' + response.status
      const error = new Error(message)
      error.status = response.status
      error.retryAfterSeconds = retryAfterSeconds
      throw error
    }
    if (payload?.address !== address || payload?.network !== 'TRON Mainnet' || !payload.energy || !payload.bandwidth || !payload.networkResourceWeights) throw new Error('Resource API returned an invalid account snapshot')
    return {
      balanceSun: String(payload.balanceSun || '0'),
      energy: { limit: Number(payload.energy.limit || 0), used: Number(payload.energy.used || 0), available: Number(payload.energy.available || 0) },
      bandwidth: { stakedOrDelegatedLimit: Number(payload.bandwidth.stakedOrDelegatedLimit || 0), stakedOrDelegatedUsed: Number(payload.bandwidth.stakedOrDelegatedUsed || 0), stakedOrDelegatedAvailable: Number(payload.bandwidth.stakedOrDelegatedAvailable || 0), freeLimit: Number(payload.bandwidth.freeLimit || 0), freeUsed: Number(payload.bandwidth.freeUsed || 0), freeAvailable: Number(payload.bandwidth.freeAvailable || 0), maxSingleTransactionAvailable: Number(payload.bandwidth.maxSingleTransactionAvailable || 0) },
      networkResourceWeights: payload.networkResourceWeights || {}, source: 'resource-api', rpc: payload.rpc || null,
    }
  } catch (error) {
    // Do not turn an explicit API/provider rate limit into a burst of direct
    // TronWeb fallback calls. That amplifies 429s against the same RPC provider.
    if (error?.status === 429 || error?.status === 503) {
      const limited = new Error('Mainnet resource service is temporarily rate-limited or unavailable. Existing balances are not treated as fresh; wait before refreshing again.')
      limited.status = error.status
      limited.retryAfterSeconds = error.retryAfterSeconds || 15
      throw limited
    }
    const [raw, balanceSun] = await Promise.all([tronWeb.trx.getAccountResources(address), tronWeb.trx.getBalance(address)])
    const energyLimit = Number(raw.EnergyLimit || 0), energyUsed = Number(raw.EnergyUsed || 0)
    const netLimit = Number(raw.NetLimit || 0), netUsed = Number(raw.NetUsed || 0)
    const freeLimit = Number(raw.freeNetLimit || 0), freeUsed = Number(raw.freeNetUsed || 0)
    return {
      balanceSun: String(balanceSun || '0'),
      energy: { limit: energyLimit, used: energyUsed, available: Math.max(0, energyLimit - energyUsed) },
      bandwidth: { stakedOrDelegatedLimit: netLimit, stakedOrDelegatedUsed: netUsed, stakedOrDelegatedAvailable: Math.max(0, netLimit - netUsed), freeLimit, freeUsed, freeAvailable: Math.max(0, freeLimit - freeUsed), maxSingleTransactionAvailable: Math.max(Math.max(0, netLimit - netUsed), Math.max(0, freeLimit - freeUsed)) },
      networkResourceWeights: { totalEnergyLimit: String(raw.TotalEnergyLimit || '0'), totalEnergyWeight: String(raw.TotalEnergyWeight || '0'), totalNetLimit: String(raw.TotalNetLimit || '0'), totalNetWeight: String(raw.TotalNetWeight || '0') },
      source: 'direct-tronweb-fallback', rpc: { fallbackReason: String(error?.message || 'resource-api-unavailable').slice(0, 120) },
    }
  }
}

async function sponsorApiRequest(path, { method = 'GET', body, csrfToken = '' } = {}) {
  const csrf = csrfToken || String(document.cookie || '').match(/(?:^|;\s*)tron_sponsor_csrf=([^;]+)/)?.[1]
  const response = await fetch(RESOURCE_API + path, {
    method, cache: 'no-store', credentials: 'include',
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' && csrf ? { 'x-csrf-token': decodeURIComponent(csrf) } : {}),

    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.message || payload.error || ('Sponsor Resource API returned HTTP ' + response.status))
  return payload
}
function createIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  if (!globalThis.crypto?.getRandomValues) throw new Error('Secure random idempotency keys are unavailable in this browser.')
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('')
}

function CenterToast({ toast, onClose }) {
  if (!toast) return null
  return <div className="sponsor-toast-backdrop" role="presentation">
    <div className={`sponsor-toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      {toast.kind === 'error' ? <CircleAlert/> : <CheckCircle2/>}
      <div><b>{toast.title}</b><p>{toast.message}</p></div>
      <button type="button" aria-label="Dismiss notification" onClick={onClose}>×</button>
    </div>
  </div>
}

export default function SponsorWalletManager({ activePage = 'sponsor', onNavigate = () => {}, workspaceActive = true, ownerAdminPassword: sharedOwnerPassword = '' }) {
  const [wallet, setWallet] = useState(null)
  const [managedSponsorAddress, setManagedSponsorAddress] = useState('')
  const [vaultSaved, setVaultSaved] = useState(() => hasSavedSponsorWallet())
  const [deviceUnlockReady, setDeviceUnlockReady] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [mode, setMode] = useState('private-key')
  const [credential, setCredential] = useState('')
  const [keystorePassword, setKeystorePassword] = useState('')
  const [vaultPassword, setVaultPassword] = useState('')
  const [unlockPassword, setUnlockPassword] = useState('')
  const [legacyVaultPassword, setLegacyVaultPassword] = useState('')
  const [vaultMigrationRequired, setVaultMigrationRequired] = useState(false)
  const [authPassword, setAuthPassword] = useState('')
  const [authInitialPassword, setAuthInitialPassword] = useState('')
  const [authConfirmPassword, setAuthConfirmPassword] = useState('')
  const [authEnrollmentToken, setAuthEnrollmentToken] = useState('')
  const [authRecoveryMode, setAuthRecoveryMode] = useState(false)
  const [authRecoveryToken, setAuthRecoveryToken] = useState('')
  const [authRecoveryConfirmPassword, setAuthRecoveryConfirmPassword] = useState('')
  const [sponsorSessions, setSponsorSessions] = useState([])
  const [currentSponsorPassword, setCurrentSponsorPassword] = useState('')
  const [newSponsorPassword, setNewSponsorPassword] = useState('')
  const [confirmSponsorPassword, setConfirmSponsorPassword] = useState('')
  const [authCsrfToken, setAuthCsrfToken] = useState('')
  const [ownerAdminCsrfToken, setOwnerAdminCsrfToken] = useState('')
  const refreshCooldownUntil = useRef(0)
  const sponsorAuth = useMemo(() => createManagedWalletAuthClient({ role: 'sponsor', apiBaseUrl: RESOURCE_API }), [])
  const ownerAuth = useMemo(() => createManagedWalletAuthClient({ role: 'owner', apiBaseUrl: RESOURCE_API }), [])
  const [saved, setSaved] = useState(null)
  const [ownerAdminReady, setOwnerAdminReady] = useState(false)
  const [amount, setAmount] = useState('10')
  const [transferRecipient, setTransferRecipient] = useState('')
  const [energyTarget, setEnergyTarget] = useState(() => readSavedTarget('energy', '1278524'))
  const [bandwidthTarget, setBandwidthTarget] = useState(() => readSavedTarget('bandwidth', '1000'))
  const [resourceType, setResourceType] = useState('ENERGY')
  const [snapshot, setSnapshot] = useState(null)
  const [walletTransactions, setWalletTransactions] = useState([])
  const [walletTransactionsAvailable, setWalletTransactionsAvailable] = useState(false)
  const [walletTokenTransfers, setWalletTokenTransfers] = useState([])
  const [walletTokenTransfersAvailable, setWalletTokenTransfersAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState(null)
  const [lastTx, setLastTx] = useState('')
  const [lastOperationReference, setLastOperationReference] = useState('')
  const [lastDelegation, setLastDelegation] = useState(null)
  const [selectedSponsorReceipt, setSelectedSponsorReceipt] = useState(null)
  const [confirmationRequest, setConfirmationRequest] = useState(null)
  const confirmationResolverRef = useRef(null)

  const requestSponsorConfirmation = useCallback(request => new Promise(resolve => {
    if (confirmationResolverRef.current) { resolve(false); return }
    confirmationResolverRef.current = resolve
    setConfirmationRequest(request)
  }), [])

  const resolveSponsorConfirmation = useCallback(approved => {
    const resolve = confirmationResolverRef.current
    confirmationResolverRef.current = null
    setConfirmationRequest(null)
    resolve?.(approved)
  }, [])

  useEffect(() => () => {
    if (confirmationResolverRef.current) confirmationResolverRef.current(false)
    confirmationResolverRef.current = null
  }, [])
  const [activity, setActivity] = useState([])
  const [securityEvents, setSecurityEvents] = useState([])
  const [sponsorApiStatus, setSponsorApiStatus] = useState(null)
  const [sponsorSignerAcceptance, setSponsorSignerAcceptance] = useState(null)
  const [sponsorControlPhrase, setSponsorControlPhrase] = useState('')
  const [ownerAddress, setOwnerAddress] = useState('')
  const [durableOperations, setDurableOperations] = useState([])
  const [durableLedgerState, setDurableLedgerState] = useState('idle')
  const [durableLedgerError, setDurableLedgerError] = useState('')
  const toastTimer = useRef(null)
  const resourceAlertState = useRef('unknown')
  const refreshInFlight = useRef(false)
  const autoRestoreBlocked = useRef(false)

  const recordSecurityEvent = useCallback((address, event, detail) => {
    if (!address) return
    setSecurityEvents((previous) => {
      const next = [{ event, detail, address, createdAt: new Date().toISOString() }, ...previous].slice(0, 30)
      try { localStorage.setItem(SECURITY_KEY + ':' + address, JSON.stringify(next)) } catch { /* audit convenience is best-effort */ }
      return next
    })
  }, [])


  const tronWeb = useMemo(() => wallet?.privateKey ? createSponsorTronWeb(wallet.privateKey) : null, [wallet])

  const notify = useCallback((kind, title, message) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    setToast({ kind, title, message })
    toastTimer.current = window.setTimeout(() => setToast(null), 4800)
  }, [])

  async function verifySponsorLocalSigner() {
    if (busy || !wallet || !tronWeb) return
    setBusy(true)
    try {
      const result = await runLocalSignerAcceptance({
        authClient: sponsorAuth,
        tronWeb,
        address: wallet.address,
        role: 'sponsor',
      })
      setSponsorSignerAcceptance(result)
      notify('success', 'Sponsor local signer verified', 'The Resource API recovered the independent Sponsor address from a one-time local message signature. No transaction, fee or broadcast occurred.')
    } catch (error) {
      setSponsorSignerAcceptance(null)
      notify('error', 'Sponsor sign-only acceptance failed', error instanceof Error ? error.message : 'The local Sponsor signer could not be verified.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current) }, [])

  useEffect(() => {
    let active = true
    void hasSponsorDeviceWallet().then(value => { if (active) setDeviceUnlockReady(value) }).catch(() => { if (active) setDeviceUnlockReady(false) })
    return () => { active = false }
  }, [vaultSaved])

  useEffect(() => {
    if (sharedOwnerPassword && !vaultSaved) window.dispatchEvent(new Event('tron-transfer:sponsor-device-ready'))
  }, [sharedOwnerPassword, vaultSaved])

  // Restore the paired Sponsor role using its own non-exportable device key.
  // The Owner password is used only once to enroll an older Sponsor vault.
  useEffect(() => {
    let active = true
    const restore = async () => {
      if (autoRestoreBlocked.current || wallet || !vaultSaved) return
      try {
        const [ownerSession, sponsorSession] = await Promise.all([ownerAuth.session(), sponsorAuth.session()])
        if (!active || !ownerSession?.success || !sponsorSession?.success
          || !ADDRESS_PATTERN.test(String(ownerSession.address || ''))
          || !ADDRESS_PATTERN.test(String(sponsorSession.address || ''))
          || sponsorSession.address === ownerSession.address) return
        let account
        if (await hasSponsorDeviceWallet()) account = await unlockSponsorDeviceWallet()
        else if (sharedOwnerPassword) {
          account = await unlockSponsorWalletVault(sharedOwnerPassword)
          await saveSponsorDeviceWallet(account)
        } else return
        if (account.address === ownerSession.address || account.address !== sponsorSession.address) {
          throw new Error('The saved Sponsor wallet does not match its independent paired Sponsor role session.')
        }
        if (!active) return
        setManagedSponsorAddress(sponsorSession.address)
        setOwnerAddress(ownerSession.address)
        setOwnerAdminReady(true)
        setOwnerAdminCsrfToken(ownerSession.csrfToken || '')
        setWallet(account)
        setAuthCsrfToken(sponsorSession.csrfToken || '')
        setSnapshot(null)
        setWalletTransactions([])
        setWalletTransactionsAvailable(false)
        setWalletTokenTransfers([])
        setWalletTokenTransfersAvailable(false)
        recordSecurityEvent(account.address, 'Sponsor workspace automatically authorized', 'Restored the independent Sponsor wallet using its role-specific non-exportable browser key and paired Owner Admin session.')
        if (sharedOwnerPassword) window.dispatchEvent(new Event('tron-transfer:sponsor-device-ready'))
      } catch (error) {
        if (active) notify('error', 'Sponsor wallet needs attention', error instanceof Error ? error.message : 'Automatic Sponsor wallet activation failed.')
      }
    }
    void restore()
    const onOwnerRefresh = () => { autoRestoreBlocked.current = false; void restore() }
    window.addEventListener('tron-transfer:owner-session-refreshed', onOwnerRefresh)
    return () => { active = false; window.removeEventListener('tron-transfer:owner-session-refreshed', onOwnerRefresh) }
  }, [sharedOwnerPassword, vaultSaved, wallet, ownerAuth, sponsorAuth, notify, recordSecurityEvent])

  useEffect(() => {
    if (!workspaceActive) return
    void ownerAuth.session().then(session => {
      if (session?.success && ADDRESS_PATTERN.test(String(session.address || ''))) {
        setOwnerAddress(session.address)
        setOwnerAdminReady(true)
        setOwnerAdminCsrfToken(session.csrfToken || '')
      } else {
        setOwnerAdminReady(false)
        setOwnerAdminCsrfToken('')
      }
    }).catch(() => { setOwnerAdminReady(false); setOwnerAdminCsrfToken('') })
  }, [workspaceActive, ownerAuth])

  useEffect(() => {
    if (!workspaceActive) return undefined
    let active = true
    void sponsorAuth.status().then(status => {
      if (active) setSaved(status.enrolled === true)
    }).catch(() => { if (active) setSaved(null) })

    // The configured Owner address is public Mainnet routing data, not an
    // Owner-authentication session. Sponsor must be able to sign in and
    // manage its own wallet while the Owner workspace is logged out.
    const statusRequest = sponsorApiRequest('/api/sponsor/status').then(status => {
      if (!active) return null
      setSponsorApiStatus(status)
      const configuredOwnerAddress = typeof status?.ownerAddress === 'string' && ADDRESS_PATTERN.test(status.ownerAddress)
        ? status.ownerAddress
        : ''
      setOwnerAddress(configuredOwnerAddress)
      return status
    }).catch(() => {
      if (active) {
        setSponsorApiStatus(null)
        setOwnerAddress('')
      }
      return null
    })

    // Owner authentication is checked independently and is used only for
    // the explicitly guarded, one-time Sponsor ledger bootstrap.
    void ownerAuth.session().then(session => {
      if (!active) return
      const ownerSessionAddress = typeof session?.address === 'string' && ADDRESS_PATTERN.test(session.address)
        ? session.address
        : ''
      setOwnerAdminReady(Boolean(ownerSessionAddress))
      setOwnerAdminCsrfToken(ownerSessionAddress ? (session.csrfToken || '') : '')
    }).catch(() => {
      if (active) {
        setOwnerAdminReady(false)
        setOwnerAdminCsrfToken('')
      }
    })

    // Restore Sponsor authentication only after the public Mainnet Owner
    // identity is known; this check does not require an Owner login.
    void statusRequest.then(async status => {
      if (!active || !status) return
      const session = await sponsorAuth.session()
      if (!active || !session?.address) return
      if (session.address === status.ownerAddress) {
        setManagedSponsorAddress('')
        setAuthCsrfToken('')
        setWallet(null)
        setSnapshot(null)
        return
      }
      setManagedSponsorAddress(session.address)
      setVaultSaved(hasSavedSponsorWallet())
      setAuthCsrfToken(session.csrfToken || '')
      if (wallet?.address === session.address) return
      setWallet(null)
      setSnapshot(null)
    }).catch(() => {})
    return () => { active = false }
  }, [workspaceActive, sponsorAuth, ownerAuth, wallet?.address])

  async function loginOwnerAdmin() {
    if (busy) return
    setBusy(true)
    try {
      const session = await ownerAuth.session()
      if (!session?.success || typeof session.address !== 'string' || !ADDRESS_PATTERN.test(session.address)) {
        throw new Error('Sign in through the main Owner Admin login to authorize guarded Sponsor administration.')
      }
      setOwnerAddress(session.address)
      setOwnerAdminReady(true)
      setOwnerAdminCsrfToken(session.csrfToken || '')
      notify('success', 'Owner Admin session verified', 'The existing application session authorizes guarded Sponsor administration. No second password was requested.')
    } catch (error) {
      setOwnerAdminReady(false)
      notify('error', 'Owner Admin session unavailable', error instanceof Error ? error.message : 'Could not verify the Owner Admin session.')
    } finally { setBusy(false) }
  }

  async function ensureOwnerAdmin() {
    const session = await ownerAuth.session()
    if (!ownerAddress || session?.address !== ownerAddress) {
      setOwnerAdminReady(false)
      throw new Error('OWNER_ADMIN_SESSION_REQUIRED')
    }
    setOwnerAdminReady(true)
    return true
  }

  async function bootstrapSponsorLedger() {
    // Schema bootstrap is an Owner-Admin database operation; it must not require
    // the Sponsor's encrypted wallet to be imported or unlocked.
    if (busy) return
    setBusy(true)
    try {
      await ensureOwnerAdmin()
      const result = await ownerAuth.apiRequest('/api/sponsor/ledger/bootstrap', {
        method: 'POST',
        csrf: true,
        body: { confirm: 'INITIALIZE_SPONSOR_LEDGER_SCHEMA' },
      })
      const status = await sponsorApiRequest('/api/sponsor/status')
      setSponsorApiStatus(status)
      notify(
        result.success ? 'success' : 'error',
        result.success ? 'Paused Sponsor ledger schema initialized' : 'Sponsor ledger bootstrap blocked',
        result.message || 'No historical data was migrated and Sponsor writes remain paused.',
      )
    } catch (error) {
      notify('error', 'Sponsor ledger bootstrap failed', error instanceof Error ? error.message : 'The guarded Resource API request failed.')
    } finally {
      setBusy(false)
    }
  }

  async function changeSponsorWriteControl(paused) {
    if (busy) return
    const confirmation = paused ? 'PAUSE_SPONSOR_MAINNET_WRITES' : 'ENABLE_SPONSOR_MAINNET_WRITES'
    if (sponsorControlPhrase !== confirmation) return
    setBusy(true)
    try {
      await ensureOwnerAdmin()
      const result = await ownerAuth.apiRequest(paused ? '/api/sponsor/ledger/pause' : '/api/sponsor/ledger/release', {
        method: 'POST',
        csrf: true,
        body: { confirm: confirmation },
      })
      const status = await sponsorApiRequest('/api/sponsor/status')
      setSponsorApiStatus(status)
      setSponsorControlPhrase('')
      notify(result.success ? 'success' : 'error',
        paused ? 'Sponsor Mainnet writes paused' : 'Sponsor Mainnet writes released',
        result.message || 'The Resource API control state was refreshed. No transaction was signed or broadcast by this action.')
    } catch (error) {
      notify('error', paused ? 'Sponsor write pause failed' : 'Sponsor write release blocked',
        error instanceof Error ? error.message : 'The Owner-authorized Resource API control request failed.')
    } finally { setBusy(false) }
  }

  async function enrollSponsorWallet() {
    if (busy || authPassword.length < 8 || authInitialPassword.length < 12 || authConfirmPassword !== authPassword) return
    setBusy(true)
    try {
      // Refresh public identity immediately before one-time enrollment. The
      // initial authorization and new password are sent only to the role-specific API;
      // the Sponsor private key is imported later into the local vault.
      const status = await sponsorApiRequest('/api/sponsor/status')
      const configuredSponsor = typeof status?.sponsorAddress === 'string' ? status.sponsorAddress : ''
      const configuredOwner = typeof status?.ownerAddress === 'string' ? status.ownerAddress : ''
      if (!ADDRESS_PATTERN.test(configuredSponsor) || !ADDRESS_PATTERN.test(configuredOwner) || configuredSponsor === configuredOwner) {
        throw new Error('OWNER_SPONSOR_IDENTITY_SEPARATION_REQUIRED')
      }
      const ownerLogin = await ownerAuth.login(authPassword, OWNER_ADMIN_LOGIN_EMAIL)
      if (!ADDRESS_PATTERN.test(String(ownerLogin.address || ''))) throw new Error('OWNER_ADMIN_AUTHENTICATION_FAILED')
      const result = await sponsorAuth.enroll(authPassword, '', authInitialPassword)
      const session = await sponsorAuth.session()
      if (result?.address !== configuredSponsor || session?.address !== configuredSponsor) {
        await sponsorAuth.logout().catch(() => {})
        throw new Error('SPONSOR_ENROLLED_ADDRESS_MISMATCH')
      }
      setSaved(true)
      setManagedSponsorAddress(session.address)
      setVaultSaved(hasSavedSponsorWallet())
      setReplacing(false)
      setWallet(null)
      setAuthCsrfToken(session.csrfToken || '')
      setAuthPassword('')
      setAuthInitialPassword('')
      setAuthConfirmPassword('')
      setAuthEnrollmentToken('')
      setSnapshot(null)
      notify('success', 'Sponsor account enrolled', 'The independent Sponsor account is enrolled. Import the matching existing Sponsor wallet into its encrypted local vault.')
    } catch (error) {
      notify('error', 'Sponsor enrollment failed', error instanceof Error ? error.message : 'Could not enroll the Sponsor account.')
    } finally { setBusy(false) }
  }

  async function loginSponsorWallet() {
    if (busy || authPassword.length < 8) return
    setBusy(true)
    try {
      const ownerLogin = await ownerAuth.login(authPassword, OWNER_ADMIN_LOGIN_EMAIL)
      if (!ADDRESS_PATTERN.test(String(ownerLogin.address || ''))) throw new Error('OWNER_ADMIN_AUTHENTICATION_FAILED')
      const session = await sponsorAuth.session()
      if (!session?.address) throw new Error('Sponsor password session did not return the enrolled Mainnet address.')
      if (!ownerAddress) throw new Error('The configured Owner Mainnet address is not available yet. Refresh Sponsor status and try again; Owner login is not required.')
      if (session.address === ownerAddress) throw new Error('The Sponsor wallet must be a different Mainnet address from the configured Owner wallet.')
      setManagedSponsorAddress(session.address)
      setVaultSaved(hasSavedSponsorWallet())
      setReplacing(false)
      setWallet(null)
      setAuthCsrfToken(session.csrfToken || '')
      setAuthPassword('')
      setSnapshot(null)
      setWalletTransactions([])
      setWalletTransactionsAvailable(false)
      setWalletTokenTransfers([])
      setWalletTokenTransfersAvailable(false)
      recordSecurityEvent(session.address, 'Shared Owner Admin session opened', 'The Owner Admin login established the independent Sponsor-role session.')
      notify('success', 'Sponsor workspace authorized', 'The same Owner Admin password authorizes both workspaces. Unlock the independent Sponsor wallet.')
    } catch (error) {
      notify('error', 'Sponsor login failed', error instanceof Error ? error.message : 'Could not authenticate the Sponsor account.')
    } finally { setBusy(false) }
  }

  async function recoverSponsorPassword() {
    if (busy || authPassword.length < 8 || authPassword !== authRecoveryConfirmPassword || authRecoveryToken.trim().length < 32) return
    setBusy(true)
    try {
      await ownerAuth.recoverPassword(authRecoveryToken.trim(), authPassword)
      setAuthPassword(''); setAuthRecoveryToken(''); setAuthRecoveryConfirmPassword(''); setAuthRecoveryMode(false)
      notify('success', 'Sponsor password recovered', 'All previous Sponsor sessions were revoked. Sign in using the new password.')
    } catch (error) { notify('error', 'Sponsor password recovery failed', error instanceof Error ? error.message : 'Could not recover the Sponsor account.') }
    finally { setBusy(false) }
  }

  async function refreshSponsorSessions() {
    if (!wallet?.address) return
    const result = await sponsorAuth.sessions()
    setSponsorSessions(Array.isArray(result.sessions) ? result.sessions : [])
  }

  async function changeSponsorPassword(event) {
    event.preventDefault()
    if (busy || newSponsorPassword.length < 8 || newSponsorPassword !== confirmSponsorPassword) return
    setBusy(true)
    try {
      await ownerAuth.changePassword(currentSponsorPassword, newSponsorPassword)
      const session = await sponsorAuth.session()
      setAuthCsrfToken(session.csrfToken || '')
      setCurrentSponsorPassword(''); setNewSponsorPassword(''); setConfirmSponsorPassword('')
      await refreshSponsorSessions()
      notify('success', 'Sponsor password changed', 'All previous Sponsor sessions were revoked and this browser received a fresh session.')
    } catch (error) { notify('error', 'Sponsor password change failed', error instanceof Error ? error.message : 'Could not change the Sponsor password.') }
    finally { setBusy(false) }
  }

  async function revokeSponsorSession(sessionId) {
    setBusy(true)
    try { const result = await sponsorAuth.revokeSession(sessionId); await refreshSponsorSessions(); notify('success', 'Sponsor session updated', result.revoked ? 'The selected Sponsor session was revoked.' : 'The selected session was already inactive.') }
    catch (error) { notify('error', 'Session revocation failed', error instanceof Error ? error.message : 'Could not revoke the selected session.') }
    finally { setBusy(false) }
  }

  async function revokeOtherSponsorSessions() {
    setBusy(true)
    try { const result = await sponsorAuth.revokeOtherSessions(); await refreshSponsorSessions(); notify('success', 'Other Sponsor sessions revoked', String(result.revokedCount || 0) + ' other session(s) were revoked.') }
    catch (error) { notify('error', 'Session revocation failed', error instanceof Error ? error.message : 'Could not revoke other sessions.') }
    finally { setBusy(false) }
  }

  useEffect(() => {
    if (!wallet?.address || !workspaceActive) { setSponsorSessions([]); return undefined }
    let active = true
    void sponsorAuth.sessions().then(result => { if (active) setSponsorSessions(Array.isArray(result.sessions) ? result.sessions : []) }).catch(() => { if (active) setSponsorSessions([]) })
    return () => { active = false }
  }, [wallet?.address, workspaceActive, sponsorAuth])
  useEffect(() => {
    const reloadTargets = () => {
      setEnergyTarget(readSavedTarget('energy', '1278524'))
      setBandwidthTarget(readSavedTarget('bandwidth', '1000'))
    }
    window.addEventListener('tron-transfer:sponsor-targets-updated', reloadTargets)
    return () => window.removeEventListener('tron-transfer:sponsor-targets-updated', reloadTargets)
  }, [])

  useEffect(() => { try { localStorage.setItem(TARGETS_KEY, JSON.stringify({ energy: energyTarget, bandwidth: bandwidthTarget })) } catch { /* targets are a local preference */ } }, [energyTarget, bandwidthTarget])



  useEffect(() => {
    if (!wallet?.address) return
    try {
      const stored = JSON.parse(localStorage.getItem(SECURITY_KEY + ':' + wallet.address) || '[]')
      setSecurityEvents(Array.isArray(stored) ? stored.filter((item) => item && item.address === wallet.address).slice(0, 30) : [])
    } catch { setSecurityEvents([]) }
  }, [wallet?.address])

  const recordActivity = useCallback((entry) => {
    setActivity((previous) => {
      const next = [entry, ...previous.filter((item) => entry.operationReference ? item.operationReference !== entry.operationReference : item.transactionId !== entry.transactionId)].slice(0, 50)
      try { localStorage.setItem(ACTIVITY_KEY + ':' + entry.sponsorAddress, JSON.stringify(next)) } catch { /* local history is best-effort */ }
      return next
    })
  }, [])

  useEffect(() => {
    if (!wallet?.address) return
    try {
      const stored = JSON.parse(localStorage.getItem(ACTIVITY_KEY + ':' + wallet.address) || '[]')
      const rows = Array.isArray(stored) ? stored.filter((item) => item && item.sponsorAddress === wallet.address).slice(0, 50) : []
      setActivity(rows)
      setLastDelegation(rows.find((item) => item.action === 'delegate' && item.status !== 'solidified-mainnet-verified') || null)
      setLastOperationReference(rows.find((item) => item.operationReference && ['prepared-awaiting-local-signature', 'signed-not-broadcast', 'broadcast-pending-verification'].includes(item.status))?.operationReference || '')
    } catch { setActivity([]) }
  }, [wallet?.address])
  useEffect(() => {
    if (!workspaceActive || !wallet?.address || !tronWeb) return undefined
    let cancelled = false
    const loadVerifiedHistory = async () => {
      try {
        const payload = await sponsorApiRequest('/api/tron/sponsorship/resource-delegations?network=mainnet&address=' + encodeURIComponent(wallet.address) + '&limit=100')
        if (cancelled || !Array.isArray(payload.delegations)) return
        for (const row of payload.delegations.filter((item) => item.sponsorAddress === wallet.address)) {
          setLastDelegation((current) => current?.transactionId === row.transactionId ? null : current)
          recordActivity({ transactionId: row.transactionId, sponsorAddress: row.sponsorAddress, receiverAddress: row.receiverAddress, resourceType: row.resourceType, stakeEquivalentSun: row.stakeEquivalentSun, action: 'delegate', status: 'solidified-mainnet-verified', blockNumber: row.blockNumber, createdAt: row.recordedAt || new Date().toISOString() })
        }
      } catch { /* Local audit history remains available when the Sponsor Resource API is not configured. */ }
    }
    void loadVerifiedHistory()
    return () => { cancelled = true }
  }, [wallet?.address, tronWeb, recordActivity, workspaceActive])


  useEffect(() => {
    if (!workspaceActive) return undefined
    let active = true
    const loadStatus = async () => {
      try {
        const status = await sponsorApiRequest('/api/sponsor/status')
        if (active) setSponsorApiStatus(status)
      } catch (error) {
        if (active) setSponsorApiStatus({ success: false, error: String(error?.message || 'Sponsor Resource API unavailable') })
      }
    }
    void loadStatus()
    const timer = window.setInterval(() => { void loadStatus() }, 60_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [workspaceActive])


  useEffect(() => {
    setDurableOperations([])
    setDurableLedgerState('idle')
    setDurableLedgerError('')
  }, [wallet?.address])

  const loadDurableOperations = useCallback(async () => {
    if (!wallet || !tronWeb) return
    setDurableLedgerState('loading')
    setDurableLedgerError('')
    try {
      const payload = await sponsorApiRequest('/api/sponsor/operations?limit=50')
      if (payload?.success !== true || !Array.isArray(payload.operations)) {
        throw new Error('The Resource API did not return a valid durable Sponsor ledger.')
      }
      setDurableOperations(payload.operations.filter((row) => row && row.sponsor_address === wallet.address))
      setDurableLedgerState('ready')
    } catch (error) {
      setDurableLedgerState('unavailable')
      setDurableLedgerError(error instanceof Error ? error.message : 'Could not load the durable Sponsor ledger.')
    }
  }, [wallet, tronWeb, ownerAddress])

  useEffect(() => {
    if (!workspaceActive || activePage !== 'sponsor-activity' || !wallet || !tronWeb) return undefined
    void loadDurableOperations()
    return undefined
  }, [workspaceActive, activePage, wallet?.address, tronWeb, loadDurableOperations])

  const refresh = useCallback(async ({ quiet = false } = {}) => {
    if (!wallet || !tronWeb || !ownerAddress || refreshInFlight.current) return
    const waitMs = refreshCooldownUntil.current - Date.now()
    if (waitMs > 0) {
      if (!quiet) notify('info', 'Mainnet refresh cooling down', 'The resource service recently rate-limited this wallet. Wait ' + Math.ceil(waitMs / 1000) + ' seconds before trying again.')
      return
    }
    refreshInFlight.current = true
    setBusy(true)
    try {
      const resourceReader = tronWeb.trx.raw || tronWeb.trx
      const [resources, account, usdtContract, ownerResources, maxEnergyDelegation, maxBandwidthDelegation, txHistory, withdrawable, unfreezeSlots] = await Promise.all([
        readResourceSnapshot(wallet.address, tronWeb),
        resourceReader.getAccount(wallet.address, { confirmed: true }),
        tronWeb.contract().at(USDT_CONTRACT),
        readResourceSnapshot(ownerAddress, tronWeb),
        typeof resourceReader.getCanDelegatedMaxSize === 'function' ? Promise.resolve().then(() => resourceReader.getCanDelegatedMaxSize(wallet.address, 'ENERGY', { confirmed: true })).catch(() => ({ max_size: '0' })) : Promise.resolve({ max_size: '0' }),
        typeof resourceReader.getCanDelegatedMaxSize === 'function' ? Promise.resolve().then(() => resourceReader.getCanDelegatedMaxSize(wallet.address, 'BANDWIDTH', { confirmed: true })).catch(() => ({ max_size: '0' })) : Promise.resolve({ max_size: '0' }),
        readRecentTransactions(wallet.address),
        typeof resourceReader.getCanWithdrawUnfreezeAmount === 'function' ? Promise.resolve().then(() => resourceReader.getCanWithdrawUnfreezeAmount(wallet.address, Date.now(), { confirmed: true })).catch(() => ({ amount: '0' })) : Promise.resolve({ amount: '0' }),
        typeof resourceReader.getAvailableUnfreezeCount === 'function' ? Promise.resolve().then(() => resourceReader.getAvailableUnfreezeCount(wallet.address, { confirmed: true })).catch(() => ({ count: 0 })) : Promise.resolve({ count: 0 }),
      ])
      setWalletTransactions(Array.isArray(txHistory?.data) ? txHistory.data : [])
      setWalletTransactionsAvailable(txHistory?.available === true)
      setWalletTokenTransfers(Array.isArray(txHistory?.tokenTransfers) ? txHistory.tokenTransfers : [])
      setWalletTokenTransfersAvailable(txHistory?.tokenTransfersAvailable === true)
      const usdtRaw = await usdtContract.balanceOf(wallet.address).call()
      const delegated = typeof resourceReader.getDelegatedResourceV2 === 'function' ? await Promise.resolve().then(() => resourceReader.getDelegatedResourceV2(wallet.address, ownerAddress, { confirmed: true })).catch(() => null) : null
      const delegationReadAvailable = Array.isArray(delegated) || Array.isArray(delegated?.delegatedResource)
      const rows = Array.isArray(delegated) ? delegated : (Array.isArray(delegated?.delegatedResource) ? delegated.delegatedResource : [])
      const delegatedEnergySun = rows.reduce((sum, row) => sum + BigInt(row.frozen_balance_for_energy || 0), 0n)
      const delegatedBandwidthSun = rows.reduce((sum, row) => sum + BigInt(row.frozen_balance_for_bandwidth || 0), 0n)
      const frozenRows = Array.isArray(account?.frozenV2) ? account.frozenV2 : []
      const frozenEnergySun = frozenRows.filter(row => row.type === 'ENERGY').reduce((sum, row) => sum + BigInt(String(row.amount || '0')), 0n)
      const frozenBandwidthSun = frozenRows.filter(row => (row.type || 'BANDWIDTH') === 'BANDWIDTH').reduce((sum, row) => sum + BigInt(String(row.amount || '0')), 0n)
      const pendingUnfreezes = (Array.isArray(account?.unfrozenV2) ? account.unfrozenV2 : []).map(row => ({ resourceType: row.type || 'BANDWIDTH', amountSun: String(row.unfreeze_amount || '0'), expiresAt: Number(row.unfreeze_expire_time || 0) })).filter(row => BigInt(row.amountSun) > 0n)
      const pendingUnfreezeSun = pendingUnfreezes.reduce((sum, row) => sum + BigInt(row.amountSun), 0n)
      setSnapshot({
        trxSun: String(resources.balanceSun),
        usdt: String(usdtRaw),
        energyLimit: resources.energy.limit,
        energyUsed: resources.energy.used,
        netLimit: resources.bandwidth.stakedOrDelegatedLimit,
        netUsed: resources.bandwidth.stakedOrDelegatedUsed,
        freeNetLimit: resources.bandwidth.freeLimit,
        freeNetUsed: resources.bandwidth.freeUsed,
        maxSingleTransactionBandwidth: resources.bandwidth.maxSingleTransactionAvailable,
        resourceReadSource: resources.source,
        resourceRpcProviders: resources.rpc?.providersUsed || null,
        delegationReadAvailable,
        delegatedEnergySun: delegatedEnergySun.toString(),
        delegatedBandwidthSun: delegatedBandwidthSun.toString(),
        frozenEnergySun: frozenEnergySun.toString(),
        frozenBandwidthSun: frozenBandwidthSun.toString(),
        pendingUnfreezeSun: pendingUnfreezeSun.toString(),
        pendingUnfreezes,
        withdrawableSun: String(withdrawable?.amount || '0'),
        availableUnfreezeCount: Number(unfreezeSlots?.count || 0),
        ownerEnergyAvailable: ownerResources.energy.available,
        ownerBandwidthAvailable: ownerResources.bandwidth.maxSingleTransactionAvailable,
        maxEnergyDelegatableSun: String(maxEnergyDelegation?.max_size || '0'),
        maxBandwidthDelegatableSun: String(maxBandwidthDelegation?.max_size || '0'),
        totalEnergyLimit: String(resources.networkResourceWeights.totalEnergyLimit || '0'),
        totalEnergyWeight: String(resources.networkResourceWeights.totalEnergyWeight || '0'),
        totalNetLimit: String(resources.networkResourceWeights.totalNetLimit || '0'),
        totalNetWeight: String(resources.networkResourceWeights.totalNetWeight || '0'),
        activated: Boolean(account?.address),
        checkedAt: new Date().toISOString(),
      })
      if (!quiet) notify('success', 'Sponsor wallet refreshed', 'Balances and current Mainnet resource counters were read from the TRON node.')
    } catch (error) {
      if (error?.status === 429 || error?.status === 503) {
        const retrySeconds = Math.max(15, Math.min(300, Number(error.retryAfterSeconds || 30)))
        refreshCooldownUntil.current = Date.now() + retrySeconds * 1000
        if (!quiet) notify('error', 'Live refresh rate-limited', 'Mainnet data is not fresh. Automatic and manual refresh are paused for ' + retrySeconds + ' seconds to avoid amplifying provider limits.')
      } else if (!quiet) notify('error', 'Live refresh failed', error instanceof Error ? error.message : 'Could not read Sponsor Wallet data.')
    } finally {
      refreshInFlight.current = false
      setBusy(false)
    }
  }, [wallet, tronWeb, notify, ownerAddress])

  useEffect(() => { if (wallet && workspaceActive) void refresh() }, [wallet, workspaceActive, refresh])

  useEffect(() => {
    if (!wallet || !workspaceActive) return undefined
    const timer = window.setInterval(() => { void refresh({ quiet: true }) }, 90_000)
    return () => window.clearInterval(timer)
  }, [wallet, workspaceActive, refresh])

  async function importWallet() {
    if (!managedSponsorAddress || busy) return
    setBusy(true)
    try {
      const ownerSession = await ownerAuth.session()
      if (!ownerSession?.success || !ADDRESS_PATTERN.test(String(ownerSession.address || ''))) throw new Error('OWNER_ADMIN_SESSION_REQUIRED')
      const sponsorSession = await sponsorAuth.session()
      if (sponsorSession?.address !== managedSponsorAddress) throw new Error('SPONSOR_SESSION_REQUIRED')
      const account = await deriveSponsorAccount({ mode, value: credential, secretPassword: keystorePassword })
      if (account.address === ownerAddress || account.address !== managedSponsorAddress) {
        throw new Error('Imported Sponsor Wallet must match the authenticated independent Sponsor Mainnet account.')
      }
      const localVaultPassword = sharedOwnerPassword || globalThis.crypto?.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
      await saveSponsorWalletVault(account, localVaultPassword)
      await saveSponsorDeviceWallet(account).catch(() => {})
      setDeviceUnlockReady(await hasSponsorDeviceWallet())
      window.dispatchEvent(new Event('tron-transfer:sponsor-device-ready'))
      setWallet(account)
      setVaultSaved(true)
      setDeviceUnlockReady(await hasSponsorDeviceWallet())
      setReplacing(false)
      setCredential(''); setKeystorePassword(''); setVaultPassword('')
      window.dispatchEvent(new Event('tron-transfer:sponsor-device-ready'))
      recordSecurityEvent(account.address, 'Sponsor Wallet imported', 'Existing Sponsor credentials encrypted in this browser; the Resource API received no private key.')
      notify('success', 'Sponsor Wallet imported', 'Independent Mainnet address verified: ' + account.address)
    } catch (error) {
      notify('error', 'Sponsor Wallet import failed', error instanceof Error ? error.message : 'Unable to import the Sponsor Wallet.')
    } finally { setBusy(false) }
  }

  async function unlockWallet() {
    if (!managedSponsorAddress || busy) return
    setBusy(true)
    try {
      const ownerSession = await ownerAuth.session()
      if (!ownerSession?.success || !ADDRESS_PATTERN.test(String(ownerSession.address || ''))) throw new Error('OWNER_ADMIN_SESSION_REQUIRED')
      const session = await sponsorAuth.session()
      if (session?.address !== managedSponsorAddress) throw new Error('SPONSOR_SESSION_REQUIRED')
      let account
      try {
        account = await hasSponsorDeviceWallet()
          ? await unlockSponsorDeviceWallet()
          : vaultMigrationRequired
            ? await migrateSponsorWalletVault(legacyVaultPassword, unlockPassword)
            : await unlockSponsorWalletVault(unlockPassword)
      } catch (error) {
        if (!vaultMigrationRequired) {
          setVaultMigrationRequired(true)
          throw new Error('This saved Sponsor vault uses an older password. Enter its previous vault password once to migrate it to your Owner Admin password.')
        }
        throw error
      }
      if (account.address === ownerAddress || account.address !== managedSponsorAddress) {
        throw new Error('Saved Sponsor Wallet does not match the authenticated independent Sponsor account.')
      }
      await saveSponsorDeviceWallet(account).catch(() => {})
      setWallet(account)
      setUnlockPassword('')
      setLegacyVaultPassword('')
      setVaultMigrationRequired(false)
      setAuthCsrfToken(session.csrfToken || '')
      setSnapshot(null)
      setWalletTransactions([])
      setWalletTransactionsAvailable(false)
      setWalletTokenTransfers([])
      setWalletTokenTransfersAvailable(false)
      recordSecurityEvent(account.address, 'Sponsor Wallet unlocked', 'Encrypted local vault unlocked after separate Sponsor session authentication.')
      notify('success', 'Sponsor Wallet unlocked', account.address)
    } catch (error) {
      notify('error', 'Sponsor Wallet unlock failed', error instanceof Error ? error.message : 'Unable to unlock the Sponsor Wallet.')
    } finally { setBusy(false) }
  }

  function beginReplace() {
    if (!managedSponsorAddress) return
    recordSecurityEvent(wallet?.address || managedSponsorAddress, 'Sponsor Wallet replacement started', 'Existing encrypted vault retained until replacement import succeeds.')
    setWallet(null)
    setSnapshot(null)
    setReplacing(true)
    setMode('private-key')
    setCredential(''); setKeystorePassword(''); setVaultPassword(''); setUnlockPassword('')
  }

  function removeVault() {
    if (!window.confirm('Remove the encrypted Sponsor Wallet backup from this browser? This does not affect the on-chain wallet. Keep your own recovery backup.')) return
    try { removeSavedSponsorWallet(); void removeSponsorDeviceWallet().catch(() => {}) }
    catch (error) { notify('error', 'Could not remove local backup', error instanceof Error ? error.message : 'Browser storage is unavailable.'); return }
    recordSecurityEvent(managedSponsorAddress || getSavedSponsorWalletAddress(), 'Sponsor Wallet backup removed', 'Encrypted local vault removed; on-chain funds were not changed.')
    setVaultSaved(false); setDeviceUnlockReady(false); setReplacing(true); setWallet(null)
    setUnlockPassword(''); setCredential(''); setKeystorePassword(''); setVaultPassword('')
    notify('success', 'Local Sponsor backup removed', 'No on-chain account or funds were changed.')
  }

  const lockWallet = useCallback((reason = 'manual') => {
    autoRestoreBlocked.current = true
    const address = wallet?.address || managedSponsorAddress || getSavedSponsorWalletAddress()
    const automatic = reason === 'inactivity' || reason === 'background'
    if (address) recordSecurityEvent(
      address,
      automatic ? 'Sponsor Wallet automatically locked' : 'Sponsor Wallet locked',
      automatic
        ? (reason === 'background' ? 'Session locked after the page remained hidden for 60 seconds.' : 'Session locked after 5 minutes without user activity.')
        : 'Local Sponsor signer cleared from memory; the paired application session remains available for device unlock.',
    )
    setOwnerAdminReady(false)
    setOwnerAdminCsrfToken('')
    setAuthCsrfToken('')
    setAuthPassword('')
    setAuthRecoveryToken('')
    setAuthRecoveryConfirmPassword('')
    setCurrentSponsorPassword('')
    setNewSponsorPassword('')
    setConfirmSponsorPassword('')
    setCredential('')
    setKeystorePassword('')
    setVaultPassword('')
    setUnlockPassword('')
    setWallet(null)
    setVaultSaved(hasSavedSponsorWallet())
    setReplacing(false)
    setSaved(true)
    setSnapshot(null)
    setWalletTransactions([])
    setWalletTransactionsAvailable(false)
    setWalletTokenTransfers([])
    setWalletTokenTransfersAvailable(false)
    setLastTx('')
    setLastOperationReference('')
    setLastDelegation(null)
    notify(
      automatic ? 'info' : 'success',
      automatic ? 'Sponsor Wallet session auto-locked' : 'Sponsor Wallet locked',
      automatic
        ? 'The Sponsor signer was cleared. Sign in to Owner Admin again to restore paired access.'
        : 'The local Sponsor signer was cleared; the paired application session remains available for passwordless device unlock.',
    )
  }, [wallet?.address, recordSecurityEvent, notify, sponsorAuth, managedSponsorAddress])

  useEffect(() => {
    const onOwnerSessionEnded = () => {
      autoRestoreBlocked.current = true
      if (wallet?.address) lockWallet('manual')
    }
    window.addEventListener('tron-transfer:owner-session-ended', onOwnerSessionEnded)
    return () => window.removeEventListener('tron-transfer:owner-session-ended', onOwnerSessionEnded)
  }, [wallet?.address, lockWallet])

  useEffect(() => {
    if (workspaceActive) return
    // Workspace navigation is not logout: retain paired sessions and unlocked signers in memory.
    setAuthPassword('')
    setAuthRecoveryToken('')
    setAuthRecoveryConfirmPassword('')
    setCurrentSponsorPassword('')
    setNewSponsorPassword('')
    setConfirmSponsorPassword('')
    setCredential('')
    setKeystorePassword('')
    setVaultPassword('')
    setUnlockPassword('')
  }, [workspaceActive])

  useEffect(() => {
    if (!wallet?.address || !workspaceActive) return undefined
    let idleTimer
    let hiddenTimer
    let locked = false
    const clearIdle = () => { if (idleTimer) window.clearTimeout(idleTimer); idleTimer = undefined }
    const clearHidden = () => { if (hiddenTimer) window.clearTimeout(hiddenTimer); hiddenTimer = undefined }
    const expire = reason => {
      if (locked) return
      locked = true
      lockWallet(reason)
    }
    const armIdle = () => {
      clearIdle()
      idleTimer = window.setTimeout(() => expire('inactivity'), 5 * 60 * 1000)
    }
    const onActivity = () => {
      if (document.hidden) return
      clearHidden()
      armIdle()
    }
    const onVisibilityChange = () => {
      if (document.hidden) {
        clearIdle()
        clearHidden()
        hiddenTimer = window.setTimeout(() => expire('background'), 60 * 1000)
      } else {
        clearHidden()
        armIdle()
      }
    }
    for (const event of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
      window.addEventListener(event, onActivity, { passive: true })
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    armIdle()
    if (document.hidden) onVisibilityChange()
    return () => {
      clearIdle()
      clearHidden()
      for (const event of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
        window.removeEventListener(event, onActivity)
      }
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [wallet?.address, lockWallet, workspaceActive])

  function logoutWallet() { lockWallet('manual') }

  async function submitResourceTransaction(action, options = {}) {
    if (!wallet || !tronWeb || busy) return
    if (sponsorApiStatus?.transactionExecutionAvailable !== true) { notify('error', 'Sponsor execution is not ready', 'Sponsor execution requires the released ledger control, approved database identity, verified durability, enrolled local signer and explicit Mainnet release configuration. No transaction was sent.'); return }
    const selectedAmount = options.amount || (action === 'withdraw' ? formatSunAsTrx(snapshot?.withdrawableSun || '0') : amount)
    const selectedResource = options.resource || resourceType
    const recipientAddress = action === 'transfer' ? String(options.recipientAddress || transferRecipient).trim() : ownerAddress
    if (action === 'transfer' && (!tronWeb.isAddress(recipientAddress) || recipientAddress === wallet.address)) { notify('error', 'Invalid TRX recipient', 'Enter a different valid TRON Mainnet address.'); return }
    let amountSun
    try { amountSun = parseTrx(selectedAmount) } catch (error) { notify('error', 'Invalid resource amount', error.message); return false }
    if (['stake', 'delegate', 'undelegate', 'unstake'].includes(action) && amountSun < SUN) { notify('error', 'Minimum resource amount', 'Use at least 1 TRX for staking or resource delegation.'); return }
    const available = BigInt(snapshot?.trxSun || '0')
    let protectedReserveSun
    try { protectedReserveSun = BigInt(parseTrx(String(sponsorApiStatus?.feePolicy?.protectedReserveTrx || '2'))) }
    catch { notify('error', 'Invalid Sponsor reserve policy', 'The Resource API returned an invalid protected TRX reserve. No transaction was sent.'); return }
    const requiredLiquidSun = (['stake', 'topup', 'transfer'].includes(action) ? BigInt(amountSun) : 0n) + protectedReserveSun
    if (available < requiredLiquidSun) {
      notify('error', 'Insufficient protected TRX reserve', 'The Sponsor Wallet must retain the configured liquid reserve in addition to the requested stake or delegation fee.'); return
    }
    if (action === 'delegate') {
      const maxDelegatable = BigInt(selectedResource === 'ENERGY' ? snapshot?.maxEnergyDelegatableSun || '0' : snapshot?.maxBandwidthDelegatableSun || '0')
      if (BigInt(amountSun) > maxDelegatable) { notify('error', 'Insufficient delegatable stake', 'The requested resource amount exceeds the Sponsor Wallet\'s confirmed Stake 2.0 delegation ceiling.'); return }
    }
    const verb = ({ stake: 'stake', topup: 'top up', transfer: 'send TRX', delegate: 'delegate', undelegate: 'reclaim delegation', unstake: 'initiate unstaking', withdraw: 'withdraw matured TRX' })[action] || action
    const target = action === 'transfer' ? recipientAddress : ['stake', 'unstake', 'withdraw'].includes(action) ? wallet.address : ownerAddress
    const prompt = action === 'stake'
      ? `Stake ${selectedAmount} TRX for ${selectedResource} in Sponsor Wallet ${wallet.address}?`
      : action === 'topup'
        ? `Send ${selectedAmount} TRX from Sponsor Wallet ${wallet.address} to the existing Owner Wallet ${ownerAddress}? This is a real Mainnet TRX transfer.`
        : action === 'transfer'
          ? `Send ${selectedAmount} TRX from Sponsor Wallet ${wallet.address} to ${recipientAddress}? This is an arbitrary-recipient native TRX Mainnet transfer.`
        : action === 'delegate'
          ? `Delegate ${selectedAmount} TRX-equivalent of ${selectedResource} from Sponsor Wallet ${wallet.address} to Owner Wallet ${ownerAddress}?`
          : action === 'undelegate'
            ? `Reclaim ${selectedAmount} TRX-equivalent of ${selectedResource} delegation from Owner Wallet ${ownerAddress} to Sponsor Wallet ${wallet.address}?`
            : action === 'unstake'
              ? `Initiate Stake 2.0 unfreezing of ${selectedAmount} TRX for ${selectedResource} in Sponsor Wallet ${wallet.address}? The TRX will remain locked for the current Mainnet unfreeze delay (normally 14 days) before it can be withdrawn.`
              : `Withdraw all currently matured Stake 2.0 TRX (${selectedAmount}) to Sponsor Wallet ${wallet.address}?`
    const acceptedForPreparation = await requestSponsorConfirmation({
      title: 'Review Sponsor Mainnet operation',
      confirmLabel: 'Continue to prepare unsigned intent',
      message: `${prompt}

This request is sent to the authenticated TRON Transfer Resource API. The Resource API prepares the exact unsigned Mainnet transaction. The imported Sponsor vault must sign it locally; the API must verify the Sponsor signer and permission, persist the signed payload before a single broadcast, and reconcile a solidified receipt. Mainnet execution is gated by the current production ledger, durability, resource and write-control checks. The API will reject this request unless every required gate is currently satisfied.`,
    })
    if (!acceptedForPreparation) return
    setBusy(true)
    try {
      const idempotencyKey = createIdempotencyKey()
      const intent = await sponsorApiRequest('/api/sponsor/intent', {
        method: 'POST', csrfToken: authCsrfToken,
        body: { operation: action, resource: ['topup', 'withdraw', 'transfer'].includes(action) ? 'TRX' : selectedResource, amountSun: String(amountSun), idempotencyKey, ...(action === 'transfer' ? { recipientAddress } : {}) },
      })
      if (typeof intent.message !== 'string' || typeof intent.intentId !== 'string') throw new Error('Sponsor API returned an invalid transaction intent.')
      const acceptedIntent = await requestSponsorConfirmation({
        title: 'Confirm exact Sponsor operation',
        confirmLabel: 'Prepare exact unsigned transaction',
        message: 'Confirm this exact Sponsor operation?\\n\\n' + intent.message + '\\n\\nThe Resource API will prepare and persist one unsigned transaction. The imported Sponsor Wallet will sign locally; the API will verify the signer and persist the transaction ID before broadcasting.',
      })
      if (!acceptedIntent) return
      const prepared = await sponsorApiRequest('/api/sponsor/operations/prepare', {
        method: 'POST', csrfToken: authCsrfToken,
        body: { intentId: intent.intentId, confirmPhrase: intent.confirmationPhrase },
      })
      const unsignedTransaction = prepared?.unsignedTransaction
      const feePolicy = prepared?.feePolicy
      const requiredBandwidthFeeSun = String(feePolicy?.requiredBandwidthFeeSun ?? '')
      const feeReserveSun = String(feePolicy?.reserveSun ?? '')
      if (!/^(?:0|[1-9][0-9]*)$/.test(requiredBandwidthFeeSun) || !/^[1-9][0-9]*$/.test(feeReserveSun)) {
        throw new Error('Sponsor API did not return a valid live Bandwidth fee estimate and protected reserve. No signature was requested.')
      }
      if (!unsignedTransaction?.txID || !/^[0-9a-f]{64}$/i.test(unsignedTransaction.txID)
        || typeof unsignedTransaction.raw_data_hex !== 'string'
        || prepared.sponsorAddress !== wallet.address || prepared.ownerAddress !== recipientAddress
        || prepared.operation !== action || prepared.resource !== (['topup', 'withdraw', 'transfer'].includes(action) ? 'TRX' : selectedResource)
        || prepared.amountSun !== String(amountSun)
        || !Array.isArray(unsignedTransaction.raw_data?.contract) || unsignedTransaction.raw_data.contract.length !== 1) {
        throw new Error('Sponsor API returned an invalid or mismatched unsigned Mainnet transaction. No signature was requested.')
      }
      setLastOperationReference(idempotencyKey)
      const preparedActivity = {
        transactionId: '', preparedTransactionId: unsignedTransaction.txID, operationReference: idempotencyKey,
        sponsorAddress: wallet.address, receiverAddress: target, action,
        resourceType: ['topup', 'withdraw', 'transfer'].includes(action) ? 'TRX' : selectedResource,
        stakeEquivalentSun: String(amountSun), status: 'prepared-awaiting-local-signature',
        createdAt: new Date().toISOString(),
      }
      recordActivity(preparedActivity)
      const expiration = Number(unsignedTransaction.raw_data?.expiration || 0)
      if (!Number.isSafeInteger(expiration) || expiration <= Date.now() + 5_000) {
        throw new Error('Prepared Sponsor transaction is too close to expiration. Refresh resources and prepare a new operation.')
      }
      const latestSponsorStatus = await sponsorApiRequest('/api/sponsor/status')
      setSponsorApiStatus(latestSponsorStatus)
      const serverKmsSigning = latestSponsorStatus?.signingMode === 'kms-server' && latestSponsorStatus?.kmsSigningReady === true
      if (latestSponsorStatus?.signingMode === 'kms-unavailable' || (latestSponsorStatus?.kmsSigningEnabled === true && !serverKmsSigning)) {
        throw new Error('Server-side KMS signing is enabled but its separate Owner/Sponsor key configuration is not ready. No signature or broadcast was attempted.')
      }
      const approvedLocalSigning = await requestSponsorConfirmation({
        title: 'Review exact unsigned Mainnet transaction',
        confirmLabel: serverKmsSigning ? 'Approve server-side Sponsor KMS signing' : 'Approve local Sponsor signing',
        message: 'Review the exact unsigned Mainnet transaction before ' + (serverKmsSigning ? 'server-side KMS signing' : 'local signing') + '.\\n\\nOperation: ' + action
          + '\\nSponsor: ' + wallet.address + '\\nRecipient: ' + recipientAddress + '\\nTransaction ID: ' + unsignedTransaction.txID
          + '\\nEstimated Bandwidth fee: ' + formatSunAsTrx(requiredBandwidthFeeSun) + ' TRX'
          + '\\nProtected liquid reserve: ' + formatSunAsTrx(feeReserveSun) + ' TRX'
          + '\\nExpires: ' + new Date(expiration).toLocaleString()
          + '\\n\\nThe fee estimate uses the current Mainnet Bandwidth price and transaction size. The API rechecks live balance, reserve and fee before its single broadcast attempt. ' + (serverKmsSigning ? 'The Resource API uses the separately provisioned Sponsor KMS key and verifies its public-key address before signing.' : 'Only the imported local Sponsor Wallet signs this transaction.')',
      })
      if (!approvedLocalSigning) {
        try {
          await sponsorApiRequest('/api/sponsor/operations/cancel', {
            method: 'POST', csrfToken: authCsrfToken, body: { operationReference: idempotencyKey },
          })
          recordActivity({ ...preparedActivity, status: 'cancelled-before-signing' })
          setLastOperationReference('')
        } catch {
          notify('warning', 'Unsigned Sponsor reservation remains open', 'The cancellation request could not reach the Resource API. Reconcile this operation after reconnecting; it will expire automatically.')
        }
        throw new Error('Sponsor signing cancelled. No signature or broadcast was attempted.')
      }
      let signedTransaction = null
      if (!serverKmsSigning) {
        try {
          signedTransaction = await signSponsorTransaction(wallet, unsignedTransaction)
          if (!signedTransaction || signedTransaction.txID !== unsignedTransaction.txID
            || signedTransaction.raw_data_hex !== unsignedTransaction.raw_data_hex
            || JSON.stringify(signedTransaction.raw_data) !== JSON.stringify(unsignedTransaction.raw_data)
            || !Array.isArray(signedTransaction.signature) || signedTransaction.signature.length !== 1
            || !/^[0-9a-f]{130}$/i.test(signedTransaction.signature[0])) {
            throw new Error('Local Sponsor signer changed the prepared transaction or returned an invalid signature. Nothing was submitted.')
          }
        } catch (error) {
          try {
            await sponsorApiRequest('/api/sponsor/operations/cancel', {
              method: 'POST', csrfToken: authCsrfToken, body: { operationReference: idempotencyKey },
            })
            recordActivity({ ...preparedActivity, status: 'cancelled-before-signing' })
            setLastOperationReference('')
          } catch {
            notify('warning', 'Unsigned Sponsor reservation remains open', 'The cancellation request could not reach the Resource API. Reconcile this operation after reconnecting; it will expire automatically.')
          }
          throw error
        }
      }
      const result = await sponsorApiRequest('/api/sponsor/operations/submit', {
        method: 'POST', csrfToken: authCsrfToken,
        body: { operationReference: idempotencyKey, ...(signedTransaction ? { signedTransaction } : {}) },
      })
      const transactionId = typeof result.transactionId === 'string' ? result.transactionId : ''
      if (transactionId) {
        setLastTx(transactionId)
        recordSecurityEvent(wallet.address, 'Sponsor transaction submitted by Resource API', action + ' ' + (['topup', 'withdraw'].includes(action) ? 'TRX' : selectedResource) + ' · ' + transactionId)
        const operationReference = result.operationReference || idempotencyKey
        setLastOperationReference(result.solidified || result.operationStatus === 'failed' ? '' : operationReference)
        const event = {
          transactionId, operationReference, sponsorAddress: wallet.address, receiverAddress: target, action,
          resourceType: ['topup', 'withdraw', 'transfer'].includes(action) ? 'TRX' : selectedResource, stakeEquivalentSun: String(amountSun),
          status: result.solidified ? (action === 'delegate' ? 'solidified-mainnet-verified' : 'solidified-mainnet-confirmed') : result.broadcast ? 'broadcast-pending-verification' : 'signed-not-broadcast',
          blockNumber: result.confirmationBlock || null, createdAt: new Date().toISOString(),
        }
        recordActivity(event)
        if (action === 'delegate') setLastDelegation(result.solidified || !result.broadcast ? null : event)
      }
      if (!transactionId && result.operationStatus === 'failed') {
        recordActivity({ ...preparedActivity, status: result.resultCode || 'failed' })
        setLastOperationReference('')
      }
      if (result.success && result.solidified) {
        notify('success', `${verb[0].toUpperCase() + verb.slice(1)} confirmed on Mainnet`, `Solidified transaction: ${transactionId}`)
      } else if (result.broadcast || result.operationStatus === 'broadcast-unknown') {
        if (action === 'delegate') setLastDelegation({
          transactionId, operationReference: result.operationReference || idempotencyKey, sponsorAddress: wallet.address, receiverAddress: ownerAddress,
          action, resourceType: selectedResource, stakeEquivalentSun: String(amountSun),
          status: 'broadcast-pending-verification', createdAt: new Date().toISOString(),
        })
        notify('info', 'Sponsor transaction awaiting solidification', `Transaction ID: ${transactionId || 'pending reconciliation'}. Do not submit it again; reconcile the existing operation.`)
      } else {
        throw new Error(result.resultCode || result.error || 'Sponsor transaction was not broadcast.')
      }
      await refresh({ quiet: true })
      return result.success === true && result.solidified === true
    } catch (error) {
      notify('error', 'Sponsor Resource API operation failed', error instanceof Error ? error.message : 'The Sponsor transaction was not completed.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function runResourceAutomation(resource) {
    if (!wallet || !tronWeb || busy) return
    if (!snapshot?.checkedAt) { notify('info', 'Live resource snapshot required', 'Refresh Sponsor and Owner Mainnet resources before provisioning.'); return }
    const checkedAt = Date.parse(snapshot.checkedAt)
    if (!Number.isFinite(checkedAt) || Date.now() - checkedAt > 90_000) {
      await refresh({ quiet: true })
      notify('info', 'Resource snapshot refreshed', 'Review the new live snapshot, then run the provisioning check again. No transaction was sent.')
      return
    }
    if (sponsorApiStatus?.transactionExecutionAvailable !== true) {
      notify('error', 'Sponsor execution is not ready', 'Sponsor execution requires the released ledger control, approved database identity, verified durability, enrolled local signer and explicit Mainnet release configuration. No transaction was sent.')
      return
    }
    try {
      const protectedReserveSun = parseTrx(String(sponsorApiStatus?.feePolicy?.protectedReserveTrx || '2'))
      const target = resource === 'ENERGY' ? energyTarget : bandwidthTarget
      const ownerAvailable = resource === 'ENERGY' ? snapshot.ownerEnergyAvailable : snapshot.ownerBandwidthAvailable
      const maxDelegatableSun = resource === 'ENERGY' ? snapshot.maxEnergyDelegatableSun : snapshot.maxBandwidthDelegatableSun
      const plan = planSponsorResourceProvisioning({
        resource,
        target,
        ownerAvailable: String(Math.max(0, Math.floor(Number(ownerAvailable || 0)))),
        maxDelegatableSun: String(maxDelegatableSun || '0'),
        sponsorBalanceSun: String(snapshot.trxSun || '0'),
        protectedReserveSun: String(protectedReserveSun),
        network: {
          totalEnergyLimit: snapshot.totalEnergyLimit,
          totalEnergyWeight: snapshot.totalEnergyWeight,
          totalNetLimit: snapshot.totalNetLimit,
          totalNetWeight: snapshot.totalNetWeight,
        },
        stakingEnabled: sponsorApiStatus?.stakingPolicy?.enabled === true,
      })
      if (plan.reason === 'target-met') {
        notify('success', resource + ' target already met', 'The latest live Owner resource snapshot meets the configured target. No transaction is needed.')
        return
      }
      if (!plan.ready || !plan.action || !plan.amountSun) {
        notify('error', 'Resource provisioning blocked', plan.message || ('No safe ' + resource + ' action is available: ' + plan.reason + '. No transaction was sent.'))
        return
      }
      const amountTrx = formatSunAsTrx(plan.amountSun)
      const explanation = plan.action === 'stake'
        ? 'This is the incremental Stake 2.0 amount after accounting for current Sponsor delegation capacity. After solidification, refresh live resources and run the check again before delegating.'
        : 'Existing confirmed Sponsor stake can cover the estimated resource deficit. This will delegate the calculated amount to the Owner Wallet.'
      if (!window.confirm('Provision Owner ' + resource + ' target?\n\nNext action: ' + plan.action.toUpperCase() + ' ' + amountTrx + ' TRX-equivalent.\nEstimated resource deficit: ' + Number(plan.deficit).toLocaleString() + '.\n\n' + explanation + '\n\nThis still requires the separate exact-intent Sponsor signature and confirmation.')) return
      const confirmed = await submitResourceTransaction(plan.action, { amount: amountTrx, resource })
      if (confirmed && plan.action === 'stake') {
        notify('info', 'Stake confirmed — delegation is next', 'The stake transaction is solidified. Run the provisioning check again after the refreshed Mainnet resource snapshot; the app will not assume the new capacity before verifying it.')
      } else if (confirmed && plan.action === 'delegate') {
        notify('success', 'Owner resource delegation confirmed', 'The Sponsor delegation is solidified. Refresh Owner resource state before starting deployment or another contract write.')
      }
    } catch (error) {
      notify('error', 'Resource planning failed closed', error instanceof Error ? error.message : 'Could not prepare a safe Mainnet resource action.')
    }
  }

  async function cancelLastPreparedOperation() {
    if (!wallet || !lastOperationReference || busy) return
    const local = activity.find((item) => item.operationReference === lastOperationReference)
    if (local?.status !== 'prepared-awaiting-local-signature') return
    setBusy(true)
    try {
      await sponsorApiRequest('/api/sponsor/operations/cancel', {
        method: 'POST', csrfToken: authCsrfToken, body: { operationReference: lastOperationReference },
      })
      recordActivity({ ...local, status: 'cancelled-before-signing' })
      setLastOperationReference('')
      notify('success', 'Unsigned Sponsor reservation cancelled', 'No Sponsor signature or broadcast was submitted.')
    } catch (error) {
      notify('error', 'Sponsor cancellation unavailable', error instanceof Error ? error.message : 'The unsigned reservation could not be cancelled.')
    } finally { setBusy(false) }
  }

  async function reconcileLastSponsorOperation() {
    if (!wallet || !tronWeb || !lastOperationReference || busy) return
    const local = activity.find((item) => item.operationReference === lastOperationReference)
    setBusy(true)
    try {
      const result = await sponsorApiRequest('/api/sponsor/operations/' + encodeURIComponent(lastOperationReference))
      const operation = result.operation || {}
      if (operation.status === 'confirmed') {
        const confirmed = {
          ...(local || {}),
          transactionId: operation.transaction_id || local?.transactionId || '',
          operationReference: lastOperationReference,
          sponsorAddress: operation.sponsor_address || wallet.address,
          receiverAddress: ['stake', 'unstake', 'withdraw'].includes(operation.operation) ? (operation.sponsor_address || wallet.address) : (operation.recipient_address || operation.owner_address || ownerAddress),
          action: operation.operation || local?.action,
          resourceType: operation.resource || local?.resourceType,
          stakeEquivalentSun: operation.amount_sun || local?.stakeEquivalentSun,
          status: operation.operation === 'delegate' ? 'solidified-mainnet-verified' : 'solidified-mainnet-confirmed',
          blockNumber: operation.confirmation_block || null,
          verifiedAt: new Date().toISOString(),
        }
        recordActivity(confirmed)
        setLastDelegation(null)
        setLastOperationReference('')
        notify('success', 'Sponsor operation reconciled', 'The existing transaction is confirmed in solidified TRON Mainnet state.')
        await refresh({ quiet: true })
      } else if (operation.status === 'failed') {
        recordActivity({
          ...(local || {}), transactionId: operation.transaction_id || local?.transactionId || '',
          operationReference: lastOperationReference, status: operation.result_code || 'failed',
        })
        setLastOperationReference('')
        notify('info', 'Sponsor operation closed', 'The ledger reports ' + String(operation.result_code || 'failed') + '. No replacement transaction was created.')
      } else {
        if (['signed-not-broadcast', 'broadcast-unknown'].includes(operation.status)) {
          recordActivity({
            ...(local || {}), transactionId: operation.transaction_id || local?.transactionId || '',
            operationReference: lastOperationReference, status: operation.status,
          })
        }
        notify('info', 'Sponsor operation still pending', 'Ledger status: ' + String(operation.status || 'unknown') + '. Do not create a replacement operation.')
      }
    } catch (error) {
      notify('error', 'Sponsor reconciliation unavailable', error instanceof Error ? error.message : 'Could not reconcile the saved Sponsor operation.')
    } finally { setBusy(false) }
  }

  async function verifyLastDelegation() {
    if (!lastDelegation || !wallet || !tronWeb || busy) return
    setBusy(true)
    try {
      const payload = await sponsorApiRequest('/api/tron/sponsorship/resource-delegations/verify-wallet', {
        method: 'POST', csrfToken: authCsrfToken,
        body: {
          network: 'mainnet', transactionId: lastDelegation.transactionId,
          sponsorAddress: lastDelegation.sponsorAddress, receiverAddress: lastDelegation.receiverAddress,
          resourceType: lastDelegation.resourceType, stakeEquivalentSun: lastDelegation.stakeEquivalentSun,
        },
      })
      if (payload.verified !== true || payload.persistence?.persisted !== true) {
        const detail = payload.message || payload.resultCode || payload.error || 'The delegation is not yet confirmed in solidified Mainnet state.'
        recordActivity({ ...lastDelegation, status: 'verification-pending', verificationMessage: detail })
        notify('info', 'Mainnet verification pending', detail)
        return
      }
      const verified = { ...lastDelegation, status: 'solidified-mainnet-verified', blockNumber: payload.blockNumber, verifiedAt: new Date().toISOString() }
      recordActivity(verified)
      recordSecurityEvent(wallet.address, 'Delegation verified', 'Solidified Mainnet block ' + payload.blockNumber + ' verified by the Tron Transfer Resource API.')
      setLastDelegation(null)
      notify('success', 'Delegation independently verified', 'Solidified Mainnet block ' + payload.blockNumber + '; verified record persisted in the Sponsor ledger.')
      await refresh({ quiet: true })
    } catch (error) {
      notify('error', 'Mainnet verification unavailable', error instanceof Error ? error.message : 'Could not reach the Sponsor Resource API.')
    } finally { setBusy(false) }
  }

  const energyAvailable = Math.max(0, (snapshot?.energyLimit || 0) - (snapshot?.energyUsed || 0))
  const energyTargetValid = /^[1-9][0-9]{0,14}$/.test(energyTarget) && Number.isSafeInteger(Number(energyTarget))
  const bandwidthTargetValid = /^[1-9][0-9]{0,14}$/.test(bandwidthTarget) && Number.isSafeInteger(Number(bandwidthTarget))
  const ownerEnergyDeficit = energyTargetValid ? Math.max(0, Number(energyTarget) - (snapshot?.ownerEnergyAvailable || 0)) : 0
  const ownerBandwidthDeficit = bandwidthTargetValid ? Math.max(0, Number(bandwidthTarget) - (snapshot?.ownerBandwidthAvailable || 0)) : 0
  const energyStakeEstimate = estimateStakeSun('ENERGY', ownerEnergyDeficit, snapshot)
  const bandwidthStakeEstimate = estimateStakeSun('BANDWIDTH', ownerBandwidthDeficit, snapshot)
  const bandwidthAvailable = Math.max(0, (snapshot?.netLimit || 0) - (snapshot?.netUsed || 0))
  const freeBandwidthAvailable = Math.max(0, (snapshot?.freeNetLimit || 0) - (snapshot?.freeNetUsed || 0))

  useEffect(() => {
    if (!wallet || !snapshot || !energyTargetValid || !bandwidthTargetValid) return
    const shortfall = ownerEnergyDeficit > 0 || ownerBandwidthDeficit > 0
    const nextState = shortfall ? 'shortfall' : 'ready'
    if (resourceAlertState.current !== nextState) {
      if (shortfall) notify('info', 'Owner resources below target', 'Energy shortfall: ' + ownerEnergyDeficit.toLocaleString() + ' units; Bandwidth shortfall: ' + ownerBandwidthDeficit.toLocaleString() + ' bytes. Review the prepared stake estimates before signing.')
      else if (resourceAlertState.current === 'shortfall') notify('success', 'Owner resource targets met', 'The latest confirmed resource snapshot meets both configured targets.')
      resourceAlertState.current = nextState
    }
  }, [wallet?.address, snapshot, energyTargetValid, bandwidthTargetValid, ownerEnergyDeficit, ownerBandwidthDeficit, notify, ownerAddress])

  useEffect(() => { resourceAlertState.current = 'unknown' }, [wallet?.address])
  useEffect(() => { if (!wallet) setSponsorSignerAcceptance(null) }, [wallet?.address])



  return <section className="sponsor-manager">
    <CenterToast toast={toast} onClose={() => setToast(null)}/>
    <header className="sponsor-manager-header">
      <div><span className="sponsor-eyebrow">PRIVATE SPONSOR CONSOLE · TRON MAINNET</span><h2>TRON TRANSFER SPONSOR</h2><p>Independent treasury workspace for resource capacity, owner funding, delegation and transaction audit.</p></div>
      <span className="sponsor-network-pill"><i/> TRON MAINNET · LIVE DATA CHECK</span>
    </header>
    {wallet && tronWeb && <section className="sponsor-signer-acceptance" aria-label="Sponsor local signer acceptance">
      <div>
        <span className="sponsor-eyebrow">LOCAL SIGNER · SIGN-ONLY</span>
        <h3>Sponsor vault key-control check</h3>
        <p>Signs a one-time challenge bound to the independent Sponsor session. The Resource API verifies the recovered Sponsor address; no transaction is created or broadcast.</p>
        {sponsorSignerAcceptance && <small className="trax-signer-acceptance-result" role="status">Verified {new Date(sponsorSignerAcceptance.verifiedAt).toLocaleString()} · {sponsorSignerAcceptance.address}</small>}
        {sponsorSignerAcceptance && <small className="trax-signer-acceptance-result" role="status">{sponsorSignerAcceptance.auditRecorded ? 'Saved to the Sponsor security audit log.' : 'Signature verified, but durable audit logging is unavailable. Retry when the Resource API is healthy.'}</small>}
      </div>
      <button type="button" className="sponsor-secondary" disabled={busy} onClick={() => void verifySponsorLocalSigner()}>Run sign-only acceptance</button>
    </section>}
    <div className="sponsor-workspace-context" aria-live="polite"><span>SPONSOR WORKSPACE</span><b>{({ sponsor: 'Dashboard Home', 'sponsor-assets': 'Assets', 'sponsor-resources': 'Stake 2.0', 'sponsor-automation': 'Provide resources to Owner', 'sponsor-activity': 'Activity & audit' })[activePage] || 'Sponsor operations'}</b><small>TRON Mainnet · Independent Sponsor wallet</small></div>

    {activePage === 'sponsor' && <section className="sponsor-card">
      <div className="sponsor-card-heading"><ShieldCheck/><div><h3>Sponsor Resource API execution readiness</h3><p>Independent local vault, exact-intent verification and durable operation ledger.</p></div></div>
      <p className="sponsor-muted">API: {sponsorApiStatus?.success ? 'reachable' : 'checking / unavailable'} · PostgreSQL: {formatSponsorDatabaseStatus(sponsorApiStatus?.databaseStatus, sponsorApiStatus)} · Ledger durability: {sponsorApiStatus?.ledgerDurabilityVerified ? 'backup & restore verified' : 'not verified'} · Ledger writes: {sponsorApiStatus?.sponsorWritesPaused ? 'paused for maintenance' : 'available subject to execution gates'} · Session auth: {sponsorApiStatus?.sessionAuthenticationConfigured ? 'configured' : 'missing'} · Local signer implementation: {sponsorApiStatus?.localSignerReady ? 'present' : 'blocked'} · Legacy server signer: disabled · Broadcast gate: {sponsorApiStatus?.broadcastAvailable === true ? 'enabled' : 'disabled'} · Client signing gate: {sponsorApiStatus?.clientSigningAvailable === true ? 'enabled' : 'disabled'} · Stake policy: {sponsorApiStatus?.stakingPolicy?.enabled ? 'enabled · manual amount bounded by live balance and reserve' : 'disabled'} · Owner top-up: {sponsorApiStatus?.ownerTopupPolicy?.enabled ? 'enabled · manual amount bounded by live balance and reserve' : 'disabled'} · Owner authentication boundary: {sponsorApiStatus?.ownerAdminSessionConfiguredForLedgerRelease ? 'guarded bootstrap and pause/release actions only' : 'not configured'} · Reserve: {sponsorApiStatus?.feePolicy?.protectedReserveTrx || '2'} TRX · Fee model: live Mainnet Bandwidth price, balance-checked</p>
      {!sponsorApiStatus?.transactionExecutionAvailable && <p className="sponsor-warning">{sponsorApiStatus?.sponsorWritesPaused ? 'Sponsor ledger writes are paused for a database migration or maintenance window. Signing and broadcasting are blocked until the destination ledger is verified and explicitly re-enabled.' : sponsorApiStatus?.ledgerDurabilityVerified !== true ? 'Sponsor writes are blocked until a non-expiring production database, verified backup and tested restore are explicitly attested by the operator.' : sponsorApiStatus?.error || 'Local Sponsor-vault signing is implemented, but live Mainnet execution remains gated by database acceptance, durability, resource preflight and explicit release approval. No server-side private-key signer is used.'}</p>}
      {sponsorApiStatus?.transactionExecutionAvailable && <p className="sponsor-security-note"><ShieldCheck/> The imported Sponsor vault signs the exact prepared transaction; the Resource API verifies, persists and reconciles it.</p>}
      <section className="sponsor-card" aria-label="Sponsor production acceptance checks">
        <div className="sponsor-card-heading"><ShieldCheck/><div><h3>Sponsor pre-release readiness review</h3><p>Pre-release checklist: {sponsorApiStatus?.acceptance?.state || 'checking'} · This checklist tracks guarded release prerequisites. Live Sponsor execution availability is reported separately above.</p></div></div>
        <div className="sponsor-release-checks">{(sponsorApiStatus?.acceptance?.checks || []).map(check => <div key={check.id}><span>{check.id.replaceAll('-', ' ')}</span><b className={check.state === 'passed' ? 'passed' : 'blocked'}>{check.state}</b></div>)}</div>
        <p className="sponsor-muted">Sponsor write release is evaluated separately below. The database pause, explicit release flag, broadcast gate and client-signing gate remain independent controls.</p>
      </section>
      {activePage === 'sponsor' && ['schema-missing', 'control-row-missing'].includes(sponsorApiStatus?.databaseStatus) && <div className="sponsor-ledger-bootstrap">
        <button type="button" className="sponsor-secondary" disabled={busy || !ownerAdminReady} onClick={() => void bootstrapSponsorLedger()}>{busy ? 'Checking database…' : 'Initialize paused Sponsor ledger schema'}</button>
        <p className="sponsor-warning">This creates the missing ledger tables only. It does not migrate historical records, enable writes, sign transactions or broadcast to Mainnet.</p>
      </div>}
      {activePage === 'sponsor' && sponsorApiStatus?.databaseStatus === 'ready' && <div className="sponsor-ledger-release">
        <div className="sponsor-card-heading"><ShieldCheck/><div><h3>Sponsor Mainnet write control</h3><p>{sponsorApiStatus.sponsorWritesPaused ? 'Sponsor ledger writes are paused.' : sponsorApiStatus.transactionExecutionAvailable ? 'Sponsor ledger writes are enabled.' : 'The control row is unpaused, but Mainnet execution remains blocked by a safety gate.'}</p></div></div>
        {sponsorApiStatus.sponsorWritesPaused ? <>
          <p className="sponsor-warning">Release is a separate Owner-authorized administrative action. It requires the explicit Render release flag, approved database identity, verified backup and restore, independent wallet identities, local Sponsor signer and enabled Mainnet transaction engine. This action only changes the ledger write-control row; it does not sign or broadcast a transaction.</p>
          <div className="sponsor-release-checks">{(sponsorApiStatus.writesReleaseChecks || []).map(check => <div key={check.id}><span>{check.id.replaceAll('-', ' ')}</span><b className={check.state === 'passed' ? 'passed' : 'blocked'}>{check.state}</b></div>)}</div>
          <label className="sponsor-field">Type ENABLE_SPONSOR_MAINNET_WRITES to release Sponsor writes<input value={sponsorControlPhrase} onChange={event => setSponsorControlPhrase(event.target.value)} autoComplete="off" spellCheck="false"/></label>
          <button type="button" className="sponsor-primary" disabled={busy || !ownerAdminReady || !sponsorReleaseChecksPassed(sponsorApiStatus) || sponsorControlPhrase !== 'ENABLE_SPONSOR_MAINNET_WRITES'} onClick={() => void changeSponsorWriteControl(false)}>Enable Sponsor Mainnet writes</button>
        </> : <>
          <p className="sponsor-warning">When all execution gates pass, Sponsor operations use the independent Sponsor session, local signing, resource preflight and receipt checks. Pause writes immediately if the ledger, wallet identity or Mainnet execution state needs review.</p>
          <label className="sponsor-field">Type PAUSE_SPONSOR_MAINNET_WRITES to pause Sponsor writes<input value={sponsorControlPhrase} onChange={event => setSponsorControlPhrase(event.target.value)} autoComplete="off" spellCheck="false"/></label>
          <button type="button" className="sponsor-danger" disabled={busy || !ownerAdminReady || sponsorControlPhrase !== 'PAUSE_SPONSOR_MAINNET_WRITES'} onClick={() => void changeSponsorWriteControl(true)}>Pause Sponsor Mainnet writes</button>
        </>}
        {!ownerAdminReady && <p className="sponsor-muted">Sign in once through Owner Admin to authorize this control. No separate workspace password is required.</p>}
      </div>}
      {activePage === 'sponsor' && <section className="sponsor-card sponsor-admin-authorization">
        <div className="sponsor-card-heading"><ShieldCheck/><div><h3>Owner Admin authorization</h3><p>{ownerAdminReady ? 'Owner account session verified for guarded Sponsor administration.' : 'The primary Owner Admin application session authorizes guarded Sponsor administration.'}</p></div></div>
        
        <div className="sponsor-actions"><button type="button" className="sponsor-secondary" disabled={busy || ownerAdminReady} onClick={() => void loginOwnerAdmin()}>{ownerAdminReady ? 'Owner Admin session active' : 'Verify existing Owner Admin session'}</button></div>
        <p className="sponsor-muted">Sponsor transactions require only the independent Sponsor session and Sponsor CSRF proof. The Owner session is used only for the separately guarded ledger bootstrap and explicit pause/release controls. No static Sponsor Admin token is sent from the browser.</p>
        {wallet && <div className="sponsor-actions sponsor-home-shortcuts" aria-label="Sponsor workspace shortcuts"><button type="button" className="sponsor-secondary" onClick={() => onNavigate('sponsor-assets')}>Open Assets</button><button type="button" className="sponsor-secondary" onClick={() => onNavigate('sponsor-resources')}>Open Stake 2.0</button><button type="button" className="sponsor-secondary" onClick={() => onNavigate('sponsor-automation')}>Provide resources to Owner</button><button type="button" className="sponsor-secondary" onClick={() => onNavigate('sponsor-activity')}>View Activity</button></div>}
      </section>}
    </section>}

    {activePage === 'sponsor' && !wallet && !managedSponsorAddress && <section className="sponsor-card sponsor-unlock-card">
      <div className="sponsor-card-heading"><LockKeyhole/><div><h3>Sponsor Workspace</h3><p>Owner Admin sign-in establishes the paired Sponsor role session automatically. No separate Sponsor login is needed.</p></div></div>
      {saved === null ? <p className="sponsor-warning">Sponsor enrollment status could not be verified. Refresh the Sponsor workspace before entering credentials.</p> : saved === false ? <>
        <label className="sponsor-field">Existing Sponsor password<input type="password" value={authInitialPassword} onChange={event => setAuthInitialPassword(event.target.value)} autoComplete="current-password" minLength={12}/></label>
        <label className="sponsor-field">New Sponsor account password<input type="password" value={authPassword} onChange={event => setAuthPassword(event.target.value)} autoComplete="new-password" minLength={8}/><small>Minimum 8 characters. This password protects application access; it is separate from the local wallet-vault password.</small></label>
        <label className="sponsor-field">Confirm new Sponsor password<input type="password" value={authConfirmPassword} onChange={event => setAuthConfirmPassword(event.target.value)} autoComplete="new-password" minLength={8}/></label>
        <div className="sponsor-actions"><button type="button" className="sponsor-primary" disabled={busy || authPassword.length < 8 || authInitialPassword.length < 12 || authConfirmPassword !== authPassword} onClick={() => void enrollSponsorWallet()}>{busy ? 'Creating…' : 'Create Sponsor account'}</button></div>
      </> : <>
        {authRecoveryMode && <label className="sponsor-field">One-time Owner Admin recovery token<input type="password" value={authRecoveryToken} onChange={event => setAuthRecoveryToken(event.target.value)} autoComplete="off"/></label>}
        <label className="sponsor-field">{authRecoveryMode ? 'New Owner Admin password' : 'Sponsor account password'}<input type="password" value={authPassword} onChange={event => setAuthPassword(event.target.value)} autoComplete={authRecoveryMode ? 'new-password' : 'current-password'} minLength={8}/><small>{authRecoveryMode ? 'Use the new password you want to set. Recovery tokens are single-use and expire after 30 minutes.' : 'This is the same Owner Admin password used by the Owner workspace; the independent Sponsor private key remains in its local encrypted vault.'}</small></label>
        {authRecoveryMode && <label className="sponsor-field">Confirm new Sponsor password<input type="password" value={authRecoveryConfirmPassword} onChange={event => setAuthRecoveryConfirmPassword(event.target.value)} autoComplete="new-password" minLength={8}/></label>}
        <div className="sponsor-actions"><button type="button" className="sponsor-primary" disabled={busy || authPassword.length < 8 || (authRecoveryMode && (authRecoveryToken.length < 32 || authRecoveryConfirmPassword !== authPassword))} onClick={() => void (authRecoveryMode ? recoverSponsorPassword() : loginSponsorWallet())}>{busy ? 'Working…' : authRecoveryMode ? 'Recover Owner Admin password' : 'Login to Sponsor Workspace'}</button>{!authRecoveryMode && <button type="button" className="sponsor-secondary" disabled={busy} onClick={() => {setAuthRecoveryMode(true);setAuthPassword('');setAuthRecoveryToken('');setAuthRecoveryConfirmPassword('')}}>Recover password</button>}{authRecoveryMode && <button type="button" className="sponsor-secondary" disabled={busy} onClick={() => {setAuthRecoveryMode(false);setAuthPassword('');setAuthRecoveryToken('');setAuthRecoveryConfirmPassword('')}}>Back to Owner Admin login</button>}</div>
      </>}
      <p className="sponsor-security-note"><ShieldCheck/> Owner Admin is the single application sign-in. Owner and Sponsor private keys remain separate and encrypted locally; neither is sent to the Resource API.</p>
    </section>}
    
    {activePage === 'sponsor' && managedSponsorAddress && !wallet && (!vaultSaved || replacing) && <section className="sponsor-card">
      <div className="sponsor-card-heading"><Wallet/><div><h3>Import existing Sponsor Wallet</h3><p>Import only the existing Sponsor account that matches the authenticated Sponsor address. No Create Wallet flow.</p></div></div>
      <p className="sponsor-muted">Authenticated Sponsor address: <b>{managedSponsorAddress}</b></p>
      <div className="sponsor-import-tabs">{[['private-key','Private key'],['keystore','V3 Keystore JSON'],['mnemonic','Mnemonic phrase']].map(([id,label]) => <button key={id} type="button" className={mode === id ? 'active' : ''} onClick={() => {setMode(id);setCredential('')}}>{label}</button>)}</div>
      {mode === 'keystore' ? <label className="sponsor-field">Keystore JSON<input type="file" accept=".json,application/json" onChange={async event => {const file=event.target.files?.[0];if(file){try{setCredential(await file.text())}catch{notify('error','Keystore read failed','Could not read the selected file.')}}}}/><small>Standard V3-compatible keystore JSON.</small></label> : <label className="sponsor-field">{mode === 'private-key' ? 'Sponsor private key' : 'Sponsor recovery mnemonic'}<textarea value={credential} onChange={event => setCredential(event.target.value)} rows={mode === 'mnemonic' ? 3 : 2} autoComplete="off" spellCheck="false"/></label>}
      {mode === 'keystore' && <label className="sponsor-field">Keystore password<input type="password" value={keystorePassword} onChange={event => setKeystorePassword(event.target.value)} autoComplete="off"/></label>}
      <div className="sponsor-actions"><button type="button" className="sponsor-primary" disabled={busy || !credential.trim()} onClick={() => void importWallet()}>{busy ? 'Encrypting…' : 'Import & encrypt Sponsor Wallet'}</button>{replacing && <button type="button" className="sponsor-secondary" onClick={() => {setReplacing(false);setVaultSaved(hasSavedSponsorWallet());setCredential('');setVaultPassword('')}}>Cancel replacement</button>}</div>
      <p className="sponsor-security-note"><ShieldCheck/> Never paste credentials into chat. The private key is not sent to the Resource API. Sponsor transaction writes remain disabled until production database durability, backup/restore, live resource preflight, independent security review and explicit Mainnet release approval are accepted.</p>
    </section>}

    {activePage === 'sponsor' && managedSponsorAddress && !wallet && vaultSaved && !replacing && <section className="sponsor-card sponsor-unlock-card">
      <div className="sponsor-card-heading"><LockKeyhole/><div><h3>Encrypted Sponsor Wallet saved</h3><p>Unlock the separate local vault for the authenticated Sponsor account.</p></div></div>
      <p className="sponsor-muted">Authenticated Sponsor address: <b>{managedSponsorAddress}</b> · Saved vault: <b>{getSavedSponsorWalletAddress()}</b> · {deviceUnlockReady ? 'This browser is enrolled for passwordless device unlock.' : 'One-time device enrollment is pending.'}</p>
      {!deviceUnlockReady && <label className="sponsor-field">Previous local vault password<input type="password" value={unlockPassword} onChange={event => setUnlockPassword(event.target.value)} minLength={8} autoComplete="current-password"/><small>Only required to recover an older vault or after this browser loses its protected device key.</small></label>}
      {vaultMigrationRequired && <label className="sponsor-field">Previous Sponsor vault password (one-time migration)<input type="password" value={legacyVaultPassword} onChange={event => setLegacyVaultPassword(event.target.value)} autoComplete="current-password"/></label>}
      <div className="sponsor-actions"><button type="button" className="sponsor-primary" disabled={busy || (!deviceUnlockReady && !unlockPassword)} onClick={() => void unlockWallet()}><UnlockKeyhole size={16}/>{busy ? 'Unlocking…' : 'Unlock Sponsor Wallet'}</button><button type="button" className="sponsor-secondary" onClick={beginReplace}>Replace / import another</button></div>
      <button type="button" className="sponsor-danger-link" onClick={removeVault}>Remove encrypted local backup</button>
    </section>}

    {!wallet && activePage !== 'sponsor' && <section className="sponsor-card sponsor-page-locked"><div className="sponsor-card-heading"><LockKeyhole/><div><h3>Sponsor Wallet is locked</h3><p>Unlock the Sponsor Wallet from Overview to access its live data and existing operations.</p></div></div><button type="button" className="sponsor-primary" onClick={() => onNavigate('sponsor')}>Open Sponsor Overview</button></section>}
    {wallet && <div className="sponsor-dashboard">
      {activePage === "sponsor-assets" && <section id="sponsor-assets" className="sponsor-card sponsor-wallet-summary">
        <div className="sponsor-card-heading"><Wallet/><div><h3>Sponsor Wallet Overview</h3><p>{wallet.address}</p></div></div>
        <div className="sponsor-wallet-actions"><span className="sponsor-status"><i/> Imported local vault · Unlocked</span><button onClick={() => void refresh()} disabled={busy}><RefreshCw size={15}/> Refresh</button><button onClick={() => lockWallet()}><LockKeyhole size={15}/> Lock</button><button onClick={logoutWallet}><LogOut size={15}/> Logout</button><button onClick={beginReplace}>Replace</button></div>
        <div className="sponsor-metric-grid">
          <article><small>TRX BALANCE</small><strong>{snapshot ? formatAmount(snapshot.trxSun) : '—'}</strong></article>
          <article><small>OFFICIAL USDT</small><strong>{snapshot ? (Number(snapshot.usdt) / 1e6).toLocaleString(undefined,{maximumFractionDigits:6}) : '—'}</strong></article>
          <article><small>ENERGY AVAILABLE</small><strong>{snapshot ? energyAvailable.toLocaleString() : '—'}</strong><small>{snapshot ? `${snapshot.energyUsed.toLocaleString()} used / ${snapshot.energyLimit.toLocaleString()} limit` : 'Refresh to read'}</small></article>
          <article><small>BANDWIDTH AVAILABLE</small><strong>{snapshot ? Number(snapshot.maxSingleTransactionBandwidth || Math.max(bandwidthAvailable, freeBandwidthAvailable)).toLocaleString() : '—'}</strong><small>{snapshot ? `${bandwidthAvailable.toLocaleString()} staked + ${freeBandwidthAvailable.toLocaleString()} free` : 'Refresh to read'}</small></article>
        </div>
        <WalletDepositPanel role="Sponsor" address={wallet.address} addressHex={tronWeb.address.toHex(wallet.address)} transactions={walletTransactions} tokenTransfers={walletTokenTransfers} transactionsAvailable={walletTransactionsAvailable} tokenTransfersAvailable={walletTokenTransfersAvailable} onRefresh={() => void refresh({ quiet: true })} refreshing={busy}/>
        <p className="sponsor-muted">Owner recipient: <code>{ownerAddress}</code></p>
        <p className="sponsor-muted">Session protection: automatically revokes the backend password session after 5 minutes without activity or 60 seconds with this page in the background.</p>
        {snapshot?.resourceReadSource && <p className="sponsor-muted">Resource data source: {snapshot.resourceReadSource === 'resource-api' ? 'TRON Transfer Resource API' : 'Direct TronWeb fallback'}{snapshot.resourceRpcProviders ? ' · ' + Object.values(snapshot.resourceRpcProviders).join(' / ') : ''}</p>}
        {snapshot?.checkedAt && <p className="sponsor-muted">Last live check: {new Date(snapshot.checkedAt).toLocaleString()}</p>}
        {lastTx && <p className="sponsor-tx-link">Last transaction: <a href={`https://tronscan.org/#/transaction/${lastTx}`} target="_blank" rel="noreferrer">{lastTx}</a></p>}
      </section>}

      {activePage === "sponsor-assets" && wallet && <section className="sponsor-card sponsor-account-security">
        <details>
          <summary><ShieldCheck size={17}/> Sponsor account security and active sessions</summary>
          <form className="sponsor-security-password-form" onSubmit={changeSponsorPassword}>
            <label className="sponsor-field">Current Owner Admin password<input type="password" value={currentSponsorPassword} onChange={event=>setCurrentSponsorPassword(event.target.value)} autoComplete="current-password" required/></label>
            <label className="sponsor-field">New Owner Admin password<input type="password" value={newSponsorPassword} onChange={event=>setNewSponsorPassword(event.target.value)} autoComplete="new-password" minLength={8} required/></label>
            <label className="sponsor-field">Confirm new password<input type="password" value={confirmSponsorPassword} onChange={event=>setConfirmSponsorPassword(event.target.value)} autoComplete="new-password" minLength={8} required/></label>
            <button type="submit" className="sponsor-primary" disabled={busy||currentSponsorPassword.length===0||newSponsorPassword.length<8||confirmSponsorPassword!==newSponsorPassword}>Change Owner Admin password</button>
          </form>
          <div className="sponsor-session-heading"><div><b>Active Sponsor sessions</b><p className="sponsor-muted">Session tokens are never displayed. Password changes revoke all previous sessions.</p></div><button type="button" className="sponsor-secondary" disabled={busy} onClick={()=>void refreshSponsorSessions()}>Refresh sessions</button></div>
          <div className="sponsor-session-list">
            {sponsorSessions.length===0 && <p className="sponsor-muted">No active Sponsor sessions were returned.</p>}
            {sponsorSessions.map(session=><article key={session.session_id} className="sponsor-session-row"><div><b>{session.current?'This browser':'Other browser session'}</b><small>Session #{session.session_id} · Last active {session.last_seen_at?new Date(session.last_seen_at).toLocaleString():'Unknown'}</small></div>{!session.current&&<button type="button" className="sponsor-secondary" disabled={busy} onClick={()=>void revokeSponsorSession(session.session_id)}>Revoke</button>}</article>)}
          </div>
          <button type="button" className="sponsor-secondary" disabled={busy||sponsorSessions.filter(session=>!session.current).length===0} onClick={()=>void revokeOtherSponsorSessions()}>Revoke all other Sponsor sessions</button>
        </details>
      </section>}

      {activePage === "sponsor-resources" && <section id="sponsor-resources" className="sponsor-card">
        <div className="sponsor-card-heading"><ArrowDownUp/><div><h3>Resource &amp; Stake 2.0 Management</h3><p>Stake, delegate, reclaim, initiate unstaking, and withdraw matured Sponsor TRX.</p></div></div>
        <div className="sponsor-engine-grid" aria-label="Live Sponsor staking and resource performance">
          <div><small>SPONSOR LIQUID TRX</small><strong>{snapshot ? formatSunAsTrx(snapshot.trxSun) + ' TRX' : '—'}</strong></div>
          <div><small>SPONSOR ENERGY STAKED</small><strong>{snapshot ? formatSunAsTrx(snapshot.frozenEnergySun) + ' TRX' : '—'}</strong></div>
          <div><small>SPONSOR BANDWIDTH STAKED</small><strong>{snapshot ? formatSunAsTrx(snapshot.frozenBandwidthSun) + ' TRX' : '—'}</strong></div>
          <div><small>ENERGY DELEGATED TO OWNER</small><strong>{snapshot?.delegationReadAvailable ? formatSunAsTrx(snapshot.delegatedEnergySun) + ' TRX eq.' : 'Unavailable'}</strong></div>
          <div><small>BANDWIDTH DELEGATED TO OWNER</small><strong>{snapshot?.delegationReadAvailable ? formatSunAsTrx(snapshot.delegatedBandwidthSun) + ' TRX eq.' : 'Unavailable'}</strong></div>
          <div><small>OWNER ENERGY AVAILABLE</small><strong>{snapshot ? Number(snapshot.ownerEnergyAvailable || 0).toLocaleString() : '—'}</strong></div>
          <div><small>OWNER BANDWIDTH AVAILABLE</small><strong>{snapshot ? Number(snapshot.ownerBandwidthAvailable || 0).toLocaleString() : '—'}</strong></div>
          <div><small>UNFREEZE PENDING</small><strong>{snapshot ? formatSunAsTrx(snapshot.pendingUnfreezeSun) + ' TRX' : '—'}</strong></div>
          <div><small>MATURED WITHDRAWABLE</small><strong>{snapshot ? formatSunAsTrx(snapshot.withdrawableSun) + ' TRX' : '—'}</strong></div>
        </div>
        <p className="sponsor-muted">Live Mainnet snapshot: {snapshot?.checkedAt ? new Date(snapshot.checkedAt).toLocaleString() : 'not yet checked'} · refreshed every 90 seconds while this workspace is unlocked.</p>
        <div className="sponsor-resource-controls">
          <label className="sponsor-field">Amount (TRX)<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)}/></label>
          <label className="sponsor-field">Resource<select value={resourceType} onChange={event => setResourceType(event.target.value)}><option value="ENERGY">Energy</option><option value="BANDWIDTH">Bandwidth</option></select></label>
          <label className="sponsor-field">Native TRX withdrawal recipient<input value={transferRecipient} onChange={event => setTransferRecipient(event.target.value)} autoComplete="off" spellCheck="false" placeholder="Any TRON Mainnet T… address"/></label>
        </div>
        <div className="sponsor-actions">
          <button className="sponsor-secondary" disabled={!energyStakeEstimate || busy} onClick={() => {setResourceType('ENERGY');setAmount(formatSunAsTrx(energyStakeEstimate))}}>Prepare Energy stake · {energyStakeEstimate ? formatAmount(energyStakeEstimate) + ' TRX' : 'estimate unavailable'}</button>
          <button className="sponsor-secondary" disabled={!bandwidthStakeEstimate || busy} onClick={() => {setResourceType('BANDWIDTH');setAmount(formatSunAsTrx(bandwidthStakeEstimate))}}>Prepare Bandwidth stake · {bandwidthStakeEstimate ? formatAmount(bandwidthStakeEstimate) + ' TRX' : 'estimate unavailable'}</button>
        </div>
        <p className="sponsor-muted">Stake estimates use the current network-wide Energy/Bandwidth limit and weight returned by the node. They include a 15% planning buffer, but are not guaranteed resource quotes; recheck live sponsor balance and delegation ceilings before signing.</p><p className="sponsor-warning">USDT is shown as a capital balance only. Stake 2.0 requires TRX; this module does not swap USDT automatically. A USDT balance by itself does not create Energy or Bandwidth.</p>
        <div className="sponsor-actions"><button className="sponsor-secondary" disabled={busy || !snapshot || sponsorApiStatus?.transactionExecutionAvailable !== true || sponsorApiStatus?.stakingPolicy?.enabled !== true} onClick={() => void submitResourceTransaction('stake')}>Stake TRX for {resourceType} · manual amount</button><button className="sponsor-primary" disabled={busy || !snapshot || sponsorApiStatus?.transactionExecutionAvailable !== true} onClick={() => void submitResourceTransaction('delegate')}>Delegate {resourceType} to Owner</button><button className="sponsor-secondary" disabled={busy || !snapshot || sponsorApiStatus?.transactionExecutionAvailable !== true} onClick={() => void submitResourceTransaction('undelegate')}>Reclaim {resourceType} delegation from Owner</button><button className="sponsor-secondary" disabled={busy || !snapshot || sponsorApiStatus?.transactionExecutionAvailable !== true} onClick={() => void submitResourceTransaction('unstake')}>Initiate {resourceType} unstake · delay applies</button><button className="sponsor-secondary" disabled={busy || !snapshot || !/^[1-9][0-9]*$/.test(String(snapshot?.withdrawableSun || '0')) || sponsorApiStatus?.transactionExecutionAvailable !== true} onClick={() => void submitResourceTransaction('withdraw')}>Withdraw matured TRX · {snapshot ? formatAmount(snapshot.withdrawableSun) : '—'} TRX</button><button className="sponsor-secondary" disabled={busy || !snapshot || sponsorApiStatus?.transactionExecutionAvailable !== true || sponsorApiStatus?.ownerTopupPolicy?.enabled !== true} onClick={() => void submitResourceTransaction('topup')}>Send TRX to Owner · manual amount</button><button className="sponsor-primary" disabled={busy || !snapshot || sponsorApiStatus?.transactionExecutionAvailable !== true || !transferRecipient.trim()} onClick={() => void submitResourceTransaction('transfer')}>Withdraw native TRX to recipient</button><button className="sponsor-secondary" disabled={busy || !lastOperationReference} onClick={() => void reconcileLastSponsorOperation()}>Reconcile last Sponsor operation</button><button className="sponsor-secondary" disabled={busy || activity.find((item) => item.operationReference === lastOperationReference)?.status !== 'prepared-awaiting-local-signature'} onClick={() => void cancelLastPreparedOperation()}>Cancel unsigned Sponsor reservation</button><button className="sponsor-secondary" disabled={busy || !lastDelegation} onClick={() => void verifyLastDelegation()}>Verify Mainnet delegation</button></div>
        <p className="sponsor-muted">Pending unfreeze schedule: {snapshot?.pendingUnfreezes?.length ? snapshot.pendingUnfreezes.map((item, index) => <span key={item.resourceType + '-' + item.expiresAt + '-' + index}>{item.resourceType} · {formatSunAsTrx(item.amountSun)} TRX · withdrawable after {item.expiresAt ? new Date(item.expiresAt).toLocaleString() : 'date unavailable'}{index < snapshot.pendingUnfreezes.length - 1 ? ' · ' : ''}</span>) : 'No pending unfreeze requests.'}</p>
        <p className="sponsor-muted">Confirmed delegation ceiling: {snapshot ? formatAmount(resourceType === 'ENERGY' ? snapshot.maxEnergyDelegatableSun : snapshot.maxBandwidthDelegatableSun) + ' TRX equivalent' : 'Refresh to read'} · Self-staked Energy: {snapshot ? formatAmount(snapshot.frozenEnergySun) : '—'} TRX · Self-staked Bandwidth: {snapshot ? formatAmount(snapshot.frozenBandwidthSun) : '—'} TRX · Pending unfreeze: {snapshot ? formatAmount(snapshot.pendingUnfreezeSun) : '—'} TRX · Matured and withdrawable: {snapshot ? formatAmount(snapshot.withdrawableSun) : '—'} TRX · Available unfreeze slots: {snapshot?.availableUnfreezeCount ?? '—'}.</p><p className="sponsor-warning">Unstaking first starts the Stake 2.0 unfreeze delay (currently 14 days on Mainnet); it does not return liquid TRX immediately. Undelegate resources from the Owner before unstaking the corresponding stake. Withdraw is enabled only for the exact currently matured amount. Every operation is checked again by the server against confirmed Mainnet state before signing.</p>
      </section>}

      {activePage === "sponsor-automation" && <section id="sponsor-automation" className="sponsor-card">
        <div className="sponsor-card-heading"><Activity/><div><h3>Guided Resource Provisioning</h3><p>Live Owner resource targets with guarded Sponsor stake-or-delegate planning.</p></div></div>
        <div className="sponsor-resource-controls"><label className="sponsor-field">Owner Energy target (units)<input inputMode="numeric" value={energyTarget} onChange={event => setEnergyTarget(event.target.value.replace(/[^0-9]/g, '').slice(0, 15))}/><small>Default planning target only. Set this to the current deployment estimate from Owner Admin preflight.</small></label><label className="sponsor-field">Owner Bandwidth target (bytes)<input inputMode="numeric" value={bandwidthTarget} onChange={event => setBandwidthTarget(event.target.value.replace(/[^0-9]/g, '').slice(0, 15))}/></label></div><div className="sponsor-engine-grid"><div><small>OWNER TARGET</small><strong>{ownerAddress}</strong></div><div><small>SPONSOR ENERGY STAKED</small><strong>{snapshot?.delegationReadAvailable ? formatAmount(snapshot.delegatedEnergySun) + ' TRX eq.' : 'Unavailable'}</strong></div><div><small>SPONSOR BANDWIDTH STAKED</small><strong>{snapshot?.delegationReadAvailable ? formatAmount(snapshot.delegatedBandwidthSun) + ' TRX eq.' : 'Unavailable'}</strong></div><div><small>OWNER ENERGY AVAILABLE</small><strong>{snapshot ? Number(snapshot.ownerEnergyAvailable || 0).toLocaleString() : '—'}</strong></div><div><small>OWNER BANDWIDTH AVAILABLE</small><strong>{snapshot ? Number(snapshot.ownerBandwidthAvailable || 0).toLocaleString() : '—'}</strong></div><div><small>ENERGY TARGET DEFICIT</small><strong>{snapshot ? ownerEnergyDeficit.toLocaleString() : '—'}</strong></div><div><small>BANDWIDTH TARGET DEFICIT</small><strong>{snapshot ? ownerBandwidthDeficit.toLocaleString() : '—'}</strong></div><div><small>RESOURCE PRECHECK</small><strong>{!energyTargetValid || !bandwidthTargetValid ? 'Invalid targets' : snapshot ? (ownerEnergyDeficit === 0 && ownerBandwidthDeficit === 0 ? 'Targets met' : 'Resource shortfall') : 'Awaiting live read'}</strong></div></div>
        <div className="sponsor-actions"><button className="sponsor-primary" disabled={busy || !wallet || !snapshot || !energyTargetValid || !sponsorApiStatus?.transactionExecutionAvailable} onClick={() => void runResourceAutomation('ENERGY')}>Provision Owner Energy target</button><button className="sponsor-primary" disabled={busy || !wallet || !snapshot || !bandwidthTargetValid || !sponsorApiStatus?.transactionExecutionAvailable} onClick={() => void runResourceAutomation('BANDWIDTH')}>Provision Owner Bandwidth target</button><button className="sponsor-secondary" disabled={busy || !wallet} onClick={() => void refresh()}>Run Resource Preflight</button><button className="sponsor-secondary" onClick={() => onNavigate('deploy')}>Open Owner Admin deployment preflight</button><button className="sponsor-secondary" onClick={() => onNavigate('portfolio')}>Open Owner portfolio</button></div><p className="sponsor-warning">Sponsor and Owner resource snapshots refresh automatically every 60 seconds while the Sponsor wallet is unlocked. The planner chooses only the next safe stake or delegation action from a fresh Mainnet snapshot. Every action requires the paired Sponsor role session and exact on-screen transaction confirmation. The Owner Admin login establishes paired role-scoped sessions; Sponsor signing remains independent. After staking, a fresh live resource read is required before delegation. A provider rental or free-grant adapter is not configured by this wallet import.</p>
      </section>}

      {activePage === "sponsor-activity" && <section id="sponsor-activity" className="sponsor-card">
        <div className="sponsor-card-heading"><FileKey2/><div><h3>Sponsor Activity</h3><p>Current browser session and latest observed transaction.</p></div></div>
        <div className="sponsor-activity-row"><span>Wallet connection</span><b>{wallet ? "Authenticated · independent Sponsor role session" : "Not authenticated · wallet locked"}</b></div>
        <div className="sponsor-activity-row"><span>Network</span><b>TRON Mainnet</b></div><div className="sponsor-activity-row"><span>Security events</span><b>{securityEvents.length} local events</b></div>{securityEvents.slice(0, 5).map((item, index) => <div className="sponsor-activity-row" key={item.createdAt + index}><span>{item.event} · {new Date(item.createdAt).toLocaleString()}</span><b>{item.detail}</b></div>)}
        <div className="sponsor-activity-row"><span>Resource history</span><b>{activity.length} local records · {activity.filter((item) => String(item.status || '').startsWith('solidified-mainnet-')).length} independently verified</b></div>
        <div className="sponsor-activity-row"><span>Durable Sponsor ledger</span><b>{durableLedgerState === 'ready' ? durableOperations.length + ' server records · PostgreSQL' : durableLedgerState === 'loading' ? 'Loading authenticated ledger…' : durableLedgerState === 'unavailable' ? 'Unavailable · local history only' : 'Not loaded'}</b></div>
        {durableLedgerError && <p className="sponsor-warning" role="status">Durable ledger could not be loaded: {durableLedgerError}. Local browser history is shown separately and is not a substitute for the server ledger.</p>}
        <div className="sponsor-actions"><button type="button" className="sponsor-secondary" disabled={durableLedgerState === 'loading'} onClick={() => void loadDurableOperations()}>{durableLedgerState === 'loading' ? 'Refreshing ledger…' : 'Refresh durable ledger'}</button></div>
        {durableOperations.map((item, index) => <div className="sponsor-activity-row" key={(item.transaction_id || item.created_at || 'operation') + '-' + index}><span>{String(item.operation || 'operation').toUpperCase()} · {item.resource || '—'} · {item.created_at ? new Date(item.created_at).toLocaleString() : 'Timestamp unavailable'}</span><b>{formatSunAsTrx(item.amount_sun || '0')} TRX · {item.status || 'unknown'}{item.confirmation_block ? ' · block ' + item.confirmation_block : ''}{item.transaction_id ? <> · <a href={'https://tronscan.org/#/transaction/' + item.transaction_id} target="_blank" rel="noreferrer">View</a></> : ''} <button type="button" className="sponsor-receipt-open" onClick={() => setSelectedSponsorReceipt({ operation: item.operation, resource: item.resource, amountSun: item.amount_sun, status: item.status, sponsorAddress: item.sponsor_address, receiverAddress: item.recipient_address || item.owner_address, transactionId: item.transaction_id, confirmationBlock: item.confirmation_block, createdAt: item.created_at, source: 'durable ledger' })}>Receipt</button></b></div>)}<div className="sponsor-activity-row"><span>Recent wallet transactions</span><b>{walletTransactionsAvailable ? walletTransactions.length + ' confirmed chain records' : 'History unavailable'}</b></div>{walletTransactions.slice(0, 8).map((item) => { const txid = item.txID || item.txid; const type = item.raw_data?.contract?.[0]?.type || 'TRON transaction'; const result = item.ret?.[0]?.contractRet || 'CONFIRMED'; return <div className="sponsor-activity-row" key={txid}><span>{type} · {item.block_timestamp ? new Date(item.block_timestamp).toLocaleString() : 'Confirmed on-chain'}</span><b>{result} <a href={'https://tronscan.org/#/transaction/' + txid} target="_blank" rel="noreferrer">View</a></b></div>})}<div className="sponsor-activity-row"><span>Official USDT transfers</span><b>{walletTokenTransfersAvailable ? walletTokenTransfers.length + ' confirmed transfers' : 'History unavailable'}</b></div>{walletTokenTransfers.slice(0, 8).map((item) => { const txid = item.transaction_id; const sent = item.from === wallet.address; const amount = formatTokenUnits(item.value, 6); return <div className="sponsor-activity-row" key={txid}><span>{sent ? 'Sent' : 'Received'} {amount} USDT · {new Date(item.block_timestamp || 0).toLocaleString()}</span><b>{sent ? 'To ' + item.to : 'From ' + item.from} <a href={'https://tronscan.org/#/transaction/' + txid} target="_blank" rel="noreferrer">View</a></b></div>})}{activity.slice(0, 8).map((item) => <div className="sponsor-activity-row" key={item.transactionId}><span>{item.action === 'stake' ? 'Stake' : item.action === 'topup' ? 'TRX top-up' : item.action === 'undelegate' ? 'Reclaim delegation' : item.action === 'unstake' ? 'Unstake request' : item.action === 'withdraw' ? 'Matured withdrawal' : 'Delegation'} · {item.resourceType} · {new Date(item.createdAt).toLocaleString()}</span><b>{item.status === 'solidified-mainnet-verified' ? 'Verified · block ' + item.blockNumber : item.status === 'solidified-mainnet-confirmed' ? 'Confirmed · block ' + (item.blockNumber || '—') : item.status === 'verification-pending' ? 'Awaiting solidification / retry' : 'Broadcast · not yet verified'} <a href={'https://tronscan.org/#/transaction/' + item.transactionId} target="_blank" rel="noreferrer">View</a> <button type="button" className="sponsor-receipt-open" onClick={() => setSelectedSponsorReceipt({ operation: item.action, resource: item.resourceType, amountSun: item.stakeEquivalentSun || item.amountSun, status: item.status, sponsorAddress: item.sponsorAddress, receiverAddress: item.receiverAddress, transactionId: item.transactionId, confirmationBlock: item.blockNumber, createdAt: item.createdAt, source: 'browser-local activity' })}>Receipt</button></b></div>)}
      </section>}
    </div>}
    
    {selectedSponsorReceipt && <div className="sponsor-receipt-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSelectedSponsorReceipt(null) }}>
      <section className="sponsor-receipt-sheet" role="dialog" aria-modal="true" aria-labelledby="sponsor-receipt-title">
        <div className="sponsor-receipt-heading"><div><span className="sponsor-eyebrow">TRON TRANSFER · SPONSOR RECEIPT</span><h3 id="sponsor-receipt-title">Operation receipt</h3><p>{selectedSponsorReceipt.source} · TRON Mainnet</p></div><button type="button" className="sponsor-secondary" onClick={() => setSelectedSponsorReceipt(null)}>Close</button></div>
        <div className="sponsor-receipt-amount"><small>Recorded amount</small><strong>{formatSunAsTrx(selectedSponsorReceipt.amountSun || '0')} TRX</strong></div>
        <dl className="sponsor-receipt-fields">
          <div><dt>Operation</dt><dd>{String(selectedSponsorReceipt.operation || 'operation').replaceAll('-', ' ')}</dd></div>
          <div><dt>Resource</dt><dd>{selectedSponsorReceipt.resource || 'Not specified'}</dd></div>
          <div><dt>Status</dt><dd>{String(selectedSponsorReceipt.status || 'unknown').replaceAll('-', ' ')}</dd></div>
          <div><dt>Sponsor address</dt><dd>{selectedSponsorReceipt.sponsorAddress || wallet?.address || 'Not recorded'}</dd></div>
          <div><dt>Recipient / Owner</dt><dd>{selectedSponsorReceipt.receiverAddress || ownerAddress || 'Not recorded'}</dd></div>
          <div><dt>Transaction ID</dt><dd>{selectedSponsorReceipt.transactionId || 'Not recorded'}</dd></div>
          <div><dt>Solidified block</dt><dd>{selectedSponsorReceipt.confirmationBlock || 'Awaiting confirmation'}</dd></div>
          <div><dt>Recorded at</dt><dd>{selectedSponsorReceipt.createdAt ? new Date(selectedSponsorReceipt.createdAt).toLocaleString() : 'Not recorded'}</dd></div>
        </dl>
        {selectedSponsorReceipt.transactionId && <a className="sponsor-receipt-explorer" href={'https://tronscan.org/#/transaction/' + selectedSponsorReceipt.transactionId} target="_blank" rel="noreferrer">Verify transaction on TRONSCAN</a>}
        <p className="sponsor-muted">A local activity entry is not a substitute for the durable Sponsor ledger and a verified solidified Mainnet receipt.</p>
      </section>
    </div>}
    {confirmationRequest && <div className="sponsor-operation-review-backdrop" role="presentation">
      <section className="sponsor-operation-review-sheet" role="dialog" aria-modal="true" aria-labelledby="sponsor-operation-review-title">
        <div className="sponsor-receipt-heading"><div><span className="sponsor-eyebrow">TRON TRANSFER · EXPLICIT APPROVAL</span><h3 id="sponsor-operation-review-title">{confirmationRequest.title}</h3><p>TRON Mainnet · Sponsor local signer</p></div></div>
        <pre className="sponsor-operation-review-message">{confirmationRequest.message}</pre>
        <p className="sponsor-muted">Nothing is signed or broadcast by opening this review. Continuing only authorizes the next guarded step shown above.</p>
        <div className="sponsor-actions"><button type="button" className="sponsor-secondary" onClick={() => resolveSponsorConfirmation(false)}>Cancel</button><button type="button" className="sponsor-primary" onClick={() => resolveSponsorConfirmation(true)}>{confirmationRequest.confirmLabel}</button></div>
      </section>
    </div>}
  </section>
}