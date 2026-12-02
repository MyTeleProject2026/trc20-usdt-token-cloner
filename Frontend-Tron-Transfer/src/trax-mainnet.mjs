import artifacts from './generated/trax-contract-artifacts.js'
import { TronWeb } from 'tronweb'
import {
  assertTransactionIntegrity,
  verifyTransactionSigner,
  assertTransactionPermission,
} from './tron-mainnet-preflight.mjs'
export {
  assertTransactionIntegrity,
  verifyTransactionSigner,
  assertTransactionPermission,
} from './tron-mainnet-preflight.mjs'
import {
  decodeNodeErrorText,
  normalizeMainnetAccountResources,
  normalizeMainnetPermissionSnapshot,
  normalizeDeploymentEnergyEstimate,
  calculateDeploymentResourceBudget,
  isMainnetEnergyEstimateUnavailable,
  assertZeroTrxBurnBudget,
  estimateMainnetContractCallEnergy as estimateMainnetContractCallEnergyShared,
} from './tron-mainnet-preflight.mjs'
export {
  normalizeMainnetAccountResources,
  normalizeMainnetPermissionSnapshot,
  normalizeDeploymentEnergyEstimate,
  calculateDeploymentResourceBudget,
  isMainnetEnergyEstimateUnavailable,
  assertZeroTrxBurnBudget,
} from './tron-mainnet-preflight.mjs'

export const TRON_MAINNET_HOST = 'https://api.trongrid.io'
export const TRAX_STORAGE_KEY = 'tron-transfer:trax-mainnet-contracts:v1'
export const TRAX_TOKEN_ARTIFACT = artifacts.token

export async function verifyTRAXTokenContract(tronWeb, address) {
  if (!tronWeb?.isAddress?.(address)) throw new Error('Enter a valid TRON Mainnet TRӾ contract address.')
  const expectedCode = String(TRAX_TOKEN_ARTIFACT.deployedBytecode || '').replace(/^0x/, '').toLowerCase()
  if (!/^(?:[0-9a-f]{2})+$/i.test(expectedCode)) {
    throw new Error('Compiled TRӾ runtime bytecode is missing. Rebuild the frontend artifact before using this contract.')
  }
  const info = await postNode(tronWeb, '/wallet/getcontractinfo', { value: address, visible: true })
  const deployedCode = String(info?.runtimecode || '').replace(/^0x/, '').toLowerCase()
  if (!deployedCode || deployedCode !== expectedCode) {
    throw new Error('The saved address does not contain the exact TRӾ contract bytecode compiled for this release. Refusing to issue credits or transfer tokens.')
  }
  const token = await tronWeb.contract(TRAX_TOKEN_ARTIFACT.abi).at(address)
  const [name, symbol, decimals] = await Promise.all([
    callMainnetView(token.name()),
    callMainnetView(token.symbol()),
    callMainnetView(token.decimals()),
  ])
  if (String(name) !== 'TRӾ' || String(symbol) !== 'TRӾ' || Number(decimals) !== 6) {
    throw new Error('TRӾ contract metadata mismatch. Expected TRӾ / TRӾ / 6 decimals.')
  }
  return token
}

export function assertMainnetWallet(wallet) {
  if (!wallet?.tronWeb || !wallet?.address || wallet?.managedSession !== true || wallet?.provider !== null
    || wallet?.signerType !== 'render-server-owner') {
    throw new Error('Use the authenticated application session and Render-managed Owner signer. Browser-local wallet signing is disabled.')
  }
  let host = ''
  try { host = new URL(String(wallet.tronWeb.fullNode?.host || '')).hostname.toLowerCase() } catch {}
  if (host !== 'api.trongrid.io') throw new Error('Wrong network. The read-only adapter must use TRON Mainnet.')
  if (!wallet.tronWeb.isAddress(wallet.address)) throw new Error('Owner application session returned an invalid TRON address.')
  const sessionAddress = wallet.tronWeb.defaultAddress?.base58 || wallet.tronWeb.defaultAddress?.hex || ''
  if (!sessionAddress || !addressesEqual(wallet.tronWeb, sessionAddress, wallet.address)) {
    throw new Error('The read-only adapter address does not match the authenticated Owner application session.')
  }
  return wallet.tronWeb
}

export function parseTokenUnits(value) {
  const input = String(value ?? '').trim()
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,6})?$/.test(input) || !/[1-9]/.test(input)) {
    throw new Error('Enter a positive amount with no more than six decimal places.')
  }
  const [whole, fraction = ''] = input.split('.')
  return (BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))).toString()
}

export function formatTokenUnits(value) {
  const amount = BigInt(String(value ?? '0'))
  const whole = amount / 1000000n
  const fraction = (amount % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return whole.toString() + (fraction ? '.' + fraction : '')
}

export function addressesEqual(tronWeb, a, b) {
  try { return tronWeb.address.toHex(String(a)).toLowerCase() === tronWeb.address.toHex(String(b)).toLowerCase() }
  catch { return false }
}

export function loadSavedContracts() {
  try {
    const value = JSON.parse(window.localStorage.getItem(TRAX_STORAGE_KEY) || '{}')
    return { tokenAddress: typeof value.tokenAddress === 'string' ? value.tokenAddress : '' }
  } catch { return { tokenAddress: '' } }
}

export function saveContractAddresses({ tokenAddress }) {
  window.localStorage.setItem(TRAX_STORAGE_KEY, JSON.stringify({
    tokenAddress: String(tokenAddress || ''),
  }))
}

const CHAIN_PARAMETERS_CACHE_TTL_MS = 60000
const NODE_MIN_REQUEST_INTERVAL_MS = 400
const NODE_MAX_RETRIES_429 = 3
let chainParametersCache = { value: null, expiresAt: 0, pending: null }
let nodeRequestQueue = Promise.resolve()
let nodeNextRequestAt = 0
let nodeCooldownUntil = 0

function retryDelayMs(response, attempt, detail = '') {
  const retryAfter = response?.headers?.get?.('Retry-After')
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(15000, Math.max(1250, seconds * 1000 + 250))
    const date = Date.parse(retryAfter)
    if (Number.isFinite(date)) return Math.min(15000, Math.max(1250, date - Date.now() + 250))
  }
  // TronGrid's JSON error can specify a one-second suspension even when it
  // omits Retry-After. Do not retry inside that suspension window.
  const suspended = String(detail).match(/suspended\s+for\s+(\d+(?:\.\d+)?)\s*s/i)
  if (suspended) return Math.min(15000, Math.max(1250, Number(suspended[1]) * 1000 + 250))
  return Math.min(12000, 1500 * (2 ** attempt)) + Math.floor(Math.random() * 500)
}

function enqueueNodeRequest(task) {
  const queued = nodeRequestQueue.then(async () => {
    const waitMs = Math.max(nodeNextRequestAt, nodeCooldownUntil) - Date.now()
    if (waitMs > 0) await new Promise((resolve) => globalThis.setTimeout(resolve, waitMs))
    const result = await task()
    nodeNextRequestAt = Date.now() + NODE_MIN_REQUEST_INTERVAL_MS
    if (result.response?.status === 429) {
      const cooldown = retryDelayMs(result.response, 0, result.detail)
      nodeCooldownUntil = Math.max(nodeCooldownUntil, Date.now() + cooldown)
    }
    return result
  })
  nodeRequestQueue = queued.then(() => undefined, () => undefined)
  return queued
}

export async function callMainnetView(method) {
  if (!method || typeof method.call !== 'function') {
    throw new Error('The requested Mainnet contract read is unavailable.')
  }
  for (let attempt = 0; attempt <= NODE_MAX_RETRIES_429; attempt += 1) {
    const result = await enqueueNodeRequest(async () => {
      try {
        return { value: await method.call() }
      } catch (error) {
        const status = Number(error?.response?.status || error?.status || error?.statusCode)
        const detail = String(error?.message || error || '')
          + ' ' + String(error?.response?.data?.Error || error?.response?.data?.message || '')
        const rateLimited = status === 429 || /(?:HTTP\s*429|status code 429|rate limit|request rate exceeded|too many requests)/i.test(detail)
        if (rateLimited) {
          const cooldown = retryDelayMs(error?.response, attempt, detail)
          nodeCooldownUntil = Math.max(nodeCooldownUntil, Date.now() + cooldown)
        }
        return { error, rateLimited }
      }
    })
    if (!result.error) return result.value
    if (!result.rateLimited || attempt === NODE_MAX_RETRIES_429) throw result.error
  }
  throw new Error('TRON Mainnet contract read failed after bounded rate-limit retries.')
}

export function parseBatchCreditRows(input, isAddress, maxEntries = 50) {
  if (typeof isAddress !== 'function') throw new Error('A TRON address validator is required.')
  const rows = String(input ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (rows.length === 0 || rows.length > maxEntries) {
    throw new Error('Enter between 1 and ' + maxEntries + ' recipient,amount rows.')
  }
  const recipients = []
  const amounts = []
  for (const [index, row] of rows.entries()) {
    const parts = row.split(',').map(value => value.trim())
    if (parts.length !== 2 || !isAddress(parts[0])) {
      throw new Error('Invalid recipient row ' + (index + 1) + '. Use TRON_ADDRESS,AMOUNT.')
    }
    recipients.push(parts[0])
    amounts.push(parseTokenUnits(parts[1]))
  }
  return { recipients, amounts }
}

export async function getMainnetNativeBalance(tronWeb, address) {
  if (!tronWeb?.isAddress?.(address)) throw new Error('Enter a valid TRON Mainnet account address.')
  const account = await postNode(tronWeb, '/wallet/getaccount', { address, visible: true })
  if (!account || typeof account !== 'object' || account.Error) {
    throw new Error('TRON Mainnet could not return the requested native TRX balance.')
  }
  const balance = String(account.balance ?? '0')
  if (!/^(?:0|[1-9][0-9]*)$/.test(balance)) {
    throw new Error('TRON Mainnet returned an invalid native TRX balance.')
  }
  return balance
}

async function postNode(tronWeb, path, body) {
  for (let attempt = 0; ; attempt += 1) {
    const result = await enqueueNodeRequest(async () => {
      const provider = tronWeb?.fullNode
      if (typeof provider?.request === 'function') {
        try {
          return { value: await provider.request(String(path).replace(/^\/+/, ''), body, 'post') }
        } catch (error) {
          const detail = String(error?.message || error || '').slice(0, 500)
          return { error, detail }
        }
      }

      // Compatibility for minimal test doubles and older TronWeb adapters.
      const rpcHost = String(provider?.host || TRON_MAINNET_HOST).replace(/\/+$/, '')
      const response = await fetch(rpcHost + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(provider?.headers || {}) },
        body: JSON.stringify(body),
        cache: 'no-store',
      })
      let detail = ''
      if (!response.ok) {
        try { detail = (await response.text()).trim().slice(0, 500) } catch {}
      }
      return { response, detail }
    })

    if (Object.hasOwn(result, 'value')) return result.value
    if (result.response?.ok) return result.response.json()

    const status = Number(result.response?.status || result.error?.response?.status || result.error?.status || 0)
    const detail = result.detail || String(result.error?.message || '')
    if (status === 429 && attempt < NODE_MAX_RETRIES_429) {
      const cooldown = retryDelayMs(result.response || result.error?.response, attempt, detail)
      nodeCooldownUntil = Math.max(nodeCooldownUntil, Date.now() + cooldown)
      continue
    }
    throw new Error('TRON Mainnet node returned HTTP ' + (status || 'unavailable') + ' for ' + path
      + (detail ? ': ' + detail : '')
      + (status === 429 ? '. Mainnet read providers are rate-limited after bounded retries; wait before retrying.' : ''))
  }
}

export async function createMainnetDeploymentTransaction(tronWeb, options, ownerAddress) {
  if (!tronWeb?.isAddress?.(ownerAddress)) {
    throw new Error('A valid connected TRON Mainnet owner address is required to construct the deployment transaction.')
  }
  const abi = typeof options?.abi === 'string' ? options.abi : JSON.stringify(options?.abi || [])
  let parsedAbi
  try { parsedAbi = JSON.parse(abi) } catch {
    throw new Error('Compiled TRӾ ABI is not valid JSON; refusing to construct a deployment transaction.')
  }
  if (!Array.isArray(parsedAbi)) throw new Error('Compiled TRӾ ABI must be a JSON array.')
  const bytecode = String(options?.bytecode || '').replace(/^0x/, '')
  if (!/^(?:[0-9a-f]{2})+$/i.test(bytecode)) throw new Error('Compiled TRӾ creation bytecode is malformed.')
  const feeLimit = Number(options?.feeLimit)
  if (!Number.isSafeInteger(feeLimit) || feeLimit <= 0) throw new Error('A positive whole-number fee_limit in SUN is required.')

  // Ask java-tron to create the canonical unsigned CreateSmartContract
  // transaction. Do not locally encode protobuf using a browser TronWeb build:
  // external wallet may use another protobuf implementation and reject that object.
  // This endpoint never signs or broadcasts; the returned transaction is passed
  // unchanged to the user's connected wallet for explicit approval.
  const request = {
    owner_address: tronWeb.address.toHex(ownerAddress),
    abi,
    bytecode,
    fee_limit: feeLimit,
    origin_energy_limit: Number(options.originEnergyLimit ?? 10000000),
    name: String(options.name || 'TRӾ'),
    call_value: Number(options.callValue ?? 0),
    consume_user_resource_percent: Number(options.userFeePercentage ?? 100),
    visible: false,
  }
  const response = await postNode(tronWeb, '/wallet/deploycontract', request)
  if (response?.Error || response?.result?.result === false) {
    const detail = response?.result?.message || response?.result?.code || response?.Error || 'node rejected deployment construction'
    throw new Error('TRON Mainnet wallet/deploycontract rejected the request: ' + String(detail))
  }
  // Keep the protocol transaction exactly as returned. Predicted address is derived separately.
  const transaction = response?.transaction?.raw_data ? response.transaction : response
  const contract = transaction?.raw_data?.contract?.[0]
  const value = contract?.parameter?.value
  const newContract = value?.new_contract
  const expectedOwner = tronWeb.address.toHex(ownerAddress).toLowerCase()
  if (!transaction?.txID || !/^[0-9a-f]{64}$/i.test(transaction.txID)
    || !transaction?.raw_data_hex || !/^(?:[0-9a-f]{2})+$/i.test(transaction.raw_data_hex)
    || contract?.type !== 'CreateSmartContract'
    || contract?.parameter?.type_url !== 'type.googleapis.com/protocol.CreateSmartContract'
    || String(value?.owner_address || '').toLowerCase() !== expectedOwner
    || !newContract || String(newContract.bytecode || '').replace(/^0x/, '').toLowerCase() !== bytecode.toLowerCase()
    || !Array.isArray(newContract.abi?.entrys)
    || newContract.abi.entrys.length !== parsedAbi.length) {
    throw new Error('TRON Mainnet returned an incomplete or mismatched CreateSmartContract transaction from wallet/deploycontract. No wallet signature or broadcast was attempted.')
  }
  return transaction
}

async function getCachedChainParameters(tronWeb) {
  const now = Date.now()
  if (chainParametersCache.value && chainParametersCache.expiresAt > now) return chainParametersCache.value
  if (chainParametersCache.pending) return chainParametersCache.pending
  chainParametersCache.pending = postNode(tronWeb, '/wallet/getchainparameters', {})
    .then((value) => {
      chainParametersCache = { value, expiresAt: Date.now() + CHAIN_PARAMETERS_CACHE_TTL_MS, pending: null }
      return value
    })
    .catch((error) => {
      chainParametersCache.pending = null
      throw error
    })
  return chainParametersCache.pending
}

export async function getMainnetAccountPermissionSnapshot(tronWeb, address) {
  if (!tronWeb?.isAddress?.(address)) throw new Error('Enter a valid TRON Mainnet wallet address.')
  const account = await postNode(tronWeb, '/wallet/getaccount', { address, visible: true })
  return normalizeMainnetPermissionSnapshot(account, address, tronWeb)
}

export async function getMainnetAccountResourceSnapshot(tronWeb, address) {
  if (!tronWeb?.isAddress?.(address)) throw new Error('Enter a valid TRON Mainnet wallet address.')
  // Read through the same paced public-node queue as every other preflight call.
  // TronWeb's convenience getBalance() bypasses this queue and can create an
  // extra concurrent request against the same unauthenticated 3-RPS allowance.
  const accountResources = await postNode(tronWeb, '/wallet/getaccountresource', { address, visible: true })
  const chainParameters = await getCachedChainParameters(tronWeb)
  return normalizeMainnetAccountResources(accountResources, chainParameters)
}

export async function estimateMainnetDeploymentEnergy(tronWeb, ownerAddress, artifact) {
  if (!tronWeb?.isAddress?.(ownerAddress)) throw new Error('Enter a valid TRON Mainnet deployment owner address.')
  const bytecode = String(artifact?.bytecode || '').replace(/^0x/, '')
  if (!/^(?:[0-9a-f]{2})+$/i.test(bytecode)) throw new Error('Compiled contract init bytecode is missing or invalid.')

  const request = {
    owner_address: tronWeb.address.toHex(ownerAddress),
    data: bytecode,
    call_value: 0,
    visible: false,
  }
  try {
    // Prefer the dedicated deployment estimator when the selected node exposes it.
    const response = await postNode(tronWeb, '/wallet/estimateenergy', request)
    return normalizeDeploymentEnergyEstimate(response)
  } catch (error) {
    if (!isMainnetEnergyEstimateUnavailable(error)) throw error
    // TRON's official FeeLimit documentation also supports the universal
    // triggerconstantcontract simulation for contract creation by passing
    // the compiled init bytecode in data. This is a read-only simulation:
    // it neither signs nor broadcasts a CreateSmartContract transaction.
    const response = await postNode(tronWeb, '/wallet/triggerconstantcontract', request)
    return normalizeDeploymentEnergyEstimate(response)
  }
}

export async function waitForSolidifiedReceipt(tronWeb, txID, { timeoutMs = 180000, intervalMs = 3000 } = {}) {
  if (!/^[0-9a-f]{64}$/i.test(String(txID || ''))) throw new Error('The wallet did not return a valid transaction ID.')
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeoutMs) {
    try {
      const transaction = await postNode(tronWeb, '/walletsolidity/gettransactionbyid', { value: txID })
      if (transaction?.txID || transaction?.txid || transaction?.raw_data) {
        const receipt = await postNode(tronWeb, '/walletsolidity/gettransactioninfobyid', { value: txID })
        if (receipt?.id) {
          if (receipt.result === 'FAILED' || receipt.receipt?.result !== 'SUCCESS') {
            throw new Error('Solidified transaction execution failed. Transaction: ' + txID)
          }
          return receipt
        }
      }
    } catch (error) {
      if (error instanceof Error && /execution failed/.test(error.message)) throw error
      lastError = error
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, intervalMs))
  }
  throw new Error('Transaction has not been verified in the solidified Mainnet chain. Keep its ID and check again: ' + txID + (lastError ? ' (' + lastError.message + ')' : ''))
}

/**
 * Validates the transaction itself from a solidified node, not only its receipt.
 * The deployment tx must be the expected CreateSmartContract, initiated by the
 * intended owner, with exactly the compiled creation bytecode and ABI.
 */
export async function verifySolidifiedDeploymentTransaction(tronWeb, {
  txID, ownerAddress, artifact,
}, {
  fetchSolidifiedTransaction = async (client, id) => postNode(client, '/walletsolidity/gettransactionbyid', { value: id }),
} = {}) {
  if (!/^[0-9a-f]{64}$/i.test(String(txID || '')) || !tronWeb?.isAddress?.(ownerAddress)
    || !/^(?:[0-9a-f]{2})+$/i.test(String(artifact?.bytecode || '').replace(/^0x/, ''))) {
    throw new Error('Solidified deployment transaction verification requires a valid txID, owner, and compiled creation bytecode.')
  }
  const transaction = await fetchSolidifiedTransaction(tronWeb, txID)
  if (String(transaction?.txID || transaction?.txid || '').toLowerCase() !== txID.toLowerCase()) {
    throw new Error('The requested deployment transaction was not found by ID in solidified Mainnet.')
  }
  const contracts = transaction?.raw_data?.contract
  if (!Array.isArray(contracts) || contracts.length !== 1 || contracts[0]?.type !== 'CreateSmartContract'
    || contracts[0]?.parameter?.type_url !== 'type.googleapis.com/protocol.CreateSmartContract') {
    throw new Error('Solidified transaction is not exactly one TRON CreateSmartContract operation.')
  }
  const value = contracts[0]?.parameter?.value || {}
  let transactionOwner = ''
  try { transactionOwner = tronWeb.address.fromHex(String(value.owner_address || '')) } catch {}
  if (!transactionOwner || !addressesEqual(tronWeb, transactionOwner, ownerAddress)) {
    throw new Error('Solidified deployment transaction owner does not match the configured Owner Wallet.')
  }
  const newContract = value.new_contract || {}
  const expectedBytecode = String(artifact.bytecode).replace(/^0x/, '').toLowerCase()
  const actualBytecode = String(newContract.bytecode || '').replace(/^0x/, '').toLowerCase()
  if (!actualBytecode || actualBytecode !== expectedBytecode) {
    throw new Error('Solidified deployment transaction creation bytecode does not match the approved TRӾ artifact.')
  }
  const expectedAbi = JSON.stringify(artifact.abi)
  const actualEntries = newContract.abi?.entrys
  if (!Array.isArray(actualEntries) || JSON.stringify(actualEntries) !== expectedAbi) {
    throw new Error('Solidified deployment transaction ABI does not match the approved TRӾ artifact.')
  }
  return { txID, owner: transactionOwner, contractType: contracts[0].type, bytecodeVerified: true, abiVerified: true }
}

/**
 * Independently verifies an already-broadcast CreateSmartContract transaction.
 * This is also the recovery path when a wallet broadcast response times out:
 * callers can re-check the known txID without creating or signing another deployment.
 */
export async function verifyExistingMainnetDeployment(tronWeb, {
  txID, ownerAddress, artifact, contractAddress,
}, {
  waitForReceipt = waitForSolidifiedReceipt,
  verifySolidifiedTransaction = verifySolidifiedDeploymentTransaction,
  verifyDeployedContract = async (client, address) => client.trx.getContractInfo(address),
  verifyDeployedOwner = async (client, compiledArtifact, address) => {
    const instance = await client.contract(compiledArtifact.abi).at(address)
    return instance.owner().call()
  },
} = {}) {
  if (!/^[0-9a-f]{64}$/i.test(String(txID || ''))
    || !tronWeb?.isAddress?.(ownerAddress)
    || !tronWeb?.isAddress?.(contractAddress)
    || !/^(?:[0-9a-f]{2})+$/i.test(String(artifact?.deployedBytecode || '').replace(/^0x/, ''))) {
    throw new Error('Deployment recovery requires a valid Mainnet transaction ID, owner, contract address, and compiled runtime artifact.')
  }
  const receipt = await waitForReceipt(tronWeb, txID)
  if (receipt?.id?.toLowerCase() !== txID.toLowerCase() || receipt?.receipt?.result !== 'SUCCESS') {
    throw new Error('The supplied deployment transaction is not confirmed successful in solidified Mainnet state.')
  }
  const solidifiedTransaction = await verifySolidifiedTransaction(tronWeb, { txID, ownerAddress, artifact })
  const deployed = await verifyDeployedContract(tronWeb, contractAddress)
  const expectedRuntimeCode = String(artifact.deployedBytecode).replace(/^0x/, '').toLowerCase()
  const deployedRuntimeCode = String(deployed && deployed.runtimecode || '').replace(/^0x/, '').toLowerCase()
  if (!deployedRuntimeCode || deployedRuntimeCode !== expectedRuntimeCode) {
    throw new Error('The recovered deployment address does not contain the exact compiled TRӾ runtime bytecode.')
  }
  const deployedOwner = await verifyDeployedOwner(tronWeb, artifact, contractAddress)
  if (!addressesEqual(tronWeb, deployedOwner, ownerAddress)) {
    throw new Error('Recovered contract owner does not match the configured TRӾ owner wallet.')
  }
  const token = await tronWeb.contract(artifact.abi).at(contractAddress)
  const [name, symbol, decimals] = await Promise.all([
    callMainnetView(token.name()), callMainnetView(token.symbol()), callMainnetView(token.decimals()),
  ])
  if (String(name) !== 'TRӾ' || String(symbol) !== 'TRӾ' || Number(decimals) !== 6) {
    throw new Error('Recovered deployment metadata mismatch. Expected TRӾ / TRӾ / 6 decimals.')
  }
  return { address: contractAddress, txID, receipt, solidifiedTransaction, owner: deployedOwner, verified: true, network: 'mainnet' }
}

/**
 * Recovery helper for a broadcast whose HTTP response was lost or timed out.
 * It derives the contract address from the original txID and never rebroadcasts.
 */
export async function recoverMainnetDeployment(tronWeb, {
  txID, ownerAddress, artifact,
}, dependencies = {}) {
  const contractAddress = predictMainnetContractAddress(tronWeb, ownerAddress, txID)
  return verifyExistingMainnetDeployment(tronWeb, {
    txID, ownerAddress, artifact, contractAddress,
  }, dependencies)
}

export function buildDeploymentOptions(artifact, contractName, feeLimitSun) {
  const feeLimit = Number(feeLimitSun)
  if (!Number.isSafeInteger(feeLimit) || feeLimit <= 0) throw new Error('Invalid deployment fee cap. Enter a positive whole-number TRX fee cap.')
  if (!artifact || !Array.isArray(artifact.abi)) throw new Error('Compiled contract ABI is missing or invalid. Rebuild the TRӾ contract artifacts before deployment.')
  const bytecode = String(artifact.bytecode || '').replace(/^0x/, '')
  if (!bytecode || !/^[0-9a-f]+$/i.test(bytecode)) throw new Error('Compiled contract bytecode is missing or invalid. Rebuild the TRӾ contract artifacts before deployment.')
  return {
    // TronWeb transactionBuilder.createSmartContract expects ABI as JSON text.
    // Passing the compiler's raw ABI array can produce a CreateSmartContract
    // payload that external wallet rejects as 'Invalid transaction provided'.
    abi: JSON.stringify(artifact.abi),
    bytecode,
    feeLimit,
    callValue: 0,
    userFeePercentage: 100,
    originEnergyLimit: 10000000,
    name: String(contractName),
  }
}

export function decodeTronBroadcastFailure(tronWeb, broadcast, txID) {
  let detail = broadcast?.message || broadcast?.code || 'unknown node rejection'
  try {
    if (typeof detail === 'string' && /^(?:[0-9a-f]{2})+$/i.test(detail)) detail = tronWeb.toUtf8(detail)
  } catch {}
  const normalized = String(detail).toLowerCase()
  const tx = ' Transaction: ' + String(txID || 'unknown') + '.'
  if (/bandwith_error|bandwidth_error|account resource insufficient|resource insufficient|bandwidth.*(insufficient|not enough)|(insufficient|not enough).*bandwidth/.test(normalized)) {
    return 'TRON Mainnet rejected deployment before contract execution because the account cannot cover the transaction Bandwidth requirement (or its TRX fallback). Available Energy does not pay Bandwidth. Obtain enough delegated/staked Bandwidth or TRX for the Bandwidth shortfall, then retry with a fresh transaction.' + tx
  }
  if (/out_of_energy|energy.*(insufficient|not enough)|(insufficient|not enough).*energy/.test(normalized)) {
    return 'TRON Mainnet rejected deployment because the available Energy/fee budget is insufficient. Estimate deployment Energy, then obtain additional delegated/staked Energy or enough TRX to cover the Energy shortfall and set an adequate fee limit.' + tx
  }
  if (/balance is not sufficient|insufficient balance|not enough trx/.test(normalized)) {
    return 'TRON Mainnet rejected deployment because the account has insufficient TRX to cover required network fees or account costs. Add TRX or obtain the missing resources by delegation.' + tx
  }
  return 'TRON Mainnet rejected deployment broadcast: ' + String(detail) + '.' + tx
}

export function formatOwnerWalletError(error, stage = 'TRON operation failed') {
  // Preserve enumerable and non-enumerable provider fields. Axios/external wallet
  // frequently wrap JSON details inside Error instances whose JSON.stringify()
  // output is empty and whose .message alone loses provider code/status values.
  const details = {}
  const sources = [
    error?.response?.data,    error?.data,
    error,
    error?.cause,
    error?.error,
  ]
  const fields = ['name', 'message', 'code', 'slug', 'status', 'statusCode', 'field', 'retryable', 'Error']
  for (const source of sources) {
    if (typeof source === 'string' && source.trim()) {
      if (!details.providerText) details.providerText = source.trim()
      continue
    }
    if (!source || typeof source !== 'object') continue
    for (const field of fields) {
      try {
        const value = source[field]
        if (value !== undefined && value !== null && value !== '') {
          if (details[field] === undefined) details[field] = value
        }
      } catch {}
    }
    try {
      if (source.response?.status !== undefined && details.httpStatus === undefined) {
        details.httpStatus = source.response.status
      }
      if (source.response?.statusText && details.statusText === undefined) {
        details.statusText = source.response.statusText
      }
      if (typeof source.response?.data === 'string' && !details.providerText) {
        details.providerText = source.response.data
      }
    } catch {}
  }
  let raw = ''
  if (Object.keys(details).length) {
    try { raw = JSON.stringify(details) } catch {}
  }
  if (!raw) {
    for (const source of sources) {
      if (typeof source === 'string' && source.trim()) { raw = source.trim(); break }
      if (source && typeof source === 'object') {
        try {
          const serialized = JSON.stringify(source)
          if (serialized && serialized !== '{}' && serialized !== '[object Object]') { raw = serialized; break }
        } catch {}
      }
    }
  }
  if (!raw) raw = 'Unknown wallet or provider error'
  if (/Confirmation declined by user|User rejected|code.?4001/i.test(raw)) return stage + ': Owner Wallet transaction was declined in the application. No retry was attempted. Details: ' + raw
  if (/Invalid transaction provided/i.test(raw)) return stage + ': The local Owner signer rejected the unsigned deployment transaction as invalid. Check the transaction payload and TRON Mainnet connection. Details: ' + raw
  if (/User has not unlocked wallet/i.test(raw)) return stage + ': authenticate the Owner Admin application session before trying again. Details: ' + raw
  return stage + ': ' + raw
}

function explainOwnerWalletError(error, stage) {
  return formatOwnerWalletError(error, stage)
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export async function sha256HexFromBytes(hex) {
  const value = String(hex || '')
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error('Malformed raw_data_hex; refusing to sign or broadcast.')
  if (!globalThis.crypto?.subtle) throw new Error('Secure SHA-256 verification is unavailable in this browser; refusing to sign or broadcast.')
  const bytes = new Uint8Array(value.match(/../g).map(byte => Number.parseInt(byte, 16)))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function predictMainnetContractAddress(tronWeb, ownerAddress, txID) {
  if (!tronWeb?.isAddress?.(ownerAddress)) throw new Error('Cannot predict a TRON contract address without a valid owner address.')
  if (!/^[0-9a-f]{64}$/i.test(String(txID || ''))) throw new Error('Cannot predict a TRON contract address without a valid transaction ID.')
  const ownerHex = String(tronWeb.address.toHex(ownerAddress) || '').replace(/^0x/, '').toLowerCase()
  if (!/^41[0-9a-f]{40}$/.test(ownerHex)) throw new Error('TRON returned an invalid owner address encoding for contract-address prediction.')
  const bytes = tronWeb.utils?.code?.hexStr2byteArray?.(String(txID).toLowerCase() + ownerHex)
  const keccak256 = tronWeb.utils?.ethersUtils?.keccak256
  if (!bytes || typeof keccak256 !== 'function') throw new Error('The pinned TronWeb client cannot derive the predicted Mainnet contract address.')
  const digest = String(keccak256(new Uint8Array(bytes))).replace(/^0x/, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('TronWeb returned an invalid Keccak hash for contract-address prediction.')
  const predictedAddress = tronWeb.address.fromHex('41' + digest.slice(24))
  if (!tronWeb.isAddress(predictedAddress)) throw new Error('TronWeb derived an invalid predicted Mainnet contract address.')
  return predictedAddress
}

export function toWalletSignableTransaction(transaction) {
  if (!transaction || typeof transaction !== 'object' || Array.isArray(transaction)) {
    throw new Error('TRON node returned a malformed deployment transaction.')
  }
  const rawData = transaction.raw_data
  if (!rawData || typeof rawData !== 'object' || !Array.isArray(rawData.contract)
    || rawData.contract.length !== 1 || rawData.contract[0]?.type !== 'CreateSmartContract') {
    throw new Error('TRON node returned an invalid CreateSmartContract signing payload.')
  }
  const txID = String(transaction.txID || '')
  const rawDataHex = String(transaction.raw_data_hex || '')
  if (!/^[0-9a-f]{64}$/i.test(txID) || !/^(?:[0-9a-f]{2})+$/i.test(rawDataHex)) {
    throw new Error('TRON node returned incomplete transaction signing fields.')
  }
  // Pass the exact node-issued transaction object to the encrypted local Owner
  // vault signer. Do not rebuild or whitelist fields: CreateSmartContract has
  // protocol-specific fields that must remain byte-for-byte intact. Avoid an
  // application-side JSON round-trip before the local signer validates it.
  return transaction

}

export const MAINNET_DEPLOYMENT_SIGNING_ENABLED = false
export const MAINNET_DEPLOYMENT_BROADCAST_ENABLED = false

export async function preflightContractDeployments(wallet, deployments, {
  createVerifier = () => new TronWeb({ fullHost: TRON_MAINNET_HOST }),
  readResources = getMainnetAccountResourceSnapshot,
  readPermissions = getMainnetAccountPermissionSnapshot,
  estimateEnergy = estimateMainnetDeploymentEnergy,
 } = {}) {
  const walletTronWeb = assertMainnetWallet(wallet)
  if (!Array.isArray(deployments) || deployments.length === 0) {
    return { deployments: [], requiredTrxSun: '0', availableTrxSun: '0' }
  }
  const tronWeb = createVerifier()
  const resourceSnapshot = await readResources(tronWeb, wallet.address)
  const permissionSnapshot = await readPermissions(tronWeb, wallet.address)
  if (!permissionSnapshot.connectedSignerCanAuthorizeAlone) {
    throw new Error('Connected wallet cannot satisfy the TRON owner permission threshold alone. Collected weight '
      + permissionSnapshot.connectedSignerWeight + '; required threshold ' + permissionSnapshot.threshold
      + '; additional signer weight required ' + permissionSnapshot.requiredAdditionalWeight
      + '. No wallet signature or broadcast was attempted.')
  }

  // Spend the wallet's real resource snapshot across deployments in order.
  // Never reset quotas to zero: the earlier implementation overstated fees by
  // ignoring actual Energy and free/delegated Bandwidth shown by Mainnet.
  let remainingEnergy = BigInt(resourceSnapshot.energyAvailable)
  let remainingFreeBandwidth = BigInt(resourceSnapshot.freeBandwidthAvailable)
  let remainingStakedBandwidth = BigInt(resourceSnapshot.stakedBandwidthAvailable)
  const results = []
  let combinedRequiredTrxSun = 0n
  for (const deployment of deployments) {
    const { artifact, contractName, feeLimitSun } = deployment || {}
    let energyEstimate = null
  let energyEstimateWarning = ''
  try {
    energyEstimate = await estimateEnergy(tronWeb, wallet.address, artifact)
  } catch (error) {
    if (!isMainnetEnergyEstimateUnavailable(error)) throw error
    energyEstimateWarning = String(error?.message || error)
  }
    const options = buildDeploymentOptions(artifact, contractName, feeLimitSun)
    let unsigned
    try {      unsigned = await createMainnetDeploymentTransaction(tronWeb, options, wallet.address)
    } catch (error) {
      throw new Error(explainOwnerWalletError(error, 'Combined deployment preflight transaction construction failed'))
    }
    if (!unsigned?.raw_data_hex || !unsigned?.raw_data?.contract?.length
      || unsigned.raw_data.contract[0]?.type !== 'CreateSmartContract'
      || Number(unsigned.raw_data?.fee_limit) !== Number(feeLimitSun)) {
      throw new Error('Mainnet returned an incomplete or unexpected unsigned transaction during combined deployment preflight. No wallet signature or broadcast was attempted.')
    }
    if (energyEstimate) {
      const snapshotForThisDeployment = {
        ...resourceSnapshot,
        energyAvailable: remainingEnergy.toString(),
        freeBandwidthAvailable: remainingFreeBandwidth.toString(),
        stakedBandwidthAvailable: remainingStakedBandwidth.toString(),
      }
      const budget = calculateDeploymentResourceBudget({
        energyRequired: energyEstimate.energyUsed,
        resourceSnapshot: snapshotForThisDeployment,
        rawDataHex: unsigned.raw_data_hex,
        feeLimitSun,
      })
      remainingEnergy = BigInt(budget.energyShortfall) > 0n
        ? 0n
        : remainingEnergy - BigInt(budget.energyWithSafetyMargin)
      const txBandwidth = BigInt(budget.estimatedBandwidthBytes)
      if (remainingFreeBandwidth >= txBandwidth) remainingFreeBandwidth -= txBandwidth
      else if (remainingStakedBandwidth >= txBandwidth) remainingStakedBandwidth -= txBandwidth
      combinedRequiredTrxSun += BigInt(budget.requiredTrxSun)
      results.push({
        contractName: String(contractName),
        energyEstimateAvailable: true,
        energyRequired: budget.energyRequired,
        energyWithSafetyMargin: budget.energyWithSafetyMargin,
        estimatedBandwidthBytes: budget.estimatedBandwidthBytes,
        requiredTrxSun: budget.requiredTrxSun,
      })
    } else {
      results.push({
        contractName: String(contractName),
        energyEstimateAvailable: false,
        energyEstimateWarning,
        energyRequired: null,
        energyWithSafetyMargin: null,
        estimatedBandwidthBytes: null,
        requiredTrxSun: null,
      })
    }
  }
  return {
    deployments: results,
    requiredTrxSun: combinedRequiredTrxSun.toString(),
    conservative: results.every(item => item.energyEstimateAvailable),
    energyEstimateAvailable: results.every(item => item.energyEstimateAvailable),
  }
}

export async function deployContractWithOwnerSigner() {
  throw new Error('BROWSER_SIDE_DEPLOYMENT_DISABLED: prepare, sign and broadcast deployments through the authenticated Render Resource API.')
}

export async function estimateMainnetContractCallEnergy(tronWeb, contractAddress, encodedCallData, ownerAddress, requestNode = postNode) {
  return estimateMainnetContractCallEnergyShared(tronWeb, contractAddress, encodedCallData, ownerAddress, requestNode)
}

export async function sendAndVerifyContractCall() {
  throw new Error('BROWSER_SIDE_CONTRACT_SIGNING_DISABLED: submit the operation through the authenticated Render Resource API.')
}

export async function sendNativeTrxFromOwnerWallet() {
  throw new Error('BROWSER_SIDE_NATIVE_TRX_SIGNING_DISABLED: submit the operation through the authenticated Render Resource API.')
}

export const MAINNET_USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const MAINNET_ERC20_BALANCE_ABI = [{
  constant: true,
  inputs: [{ name: 'account', type: 'address' }],
  name: 'balanceOf',
  outputs: [{ name: '', type: 'uint256' }],
  stateMutability: 'view',
  type: 'function',
}]

export async function getMainnetUSDTBalance(tronWeb, address) {
  if (!tronWeb?.isAddress?.(address)) throw new Error('Enter a valid TRON Mainnet account address.')
  const token = await tronWeb.contract(MAINNET_ERC20_BALANCE_ABI).at(MAINNET_USDT_CONTRACT)
  const balance = await callMainnetView(token.balanceOf(address))
  const normalized = String(balance)
  if (!/^(?:0|[1-9][0-9]*)$/.test(normalized)) throw new Error('Official USDT contract returned an invalid balance.')
  return normalized
}