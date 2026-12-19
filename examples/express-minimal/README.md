# Express

NotiVora does not publish an Express package. `server.ts` exports middleware with the Express `(req, res, next)` shape and uses Node's HTTP types, so this folder typechecks without installing Express.

## Env

```bash
NOTIVORA_DATABASE_URL=sqlite:./notivora.sqlite
NOTIVORA_FEATURES=inbox
```

## Mount

```ts
import express from 'express'
import { boot } from './server.ts'

const { middleware } = await boot()
const app = express()
app.use(middleware)
```

`boot()` builds `createNotivora({ features: 'inbox', databaseUrl })`, calls `migrate()`, and mounts `createNotivoraHandler`. Authenticate reads the test header `x-subject-id`.

## Migrate and doctor

```bash
notivora migrate
notivora doctor --json
```

## Check

```bash
NOTIVORA_DATABASE_URL=sqlite:memory:express-minimal node --experimental-strip-types examples/express-minimal/server.ts --check
```
