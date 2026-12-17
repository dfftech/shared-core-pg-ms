Backend Development Guide (for people and coding agents)

Runtime: Bun | HTTP: Elysia 2 | Library: shared-lib-pg | Database: Drizzle ORM (PostgreSQL) | Utils: dff-util

---

## Rules

Follow shared-lib-pg's coding rules: `node_modules/shared-lib-pg/CODING_RULES.md`. In short:

1. No nested functions: route handlers are controller methods bound once in `register`.
2. No call, `new` or object literal passed directly as an argument: store it in a `const` first (schema builders and Drizzle / Elysia builder chains are exempt).
3. No callback hell, no chained calls (except builder chains).
4. Lists with `for ... of` and `push`.
5. Named exports only; relative imports with `.ts` extensions.
6. Env is read only in `src/config.ts`; per-request values come from the request context (`session_user()`, `session_db()`, `logger()`, `tenant_id()` from `shared-lib-pg`).
7. Use `dff-util` and `shared-lib-pg` helpers before writing new ones.

## Module layout

Module and file names are singular, lowercase, `-` separated.

```
src/modules/{module}/
├── {module}.module.ts      class {Module}Module implements IModule: repository -> service -> controller; register(app)
├── {module}.controller.ts  class {Module}Controller(service): handlers + register(app: Elysia)
├── {module}.service.ts     class {Module}Service(repository, other services): rules and order of steps
├── {module}.repository.ts  class {Module}Repository(database) extends DrizzleRepository: the only Drizzle code
├── {module}.mapper.ts      static class {Module}Mapper: FromDto, ToView, ToViewList (pure)
├── {module}.dto.ts         static class {Module}Dto: SaveSchema, SearchSchema, IdParamsSchema + exported types
├── {module}.entity.ts      Drizzle table ({module}Entity), snake_case columns
└── {module}.factory.ts     build{Module}Service(database), only when another module uses this service
```

Register the module once in `src/modules.ts`.

Routes: `POST /{module}-save`, `POST /{module}-search`, `GET /{module}-entity/:id`. Handlers are PascalCase (`SaveUser`, `SearchUsers`, `EntityByIdUser`), thin, and build the `ResponseType` (`{ data, status }`). Services return plain data and throw `AppError(code)` for expected failures; `appPlugin` turns it into `{ data: null, error: code }`.

Elysia 2 route signature: `app.post(path, options, handler)`. In the module, create the routes instance and use the tenant plugin as separate statements:

```ts
const routes = new Elysia({ name: "user-routes" });
routes.use(this.database.tenantPlugin());
this.controller.register(routes);
app.use(routes);
```

## Migrations and resources

Two feature folders sit next to `src/modules/` and are registered in `src/modules.ts` like any module (names `migrations`, `resources`). Both read the clone of the migration repo (`src/shared/migration-repo.ts`, config `repo` in `src/config.ts`).

- `src/migrations/`: promote / rollback of the repo's `pg/` SQL. **Plain `pg` only, never Drizzle**: connections come from shared-lib-pg's pools (`database.corePool()`, `database.tenantPool(id)`); each run is one transaction on one connection (`migration.runner.ts`). No `tenantPlugin`: the target database comes from the route.
- `src/resources/`: `GET /content-load` (JSON) and `GET /media-load` (files) from the clone. No database.

## Template

`src/modules/address/` is the reference module. Copy its seven files when you add a module.
