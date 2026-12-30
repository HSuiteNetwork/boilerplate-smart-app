# Extending the boilerplate — golden-path recipes

How to add features the way the existing code does it. Model on the files named here, not on
generic NestJS/Angular tutorials. Skim `docs/ai/architecture-map.md` (what exists) first and keep
`docs/ai/testing.md` open (how to prove it works). SDK calls, identity and who pays:
`docs/ai/sdk.md`.

| Recipe | Model on |
|---|---|
| A — backend surface | layout: `smart-app/src/modules/rules/`; dispatch: `smart-app/src/services/baas.controller.ts` |
| B — frontend | `docs/ai/widget-host.md`: the frontend hosts your app as a widget |

---

## Recipe A — new backend surface (smart-app)

Goal: a new HTTP plane under `smart-app/src/modules/<name>/` that works in **both modes**:
zero-credential in-memory boot and cluster mode. Never ship a cluster-only surface unless it cannot
exist in memory; then answer an honest 503 in open mode, as `src/modules/entities/` does.

### A1. Create the module directory

```
smart-app/src/modules/<name>/
├── <name>.dto.ts              # zod schemas + inferred types
├── <name>.service.ts          # SDK-backed path (cluster mode)
├── <name>-store.service.ts    # in-memory path (open mode)
├── <name>.controller.ts       # dispatch on the mode
├── <name>.module.ts
└── __tests__/<name>.spec.ts
```

DTOs are zod-first (`src/modules/rules/rules.dto.ts`): export the schema and `z.infer` the type.
Validate bodies with the app's own pipe:

```ts
import { ZodValidationPipe } from '../../validators/zod-validation.pipe';

@Post()
@UsePipes(new ZodValidationPipe(CreateNoteSchema))
```

On a handler that also takes a `@Param`, scope the pipe to the body instead:
`@Body(new ZodValidationPipe(Schema))`. `@UsePipes` validates the param too, and every request 400s.
The pipe lets `ZodError` propagate so the global exception filter emits a structured 400; don't
wrap it in your own try/catch-to-BadRequest.

### A2. The service, the store, and the dispatch

The SDK-backed service wraps the `@Global()` `BaasService` (inject it, no module import). Every
call made **for an end user** goes through `this.baas.forCustomer(customerToken)`, which sends the
customer in the header each route needs and 401s without a token. Don't rely on ambient
forwarding: a bare `getBaasClient()` write on entities or agents goes out as the app
(`docs/ai/sdk.md` "Identity forwarding").

```ts
@Injectable()
export class NotesService {
  constructor(private readonly baas: BaasService) {}

  isClusterMode(): boolean {
    return this.baas.isRegistered();
  }

  // customerToken = extractBearer(authorization) in the controller.
  create(dto: CreateNoteDto, customerToken: string | undefined) {
    return this.baas.forCustomer(customerToken).db.insert('notes', dto);
  }
}
```

- **No route literals.** Call the SDK's typed method; a `/api/v3/…` string in `src` fails
  `npm test` (`AGENTS.md` invariant "SDK-only").
- **Platform-paid writes** (rule publish, entity creates, agent register): serve them
  `@AppOwnerOnly()` (`src/auth/app-owner-only.ts`) when the app pays for itself, or relay a
  customer's with `forCustomer(token)` + `{ sponsorCustomerWrite: true }` as a deliberate,
  commented decision, as `src/modules/entities/entities.service.ts` does (`docs/ai/sdk.md` "Who pays").
- **`{ asApp: true }`** only for data the app itself owns, with a comment.

The in-memory store is a plain `@Injectable()` with `Map`-backed state
(`src/services/baas-store.service.ts`, `src/modules/rules/rules-store.service.ts`). It is open mode,
not a test double (`AGENTS.md` invariant "The in-memory stores are the product").

The controller dispatches on the **mode**, never on a cluster failure:

```ts
@Post()
async create(@Body() dto: CreateNoteDto, @Headers('authorization') authorization?: string) {
  if (this.notes.isClusterMode()) {
    return this.notes.create(dto, extractBearer(authorization)); // errors propagate
  }
  return this.store.create(dto); // open mode only
}
```

Cluster errors (rule rejections, 4xx, an unreachable cluster) propagate. Never catch one and serve
the store: it is one namespace shared by every caller, so a customer served from it can read what
another wrote. A surface with no honest in-memory answer (`POST /rules/simulate`) is a 503 in open
mode.

### A3. Register in `app.module.ts`

Append your module to the `imports` array of `smart-app/src/app.module.ts`. A fresh namespace with
no `:param` catch-all (`/notes/*`) is order-independent. A literal route under a namespace that has
a catch-all must register first: see the `AGENTS.md` invariant "Declaration order is route
precedence". Don't re-provide `MetricsStoreService` (`AGENTS.md` invariants).

`RouteParamPipe` (`src/common/route-param.pipe.ts`) is global: every `@Param()` must be one URL path
segment (no `/`, no dot segment, no percent escape), `:chain` a supported ledger, and `:collection` /
`:functionId` not a name the host reserves; anything else is a 400. An id that arrives in a **body**
and ends up in an SDK path is yours to check: `z.string().refine(isPathSegment)`.

### A4. Controller auth

`CustomerSessionGuard` is global (`APP_GUARD` in `app.module.ts`), so every route is guarded by
default. In cluster mode a non-`@Public()` route requires `Authorization: Bearer <customer token>`,
validated with `customerSession.validate()`; the session lands on `request.customer`. Forward that
bearer with `extractBearer(authorization)` → `baas.forCustomer(token)`. In open mode the guard
passes everything. The guard's third state (credentials set, not authenticated: 503) and the
rest are in `docs/ai/platform.md`.

The customer gets the token from the host, not from this backend: the dapp signs in with the
SDK's `CustomerSessionClient.login` against the `hostUrl` that `/api/health` reports
(`docs/ai/sdk.md` "Customer sign-in"). The dapp does this for you.

To open a route in cluster mode too (health, public galleries):

```ts
import { Public } from '../../auth/public.decorator';

@Get('templates')
@Public()
```

`@Public()` works on handlers and controller classes. Grep existing uses first; most routes stay
guarded.

### A5. Env additions

Add the key to the zod `EnvSchema` in `smart-app/src/config/env-validation.ts`, optional or
defaulted (`AGENTS.md` invariant "Cluster env vars are `.optional()`"), and read it with the typed
config service:

```ts
constructor(private readonly config: ConfigService<EnvConfig>) {}
const url = this.config.get('MY_FEATURE_URL');
```

When an optional credential is missing, fail at request time with a clear error, never at boot.

### A6. Spec

Jest picks up `**/__tests__/**/*.ts`, `**/*.spec.ts` and `**/*.test.ts` (`smart-app/jest.config.js`;
its `transformIgnorePatterns` whitelist is load-bearing). Two conventions:

- colocated: `src/modules/<name>/__tests__/<name>.spec.ts` (`src/modules/rules/__tests__/account-templates.spec.ts`);
- central: `src/__tests__/modules/<name>.controller.test.ts`.

Model the dual-path test on `src/__tests__/services/baas.controller.test.ts`: the real store plus a
mocked `BaasService` (`isRegistered: jest.fn().mockReturnValue(false)`), assert the in-memory path,
then flip `isRegistered` to `true` and assert the SDK path was called.

### A7. Verify

Run the backend half of `docs/ai/testing.md` "The gate" (`npm run build`, `npm test`, boot, `curl`
`/api/health`), then `curl -s localhost:3005/<your-route>`.

---

## Recipe B — the frontend is a widget, not a page

The ionic-dapp is a shell that hosts your app as a widget through the Native Connect App Host. It
has no capability pages to copy. To add a tab, mount a component or use the wallet, follow
`docs/ai/widget-host.md` "Add your app" and the `add-widget` skill. Call your backend with
`HttpClient` against `environment.smartAppUrl`: the root `SmartAppAuthInterceptor` signs the
customer in and attaches the bearer for you (`docs/ai/widget-host.md` "Calling your smart-app").

---

## Recipe C — end-to-end outline: a `/baas/notes` feature

**Backend (`smart-app/`)**, following Recipe A:

1. `src/modules/notes/notes.dto.ts`: `CreateNoteSchema = z.object({ text: z.string().min(1) })` +
   inferred type; a `Note` response type (`id`, `text`, `createdAt`).
2. `src/modules/notes/notes-store.service.ts`: a `Map<string, Note>` with `create` / `list` /
   `delete` and `randomUUID()` ids, shaped like `services/baas-store.service.ts`.
3. `src/modules/notes/notes.service.ts`: the cluster path, `this.baas.forCustomer(customerToken).db`
   (a note is a document in a `notes` collection; `find` rows carry your fields in `.data`).
4. `src/modules/notes/notes.controller.ts`: `@Controller('baas/notes')`, `POST /`
   (ZodValidationPipe), `GET /`, `DELETE /:id`, each dispatching on `isClusterMode()` (Recipe A2);
   guarded by default. `BaasController` (`@Controller('baas')`) has no root catch-all, so
   `baas/notes` never collides.
5. `src/modules/notes/notes.module.ts`: `controllers: [NotesController]`,
   `providers` / `exports: [NotesService, NotesStoreService]`.
6. `app.module.ts`: append `NotesModule` to `imports` (a fresh literal namespace; say so in a
   comment).
7. A dual-path spec (A6), then the gate (A7) and
   `curl -s -X POST localhost:3005/baas/notes -H 'content-type: application/json' -d '{"text":"hi"}'`.

**Frontend (`ionic-dapp/`)**, following Recipe B:

8. A `notes` widget (`widgets/notes/`) injecting `HttpClient` and calling
   `${environment.smartAppUrl}/baas/notes`. Show the form only while
   `inject(WALLET_PORT).accounts().length > 0` (`docs/ai/widget-host.md` "Gating").
9. Register it, host it and add a tab (`docs/ai/widget-host.md` "Add your app").
10. Verify both modes: zero-credential boot → notes live in memory (lost on restart, as expected);
    with credentials → they land in the cluster's `notes` collection, scoped to the signed-in
    customer, and `GET /api/health` reports `"baas":{"registered":true,…}`.

Done means: backend tests green, both apps boot, the notes tab is reachable, and the feature works
in both modes.
