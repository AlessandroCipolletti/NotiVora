import net from 'node:net'
import tls from 'node:tls'
import { NotivoraError } from '../errors.js'
import type { FeatureId } from '../features/ids.js'
import { resolveEffectiveFeatures, resolveProviderCredentials } from '../runtime/secrets.js'
import type { TransportAdapter, TransportMessage, TransportResult } from '../send/types.js'

export interface SmtpCredentials {
  url: string
  from: string
}

export interface SmtpConnectOptions {
  host: string
  port: number
  secure: boolean
}

export interface SmtpSocket {
  write(chunk: string): Promise<void>
  readReply(): Promise<{ code: number; text: string }>
  startTls(): Promise<void>
  close(): Promise<void>
}

export type SmtpSocketFactory = (options: SmtpConnectOptions) => Promise<SmtpSocket>

interface ParsedSmtpUrl {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
}

function trim(value: string | undefined): string {
  return value?.trim() ?? ''
}

export function redactSmtpText(text: string, url?: string): string {
  let redacted = text
  if (url) {
    redacted = redacted.split(url).join('[redacted]')
    try {
      const parsed = new URL(url)
      if (parsed.password) redacted = redacted.split(parsed.password).join('[redacted]')
      const decoded = decodeURIComponent(parsed.password)
      if (decoded && decoded !== parsed.password) redacted = redacted.split(decoded).join('[redacted]')
    } catch {
      // Keep the URL replacement above.
    }
  }
  return redacted.replace(/smtp[s]?:\/\/[^\s]+/gi, '[redacted]')
}

export function parseSmtpUrl(url: string): ParsedSmtpUrl {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'SMTP is not configured for this workspace.')
  }
  const protocol = parsed.protocol.replace(':', '').toLowerCase()
  if (protocol !== 'smtp' && protocol !== 'smtps') {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'SMTP is not configured for this workspace.')
  }
  const secure = protocol === 'smtps'
  const port = parsed.port ? Number(parsed.port) : secure ? 465 : 587
  if (!parsed.hostname || !Number.isInteger(port) || port <= 0) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'SMTP is not configured for this workspace.')
  }
  return {
    host: parsed.hostname,
    port,
    secure,
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  }
}

export async function resolveSmtpCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<SmtpCredentials>
  includeEnv?: boolean
}): Promise<SmtpCredentials | null> {
  const stored = await resolveProviderCredentials({
    databaseUrl: options.databaseUrl,
    installFeatures: options.installFeatures,
    tenantId: options.tenantId,
    provider: 'smtp',
    includeEnv: options.includeEnv,
  })
  const url = trim(stored.NOTIVORA_SMTP_URL) || trim(options.fallback?.url)
  const from = trim(stored.NOTIVORA_EMAIL_FROM) || trim(options.fallback?.from)
  if (!url || !from) return null
  return { url, from }
}

export async function requireSmtpCredentials(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  tenantId?: string
  fallback?: Partial<SmtpCredentials>
  includeEnv?: boolean
}): Promise<SmtpCredentials> {
  const credentials = await resolveSmtpCredentials(options)
  if (!credentials) {
    throw new NotivoraError('PROVIDER_NOT_CONFIGURED', 'SMTP is not configured for this workspace.')
  }
  return credentials
}

function encodeSubject(value: string): string {
  const safe = sanitizeHeader(value)
  if (/^[\x20-\x7e]*$/.test(safe)) return safe
  return `=?UTF-8?B?${Buffer.from(safe, 'utf8').toString('base64')}?=`
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function sanitizeAddress(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || /[\r\n<>]/.test(trimmed)) return null
  return trimmed
}

function dotStuff(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n')
}

function buildMessage(options: { from: string; to: string; message: TransportMessage }): string {
  const headers = [
    `From: ${options.from}`,
    `To: ${options.to}`,
    `Subject: ${encodeSubject(options.message.title ?? '')}`,
    'MIME-Version: 1.0',
  ]
  headers.push(`Date: ${new Date().toUTCString()}`)
  if (options.message.headers) {
    for (const [name, value] of Object.entries(options.message.headers)) {
      const headerName = sanitizeHeader(name)
      if (!headerName || /[^A-Za-z0-9-]/.test(headerName)) continue
      headers.push(`${headerName}: ${sanitizeHeader(value)}`)
    }
  }
  const text = options.message.body ?? ''
  const html = options.message.html
  if (!html) {
    headers.push('Content-Type: text/plain; charset=utf-8')
    return `${headers.join('\r\n')}\r\n\r\n${text}`
  }
  const boundary = 'notivora-smtp-boundary'
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`)
  return [
    headers.join('\r\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    text,
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    '',
    html,
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

function classifySmtp(code: number): TransportResult {
  if (code >= 200 && code < 400) return { retry: false }
  if (code >= 400 && code < 500) return { retry: true, errorCode: `SMTP_${code}` }
  return { retry: false, errorCode: `SMTP_${code}` }
}

async function expectCode(socket: SmtpSocket, allowed: readonly number[]): Promise<{ code: number; text: string }> {
  const reply = await socket.readReply()
  if (!allowed.includes(reply.code)) {
    const error = new Error(`SMTP_${reply.code}`)
    ;(error as { smtpCode?: number }).smtpCode = reply.code
    throw error
  }
  return reply
}

export async function sendSmtpEmail(options: {
  connect: SmtpSocketFactory
  credentials: SmtpCredentials
  message: TransportMessage
}): Promise<TransportResult & { providerMessageId?: string }> {
  const to = options.message.to.email ? sanitizeAddress(options.message.to.email) : null
  const from = sanitizeAddress(options.credentials.from)
  if (!to || !from) return { retry: false, errorCode: 'PROVIDER_REJECTED' }
  if (options.message.providerTemplateId) return { retry: false, errorCode: 'PROVIDER_REJECTED' }

  let parsed: ParsedSmtpUrl
  try {
    parsed = parseSmtpUrl(options.credentials.url)
  } catch {
    return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
  }

  let socket: SmtpSocket | undefined
  try {
    socket = await options.connect({ host: parsed.host, port: parsed.port, secure: parsed.secure })
    await expectCode(socket, [220])
    await socket.write('EHLO notivora\r\n')
    const ehlo = await expectCode(socket, [250])
    if (!parsed.secure && /STARTTLS/i.test(ehlo.text)) {
      await socket.write('STARTTLS\r\n')
      await expectCode(socket, [220])
      await socket.startTls()
      await socket.write('EHLO notivora\r\n')
      await expectCode(socket, [250])
    }
    if (parsed.username) {
      const token = Buffer.from(`\u0000${parsed.username}\u0000${parsed.password}`, 'utf8').toString('base64')
      await socket.write(`AUTH PLAIN ${token}\r\n`)
      await expectCode(socket, [235])
    }
    await socket.write(`MAIL FROM:<${from}>\r\n`)
    await expectCode(socket, [250])
    await socket.write(`RCPT TO:<${to}>\r\n`)
    await expectCode(socket, [250, 251])
    await socket.write('DATA\r\n')
    await expectCode(socket, [354])
    const payload = buildMessage({ from, to, message: options.message })
    await socket.write(`${dotStuff(payload)}\r\n.\r\n`)
    const accepted = await expectCode(socket, [250])
    await socket.write('QUIT\r\n')
    try {
      await socket.readReply()
    } catch {
      // The server may close after accepting the message.
    }
    const tokens = accepted.text.trim().split(/\s+/)
    const last = tokens[tokens.length - 1]
    const providerMessageId = last && last !== 'Ok' && last !== 'queued' && !/^\d/.test(last) ? last : undefined
    return { retry: false, ...(providerMessageId ? { providerMessageId } : {}) }
  } catch (error) {
    const code = error && typeof error === 'object' && 'smtpCode' in error ? Number(error.smtpCode) : undefined
    if (code) return classifySmtp(code)
    if (error instanceof Error) {
      error.message = redactSmtpText(error.message, options.credentials.url)
    }
    return { retry: true, errorCode: 'TRANSPORT_ERROR' }
  } finally {
    if (socket) {
      try {
        await socket.close()
      } catch {
        // Ignore close failures after the send result is known.
      }
    }
  }
}

class BufferedSmtpSocket implements SmtpSocket {
  private buffer = ''
  private pending: Array<{ resolve: (value: string) => void; reject: (error: Error) => void }> = []
  private closed = false
  private socket: net.Socket
  private readonly host: string

  constructor(socket: net.Socket, host: string) {
    this.socket = socket
    this.host = host
    this.socket.setEncoding('utf8')
    this.socket.on('data', (chunk: string) => {
      this.buffer += chunk
      this.flush()
    })
    this.socket.on('error', (error) => this.fail(error))
    this.socket.on('close', () => {
      this.closed = true
      this.fail(new Error('SMTP connection closed.'))
    })
  }

  private fail(error: Error): void {
    const waiters = this.pending.splice(0)
    for (const waiter of waiters) waiter.reject(error)
  }

  private flush(): void {
    while (this.pending.length > 0) {
      const index = this.buffer.indexOf('\n')
      if (index < 0) return
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      const waiter = this.pending.shift()
      waiter?.resolve(line)
    }
  }

  private readLine(): Promise<string> {
    const index = this.buffer.indexOf('\n')
    if (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      return Promise.resolve(line)
    }
    if (this.closed) return Promise.reject(new Error('SMTP connection closed.'))
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject })
    })
  }

  async write(chunk: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.write(chunk, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }

  async readReply(): Promise<{ code: number; text: string }> {
    const lines: string[] = []
    for (let count = 0; count < 100; count += 1) {
      const line = await this.readLine()
      lines.push(line)
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        return { code: Number(line.slice(0, 3)), text: lines.join('\n') }
      }
    }
    throw new Error('SMTP reply was too long.')
  }

  async startTls(): Promise<void> {
    const upgraded = tls.connect({ socket: this.socket, servername: this.host })
    await new Promise<void>((resolve, reject) => {
      upgraded.once('secureConnect', () => resolve())
      upgraded.once('error', reject)
    })
    this.socket.removeAllListeners('data')
    this.socket.removeAllListeners('error')
    this.socket.removeAllListeners('close')
    this.buffer = ''
    this.closed = false
    this.socket = upgraded
    this.socket.setTimeout(15_000, () => {
      this.socket.destroy(new Error('SMTP timeout.'))
    })
    this.socket.setEncoding('utf8')
    this.socket.on('data', (chunk: string) => {
      this.buffer += chunk
      this.flush()
    })
    this.socket.on('error', (error) => this.fail(error))
    this.socket.on('close', () => {
      this.closed = true
      this.fail(new Error('SMTP connection closed.'))
    })
  }

  async close(): Promise<void> {
    this.socket.end()
  }
}

export async function connectSmtpSocket(options: SmtpConnectOptions): Promise<SmtpSocket> {
  const socket = options.secure
    ? tls.connect({ host: options.host, port: options.port, servername: options.host })
    : net.connect({ host: options.host, port: options.port })
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error)
    socket.once('error', onError)
    socket.once(options.secure ? 'secureConnect' : 'connect', () => {
      socket.off('error', onError)
      resolve()
    })
  })
  socket.setTimeout(15_000, () => {
    socket.destroy(new Error('SMTP timeout.'))
  })
  return new BufferedSmtpSocket(socket, options.host)
}

export function createSmtpTransport(options: {
  databaseUrl: string
  installFeatures: FeatureId[]
  connect?: SmtpSocketFactory
  fallback?: Partial<SmtpCredentials>
  includeEnv?: boolean
}): TransportAdapter {
  const connect = options.connect ?? connectSmtpSocket
  return {
    async send(message) {
      if (message.channel !== 'email') {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const resolved = await resolveEffectiveFeatures({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
      })
      if (!resolved.features.includes('smtp')) {
        return { retry: false, errorCode: 'NO_ADAPTER' }
      }
      const credentials = await resolveSmtpCredentials({
        databaseUrl: options.databaseUrl,
        installFeatures: options.installFeatures,
        tenantId: message.tenantId,
        fallback: options.fallback,
        includeEnv: options.includeEnv,
      })
      if (!credentials) {
        return { retry: false, errorCode: 'PROVIDER_NOT_CONFIGURED' }
      }
      return sendSmtpEmail({ connect, credentials, message })
    },
  }
}
