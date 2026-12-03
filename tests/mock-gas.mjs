/**
 * 로컬 시험용 가짜 문서함 서버 — work/hwp-drive-gas/Code.gs 와 같은 JSON 규약을 흉내 낸다.
 *
 * 배포한 Apps Script 웹앱 없이도 파일 바·시트·드라이브 열기/저장 흐름을 브라우저에서
 * 끝까지 돌려 보기 위한 것이다. 실제 서버와 같은 점: POST, Content-Type: text/plain,
 * JSON 한 덩어리, Access-Control-Allow-Origin: *. 다른 점: 계정·파일이 메모리와
 * artifacts/mock-drive 에만 있고, 덮어쓰기는 드라이브 버전 대신 이전 바이트를 남긴다.
 *
 *   node tests/mock-gas.mjs [--port 8792]
 */
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const APP = resolve(new URL('..', import.meta.url).pathname)
const STORE = join(APP, 'artifacts', 'mock-drive')
const SAMPLE_HWP = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const SAMPLE_HWPX = join(APP, 'artifacts', 'saved.hwpx')

const users = new Map([
  ['admin', { id: 'admin', pw: 'snrlab-admin', name: '권찬영', role: 'admin' }],
  ['test', { id: 'test', pw: 'test1234', name: '테스트 계정', role: 'member' }],
])
const sessions = new Map()
const files = new Map() // id -> { id, name, folderId, bytes, modifiedTime, versions: [] }
const folders = new Map([['root', { id: 'root', name: 'S&R_HWP_공유문서함', parent: null }]])
let seq = 1

function newId(prefix) {
  seq += 1
  return `${prefix}${seq}`
}

async function seed() {
  await mkdir(STORE, { recursive: true })
  folders.set('f-lab', { id: 'f-lab', name: '랩 회의', parent: 'root' })
  const add = async (name, bytes, folderId = 'root') => {
    const id = newId('file')
    files.set(id, { id, name, folderId, bytes, modifiedTime: new Date().toISOString(), versions: [] })
  }
  try {
    await add('임상전문가_자문의견서_권찬영.hwp', await readFile(SAMPLE_HWP))
  } catch {
    /* sample missing — the test uploads through the API instead */
  }
  try {
    await add('임상전문가_활용비_서식.hwpx', await readFile(SAMPLE_HWPX), 'f-lab')
  } catch {
    /* optional */
  }
}

function fail(code, message) {
  return { ok: false, code, message: message || code }
}

function userFromToken(token) {
  const entry = sessions.get(String(token || ''))
  if (!entry) return null
  return users.get(entry.id) || null
}

function folderSummary(folderId) {
  const folder = folders.get(folderId) || folders.get('root')
  const foldersOut = [...folders.values()]
    .filter((f) => f.parent === folder.id)
    .map((f) => ({ id: f.id, name: f.name }))
  const filesOut = [...files.values()]
    .filter((f) => f.folderId === folder.id)
    .map((f) => ({
      id: f.id,
      name: f.name,
      size: f.bytes.length,
      modifiedTime: f.modifiedTime,
      mimeType: /\.hwpx$/i.test(f.name) ? 'application/hwp+zip' : 'application/x-hwp',
      url: `https://drive.google.com/file/d/${f.id}/view`,
    }))
  const path = []
  let cursor = folder
  while (cursor) {
    path.unshift({ id: cursor.id === 'root' ? 'root' : cursor.id, name: cursor.name })
    cursor = cursor.parent ? folders.get(cursor.parent) : null
  }
  return {
    ok: true,
    folder: { id: folder.id, name: folder.name },
    path,
    folders: foldersOut,
    files: filesOut.sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1)),
    rootId: 'root',
  }
}

function handle(body) {
  const action = String(body.action || '')
  if (action === 'ping') return { ok: true, name: 'S&R_HWP_공유문서함', version: 1 }
  if (action === 'login') {
    const id = String(body.id || '').trim().toLowerCase()
    const user = users.get(id)
    if (!user || user.pw !== String(body.pw || '')) {
      return fail('BAD_CREDENTIALS', '아이디 또는 비밀번호가 맞지 않습니다.')
    }
    const token = `tok-${id}-${Date.now()}`
    sessions.set(token, { id })
    return {
      ok: true,
      token,
      expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      user: { id: user.id, name: user.name, role: user.role },
      folder: { id: 'root', name: folders.get('root').name },
    }
  }
  if (action === 'logout') {
    sessions.delete(String(body.token || ''))
    return { ok: true }
  }

  const user = userFromToken(body.token)
  if (!user) return fail('SESSION_EXPIRED', '로그인이 만료되었습니다. 다시 로그인해 주세요.')

  if (action === 'me') {
    return { ok: true, user: { id: user.id, name: user.name, role: user.role }, folder: { id: 'root', name: folders.get('root').name } }
  }
  if (action === 'list') {
    const folderId = body.folderId || 'root'
    if (!folders.has(folderId)) return fail('NO_FOLDER', '폴더를 찾지 못했습니다.')
    return folderSummary(folderId)
  }
  if (action === 'read') {
    const file = files.get(String(body.fileId || ''))
    if (!file) return fail('NO_FILE', '파일을 찾지 못했습니다.')
    return {
      ok: true,
      file: {
        id: file.id,
        name: file.name,
        size: file.bytes.length,
        modifiedTime: file.modifiedTime,
        mimeType: /\.hwpx$/i.test(file.name) ? 'application/hwp+zip' : 'application/x-hwp',
      },
      data: file.bytes.toString('base64'),
    }
  }
  if (action === 'save') {
    const bytes = Buffer.from(String(body.data || ''), 'base64')
    const name = String(body.name || '')
    if (!bytes.length) return fail('MISSING_FIELDS', '저장할 내용이 없습니다.')
    if (body.mode === 'overwrite' && body.fileId) {
      const file = files.get(String(body.fileId))
      if (!file) return fail('NO_FILE', '덮어쓸 파일을 찾지 못했습니다.')
      file.versions.push({ at: file.modifiedTime, bytes: file.bytes })
      file.bytes = bytes
      file.modifiedTime = new Date().toISOString()
      if (name) file.name = name
      return { ok: true, mode: 'overwrite', file: { id: file.id, name: file.name, size: bytes.length, modifiedTime: file.modifiedTime } }
    }
    const folderId = body.folderId || 'root'
    if (!folders.has(folderId)) return fail('NO_FOLDER', '폴더를 찾지 못했습니다.')
    const id = newId('file')
    const record = { id, name, folderId, bytes, modifiedTime: new Date().toISOString(), versions: [] }
    files.set(id, record)
    return { ok: true, mode: 'new', file: { id, name, size: bytes.length, modifiedTime: record.modifiedTime } }
  }
  if (action === 'link') {
    const file = files.get(String(body.fileId || ''))
    if (!file) return fail('NO_FILE', '파일을 찾지 못했습니다.')
    return { ok: true, url: `https://drive.google.com/file/d/${file.id}/view`, access: 'PRIVATE' }
  }
  if (action === 'users') {
    if (user.role !== 'admin') return fail('FORBIDDEN', '관리자만 할 수 있습니다.')
    return {
      ok: true,
      users: [...users.values()].map((u) => ({ id: u.id, name: u.name, role: u.role })),
    }
  }
  if (action === 'adduser') {
    if (user.role !== 'admin') return fail('FORBIDDEN', '관리자만 할 수 있습니다.')
    const id = String(body.id || '').trim().toLowerCase()
    if (users.has(id)) return fail('DUPLICATE_ID', '이미 있는 아이디입니다.')
    if (String(body.pw || '').length < 6) return fail('WEAK_PASSWORD', '비밀번호는 6자 이상으로 정해 주세요.')
    users.set(id, { id, pw: String(body.pw), name: String(body.name || id), role: 'member' })
    return { ok: true }
  }
  return fail('UNKNOWN_ACTION', `알 수 없는 요청입니다: ${action}`)
}

export async function startMockDrive({ port = 8792 } = {}) {
  await seed()
  const server = createServer(async (req, res) => {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers)
      res.end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(200, headers)
      res.end(JSON.stringify({ ok: true, name: 'mock drive' }))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let body = {}
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch {
      res.writeHead(200, headers)
      res.end(JSON.stringify(fail('BAD_JSON', '요청을 읽지 못했습니다.')))
      return
    }
    const result = handle(body)
    res.writeHead(200, headers)
    res.end(JSON.stringify(result))
  })
  await new Promise((done) => server.listen(port, '127.0.0.1', done))
  return { server, files, folders, url: `http://127.0.0.1:${port}/exec` }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const portArg = process.argv.indexOf('--port')
  const port = portArg > -1 ? Number(process.argv[portArg + 1]) : 8792
  const { url } = await startMockDrive({ port })
  console.log(`mock drive: ${url}`)
}
