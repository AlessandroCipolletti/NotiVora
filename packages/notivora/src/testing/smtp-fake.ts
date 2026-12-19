import type { SmtpSocket, SmtpSocketFactory } from '../channels/smtp.js'

export interface SmtpCapture {
  messages: Array<{
    from: string
    to: string
    data: string
    commands: string[]
  }>
}

class FakeSmtpSocket implements SmtpSocket {
  private replies: string[] = ['220 fake.smtp.test ESMTP']
  private waiters: Array<(line: string) => void> = []
  private dataMode = false
  private dataLines: string[] = []
  private current: { from: string; to: string; data: string; commands: string[] }
  private readonly capture: SmtpCapture
  private readonly advertiseStartTls: boolean
  tlsStarted = false

  constructor(capture: SmtpCapture, advertiseStartTls = false) {
    this.capture = capture
    this.advertiseStartTls = advertiseStartTls
    this.current = { from: '', to: '', data: '', commands: [] }
  }

  private push(reply: string): void {
    const waiter = this.waiters.shift()
    if (waiter) waiter(reply)
    else this.replies.push(reply)
  }

  async write(chunk: string): Promise<void> {
    const lines = chunk.replace(/\r\n/g, '\n').split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    for (const line of lines) {
      if (this.dataMode) {
        if (line === '.') {
          this.dataMode = false
          this.current.data = this.dataLines.join('\n')
          this.capture.messages.push({ ...this.current, commands: [...this.current.commands] })
          this.current = { from: '', to: '', data: '', commands: [] }
          this.dataLines = []
          this.push('250 2.0.0 queued as smtp_1')
        } else {
          this.dataLines.push(line.startsWith('..') ? line.slice(1) : line)
        }
        continue
      }
      this.current.commands.push(line)
      const upper = line.toUpperCase()
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        this.push('250-fake.smtp.test')
        if (this.advertiseStartTls && !this.tlsStarted) this.push('250-STARTTLS')
        this.push('250 AUTH PLAIN')
        continue
      }
      if (upper === 'STARTTLS') {
        this.push('220 2.0.0 Ready to start TLS')
        continue
      }
      if (upper.startsWith('AUTH PLAIN')) {
        this.push('235 2.7.0 Authentication successful')
        continue
      }
      if (upper.startsWith('MAIL FROM:')) {
        const match = line.match(/<([^>]+)>/)
        this.current.from = match?.[1] ?? ''
        this.push('250 2.1.0 Ok')
        continue
      }
      if (upper.startsWith('RCPT TO:')) {
        const match = line.match(/<([^>]+)>/)
        this.current.to = match?.[1] ?? ''
        this.push('250 2.1.5 Ok')
        continue
      }
      if (upper === 'DATA') {
        this.dataMode = true
        this.dataLines = []
        this.push('354 End data with <CR><LF>.<CR><LF>')
        continue
      }
      if (upper === 'QUIT') {
        this.push('221 2.0.0 Bye')
        continue
      }
      this.push('250 Ok')
    }
  }

  async readReply(): Promise<{ code: number; text: string }> {
    const lines: string[] = []
    for (;;) {
      const line =
        this.replies.shift() ??
        (await new Promise<string>((resolve) => {
          this.waiters.push(resolve)
        }))
      lines.push(line)
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        return { code: Number(line.slice(0, 3)), text: lines.join('\n') }
      }
    }
  }

  async startTls(): Promise<void> {
    this.tlsStarted = true
  }

  async close(): Promise<void> {
    return
  }
}

export function createSmtpFakeSocket(options?: {
  capture?: SmtpCapture
  replyCode?: number
  startTls?: boolean
  failConnect?: string
}): {
  factory: SmtpSocketFactory
  capture: SmtpCapture
  sockets: Array<{ tlsStarted: boolean }>
} {
  const recorded = options?.capture ?? { messages: [] }
  const replyCode = options?.replyCode
  const sockets: FakeSmtpSocket[] = []
  return {
    capture: recorded,
    sockets,
    factory: async () => {
      if (options?.failConnect) throw new Error(options.failConnect)
      const socket = new FakeSmtpSocket(recorded, options?.startTls === true)
      sockets.push(socket)
      if (!replyCode) return socket
      return {
        write: (chunk) => socket.write(chunk),
        readReply: async () => {
          const reply = await socket.readReply()
          if (reply.code === 250 && reply.text.includes('queued')) {
            return { code: replyCode, text: `${replyCode} rejected` }
          }
          return reply
        },
        startTls: () => socket.startTls(),
        close: () => socket.close(),
      }
    },
  }
}
