/**
 * 드라이브 문서함 클라이언트 — Apps Script 웹앱(work/hwp-drive-gas)과 이야기하는 부분.
 *
 * 통신은 CORS 프리플라이트가 없는 POST(text/plain) + JSON 한 덩어리다. 서버는 GAS 웹앱이라
 * Access-Control-Allow-Origin: * 로 답하므로 정적 사이트(GitHub Pages)에서 그대로 읽힌다.
 * 로그인 토큰과 사용자 정보는 localStorage에 두어 앱을 다시 열어도 로그인 상태가 남는다.
 */

/** 배포한 Apps Script 웹앱 주소. 설정에서 바꾸면 이 기기에서만 그 주소를 쓴다. */
export const BUILTIN_ENDPOINT =
  'https://script.google.com/macros/s/AKfycbxVhPrX8IUWNft2tLKpO0J2IpZ4KH-ujlOmQqPnkY1Y1NP7W6w-fLsBFRKhR9RHtI8m/exec'

const ENDPOINT_KEY = 'hwp-web:drive:endpoint'
const SESSION_KEY = 'hwp-web:drive:session'
const REQUEST_TIMEOUT_MS = 90000

export class DriveError extends Error {
  constructor(code, message) {
    super(message || code)
    this.name = 'DriveError'
    this.code = code
  }
}

export function endpoint() {
  try {
    const saved = localStorage.getItem(ENDPOINT_KEY)
    if (saved && isAllowedEndpoint(saved)) return saved
  } catch {
    /* storage may be unavailable */
  }
  return BUILTIN_ENDPOINT
}

/** 앱은 https로 배포되므로 주소도 https만 받는다. 로컬 시험용 127.0.0.1만 예외. */
function isAllowedEndpoint(url) {
  return /^https:\/\//.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)
}

export function endpointOverride() {
  try {
    return localStorage.getItem(ENDPOINT_KEY) || ''
  } catch {
    return ''
  }
}

export function setEndpoint(url) {
  const value = String(url || '').trim()
  try {
    if (!value) localStorage.removeItem(ENDPOINT_KEY)
    else localStorage.setItem(ENDPOINT_KEY, value)
  } catch {
    /* ignore */
  }
}

export function session() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !parsed.token) return null
    return parsed
  } catch {
    return null
  }
}

function saveSession(value) {
  try {
    if (!value) localStorage.removeItem(SESSION_KEY)
    else localStorage.setItem(SESSION_KEY, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

export function clearSession() {
  saveSession(null)
}

export function currentUser() {
  const active = session()
  return active ? active.user || null : null
}

async function call(action, payload = {}, options = {}) {
  const url = endpoint()
  if (!url) throw new DriveError('NO_ENDPOINT', '드라이브 주소가 설정되지 않았습니다.')
  const token = options.token !== undefined ? options.token : session()?.token
  const body = JSON.stringify({ action, token, ...payload })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeout || REQUEST_TIMEOUT_MS)
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      redirect: 'follow',
      signal: controller.signal,
    })
  } catch (error) {
    const aborted = error && error.name === 'AbortError'
    throw new DriveError(
      aborted ? 'TIMEOUT' : 'NETWORK',
      aborted
        ? '드라이브 응답이 늦습니다. 잠시 뒤 다시 해 보세요.'
        : '드라이브에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
    )
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    throw new DriveError(`HTTP_${response.status}`, `드라이브가 오류를 돌려줬습니다 (${response.status}).`)
  }
  const text = await response.text()
  let result
  try {
    result = JSON.parse(text)
  } catch {
    throw new DriveError('BAD_RESPONSE', '드라이브 응답을 읽지 못했습니다.')
  }
  if (!result || result.ok !== true) {
    const code = (result && result.code) || 'ERROR'
    if (code === 'SESSION_EXPIRED' || code === 'NO_TOKEN') clearSession()
    throw new DriveError(code, (result && result.message) || '드라이브 요청이 실패했습니다.')
  }
  return result
}

export async function ping() {
  return call('ping', {}, { token: '' })
}

export async function login(id, pw) {
  const result = await call('login', { id, pw }, { token: '' })
  saveSession({
    token: result.token,
    user: result.user,
    folder: result.folder,
    expiresAt: result.expiresAt,
  })
  return result
}

export async function logout() {
  const active = session()
  clearSession()
  if (!active) return
  try {
    await call('logout', {}, { token: active.token, timeout: 15000 })
  } catch {
    /* 서버 쪽 정리가 실패해도 이 기기에서는 로그아웃 상태로 둔다 */
  }
}

export async function me() {
  const result = await call('me')
  const active = session()
  if (active) {
    saveSession({ ...active, user: result.user, folder: result.folder })
  }
  return result
}

export async function list(folderId) {
  return call('list', folderId ? { folderId } : {})
}

export async function readFile(fileId) {
  const result = await call('read', { fileId })
  return { file: result.file, bytes: base64ToBytes(result.data) }
}

export async function saveBytes({ fileId, folderId, name, mimeType, bytes, mode }) {
  return call('save', {
    fileId: fileId || '',
    folderId: folderId || '',
    name,
    mimeType,
    mode: mode || 'new',
    data: bytesToBase64(bytes),
  })
}

export async function linkFor(fileId) {
  return call('link', { fileId })
}

export async function changePassword(oldPw, newPw) {
  return call('password', { oldPw, newPw })
}

export async function listUsers() {
  return call('users')
}

export async function addUser({ id, pw, name, role }) {
  return call('adduser', { id, pw, name, role })
}

export async function resetPassword({ id, pw }) {
  return call('resetpw', { id, pw })
}

// ── 바이트 ↔ base64 (HWP는 수 MB라 한 번에 String.fromCharCode를 쓰지 않는다) ──

export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(base64) {
  const binary = atob(String(base64 || ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 저장 이름에 쓸 타임스탬프 — 새 파일로 저장할 때 붙인다. */
export function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`
  )
}

export function formatSize(bytes) {
  const size = Number(bytes) || 0
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)}MB`
  if (size >= 1024) return `${Math.round(size / 1024)}KB`
  return `${size}B`
}

export function formatTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const pad = (n) => String(n).padStart(2, '0')
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}월 ${date.getDate()}일`
  }
  return `${date.getFullYear()}. ${date.getMonth() + 1}. ${date.getDate()}.`
}
