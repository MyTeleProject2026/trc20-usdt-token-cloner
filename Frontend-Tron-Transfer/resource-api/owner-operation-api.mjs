import { createHash } from 'node:crypto'
import { createMainnetTronWeb, postMainnetRead } from './mainnet-rpc-provider.mjs'
import pg from 'pg'
import { createOwnerOperationLedger } from './owner-operation-ledger.mjs'
import { normalizeMainnetAccountResources, normalizeMainnetPermissionSnapshot, estimateMainnetContractCallEnergy, calculateDeploymentResourceBudget, assertZeroTrxBurnBudget, assertTransactionIntegrity, verifyTransactionSigner, assertTransactionPermission } from '../src/tron-mainnet-preflight.mjs'
import { sponsorDatabaseConnectionString, databaseTargetIdentityMatches } from './sponsor-api.mjs'
import { normalizePostgresTlsMode } from './scripts/sponsor-ledger-database-identity.mjs'
import { assertKmsSignerConfiguration } from './kms-tron-signer.mjs'
import { assertRenderSignerConfiguration } from './render-tron-signer.mjs'

const { Pool } = pg
const MAINNET = 'https://api.trongrid.io'
const OFFICIAL_USDT_MAINNET_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const OWNER_NATIVE_TRX_MIGRATION_VERSION = '20261128_owner_native_trx_withdrawal.sql'
const OWNER_NATIVE_TRX_MIGRATION_SHA256 = 'fc3ff5c770cc069dbfb810968a1b41072f079beb3de1f22a2672f8a38d0b5663'
const USDT_TRANSFER_EVENT_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
function mainnetHost() { return MAINNET }
const CONFIRMATION_PHRASE = 'CONFIRM TRON MAINNET OWNER OPERATION'
const TXID = /^[0-9a-f]{64}$/i
const ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
const UINT = /^(?:0|[1-9][0-9]{0,77})$/
const BYTES32 = /^(?:0x)?[0-9a-f]{64}$/i
const ABI = [
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'recipient', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'credit', stateMutability: 'nonpayable', inputs: [{ name: 'recipient', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'referenceId', type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'batchCredit', stateMutability: 'nonpayable', inputs: [{ name: 'recipients', type: 'address[]' }, { name: 'amounts', type: 'uint256[]' }, { name: 'referenceIds', type: 'bytes32[]' }], outputs: [] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'setPaused', stateMutability: 'nonpayable', inputs: [{ name: 'value', type: 'bool' }], outputs: [] },
  { type: 'function', name: 'setMintingEnabled', stateMutability: 'nonpayable', inputs: [{ name: 'value', type: 'bool' }], outputs: [] },
  { type: 'function', name: 'transferOwnership', stateMutability: 'nonpayable', inputs: [{ name: 'nextOwner', type: 'address' }], outputs: [] },
  { type: 'function', name: 'acceptOwnership', stateMutability: 'nonpayable', inputs: [], outputs: [] },
]

const METHODS = Object.freeze({
  'owner-issue': { method: 'credit', args: input => [input.ownerAddress, uint(input.amount), bytes32(input.referenceId)] },
  credit: { method: 'credit', args: input => [address(input.recipient), uint(input.amount), bytes32(input.referenceId)] },
  'batch-credit': { method: 'batchCredit', args: input => {
    if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 50) fail('OWNER_BATCH_SIZE_INVALID')
    const recipients = input.rows.map(row => address(row?.recipient))
    const amounts = input.rows.map(row => uint(row?.amount))
    const references = input.rows.map(row => bytes32(row?.referenceId))
    if (new Set(references.map(value => value.toLowerCase())).size !== references.length) fail('OWNER_BATCH_REFERENCE_DUPLICATE')
    return [recipients, amounts, references]
  } },
  transfer: { method: 'transfer', args: input => [address(input.recipient), uint(input.amount)] },
  'usdt-transfer': { method: 'transfer', args: input => { const recipient = address(input.recipient); if (recipient === input.ownerAddress) fail('OWNER_USDT_RECIPIENT_MUST_DIFFER'); return [recipient, uint(input.amount)] } },
  'trx-transfer': { method: 'sendTrx', args: input => { const recipient = address(input.recipient); if (recipient === input.ownerAddress) fail('OWNER_TRX_RECIPIENT_MUST_DIFFER'); return [recipient, uint(input.amount)] } },
  pause: { method: 'setPaused', args: () => [true] },
  unpause: { method: 'setPaused', args: () => [false] },
  'minting-enable': { method: 'setMintingEnabled', args: () => [true] },
  'minting-disable': { method: 'setMintingEnabled', args: () => [false] },
  'ownership-transfer': { method: 'transferOwnership', args: input => { const candidate = address(input.nextOwner); if (candidate === input.ownerAddress) fail('OWNER_OPERATION_NEXT_OWNER_MUST_DIFFER'); return [candidate] } },
})

function fail(code, status = 400) { throw Object.assign(new Error(code), { code, status }) }
function address(value) {
  if (typeof value !== 'string' || !ADDRESS.test(value)) fail('OWNER_OPERATION_ADDRESS_INVALID')
  return value
}
function uint(value) {
  const text = String(value ?? '')
  if (!UINT.test(text) || BigInt(text) <= 0n || BigInt(text) > (1n << 256n) - 1n) fail('OWNER_OPERATION_AMOUNT_INVALID')
  return text
}
function bytes32(value) {
  const text = String(value ?? '').replace(/^0x/i, '')
  if (!BYTES32.test(String(value ?? ''))) fail('OWNER_OPERATION_REFERENCE_INVALID')
  return '0x' + text.toLowerCase()
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  return JSON.stringify(value)
}
function operationIntentHash(operationType, intent) {
  return createHash('sha256').update(operationType + ':' + canonical(intent)).digest('hex')
}
function executionGateEnabled(env) {
  return env.OWNER_OPERATION_EXECUTION_ENABLED === 'true'
    && env.OWNER_OPERATION_MAINNET_ACK === 'CONFIRM_GUARDED_OWNER_EXECUTION'
    && env.OWNER_OPERATION_LEDGER_DURABLE === 'true'
    && env.OWNER_OPERATION_LEDGER_BACKUP_VERIFIED === 'true'
    && env.OWNER_OPERATION_LEDGER_RESTORE_TESTED === 'true'
    && databaseTargetIdentityMatches(env)
}
function safeJson(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item))
}
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 128 * 1024) fail('OWNER_OPERATION_REQUEST_TOO_LARGE', 413)
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch { fail('OWNER_OPERATION_INVALID_JSON') }
}
function normalizeIntent(input, ownerAddress) {
  const operationType = String(input?.operationType || '')
  const definition = Object.hasOwn(METHODS, operationType) ? METHODS[operationType] : null
  if (!definition) fail('OWNER_OPERATION_NOT_ALLOWLISTED')
  const args = definition.args({ ...input, ownerAddress })
  const feeLimitSun = String(input.feeLimitSun ?? '')
  if (!/^[1-9][0-9]{0,11}$/.test(feeLimitSun)) fail('OWNER_OPERATION_FEE_LIMIT_INVALID')
  const idempotencyKey = String(input.idempotencyKey || '')
  if (!/^[A-Za-z0-9._:-]{16,160}$/.test(idempotencyKey)) fail('OWNER_OPERATION_IDEMPOTENCY_KEY_INVALID')
  return { operationType, method: definition.method, args, feeLimitSun, idempotencyKey }
}
function createPacedFetch(fetchImpl, intervalMs = 550) {
  let queue = Promise.resolve()
  let nextAt = 0
  return (...args) => {
    const task = queue.then(async () => {
      const wait = Math.max(0, nextAt - Date.now())
      if (wait) await new Promise(resolve => setTimeout(resolve, wait))
      let response = await fetchImpl(...args)
      if (response.status === 429) {
        const retryAfter = Number(response.headers?.get?.('retry-after'))
        await response.text().catch(() => '')
        const retryMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.max(5000, Math.min(30_000, retryAfter * 1000)) : 5000
        await new Promise(resolve => setTimeout(resolve, retryMs))
        response = await fetchImpl(...args)
      }
      nextAt = Date.now() + intervalMs
      return response
    })
    queue = task.catch(() => {})
    return task
  }
}

function rpcHeaders(env) {
  const key = typeof env.TRONGRID_API_KEY === 'string' ? env.TRONGRID_API_KEY.trim() : ''
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    ...(key ? { 'TRON-PRO-API-KEY': key } : {}),
  }
}
async function rpcPost(path, payload, { fetchImpl, env }) {
  try {
    return await postMainnetRead(path, payload, { fetchImpl, env })
  } catch (error) {
    throw Object.assign(
      new Error('TRON Mainnet read provider is unavailable for ' + path),
      { code: 'OWNER_MAINNET_RPC_UNAVAILABLE', status: 503, upstreamStatus: Number(error?.status || error?.response?.status) || null },
    )
  }
}
function asAddress(tronWeb, value) {
  try { return value && (String(value).startsWith('T') ? value : tronWeb.address.fromHex(value)) } catch { return '' }
}
function canonicalHexAddressValue(value) {
  if (typeof value !== 'string') return null
  let hex = value.trim().replace(/^0x/i, '').toLowerCase()
  if (hex.length === 42 && hex.startsWith('41')) hex = hex.slice(2)
  return /^[0-9a-f]{40}$/.test(hex) ? hex : null
}
function canonicalAddressBytes(tronWeb, value) {
  try {
    const address = typeof value === 'string' && value.startsWith('T') ? value : tronWeb.address.fromHex(value)
    if (!tronWeb.isAddress(address)) return null
    return canonicalHexAddressValue(tronWeb.address.toHex(address))
  } catch { return canonicalHexAddressValue(value) }
}
export function verifyOwnerNativeTrxTransferIntent({ tronWeb, transaction, ownerAddress, recipientAddress, amountSun }) {
  const contracts = Array.isArray(transaction?.raw_data?.contract) ? transaction.raw_data.contract : []
  const transfer = contracts.length === 1 && contracts[0]?.type === 'TransferContract' ? contracts[0] : null
  const value = transfer?.parameter?.value || {}
  const valid = Boolean(transfer && tronWeb?.isAddress?.(ownerAddress) && tronWeb?.isAddress?.(recipientAddress)
    && recipientAddress !== ownerAddress
    && asAddress(tronWeb, value.owner_address) === ownerAddress
    && asAddress(tronWeb, value.to_address) === recipientAddress
    && String(value.amount ?? '') === String(amountSun)
    && TXID.test(String(transaction?.txID || ''))
    && /^(?:[0-9a-f]{2})+$/i.test(String(transaction?.raw_data_hex || '')))
  if (!valid) fail('OWNER_TRX_TRANSFER_INTENT_MISMATCH', 409)
  return true
}

export function verifyOwnerUsdtTransferIntent({ tronWeb, transaction, ownerAddress, contractAddress, recipientAddress, amountBaseUnits }) {
  const contracts = Array.isArray(transaction?.raw_data?.contract) ? transaction.raw_data.contract : []
  const trigger = contracts.length === 1 && contracts[0]?.type === 'TriggerSmartContract' ? contracts[0] : null
  const value = trigger?.parameter?.value || {}
  const calldata = typeof value.data === 'string' ? value.data.replace(/^0x/i, '').toLowerCase() : ''
  const match = /^a9059cbb([0-9a-f]{128})$/.exec(calldata)
  const encodedRecipient = match ? match[1].slice(24, 64) : null
  let encodedAmount = null
  if (match) { try { encodedAmount = BigInt('0x' + match[1].slice(64, 128)).toString() } catch {} }
  const expectedOwner = canonicalAddressBytes(tronWeb, ownerAddress)
  const expectedContract = canonicalAddressBytes(tronWeb, contractAddress)
  const expectedRecipient = canonicalAddressBytes(tronWeb, recipientAddress)
  const actualOwner = canonicalHexAddressValue(value.owner_address)
  const actualContract = canonicalHexAddressValue(value.contract_address)
  const callValue = Number(value.call_value || 0)
  const valid = Boolean(trigger && expectedOwner && expectedContract && expectedRecipient
    && actualOwner === expectedOwner && actualContract === expectedContract
    && callValue === 0 && encodedRecipient === expectedRecipient
    && encodedAmount === String(amountBaseUnits))
  if (!valid) fail('OWNER_USDT_TRANSFER_INTENT_MISMATCH', 409)
  return true
}
function canonicalTopicAddress(value) {
  if (typeof value !== 'string') return null
  const topic = value.replace(/^0x/i, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(topic) || !topic.startsWith('000000000000000000000000')) return null
  return topic.slice(24)
}
function readSolidifiedUsdtTransferEvent(log, contractBytes) {
  if (!log || typeof log !== 'object' || !Array.isArray(log.topics) || log.topics.length < 3) return null
  if (canonicalHexAddressValue(log.address) !== contractBytes) return null
  if (typeof log.topics[0] !== 'string' || log.topics[0].replace(/^0x/i, '').toLowerCase() !== USDT_TRANSFER_EVENT_TOPIC) return null
  const fromBytes = canonicalTopicAddress(log.topics[1])
  const toBytes = canonicalTopicAddress(log.topics[2])
  const data = typeof log.data === 'string' ? log.data.replace(/^0x/i, '') : ''
  if (!fromBytes || !toBytes || !/^[0-9a-f]{64}$/i.test(data)) return null
  try { return { fromBytes, toBytes, amountBaseUnits: BigInt('0x' + data).toString() } } catch { return null }
}
export function verifyOwnerUsdtTransferReceipt({ tronWeb, transaction, receipt, ownerAddress, contractAddress }) {
  const contracts = Array.isArray(transaction?.raw_data?.contract) ? transaction.raw_data.contract : []
  const trigger = contracts.length === 1 && contracts[0]?.type === 'TriggerSmartContract' ? contracts[0] : null
  const value = trigger?.parameter?.value || {}
  const calldata = typeof value.data === 'string' ? value.data.replace(/^0x/i, '').toLowerCase() : ''
  const calldataMatch = /^a9059cbb([0-9a-f]{128})$/.exec(calldata)
  const encodedRecipient = calldataMatch ? calldataMatch[1].slice(24, 64) : null
  let encodedAmount = null
  if (calldataMatch) { try { encodedAmount = BigInt('0x' + calldataMatch[1].slice(64, 128)).toString() } catch {} }
  const fromBytes = canonicalAddressBytes(tronWeb, ownerAddress)
  const toBytes = encodedRecipient
  const contractBytes = canonicalAddressBytes(tronWeb, contractAddress)
  const actualSender = canonicalHexAddressValue(value.owner_address)
  const actualContract = canonicalHexAddressValue(value.contract_address)
  const transactionSucceeded = transaction?.ret?.some(item => item?.contractRet === 'SUCCESS') === true
  const receiptSucceeded = receipt?.receipt?.result === 'SUCCESS'
  const receiptMatches = typeof receipt?.id === 'string'
    && receipt.id.toLowerCase() === String(transaction?.txID || '').toLowerCase()
  const logs = Array.isArray(receipt?.log) ? receipt.log : []
  const matches = []
  for (let index = 0; index < logs.length; index += 1) {
    const event = readSolidifiedUsdtTransferEvent(logs[index], contractBytes)
    if (event && event.fromBytes === fromBytes && event.toBytes === toBytes
      && event.amountBaseUnits === encodedAmount) matches.push({ logIndex: index, ...event })
  }
  if (!receiptMatches) {
    return { verified: false, solidified: false, status: 'solidified-receipt-id-unavailable', transactionSucceeded, receiptSucceeded, transferEventMatches: matches.length }
  }
  if (!transactionSucceeded || !receiptSucceeded) {
    return { verified: false, solidified: true, status: 'solidified-transaction-failed', transactionSucceeded, receiptSucceeded, transferEventMatches: matches.length }
  }
  const verified = Boolean(fromBytes && toBytes && contractBytes && trigger
    && actualSender === fromBytes && actualContract === contractBytes
    && calldataMatch && encodedAmount && matches.length === 1)
  if (!verified) {
    return {
      verified: false, solidified: false,
      status: matches.length > 1 ? 'ambiguous-transfer-event' : 'solidified-transfer-mismatch',
      transactionSucceeded, receiptSucceeded, transferEventMatches: matches.length,
    }
  }
  return {
    verified: true, solidified: true, status: 'solidified-trc20-transfer-verified',
    logIndex: matches[0].logIndex,
    amountBaseUnits: encodedAmount,
    recipientAddressBytes: toBytes,
    transactionHash: String(transaction.txID).toLowerCase(),
  }
}
async function verifyContract(tronWeb, contractAddress, ownerAddress, { fetchImpl, env }) {
  const expectedRuntimeHash = String(env.TRAX_RUNTIME_BYTECODE_SHA256 || '').trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(expectedRuntimeHash)) fail('OWNER_TRAX_RUNTIME_HASH_NOT_CONFIGURED', 503)
  const info = await rpcPost('/wallet/getcontractinfo', { value: contractAddress, visible: true }, { fetchImpl, env })
  const runtimeCode = String(info?.runtimecode || '').replace(/^0x/i, '').toLowerCase()
  if (!/^(?:[0-9a-f]{2})+$/i.test(runtimeCode)
    || createHash('sha256').update(Buffer.from(runtimeCode, 'hex')).digest('hex') !== expectedRuntimeHash) {
    fail('OWNER_TRAX_RUNTIME_BYTECODE_MISMATCH', 409)
  }
  const contract = await tronWeb.contract(ABI).at(contractAddress)
  const name = await contract.name().call()
  await new Promise(resolve => setTimeout(resolve, 350))
  const symbol = await contract.symbol().call()
  await new Promise(resolve => setTimeout(resolve, 350))
  const decimals = await contract.decimals().call()
  await new Promise(resolve => setTimeout(resolve, 350))
  const owner = await contract.owner().call()
  if (String(name) !== 'TRӾ' || String(symbol) !== 'TRӾ' || Number(decimals) !== 6) fail('OWNER_TRAX_CONTRACT_METADATA_MISMATCH', 409)
  if (asAddress(tronWeb, owner) !== ownerAddress) fail('OWNER_NOT_CURRENT_ONCHAIN_CONTRACT_OWNER', 403)
  return { name: String(name), symbol: String(symbol), decimals: Number(decimals), owner: ownerAddress }
}

async function verifyOfficialUsdtContract(tronWeb, contractAddress, _ownerAddress, { fetchImpl, env }) {
  if (contractAddress !== OFFICIAL_USDT_MAINNET_CONTRACT) fail('OWNER_USDT_CONTRACT_ADDRESS_NOT_OFFICIAL', 409)
  const info = await rpcPost('/wallet/getcontractinfo', { value: contractAddress, visible: true }, { fetchImpl, env })
  const runtimeCode = String(info?.runtimecode || '').replace(/^0x/i, '').toLowerCase()
  if (!/^(?:[0-9a-f]{2})+$/i.test(runtimeCode)) fail('OWNER_USDT_CONTRACT_CODE_UNAVAILABLE', 409)
  const contract = await tronWeb.contract(ABI).at(contractAddress)
  const [name, symbol, decimals] = await Promise.all([
    contract.name().call(),
    contract.symbol().call(),
    contract.decimals().call(),
  ])
  if (String(name) !== 'Tether USD' || String(symbol) !== 'USDT' || Number(decimals) !== 6) {
    fail('OWNER_USDT_CONTRACT_METADATA_MISMATCH', 409)
  }
  return { name: String(name), symbol: String(symbol), decimals: Number(decimals), contractAddress }
}
async function buildUnsigned(tronWeb, contractAddress, ownerAddress, normalized) {
  if (normalized.operationType === 'trx-transfer') {
    const [recipient, amountSun] = normalized.args
    if (!tronWeb.isAddress(ownerAddress) || !tronWeb.isAddress(recipient) || recipient === ownerAddress) fail('OWNER_TRX_RECIPIENT_INVALID')
    const transaction = await tronWeb.transactionBuilder.sendTrx(recipient, amountSun, ownerAddress)
    verifyOwnerNativeTrxTransferIntent({ tronWeb, transaction, ownerAddress, recipientAddress: recipient, amountSun })
    return safeJson(transaction)
  }
  if (!tronWeb.isAddress(ownerAddress) || !tronWeb.isAddress(contractAddress)) fail('OWNER_OPERATION_MAINNET_ADDRESS_INVALID')
  const abi = ABI.find(item => item.type === 'function' && item.name === normalized.method)
  if (!abi) fail('OWNER_OPERATION_ABI_METHOD_MISSING', 500)
  const signature = normalized.method + '(' + abi.inputs.map(item => item.type).join(',') + ')'
  abi.inputs.forEach((input, index) => {
    if (input.type === 'address' && !tronWeb.isAddress(normalized.args[index])) fail('OWNER_OPERATION_ADDRESS_INVALID')
    if (input.type === 'address[]' && (!Array.isArray(normalized.args[index]) || normalized.args[index].some(value => !tronWeb.isAddress(value)))) fail('OWNER_OPERATION_BATCH_ADDRESS_INVALID')
  })
  const built = await tronWeb.transactionBuilder.triggerSmartContract(
    contractAddress,
    signature,
    { feeLimit: Number(normalized.feeLimitSun), callValue: 0, from: ownerAddress, funcABIV2: abi, parametersV2: normalized.args },
    [],
    tronWeb.address.toHex(ownerAddress),
  )
  const transaction = built?.transaction || built
  if (built?.result?.result !== true || Number(transaction?.raw_data?.fee_limit) !== Number(normalized.feeLimitSun)
    || !TXID.test(String(transaction?.txID || ''))
    || !/^(?:[0-9a-f]{2})+$/i.test(String(transaction?.raw_data_hex || ''))
    || transaction?.raw_data?.contract?.length !== 1
    || transaction.raw_data.contract[0]?.type !== 'TriggerSmartContract') fail('OWNER_UNSIGNED_TRANSACTION_BUILD_FAILED', 503)
  const rawHash = createHash('sha256').update(Buffer.from(transaction.raw_data_hex, 'hex')).digest('hex')
  const value = transaction.raw_data.contract[0]?.parameter?.value || {}
  if (rawHash.toLowerCase() !== String(transaction.txID).toLowerCase()) fail('OWNER_UNSIGNED_TRANSACTION_ID_MISMATCH', 409)
  if (Number(transaction.raw_data?.contract?.[0]?.Permission_id ?? transaction.raw_data?.contract?.[0]?.permission_id ?? 0) !== 0
    || asAddress(tronWeb, value.owner_address) !== ownerAddress
    || asAddress(tronWeb, value.contract_address) !== contractAddress
    || Number(value.call_value || 0) !== 0
    || !String(value.data || '').toLowerCase().startsWith(String(tronWeb.sha3(signature)).replace(/^0x/i, '').slice(0, 8).toLowerCase())) {
    fail('OWNER_UNSIGNED_TRANSACTION_INTENT_MISMATCH', 409)
  }
  return safeJson(transaction)
}
async function readReservedUsdtBaseUnits(database, ownerAddress, excludeOperationId = null) {
  const sql = [
    "SELECT COALESCE(SUM(",
    "  CASE",
    "    WHEN (intent->'args'->>1) ~ '^[0-9]+$' THEN (intent->'args'->>1)::numeric",
    "    ELSE 0",
    "  END",
    "), 0)::text AS reserved_base_units",
    "FROM public.tron_transfer_owner_operations",
    "WHERE wallet_role='owner'",
    "  AND intent->>'ownerAddress'=$1",
    "  AND operation_type='usdt-transfer'",
    "  AND operation_id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)",
    "  AND (",
    "    (state IN ('created','preflight-passed') AND created_at > now() - interval '10 minutes')",
    "    OR (state='awaiting-confirmation' AND COALESCE((receipt->'unsignedTransaction'->'raw_data'->>'expiration')::numeric, 0) > (extract(epoch FROM now()) * 1000))",
    "    OR state IN ('confirming','signed','broadcast-unknown','broadcast')",
    "  )",
  ].join('\n')
  const result = await database.query(sql, [ownerAddress, excludeOperationId])
  const reserved = String(result.rows?.[0]?.reserved_base_units ?? '0')
  if (!/^(?:0|[1-9][0-9]*)$/.test(reserved)) fail('OWNER_USDT_RESERVED_BALANCE_INVALID', 503)
  return reserved
}

async function readReservedOwnerTrxBaseUnits(database, ownerAddress, excludeOperationId = null) {
  const result = await database.query(
    "SELECT COALESCE(SUM(CASE WHEN (intent->'args'->>1) ~ '^[0-9]+$' THEN (intent->'args'->>1)::numeric ELSE 0 END),0)::text AS reserved_base_units FROM public.tron_transfer_owner_operations WHERE wallet_role='owner' AND intent->>'ownerAddress'=$1 AND operation_type='trx-transfer' AND operation_id <> COALESCE($2::uuid,'00000000-0000-0000-0000-000000000000'::uuid) AND ((state IN ('created','preflight-passed') AND created_at > now() - interval '10 minutes') OR (state='awaiting-confirmation' AND COALESCE((receipt->'unsignedTransaction'->'raw_data'->>'expiration')::numeric,0) > (extract(epoch FROM now()) * 1000)) OR state IN ('confirming','signed','broadcast-unknown','broadcast'))",
    [ownerAddress, excludeOperationId],
  )
  const reserved = String(result.rows?.[0]?.reserved_base_units ?? '0')
  if (!/^(?:0|[1-9][0-9]*)$/.test(reserved)) fail('OWNER_TRX_RESERVED_BALANCE_INVALID', 503)
  return reserved
}

async function preflight(tronWeb, transaction, ownerAddress, contractAddress, { fetchImpl, env, reservedUsdtBaseUnits = '0', reservedTrxBaseUnits = '0', operationType = '', feeBudgetSun = '0' }) {
  if (operationType === 'trx-transfer' || contractAddress === 'TRX') {
    const recipientAddress = String(transaction?.raw_data?.contract?.[0]?.parameter?.value?.to_address || '')
    const amountSun = String(transaction?.raw_data?.contract?.[0]?.parameter?.value?.amount || '')
    verifyOwnerNativeTrxTransferIntent({ tronWeb, transaction, ownerAddress, recipientAddress: asAddress(tronWeb, recipientAddress), amountSun })
    const account = await rpcPost('/wallet/getaccount', { address: ownerAddress, visible: true }, { fetchImpl, env })
    const resourceResponse = await rpcPost('/wallet/getaccountresource', { address: ownerAddress, visible: true }, { fetchImpl, env })
    const chainParameters = await rpcPost('/wallet/getchainparameters', {}, { fetchImpl, env })
    const resourceSnapshot = normalizeMainnetAccountResources(resourceResponse, chainParameters)
    if (asAddress(tronWeb, account?.address) !== ownerAddress) fail('OWNER_MAINNET_ACCOUNT_ADDRESS_MISMATCH', 409)
    const permission = normalizeMainnetPermissionSnapshot(account, ownerAddress, tronWeb)
    if (Number(permission.permissionId) !== 0) fail('OWNER_OPERATION_PERMISSION_ID_NOT_OWNER', 403)
    if (!permission.connectedSignerCanAuthorizeAlone) fail('OWNER_SIGNER_CANNOT_SATISFY_OWNER_PERMISSION', 403)
    const transactionBytes = BigInt(Math.ceil(String(transaction.raw_data_hex || '').length / 2) + 3 + 64 + 67)
    const availableBandwidth = BigInt(resourceSnapshot.freeBandwidthAvailable) > BigInt(resourceSnapshot.stakedBandwidthAvailable) ? BigInt(resourceSnapshot.freeBandwidthAvailable) : BigInt(resourceSnapshot.stakedBandwidthAvailable)
    const bandwidthFeeSun = BigInt(resourceSnapshot.bandwidthFeeSun || '0')
    const bandwidthBurnSun = transactionBytes > availableBandwidth ? transactionBytes * bandwidthFeeSun : 0n
    const selectedFeeBudgetSun = BigInt(String(feeBudgetSun || '0'))
    if (bandwidthBurnSun > selectedFeeBudgetSun) fail('OWNER_TRX_TRANSFER_FEE_BUDGET_EXCEEDED', 422)
    const amount = BigInt(amountSun)
    const reserved = BigInt(String(reservedTrxBaseUnits || '0'))
    const balance = BigInt(String(account.balance || '0'))
    if (balance < amount + reserved + bandwidthBurnSun) fail('OWNER_TRX_BALANCE_INSUFFICIENT_OR_RESERVED', 409)
    const txId = String(transaction.txID || '').toLowerCase()
    if (!TXID.test(txId)) fail('OWNER_UNSIGNED_TRANSACTION_ID_INVALID', 500)
    return { network:'TRON Mainnet', ownerAddress, recipientAddress, permission, amountSun, accountBalanceSun:balance.toString(), reservedTrxBaseUnits:reserved.toString(), transactionBytes:transactionBytes.toString(), availableBandwidth:availableBandwidth.toString(), estimatedTrxFallbackSun:bandwidthBurnSun.toString(), feeBudgetSun:selectedFeeBudgetSun.toString(), maxFeeLimitSun:resourceSnapshot.maxFeeLimitSun, txID:txId, checkedAt:new Date().toISOString() }
  }
  const value = transaction?.raw_data?.contract?.[0]?.parameter?.value
  const data = String(value?.data || '').replace(/^0x/i, '')
  if (!/^(?:[0-9a-f]{2}){4,}$/i.test(data)) fail('OWNER_OPERATION_CALL_DATA_INVALID', 409)
  if (contractAddress === OFFICIAL_USDT_MAINNET_CONTRACT) {
    const transferSelector = String(tronWeb.sha3('transfer(address,uint256)')).replace(/^0x/i, '').slice(0, 8).toLowerCase()
    if (data.length !== 136 || data.slice(0, 8).toLowerCase() !== transferSelector) {
      fail('OWNER_USDT_TRANSFER_CALLDATA_INVALID', 409)
    }
    const amount = BigInt('0x' + data.slice(72, 136))
    if (amount <= 0n) fail('OWNER_USDT_TRANSFER_AMOUNT_INVALID', 409)
    const token = await tronWeb.contract(ABI).at(contractAddress)
    const balance = BigInt(String(await token.balanceOf(ownerAddress).call()))
    const reserved = BigInt(String(reservedUsdtBaseUnits || '0'))
    if (balance < amount + reserved) fail('OWNER_USDT_BALANCE_INSUFFICIENT_OR_RESERVED', 409)
  }
  const resourceResponse = await rpcPost('/wallet/getaccountresource', { address: ownerAddress, visible: true }, { fetchImpl, env })
  const account = await rpcPost('/wallet/getaccount', { address: ownerAddress, visible: true }, { fetchImpl, env })
  const chainParameters = await rpcPost('/wallet/getchainparameters', {}, { fetchImpl, env })
  const resourceSnapshot = normalizeMainnetAccountResources(resourceResponse, chainParameters)
  if (asAddress(tronWeb, account?.address) !== ownerAddress) fail('OWNER_MAINNET_ACCOUNT_ADDRESS_MISMATCH', 409)
  const permission = normalizeMainnetPermissionSnapshot(account, ownerAddress, tronWeb)
  if (Number(permission.permissionId) !== 0) fail('OWNER_OPERATION_PERMISSION_ID_NOT_OWNER', 403)
  if (!permission.connectedSignerCanAuthorizeAlone) fail('OWNER_SIGNER_CANNOT_SATISFY_OWNER_PERMISSION', 403)
  const estimate = await estimateMainnetContractCallEnergy(
    tronWeb, contractAddress, data, ownerAddress,
    (_client, path, body) => rpcPost(path, body, { fetchImpl, env }),
  )
  let budget
  try {
    budget = calculateDeploymentResourceBudget({
      energyRequired: estimate.energyUsed,
      resourceSnapshot,
      rawDataHex: transaction.raw_data_hex,
      feeLimitSun: String(transaction.raw_data.fee_limit),
      safetyMarginBps: 12500,
      transactionLabel: 'TRӾ owner operation',
    })
  } catch (error) {
    const message = String(error?.message || '')
    if (/ZERO-TRX-BURN PROTECTION BLOCKED/i.test(message)) fail('OWNER_ZERO_TRX_BURN_PREFLIGHT_BLOCKED', 423)
    if (/fee cap|fee_limit|fee limit/i.test(message)) fail('OWNER_OPERATION_FEE_LIMIT_UNSAFE', 422)
    throw error
  }
  const txId = String(transaction.txID || '').toLowerCase()
  if (!TXID.test(txId)) fail('OWNER_UNSIGNED_TRANSACTION_ID_INVALID', 500)
  try { assertZeroTrxBurnBudget(budget) }
  catch { fail('OWNER_ZERO_TRX_BURN_PREFLIGHT_BLOCKED', 423) }
  return {
    network: 'TRON Mainnet', ownerAddress, contractAddress, permission,
    estimatedEnergy: estimate.energyUsed,
    energyPenalty: estimate.energyPenalty,
    requiredEnergyWithSafetyMargin: budget.energyWithSafetyMargin,
    availableEnergy: budget.availableEnergy,
    transactionBytes: budget.estimatedBandwidthBytes,
    availableBandwidth: budget.availableBandwidth,
    estimatedTrxFallbackSun: budget.requiredTrxSun,
    energyBurnSun: budget.energyBurnSun,
    bandwidthBurnSun: budget.bandwidthBurnSun,
    feeLimitSun: budget.feeLimitSun,
    maxFeeLimitSun: resourceSnapshot.maxFeeLimitSun,
    accountBalanceSun: String(account.balance ?? '0'),
    txID: txId, checkedAt: new Date().toISOString(),
  }
}

export function createOwnerOperationApi({
  env = process.env, send, authenticateManagedSession, database = null, kmsSigner = null,
  fetchImpl = fetch, tronWebFactory = null,
  prepareTransaction = buildUnsigned, preflightTransaction = preflight,
  verifyContractState = verifyContract,
  verifyUsdtContractState = verifyOfficialUsdtContract,
  verifyUsdtTransferIntent = verifyOwnerUsdtTransferIntent,
  verifyUnsignedTransaction = (tronWeb, unsigned) => assertTransactionIntegrity(tronWeb, unsigned, 'Unsigned TRӾ Owner operation'),
  verifySignedTransaction = async (tronWeb, signed, ownerAddress) => {
    assertTransactionIntegrity(tronWeb, signed, 'Signed TRӾ Owner operation')
    verifyTransactionSigner(tronWeb, signed, ownerAddress)
    await assertTransactionPermission(tronWeb, signed, ownerAddress)
  },
  broadcastTransaction = (tronWeb, signed) => tronWeb.trx.sendRawTransaction(signed),
  reconcileTransaction = async (txId, ownerAddress, contractAddress, { fetchImpl: requestFetch, env: requestEnv, tronWeb, expectedTransaction }) => {
    const info = await rpcPost('/walletsolidity/gettransactioninfobyid', { value: txId }, { fetchImpl: requestFetch, env: requestEnv })
    const transaction = await rpcPost('/walletsolidity/gettransactionbyid', { value: txId }, { fetchImpl: requestFetch, env: requestEnv })
    const confirmedId = String(info?.id || info?.txID || transaction?.txID || '').toLowerCase()
    if (confirmedId && confirmedId !== txId.toLowerCase()) fail('OWNER_SOLIDIFIED_RECEIPT_TXID_MISMATCH', 409)
    if (!expectedTransaction?.raw_data_hex || String(transaction?.raw_data_hex || '').toLowerCase() !== String(expectedTransaction.raw_data_hex).toLowerCase()
      || String(transaction?.txID || '').toLowerCase() !== String(expectedTransaction.txID || txId).toLowerCase()) {
      fail('OWNER_SOLIDIFIED_RECEIPT_INTENT_MISMATCH', 409)
    }
    const blockNumber = Number(info?.blockNumber)
    if (!Number.isSafeInteger(blockNumber) || blockNumber <= 0) return { solidified: false, status: 'not-solidified' }
    const contracts = transaction?.raw_data?.contract
    if (contractAddress === 'TRX') {
      if (!Array.isArray(contracts) || contracts.length !== 1 || contracts[0]?.type !== 'TransferContract') return { solidified: false, status: 'native-transfer-transaction-not-found-or-invalid' }
      const value = contracts[0]?.parameter?.value || {}
      const expectedValue = expectedTransaction?.raw_data?.contract?.[0]?.parameter?.value || {}
      if (asAddress(tronWeb, value.owner_address) !== ownerAddress || asAddress(tronWeb, value.to_address) !== asAddress(tronWeb, expectedValue.to_address) || String(value.amount) !== String(expectedValue.amount)) fail('OWNER_SOLIDIFIED_NATIVE_TRX_INTENT_MISMATCH', 409)
      assertTransactionIntegrity(tronWeb, transaction, 'Solidified native TRON Mainnet transfer')
      verifyTransactionSigner(tronWeb, transaction, ownerAddress)
      const result = String(info?.receipt?.result || info?.result || '').toUpperCase()
      if (!result) return { solidified: false, status: 'solidified-receipt-result-unavailable', blockNumber }
      return { solidified: true, success: result === 'SUCCESS', status: result, blockNumber }
    }
    if (!Array.isArray(contracts) || contracts.length !== 1 || contracts[0]?.type !== 'TriggerSmartContract') {
      return { solidified: false, status: 'transaction-not-found-or-invalid' }
    }
    const value = contracts[0]?.parameter?.value || {}
    if (asAddress(tronWeb, value.owner_address) !== ownerAddress) fail('OWNER_SOLIDIFIED_RECEIPT_OWNER_MISMATCH', 409)
    if (asAddress(tronWeb, value.contract_address) !== contractAddress) fail('OWNER_SOLIDIFIED_RECEIPT_CONTRACT_MISMATCH', 409)
    assertTransactionIntegrity(tronWeb, transaction, 'Solidified TRON Mainnet transaction')
    verifyTransactionSigner(tronWeb, transaction, ownerAddress)
    if (!Number.isSafeInteger(blockNumber) || blockNumber <= 0) return { solidified: false, status: 'not-solidified' }
    if (contractAddress === OFFICIAL_USDT_MAINNET_CONTRACT) {
      const verification = verifyOwnerUsdtTransferReceipt({ tronWeb, transaction, receipt: info, ownerAddress, contractAddress })
      return {
        solidified: verification.solidified === true,
        success: verification.verified === true,
        status: verification.status, blockNumber,
        transferEventMatches: verification.transferEventMatches ?? 1,
        logIndex: verification.logIndex ?? null,
        amountBaseUnits: verification.amountBaseUnits ?? null,
      }
    }
    const result = String(info?.receipt?.result || info?.result || '').toUpperCase()
    if (!result) return { solidified: false, status: 'solidified-receipt-result-unavailable', blockNumber }
    return { solidified: true, success: result === 'SUCCESS', status: result, blockNumber }
  },
  ledgerFactory = options => createOwnerOperationLedger(options),
} = {}) {
  if (typeof send !== 'function' || typeof authenticateManagedSession !== 'function') throw new TypeError('Owner operation API dependencies are required')
  const pacedFetch = createPacedFetch(fetchImpl)
  const makeTronWeb = typeof tronWebFactory === 'function'
    ? options => tronWebFactory(options)
    : () => createMainnetTronWeb({ env, fetchImpl: pacedFetch })
  let pool = database
  async function getDatabase() {
    if (typeof pool === 'function') {
      const provided = await pool()
      if (provided && typeof provided.query === 'function') pool = provided
      return provided
    }
    if (pool) return pool
    const connection = sponsorDatabaseConnectionString(env)
    if (!connection) return null
    pool = new Pool({ connectionString: normalizePostgresTlsMode(connection), connectionTimeoutMillis: 2500, query_timeout: 2500, statement_timeout: 2000, idleTimeoutMillis: 30_000, max: 3 })
    pool.on('error', error => process.stderr.write('Owner operation ledger database error: ' + String(error?.code || 'unknown') + '\n'))
    return pool
  }
  const reply = (res, status, payload, origin) => { send(res, status, payload, origin); return true }
  const managedSigningRequested = () => env.TRON_RENDER_SIGNING_ENABLED === 'true' || env.TRON_KMS_SIGNING_ENABLED === 'true'
  const managedSigningReady = () => {
    const renderMode = env.TRON_RENDER_SIGNING_ENABLED === 'true'
    const kmsMode = env.TRON_KMS_SIGNING_ENABLED === 'true'
    if (renderMode === kmsMode || typeof kmsSigner?.signPreparedTransaction !== 'function') return false
    try {
      if (renderMode) {
        const tronWeb = makeTronWeb({ fullHost: mainnetHost(env), headers: rpcHeaders(env) })
        assertRenderSignerConfiguration({ role: 'owner', env, tronWeb })
        assertRenderSignerConfiguration({ role: 'sponsor', env, tronWeb })
      } else {
        assertKmsSignerConfiguration({ role: 'owner', env })
        assertKmsSignerConfiguration({ role: 'sponsor', env })
      }
      return true
    } catch { return false }
  }
  const signingMode = () => managedSigningRequested()
    ? (managedSigningReady() ? (env.TRON_RENDER_SIGNING_ENABLED === 'true' ? 'render-server' : 'kms-server') : 'managed-unavailable')
    : 'client-local'
  const rateBuckets = new Map()
  function consumeRateLimit(sessionId, action) {
    const limits = { prepare: 6, confirm: 3, cancel: 6, read: 30 }
    const limit = limits[action] || 10
    const now = Date.now()
    const key = String(sessionId) + ':' + action
    let bucket = rateBuckets.get(key)
    if (!bucket || now - bucket.startedAt >= 60_000) {
      bucket = { startedAt: now, count: 0 }
      rateBuckets.set(key, bucket)
    }
    if (bucket.count >= limit) return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((60_000 - (now - bucket.startedAt)) / 1000)) }
    bucket.count += 1
    if (rateBuckets.size > 5000) {
      for (const [bucketKey, value] of rateBuckets) if (now - value.startedAt >= 60_000) rateBuckets.delete(bucketKey)
    }
    return { allowed: true }
  }

  async function handle(req, res, url, origin) {
    const path = url.pathname
    const route = path.match(/^\/api\/owner\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:\/(confirm|broadcast|cancel))?$/i)
    const operationId = route?.[1] || ''
    const action = route?.[2] || ''
    const listRoute = path === '/api/owner/operations'
    if (path !== '/api/owner/operations/prepare' && !route && !listRoute) return false
    const session = await authenticateManagedSession(req, { requireCsrf: req.method !== 'GET' })
    if (!session || session.address !== env.TRON_OWNER_ADDRESS) {
      return reply(res, 401, { success: false, error: 'OWNER_SESSION_REQUIRED' }, origin)
    }
    if (!databaseTargetIdentityMatches(env)) {
      return reply(res, 503, { success: false, error: 'OWNER_OPERATION_DATABASE_IDENTITY_NOT_ACCEPTED' }, origin)
    }
    const rateAction = req.method === 'POST'
      ? (path === '/api/owner/operations/prepare' ? 'prepare' : action || 'write')
      : 'read'
    const rate = consumeRateLimit(session.sessionId, rateAction)
    if (!rate.allowed) return reply(res, 429, { success: false, error: 'OWNER_OPERATION_RATE_LIMITED', retryAfterSeconds: rate.retryAfterSeconds }, origin)
    const db = await getDatabase()
    if (!db) return reply(res, 503, { success: false, error: 'OWNER_OPERATION_LEDGER_UNAVAILABLE' }, origin)
    if (env.OWNER_OPERATION_LEDGER_DURABLE !== 'true'
      || env.OWNER_OPERATION_LEDGER_BACKUP_VERIFIED !== 'true'
      || env.OWNER_OPERATION_LEDGER_RESTORE_TESTED !== 'true') {
      return reply(res, 503, { success: false, error: 'OWNER_OPERATION_LEDGER_DURABILITY_NOT_VERIFIED' }, origin)
    }

    try {
      const schema = await db.query("SELECT to_regclass('public.tron_transfer_owner_operations') AS operations_table")
      if (!schema.rows?.[0]?.operations_table) {
        return reply(res, 503, { success: false, error: 'OWNER_OPERATION_LEDGER_SCHEMA_NOT_INITIALIZED' }, origin)
      }
      const ledger = ledgerFactory({ database: db })

      if (req.method === 'GET' && listRoute) {
        const requestedLimit = Number(url.searchParams.get('limit') || 20)
        const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(50, requestedLimit) : 20
        const rows = await ledger.list(String(env.TRON_OWNER_ADDRESS || ''), limit)
        const reservedUsdtBaseUnits = await readReservedUsdtBaseUnits(db, String(env.TRON_OWNER_ADDRESS || ''))
        const reservedTrxBaseUnits = await readReservedOwnerTrxBaseUnits(db, String(env.TRON_OWNER_ADDRESS || ''))
        return reply(res, 200, {
          success: true, network: 'TRON Mainnet', executionEnabled: executionGateEnabled(env), signingMode: signingMode(),
          reservedUsdtBaseUnits, reservedTrxBaseUnits,
          operations: rows.map(row => ({
            operationId: row.operation_id, operationType: row.operation_type,
            contractAddress: row.contract_address, state: row.state,
            intentSha256: String(row.intent_sha256 || '').trim(),
            method: row.intent?.method || null, args: row.intent?.args || null,
            feeLimitSun: row.intent?.feeLimitSun || null,
            transactionId: row.transaction_id || null, blockNumber: row.block_number || null,
            failureCode: row.failure_code || null, preflight: row.preflight || null,
            createdAt: row.created_at, updatedAt: row.updated_at,
          })),
        }, origin)
      }

      if (req.method === 'POST' && path === '/api/owner/operations/prepare') {
        const input = await readBody(req)
        const ownerAddress = String(env.TRON_OWNER_ADDRESS || '')
        const operationType = String(input.operationType || '')
        const contractAddress = operationType === 'trx-transfer' ? 'TRX' : operationType === 'usdt-transfer'
          ? OFFICIAL_USDT_MAINNET_CONTRACT
          : String(env.TRAX_CONTRACT_ADDRESS || '')
        if (!ADDRESS.test(ownerAddress) || (operationType === 'trx-transfer' ? contractAddress !== 'TRX' : !ADDRESS.test(contractAddress))
          || (operationType !== 'usdt-transfer' && operationType !== 'trx-transfer' && !ADDRESS.test(String(env.TRAX_CONTRACT_ADDRESS || '')))) {
          return reply(res, 503, { success: false, error: 'OWNER_MAINNET_IDENTITY_OR_TOKEN_CONTRACT_NOT_CONFIGURED' }, origin)
        }
        if (String(input.contractAddress || '') !== contractAddress) fail(operationType === 'usdt-transfer' ? 'OWNER_USDT_CONTRACT_ADDRESS_NOT_OFFICIAL' : operationType === 'trx-transfer' ? 'OWNER_NATIVE_TRX_ASSET_MARKER_MISMATCH' : 'OWNER_OPERATION_CONTRACT_ADDRESS_MISMATCH', 409)
        const normalized = normalizeIntent(input, ownerAddress)
        if (session.address !== ownerAddress) fail('OWNER_SESSION_IDENTITY_MISMATCH', 403)
        const intent = { ownerAddress, contractAddress, method: normalized.method, args: normalized.args, feeLimitSun: normalized.feeLimitSun }
        let record
        let reservedUsdtBaseUnits = '0'
        let reservedTrxBaseUnits = '0'
        if (operationType === 'trx-transfer') {
          const migration = await db.query('SELECT checksum FROM public.tron_transfer_owner_admin_schema_migrations WHERE version=$1', [OWNER_NATIVE_TRX_MIGRATION_VERSION])
          if (migration.rows?.[0]?.checksum !== OWNER_NATIVE_TRX_MIGRATION_SHA256) fail('OWNER_NATIVE_TRX_MIGRATION_NOT_APPLIED', 503)
          if (typeof db.connect !== 'function') fail('OWNER_TRX_RESERVATION_LOCK_UNAVAILABLE', 503)
          const client = await db.connect()
          let transactionOpen = false
          try {
            await client.query('BEGIN'); transactionOpen = true
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [ownerAddress, 'owner-native-trx-withdrawal'])
            reservedTrxBaseUnits = await readReservedOwnerTrxBaseUnits(client, ownerAddress)
            record = await ledgerFactory({ database: client }).prepare({ sessionId: session.sessionId, ownerAddress, idempotencyKey: normalized.idempotencyKey, operationType: normalized.operationType, contractAddress, intent })
            await client.query('COMMIT'); transactionOpen = false
          } catch (error) {
            if (transactionOpen) await client.query('ROLLBACK').catch(() => {})
            throw error
          } finally { client.release?.() }
        } else if (operationType === 'usdt-transfer') {
          if (typeof db.connect !== 'function') fail('OWNER_USDT_RESERVATION_LOCK_UNAVAILABLE', 503)
          const client = await db.connect()
          let transactionOpen = false
          try {
            await client.query('BEGIN')
            transactionOpen = true
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [ownerAddress, 'owner-official-usdt-withdrawal'])
            reservedUsdtBaseUnits = await readReservedUsdtBaseUnits(client, ownerAddress)
            record = await ledgerFactory({ database: client }).prepare({
              sessionId: session.sessionId, ownerAddress, idempotencyKey: normalized.idempotencyKey,
              operationType: normalized.operationType, contractAddress, intent,
            })
            await client.query('COMMIT')
            transactionOpen = false
          } catch (error) {
            if (transactionOpen) await client.query('ROLLBACK').catch(() => {})
            throw error
          } finally {
            client.release?.()
          }
        } else {
          record = await ledger.prepare({
            sessionId: session.sessionId, ownerAddress, idempotencyKey: normalized.idempotencyKey,
            operationType: normalized.operationType, contractAddress, intent,
          })
        }
        if (record.replay) {
          const existing = await ledger.get(record.operation_id, ownerAddress)
          return reply(res, 200, {
            success: true, replay: true, operationId: record.operation_id, state: record.state,
            intentSha256: String(record.intent_sha256 || '').trim(),
            unsignedTransaction: existing?.state === 'awaiting-confirmation' ? existing.receipt?.unsignedTransaction || null : null,
            transactionId: record.transaction_id || null, retryAllowed: false,
            executionEnabled: executionGateEnabled(env),
            note: 'This idempotency key already identifies the same durable Owner intent. It was not rebuilt or resubmitted.',
          }, origin)
        }
        let transaction
        let result
        try {
          const tronWeb = makeTronWeb({ fullHost: mainnetHost(env), headers: rpcHeaders(env) })
          if (operationType === 'usdt-transfer') await verifyUsdtContractState(tronWeb, contractAddress, ownerAddress, { fetchImpl: pacedFetch, env })
          else if (operationType !== 'trx-transfer') await verifyContractState(tronWeb, contractAddress, ownerAddress, { fetchImpl: pacedFetch, env })
          transaction = await prepareTransaction(tronWeb, contractAddress, ownerAddress, normalized)
          if (operationType === 'usdt-transfer') verifyUsdtTransferIntent({ tronWeb, transaction, ownerAddress, contractAddress, recipientAddress: normalized.args[0], amountBaseUnits: normalized.args[1] })
          if (operationType === 'trx-transfer') verifyOwnerNativeTrxTransferIntent({ tronWeb, transaction, ownerAddress, recipientAddress: normalized.args[0], amountSun: normalized.args[1] })
          result = await preflightTransaction(tronWeb, transaction, ownerAddress, contractAddress, { fetchImpl: pacedFetch, env, reservedUsdtBaseUnits, reservedTrxBaseUnits, operationType, feeBudgetSun: normalized.feeLimitSun })
        } catch (error) {
          await ledger.transition({
            operationId: record.operation_id, ownerAddress,
            nextState: 'failed', failureCode: String(error?.code || error?.message || 'OWNER_PREFLIGHT_FAILED').slice(0, 100),
          }).catch(() => {})
          throw error
        }
        await ledger.transition({
          operationId: record.operation_id, ownerAddress,
          nextState: 'preflight-passed', receipt: { unsignedTransaction: transaction, preflight: result },
        })
        await ledger.transition({ operationId: record.operation_id, ownerAddress, nextState: 'awaiting-confirmation' })
        return reply(res, 201, {
          success: true, replay: false, operationId: record.operation_id, state: 'awaiting-confirmation',
          operationType: normalized.operationType, method: normalized.method, args: normalized.args,
          ownerAddress, contractAddress, preflight: result, confirmationPhrase: CONFIRMATION_PHRASE,
          intentSha256: String(record.intent_sha256 || '').trim(),
          transactionExpiresAt: transaction.raw_data?.expiration || null,
          unsignedTransaction: transaction,
          walletSignatureRequired: signingMode() === 'client-local', signingMode: signingMode(), executionEnabled: executionGateEnabled(env),
          note: executionGateEnabled(env)
            ? 'Review the exact intent. Signing stores a verified transaction without broadcasting; a second explicit Owner approval is required for Mainnet broadcast.'
            : 'Prepared for review only. Signing and broadcasting remain disabled until the execution and verified-ledger gates are enabled.',
        }, origin)
      }

      if (req.method === 'POST' && route && action === 'cancel') {
        const operation = await ledger.get(operationId, String(env.TRON_OWNER_ADDRESS || ''))
        if (!operation) return reply(res, 404, { success: false, error: 'OWNER_OPERATION_NOT_FOUND' }, origin)
        const cancelled = await ledger.transition({ operationId, ownerAddress: String(env.TRON_OWNER_ADDRESS || ''), nextState: 'cancelled' })
        return reply(res, 200, { success: true, operationId, state: cancelled.state, retryAllowed: false }, origin)
      }

      if (req.method === 'POST' && route && action === 'confirm') {
        if (!executionGateEnabled(env)) {
          return reply(res, 423, { success: false, error: 'OWNER_OPERATION_EXECUTION_GATES_DISABLED', executionEnabled: false, retryAllowed: false }, origin)
        }
        const input = await readBody(req)
        const operation = await ledger.get(operationId, String(env.TRON_OWNER_ADDRESS || ''))
        if (!operation) return reply(res, 404, { success: false, error: 'OWNER_OPERATION_NOT_FOUND' }, origin)
        if (operation.state !== 'awaiting-confirmation') {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_NOT_AWAITING_CONFIRMATION', state: operation.state, retryAllowed: false }, origin)
        }
        const intentHash = String(operation.intent_sha256 || '').trim().toLowerCase()
        if (input.confirmationPhrase !== CONFIRMATION_PHRASE || String(input.intentSha256 || '').toLowerCase() !== intentHash) {
          return reply(res, 400, { success: false, error: 'OWNER_OPERATION_EXPLICIT_CONFIRMATION_MISMATCH', retryAllowed: false }, origin)
        }
        if (operation.intent?.ownerAddress !== String(env.TRON_OWNER_ADDRESS || '')
          || operation.intent?.contractAddress !== operation.contract_address
          || operationIntentHash(operation.operation_type, operation.intent) !== intentHash) {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_LEDGER_INTENT_INTEGRITY_FAILED', retryAllowed: false }, origin)
        }
        const expectedContractAddress = operation.operation_type === 'trx-transfer' ? 'TRX' : operation.operation_type === 'usdt-transfer'
          ? OFFICIAL_USDT_MAINNET_CONTRACT
          : String(env.TRAX_CONTRACT_ADDRESS || '')
        if (!expectedContractAddress || operation.contract_address !== expectedContractAddress
          || operation.contract_address !== String(input.contractAddress || '')) {
          return reply(res, 409, { success: false, error: operation.operation_type === 'usdt-transfer' ? 'OWNER_USDT_CONTRACT_ADDRESS_NOT_OFFICIAL' : 'OWNER_OPERATION_CONTRACT_ADDRESS_MISMATCH', retryAllowed: false }, origin)
        }
        const preparedUnsigned = operation.receipt?.unsignedTransaction
        const signedCandidate = input.signedTransaction
        const managedSigningRequestedNow = managedSigningRequested()
        const managedSigningAvailable = managedSigningRequestedNow && managedSigningReady()
        if (managedSigningRequestedNow && !managedSigningAvailable) {
          return reply(res, 503, { success: false, error: env.TRON_RENDER_SIGNING_ENABLED === 'true' ? 'OWNER_RENDER_SIGNER_UNAVAILABLE' : 'OWNER_KMS_SIGNER_UNAVAILABLE', retryAllowed: false }, origin)
        }
        if (managedSigningAvailable && signedCandidate !== undefined) {
          return reply(res, 400, { success: false, error: 'OWNER_MANAGED_SIGNER_DOES_NOT_ACCEPT_CLIENT_SIGNATURE', retryAllowed: false }, origin)
        }
        const clientSignatureValid = signedCandidate && typeof signedCandidate === 'object' && !Array.isArray(signedCandidate)
          && Array.isArray(signedCandidate.signature) && signedCandidate.signature.length === 1
          && /^[0-9a-f]{130}$/i.test(String(signedCandidate.signature[0] || ''))
          && String(signedCandidate.txID || '').toLowerCase() === String(preparedUnsigned?.txID || '').toLowerCase()
          && String(signedCandidate.raw_data_hex || '').toLowerCase() === String(preparedUnsigned?.raw_data_hex || '').toLowerCase()
        if (!preparedUnsigned || (!managedSigningAvailable && !clientSignatureValid)) {
          return reply(res, 409, { success: false, error: 'OWNER_SIGNED_TRANSACTION_MISMATCH', retryAllowed: true }, origin)
        }
        let claimed
        try { claimed = await ledger.claimConfirmation(operationId, String(env.TRON_OWNER_ADDRESS || '')) }
        catch (claimError) {
          if (claimError?.code === '23514' || claimError?.code === '42703') {
            return reply(res, 503, { success: false, error: 'OWNER_OPERATION_CONFIRMING_MIGRATION_REQUIRED', retryAllowed: false }, origin)
          }
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_CONFIRMATION_ALREADY_CLAIMED', retryAllowed: false }, origin)
        }
        let state = 'confirming'
        let transactionId = null
        const transition = async (nextState, details = {}) => {
          const saved = await ledger.transition({
            operationId, ownerAddress: String(env.TRON_OWNER_ADDRESS || ''), nextState,
            transactionId: details.transactionId || null,
            blockNumber: details.blockNumber || null,
            failureCode: details.failureCode || null,
            receipt: details.receipt || null,
          })
          state = saved.state
          return saved
        }
        try {
          const ownerAddress = String(env.TRON_OWNER_ADDRESS || '')
          if (!ADDRESS.test(ownerAddress) || ownerAddress !== session.address) fail('OWNER_SESSION_IDENTITY_MISMATCH', 403)
          const normalized = {
            operationType: claimed.operation_type,
            method: String(claimed.intent?.method || ''),
            args: claimed.intent?.args,
            feeLimitSun: String(claimed.intent?.feeLimitSun || ''),
          }
          const definition = Object.hasOwn(METHODS, normalized.operationType) ? METHODS[normalized.operationType] : null
          if (!definition || definition.method !== normalized.method || claimed.intent?.contractAddress !== claimed.contract_address || !Array.isArray(normalized.args)
            || !/^[1-9][0-9]{0,11}$/.test(normalized.feeLimitSun)) fail('OWNER_OPERATION_STORED_INTENT_INVALID', 409)
          const tronWeb = makeTronWeb({ fullHost: mainnetHost(env), headers: rpcHeaders(env) })
          if (normalized.operationType === 'usdt-transfer') await verifyUsdtContractState(tronWeb, claimed.contract_address, ownerAddress, { fetchImpl: pacedFetch, env })
          else if (normalized.operationType !== 'trx-transfer') await verifyContractState(tronWeb, claimed.contract_address, ownerAddress, { fetchImpl: pacedFetch, env })
          const unsigned = preparedUnsigned
          const reservedUsdtBaseUnits = normalized.operationType === 'usdt-transfer' ? await readReservedUsdtBaseUnits(db, ownerAddress, operationId) : '0'
          const reservedTrxBaseUnits = normalized.operationType === 'trx-transfer' ? await readReservedOwnerTrxBaseUnits(db, ownerAddress, operationId) : '0'
          const freshPreflight = await preflightTransaction(tronWeb, unsigned, ownerAddress, claimed.contract_address, { fetchImpl: pacedFetch, env, reservedUsdtBaseUnits, reservedTrxBaseUnits, operationType: normalized.operationType, feeBudgetSun: normalized.feeLimitSun })
          const expiration = Number(unsigned?.raw_data?.expiration)
          if (!Number.isSafeInteger(expiration) || expiration <= Date.now() + 5_000) {
            fail('OWNER_OPERATION_TRANSACTION_EXPIRED_DURING_CONFIRMATION', 409)
          }
          verifyUnsignedTransaction(tronWeb, unsigned)
          if (normalized.operationType === 'usdt-transfer') verifyUsdtTransferIntent({ tronWeb, transaction: unsigned, ownerAddress, contractAddress: claimed.contract_address, recipientAddress: normalized.args[0], amountBaseUnits: normalized.args[1] })
          if (normalized.operationType === 'trx-transfer') {
            const migration = await db.query('SELECT checksum FROM public.tron_transfer_owner_admin_schema_migrations WHERE version=$1', [OWNER_NATIVE_TRX_MIGRATION_VERSION])
            if (migration.rows?.[0]?.checksum !== OWNER_NATIVE_TRX_MIGRATION_SHA256) fail('OWNER_NATIVE_TRX_MIGRATION_NOT_APPLIED', 503)
            verifyOwnerNativeTrxTransferIntent({ tronWeb, transaction: unsigned, ownerAddress, recipientAddress: normalized.args[0], amountSun: normalized.args[1] })
          }
          let signed = signedCandidate
          if (managedSigningAvailable) {
            const kmsResult = await kmsSigner.signPreparedTransaction({ role: 'owner', transaction: unsigned })
            if (kmsResult?.signerAddress !== ownerAddress || !kmsResult?.signedTransaction) {
              fail('OWNER_MANAGED_SIGNER_IDENTITY_MISMATCH', 503)
            }
            signed = kmsResult.signedTransaction
          }
          await verifySignedTransaction(tronWeb, signed, ownerAddress)
          if (normalized.operationType === 'usdt-transfer') verifyUsdtTransferIntent({ tronWeb, transaction: signed, ownerAddress, contractAddress: claimed.contract_address, recipientAddress: normalized.args[0], amountBaseUnits: normalized.args[1] })
          if (normalized.operationType === 'trx-transfer') verifyOwnerNativeTrxTransferIntent({ tronWeb, transaction: signed, ownerAddress, recipientAddress: normalized.args[0], amountSun: normalized.args[1] })
          transactionId = String(signed?.txID || '').toLowerCase()
          if (!TXID.test(transactionId) || transactionId !== String(unsigned.txID).toLowerCase()) {
            fail('OWNER_SIGNED_TRANSACTION_ID_MISMATCH', 409)
          }
          await transition('signed', {
            transactionId,
            receipt: { unsignedTransaction: unsigned, signedTransaction: signed, preflight: freshPreflight, intentSha256: intentHash },
          })
          return reply(res, 200, {
            success: true, operationId, state: 'signed', transactionId,
            signerAddress: managedSigningAvailable ? String(env.TRON_OWNER_ADDRESS || '') : null,
            requiresSeparateBroadcastApproval: true,
            broadcasted: false,
            note: 'The signed transaction is durably stored. No Mainnet broadcast was attempted. A separate Owner broadcast approval is required.',
            retryAllowed: false,
          }, origin)
        } catch (error) {
          if (state === 'confirming') {
            await transition('failed', {
              failureCode: String(error?.code || error?.message || 'OWNER_OPERATION_CONFIRMATION_FAILED').slice(0, 100),
            }).catch(() => {})
          }
          return reply(res, Number.isInteger(error?.status) ? error.status : 503, {
            success: false, operationId, state, transactionId,
            error: String(error?.code || error?.message || 'OWNER_OPERATION_CONFIRMATION_FAILED').slice(0, 100),
            retryAllowed: false,
          }, origin)
        }
      }

      if (req.method === 'POST' && route && action === 'broadcast') {
        if (!executionGateEnabled(env)) {
          return reply(res, 423, { success: false, error: 'OWNER_OPERATION_EXECUTION_GATES_DISABLED', executionEnabled: false, retryAllowed: false }, origin)
        }
        const input = await readBody(req)
        const ownerAddress = String(env.TRON_OWNER_ADDRESS || '')
        const operation = await ledger.get(operationId, ownerAddress)
        if (!operation) return reply(res, 404, { success: false, error: 'OWNER_OPERATION_NOT_FOUND' }, origin)
        if (operation.state !== 'signed') {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_NOT_AWAITING_BROADCAST_APPROVAL', state: operation.state, retryAllowed: false }, origin)
        }
        const intentHash = String(operation.intent_sha256 || '').trim().toLowerCase()
        const signed = operation.receipt?.signedTransaction
        const unsigned = operation.receipt?.unsignedTransaction
        if (input.confirmationPhrase !== 'CONFIRM TRON MAINNET OWNER BROADCAST'
          || String(input.intentSha256 || '').toLowerCase() !== intentHash
          || String(input.transactionId || '').toLowerCase() !== String(operation.transaction_id || '').toLowerCase()) {
          return reply(res, 400, { success: false, error: 'OWNER_OPERATION_BROADCAST_APPROVAL_MISMATCH', retryAllowed: false }, origin)
        }
        if (operation.intent?.ownerAddress !== ownerAddress
          || operation.intent?.contractAddress !== operation.contract_address
          || operationIntentHash(operation.operation_type, operation.intent) !== intentHash
          || !signed || !unsigned || !TXID.test(String(operation.transaction_id || ''))
          || String(signed.txID || '').toLowerCase() !== String(operation.transaction_id).toLowerCase()
          || String(unsigned.txID || '').toLowerCase() !== String(operation.transaction_id).toLowerCase()) {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_SIGNED_LEDGER_INTEGRITY_FAILED', retryAllowed: false }, origin)
        }
        const expectedContractAddress = operation.operation_type === 'trx-transfer' ? 'TRX'
          : operation.operation_type === 'usdt-transfer' ? OFFICIAL_USDT_MAINNET_CONTRACT
          : String(env.TRAX_CONTRACT_ADDRESS || '')
        if (!expectedContractAddress || operation.contract_address !== expectedContractAddress
          || operation.contract_address !== String(input.contractAddress || '')) {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_CONTRACT_ADDRESS_MISMATCH', retryAllowed: false }, origin)
        }
        const expiration = Number(unsigned?.raw_data?.expiration)
        if (!Number.isSafeInteger(expiration) || expiration <= Date.now() + 5000) {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_SIGNED_TRANSACTION_EXPIRED', retryAllowed: false }, origin)
        }
        const tronWeb = makeTronWeb({ fullHost: mainnetHost(env), headers: rpcHeaders(env) })
        try { await verifySignedTransaction(tronWeb, signed, ownerAddress) }
        catch (error) {
          return reply(res, Number.isInteger(error?.status) ? error.status : 409, { success: false, error: String(error?.code || 'OWNER_SIGNED_TRANSACTION_INVALID').slice(0,100), retryAllowed: false }, origin)
        }
        let claimed
        try { claimed = await ledger.claimBroadcast(operationId, ownerAddress) }
        catch {
          return reply(res, 409, { success: false, error: 'OWNER_OPERATION_BROADCAST_ALREADY_CLAIMED', retryAllowed: false }, origin)
        }
        try {
          const result = await broadcastTransaction(tronWeb, signed)
          const responseTxId = String(result?.txid || result?.txID || operation.transaction_id).toLowerCase()
          if (result?.result !== true || responseTxId !== String(operation.transaction_id).toLowerCase()) {
            return reply(res, 202, { success: false, operationId, state: 'broadcast-unknown', transactionId: operation.transaction_id, broadcasted: 'unknown', retryAllowed: false, note: 'Broadcast outcome is uncertain. Do not retry; reconcile this transaction ID.' }, origin)
          }
          await ledger.transition({ operationId, ownerAddress, nextState: 'broadcast', transactionId: operation.transaction_id })
          let reconciliation
          try { reconciliation = await reconcileTransaction(operation.transaction_id, ownerAddress, operation.contract_address, { fetchImpl: pacedFetch, env, tronWeb, expectedTransaction: unsigned }) }
          catch { reconciliation = { solidified: false, status: 'receipt-check-unavailable' } }
          if (reconciliation?.solidified && reconciliation.success === true) {
            await ledger.transition({ operationId, ownerAddress, nextState: 'confirmed', blockNumber: reconciliation.blockNumber, receipt: { reconciliation } })
            return reply(res, 200, { success: true, operationId, state: 'confirmed', transactionId: operation.transaction_id, blockNumber: reconciliation.blockNumber, result: reconciliation.status, solidified: true, retryAllowed: false }, origin)
          }
          if (reconciliation?.solidified && reconciliation.success === false) {
            await ledger.transition({ operationId, ownerAddress, nextState: 'failed', blockNumber: reconciliation.blockNumber, failureCode: String(reconciliation.status || 'SOLIDIFIED_EXECUTION_FAILED').slice(0,100), receipt: { reconciliation } })
            return reply(res, 422, { success: false, operationId, state: 'failed', transactionId: operation.transaction_id, blockNumber: reconciliation.blockNumber, result: reconciliation.status, solidified: true, retryAllowed: false }, origin)
          }
          return reply(res, 202, { success: true, operationId, state: 'broadcast', transactionId: operation.transaction_id, solidified: false, reconciliation: reconciliation?.status || 'pending-or-unknown', retryAllowed: false }, origin)
        } catch (error) {
          return reply(res, Number.isInteger(error?.status) ? error.status : 503, { success: false, operationId, state: 'broadcast-unknown', transactionId: operation.transaction_id, error: String(error?.code || error?.message || 'OWNER_BROADCAST_OUTCOME_UNKNOWN').slice(0,100), retryAllowed: false }, origin)
        }
      }

      if (req.method === 'GET' && route && !action) {
        const operation = await ledger.get(operationId, String(env.TRON_OWNER_ADDRESS || ''))
        if (!operation) return reply(res, 404, { success: false, error: 'OWNER_OPERATION_NOT_FOUND' }, origin)
        let reconciliation = null
        if (operation.state === 'confirming' && !operation.transaction_id
          && Date.now() - new Date(operation.updated_at).getTime() > 5 * 60_000) {
          await ledger.transition({ operationId, ownerAddress: String(env.TRON_OWNER_ADDRESS || ''), nextState: 'failed', failureCode: 'OWNER_CONFIRMATION_INTERRUPTED_BEFORE_SIGN_PERSISTENCE' })
        }
        if (operation.transaction_id && ['signed', 'broadcast-unknown', 'broadcast'].includes(operation.state)) {
          const tronWeb = makeTronWeb({ fullHost: mainnetHost(env), headers: rpcHeaders(env) })
          try {
            reconciliation = await reconcileTransaction(operation.transaction_id, String(env.TRON_OWNER_ADDRESS || ''), operation.contract_address, { fetchImpl: pacedFetch, env, tronWeb, expectedTransaction: operation.receipt?.unsignedTransaction })
            if (reconciliation?.solidified) {
              if (operation.state === 'signed') {
                await ledger.transition({ operationId, ownerAddress: String(env.TRON_OWNER_ADDRESS || ''), nextState: 'broadcast-unknown' })
              }
              await ledger.transition({
                operationId, ownerAddress: String(env.TRON_OWNER_ADDRESS || ''),
                nextState: reconciliation.success ? 'confirmed' : 'failed',
                blockNumber: reconciliation.blockNumber,
                failureCode: reconciliation.success ? null : String(reconciliation.status || 'SOLIDIFIED_EXECUTION_FAILED').slice(0, 100),
                receipt: {
                  reconciliation, signedTransaction: operation.receipt?.signedTransaction,
                  preflight: operation.receipt?.preflight, intentSha256: operation.intent_sha256,
                },
              })
            }
          } catch { reconciliation = { solidified: false, status: 'receipt-check-unavailable' } }
        }
        const current = await ledger.get(operationId, String(env.TRON_OWNER_ADDRESS || ''))
        return reply(res, 200, {
          success: true,
          operation: {
            operationId: current.operation_id, operationType: current.operation_type,
            contractAddress: current.contract_address, state: current.state,
            intentSha256: String(current.intent_sha256 || '').trim(),
            transactionId: current.transaction_id || null, blockNumber: current.block_number || null,
            failureCode: current.failure_code || null, preflight: current.receipt?.preflight || null,
            method: current.intent?.method || null, args: current.intent?.args || null,
            feeLimitSun: current.intent?.feeLimitSun || null,
            confirmationPhrase: current.state === 'awaiting-confirmation' ? CONFIRMATION_PHRASE : null,
            unsignedTransaction: current.state === 'awaiting-confirmation' && !current.transaction_id ? current.receipt?.unsignedTransaction || null : null,
            createdAt: current.created_at, updatedAt: current.updated_at,
          },
          reconciliation: reconciliation
            ? { solidified: reconciliation.solidified === true, status: reconciliation.status || 'unknown', blockNumber: reconciliation.blockNumber || null }
            : { attempted: false },
          executionEnabled: executionGateEnabled(env), signingMode: signingMode(),
        }, origin)
      }

      return reply(res, 405, { success: false, error: 'METHOD_NOT_ALLOWED' }, origin)
    } catch (error) {
      return reply(res, Number.isInteger(error?.status) ? error.status : 503, {
        success: false, error: String(error?.code || error?.message || 'OWNER_OPERATION_FAILED').slice(0, 100),
      }, origin)
    }
  }
  return Object.freeze({ handle })
}
