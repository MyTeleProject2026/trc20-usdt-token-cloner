import { useEffect, useState } from 'react'
import { LockKeyhole, ShieldCheck } from 'lucide-react'
import { TronWeb } from 'tronweb'
import './owner-wallet-access.css'
import { createManagedWalletAuthClient, OWNER_ADMIN_LOGIN_EMAIL } from './managed-wallet-auth-client.mjs'

const ownerAuth = createManagedWalletAuthClient({ role: 'owner' })
const ADDRESS_PATTERN = /^T[1-9A-HJ-NP-Za-km-z]{33}$/

function createSessionWallet(address) {
  if (!ADDRESS_PATTERN.test(String(address || ''))) throw new Error('OWNER_MAINNET_ADDRESS_INVALID')
  const tronWeb = new TronWeb({ fullHost: 'https://api.trongrid.io' })
  if (typeof tronWeb.setAddress === 'function') tronWeb.setAddress(address)
  else tronWeb.defaultAddress = { hex: tronWeb.address.toHex(address), base58: address }
  if (tronWeb.defaultAddress?.base58 !== address) throw new Error('OWNER_READ_ONLY_MAINNET_ADAPTER_ADDRESS_MISMATCH')
  return {
    address,
    tronWeb,
    provider: null,
    managedSession: true,
    signerType: 'render-server-owner',
    authClient: ownerAuth,
    ownerAdminPassword: '',
  }
}

export default function OwnerWalletAccess({ onUnlock, onClose }) {
  const [enrolled, setEnrolled] = useState(null)
  const [expectedOwnerAddress, setExpectedOwnerAddress] = useState('')
  const [email, setEmail] = useState(OWNER_ADMIN_LOGIN_EMAIL)
  const [password, setPassword] = useState('')
  const [initialPassword, setInitialPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [enrollmentToken, setEnrollmentToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('Checking application authentication…')

  useEffect(() => {
    let active = true
    Promise.all([ownerAuth.status(), ownerAuth.session().catch(() => null)]).then(([status, session]) => {
      if (!active) return
      const address = String(status.ownerAddress || '')
      if (!ADDRESS_PATTERN.test(address) || status.identityMatches === false) {
        setExpectedOwnerAddress(address)
        setEnrolled(null)
        setError(status.identityMatches === false ? 'OWNER_ENROLLED_ADDRESS_MISMATCH' : 'OWNER_MAINNET_ADDRESS_NOT_CONFIGURED')
        setMessage('The configured Owner Mainnet identity could not be verified. Application access remains blocked.')
        return
      }
      setExpectedOwnerAddress(address)
      setEnrolled(status.enrolled === true)
      if (session?.success && session.role === 'owner' && session.address === address) {
        onUnlock(createSessionWallet(address))
      } else {
        setMessage(status.enrolled
          ? 'Sign in once to access both Owner and Sponsor workspaces. Transaction signing is performed by the configured Render backend.'
          : 'First-time setup requires the existing Owner initial password configured on the Resource API and one new application password.')
      }
    }).catch(cause => {
      if (!active) return
      setEnrolled(null)
      setError(cause?.message || 'OWNER_AUTH_STATUS_UNAVAILABLE')
      setMessage('The application authentication service could not be reached.')
    })
    return () => { active = false }
  }, [onUnlock])

  async function authenticate(event) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = enrolled
        ? await ownerAuth.login(password, email)
        : await ownerAuth.enroll(password, enrollmentToken.trim(), initialPassword)
      if (!expectedOwnerAddress || result.address !== expectedOwnerAddress) {
        await ownerAuth.logout().catch(() => {})
        throw new Error('The authenticated application identity does not match the configured TRON Mainnet Owner address.')
      }
      window.dispatchEvent(new Event('tron-transfer:owner-login-complete'))
      onUnlock(createSessionWallet(result.address))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Application authentication failed.')
    } finally {
      setBusy(false)
    }
  }

  return <div role="dialog" aria-modal="true" aria-labelledby="owner-wallet-title" className="owner-vault-backdrop">
    <section className="owner-vault-card">
      <div className="owner-vault-heading"><ShieldCheck/><div><span>TRON TRANSFER · APPLICATION AUTHENTICATION</span><h2 id="owner-wallet-title">Owner Admin application</h2><p>One login · Both workspaces · Render-managed transaction signing</p></div></div>
      <div className="owner-vault-warning">This login authorizes the existing Owner and Sponsor workspaces. The Owner and Sponsor private keys remain separate backend-only Render secrets. No private key, mnemonic, keystore or wallet-unlock password is requested in this browser.</div>
      <p className="owner-vault-address">{message}</p>
      <form onSubmit={authenticate}>
        {enrolled && <label>Application account email<input type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required/></label>}
        {!enrolled && <label>Existing Owner initial password<input type="password" autoComplete="current-password" value={initialPassword} onChange={event => setInitialPassword(event.target.value)} required/></label>}
        {!enrolled && <label>One-time enrollment token (if configured)<input type="password" autoComplete="off" value={enrollmentToken} onChange={event => setEnrollmentToken(event.target.value)}/></label>}
        <label>{enrolled ? 'Application password' : 'Create application password'}<input type="password" minLength={8} autoComplete={enrolled ? 'current-password' : 'new-password'} value={password} onChange={event => setPassword(event.target.value)} required/></label>
        {!enrolled && <label>Confirm application password<input type="password" minLength={8} autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} required/></label>}
        <button className="owner-vault-primary" disabled={busy || enrolled === null || password.length < 8 || (!enrolled && (initialPassword.length < 12 || confirmPassword !== password))}><LockKeyhole size={16}/>{busy ? 'Signing in…' : enrolled ? 'Sign in to application' : 'Create application account'}</button>
        <div className="owner-vault-actions"><button type="button" onClick={onClose}>Close</button></div>
      </form>
      {error && <p role="alert" className="owner-vault-error">{error}</p>}
      <p className="owner-vault-footnote"><ShieldCheck size={14}/> Configured Owner identity: {expectedOwnerAddress || 'not configured'}. The browser adapter is read-only; all transaction signing and broadcasting remain backend-managed and subject to production execution gates.</p>
    </section>
  </div>
}
