import { useEffect, useState } from 'react'
import './owner-wallet-access.css'
import { LockKeyhole, ShieldCheck } from 'lucide-react'
import { createManagedWalletAuthClient, OWNER_ADMIN_LOGIN_EMAIL } from './managed-wallet-auth-client.mjs'

const applicationAuth = createManagedWalletAuthClient({ role: 'owner' })

export default function OwnerWalletAccess({ onUnlock, onClose }) {
  const [enrolled, setEnrolled] = useState(null)
  const [address, setAddress] = useState('')
  const [email, setEmail] = useState(OWNER_ADMIN_LOGIN_EMAIL)
  const [password, setPassword] = useState('')
  const [initialPassword, setInitialPassword] = useState('')
  const [enrollmentToken, setEnrollmentToken] = useState('')
  const [recoveryToken, setRecoveryToken] = useState('')
  const [recoveryMode, setRecoveryMode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('Checking the application authentication session…')

  function activate(session) {
    if (!session?.success || session.role !== 'owner' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(String(session.address || ''))) {
      throw new Error('APPLICATION_SESSION_IDENTITY_INVALID')
    }
    onUnlock({
      address: session.address,
      authClient: applicationAuth,
      managedSession: true,
      signerType: 'render-server-managed',
    })
  }

  useEffect(() => {
    let active = true
    Promise.all([applicationAuth.status(), applicationAuth.session().catch(() => null)])
      .then(([status, session]) => {
        if (!active) return
        const configured = String(status.ownerAddress || '')
        if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(configured) || status.identityMatches === false) {
          setEnrolled(null)
          setError(status.identityMatches === false ? 'OWNER_ENROLLED_ADDRESS_MISMATCH' : 'OWNER_MAINNET_ADDRESS_NOT_CONFIGURED')
          setMessage('The Resource API has not verified the configured Owner Mainnet identity. Application authentication is unavailable.')
          return
        }
        setAddress(configured)
        setEnrolled(status.enrolled === true)
        if (session?.success && session.address === configured) {
          activate(session)
          return
        }
        setMessage(status.enrolled
          ? 'Sign in once to access both Owner and Sponsor workspaces. Both use this application session.'
          : 'First-time setup: use the configured enrollment secret and choose the single application password.')
      })
      .catch(cause => {
        if (!active) return
        setEnrolled(null)
        setError(cause?.message || 'APPLICATION_AUTH_STATUS_UNAVAILABLE')
        setMessage('The application authentication service could not be reached.')
      })
    return () => { active = false }
  }, [])

  async function submit(event) {
    event.preventDefault()
    setBusy(true); setError('')
    try {
      const result = recoveryMode
        ? await applicationAuth.recoverPassword(recoveryToken.trim(), password)
        : enrolled
          ? await applicationAuth.login(password, email)
          : await applicationAuth.enroll(password, enrollmentToken.trim(), initialPassword)
      if (recoveryMode) {
        setRecoveryMode(false); setRecoveryToken(''); setPassword('')
        setMessage('Application password recovered. Sign in with the new password.')
        return
      }
      if (result.address !== address) {
        await applicationAuth.logout().catch(() => {})
        throw new Error('APPLICATION_OWNER_IDENTITY_MISMATCH')
      }
      activate({ ...result, role: 'owner', success: true })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'APPLICATION_AUTHENTICATION_FAILED')
    } finally { setBusy(false) }
  }

  return <div role="dialog" aria-modal="true" aria-labelledby="owner-wallet-title" className="owner-vault-backdrop">
    <section className="owner-vault-card">
      <div className="owner-vault-heading"><ShieldCheck/><div><span>TRON TRANSFER · APPLICATION AUTHENTICATION</span><h2 id="owner-wallet-title">Owner Admin application</h2><p>One application login · Owner and Sponsor workspaces · Render-managed signing</p></div></div>
      <div className="owner-vault-warning">Your application session authorizes both workspaces. The backend selects the correct separate Owner or Sponsor signer for each permitted operation. Private keys never enter this browser or the Neon database.</div>
      <p className="owner-vault-address">{message}</p>
      <form onSubmit={submit}>
        {enrolled && !recoveryMode && <label>Application email<input type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required/></label>}
        {!enrolled && !recoveryMode && <>
          <label>Initial application enrollment secret<input type="password" autoComplete="current-password" value={initialPassword} onChange={event => setInitialPassword(event.target.value)} required/></label>
          <label>Enrollment token (if configured)<input type="password" autoComplete="off" value={enrollmentToken} onChange={event => setEnrollmentToken(event.target.value)}/></label>
        </>}
        {recoveryMode && <label>One-time application recovery token<input type="password" autoComplete="off" value={recoveryToken} onChange={event => setRecoveryToken(event.target.value)} required/></label>}
        <label>{recoveryMode || !enrolled ? 'New application password' : 'Application password'}<input type="password" minLength={8} autoComplete={recoveryMode || !enrolled ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} required/></label>
        <button className="owner-vault-primary" disabled={busy || enrolled === null || password.length < 8 || (recoveryMode && recoveryToken.length < 32) || (!enrolled && initialPassword.length < 12 && !enrollmentToken)}><LockKeyhole size={16}/>{busy ? 'Working…' : recoveryMode ? 'Recover application password' : enrolled ? 'Sign in to application' : 'Enroll application account'}</button>
        <div className="owner-vault-actions">
          {enrolled && <button type="button" onClick={() => { setRecoveryMode(value => !value); setPassword(''); setRecoveryToken('') }}>{recoveryMode ? 'Back to application login' : 'Recover application password'}</button>}
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </form>
      {error && <p role="alert" className="owner-vault-error">{error}</p>}
      <p className="owner-vault-footnote"><ShieldCheck size={14}/> Configured Owner identity: {address || 'not configured'} · TRON Mainnet. A valid application session is shared by both workspaces until it expires or is explicitly signed out.</p>
    </section>
  </div>
}
