import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createNotivora } from 'notivora/server'
import { createNotivoraHandler } from 'notivora/http'

const databaseUrl = process.env.NOTIVORA_DATABASE_URL ?? 'sqlite:./notivora.sqlite'

export type ExpressLikeMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void

function headersFrom(req: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

function toRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? '127.0.0.1'
  const url = new URL(req.url ?? '/', `http://${host}`)
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    req.on('data', (chunk: Buffer) => {
      chunks.push(Buffer.from(chunk))
    })
    req.on('end', () => {
      const method = req.method ?? 'GET'
      const body = Buffer.concat(chunks)
      resolve(
        new Request(url, {
          method,
          headers: headersFrom(req),
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
        }),
      )
    })
    req.on('error', reject)
  })
}

async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })
  res.end(Buffer.from(await response.arrayBuffer()))
}

export function notivoraExpressMiddleware(
  handler: (request: Request) => Promise<Response>,
): ExpressLikeMiddleware {
  return (req, res, next) => {
    void toRequest(req)
      .then((request) => handler(request))
      .then((response) => writeResponse(res, response))
      .catch((error: unknown) => {
        next(error)
      })
  }
}

export async function boot() {
  const notifications = createNotivora({
    features: 'inbox',
    databaseUrl,
  })
  await notifications.migrate()
  const handler = createNotivoraHandler({
    notifications,
    authenticate: async (request) => {
      const subjectId = request.headers.get('x-subject-id')?.trim()
      if (!subjectId) return null
      return { subjectId }
    },
  })
  return { notifications, handler, middleware: notivoraExpressMiddleware(handler) }
}

export async function start(port = Number(process.env.PORT ?? 8788)) {
  const mounted = await boot()
  const server = createServer((req, res) => {
    mounted.middleware(req, res, () => {
      if (!res.headersSent) res.statusCode = 500
      res.end()
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve())
  })
  return { server, ...mounted }
}

async function check(): Promise<void> {
  const { server, notifications } = await start(0)
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('NotiVora example did not bind a port')
    const health = await fetch(`http://127.0.0.1:${address.port}/notivora/health`)
    if (!health.ok) throw new Error(`Health failed with ${health.status}`)
    await notifications.send({
      idempotencyKey: 'example:inbox',
      to: { subjectId: 'user-1' },
      category: 'product',
      channels: ['in_app'],
      inline: { title: 'Hello', body: 'Inbox example' },
    })
    const inbox = await fetch(`http://127.0.0.1:${address.port}/notivora/inbox`, {
      headers: { 'x-subject-id': 'user-1' },
    })
    if (!inbox.ok) throw new Error(`Inbox failed with ${inbox.status}`)
    const body = (await inbox.json()) as { items?: Array<{ title: string | null }> }
    if (body.items?.[0]?.title !== 'Hello') throw new Error('Inbox item was not listed')
    console.log(JSON.stringify({ ok: true, example: 'express-minimal' }))
  } finally {
    await notifications.close()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
}

const checking = process.argv.includes('--check')
const listening = process.argv.includes('--listen')

if (checking) {
  await check()
} else if (listening) {
  await start()
} else {
  console.log('Pass --check or --listen. Mount notivoraExpressMiddleware on Express. See README.md.')
}
