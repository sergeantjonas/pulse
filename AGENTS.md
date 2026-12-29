# pulse

What is unusual here. The README has the commands and the layout.

- **`portfolio/entry.json` is what Prism says of this service,** in its model of the servers. After the
  merge it is public. Before a merge that changes it, `pnpm --dir ../prism check-entry "$PWD"`
  passes, and Jonas says yes, every time.
- **Node comes from pnpm.** `package.json` pins it and pnpm downloads it. Run
  everything through `pnpm`: a bare `node` is the machine's own, which may be
  older.
- **The server's TypeScript is not built.** Node runs `src/server` and
  `src/contract` as they are. So imports name the file with its `.ts`, type
  imports say `import type`, and enums and parameter properties do not work.
- **The server's code is `src/server` and `src/contract`.** Only these two reach
  the image. Code elsewhere works on a laptop, and a route that loads it with
  `import()` fails only when it is live.
- **The server has another port at every `pnpm dev`.** Ask the API through the
  address of the page, as in `http://localhost:5173/health`. Vite prints that
  address, and takes the next port when another project runs.
- **The API lives under `/api`,** in every project. What is missing there gets a
  404 as JSON. Any other address gets the page, unless it looks like a file.
- **Every route has a schema for its answer,** in `src/contract`. A field that
  the schema does not have is left out of the answer without a word. Put routes
  in a plugin, and pass that to `app.register()`: the server refuses one that is
  added to the app directly.
- **`contract.json` is written by `pnpm platform contract`,** and holds only the
  routes that say who uses them. Commit it with the change. A change that breaks
  a user fails `pnpm verify`. The README of `@vyoh/platform` says how to rename
  or remove something.
- **The rules read only what they are given.** `src/server/rules` has no clock and
  no database, so a test can play any hour. A new rule gets a scenario in `tests/`,
  through the simulation: what is out there breaks, time passes, and the test looks
  at every problem that there ever was.
- **A fact waits for a round, and a round for a fact,** on the one row of the table
  `self`. Never call another server between `lockSelf` and the end of a transaction.
- **The history of the sites is written after a round,** in a transaction of its own
  (`src/server/history.ts`), so a fault there never keeps a problem from being told.
- **A field of `Site` or `Page` in the lists decides what everyone can read** in `/api/status`.
  Never add a reason, a code, a path or a server to that answer.
- **What Discord has to show is in the table `messages`.** A round writes it there, and a good
  fact when its row says so. Only `src/server/messages/tell.ts` calls Discord. It runs beside the rounds: a slow answer in a
  round would make pulse look away.
- **Every text of a message is in `src/server/messages/table.ts`,** except the reasons that pulse
  itself writes about a disk (`src/server/rules/disks.ts`) and a collector
  (`src/server/numbers/collectors.ts`). A sender's word gets into
  one only through `plain()`, and never at the start of a line of its own: it could pose as
  the line that says what to do first.
- **`tests/discord.ts` stands in for Discord.** No test and no check calls the real one.
- **A word that can get more values is no `enum` in an answer,** such as `kind` and
  `why`. `pnpm verify` calls a new value there a break of the contract.
- **The tests of the numbers start a real Prometheus** (`tests/prometheus.ts`), because the
  questions are in its language. Its version follows `monitoring/numbers` in the platform repo by
  hand. A change in `src/server/numbers/questions.ts` can make a month much slower: measure
  that.
- **`src/contract` uses `zod/mini`,** as in every project.
- **Only `dependencies` reach the image.** What the server imports goes there.
- **`.github/workflows/pipeline.yml` is the same in every project.** The
  Dockerfile, the checks and the shared settings come from `@vyoh/platform`. A
  change to any of these is a change for all projects, in
  `github.com/sergeantjonas/platform`.
- **After a new version of `@vyoh/platform`, run `pnpm platform update`** and
  commit what it writes. Until then `pnpm verify` can fail at its first check.
  `@vyoh/server` always gets the same version.
- **Install scripts of dependencies do not run,** and a version must be a day
  old before pnpm installs it. Both are settings in `pnpm-workspace.yaml`. A new
  dependency that needs its script stops the install until it is listed there.
- **A new pnpm version changes two things** in `packageManager`: the number and
  the hash behind it.
- **After a change in `src/server/db/schema.ts`, run `pnpm db:generate`** and
  commit what it writes. A migration that is on `main` is never changed or
  removed: a new one corrects it. Only the example can be replaced, until the
  project is online. "The database" in the README says how.
- **Removing or renaming a column, or making one required, takes two merges,**
  because the version from before still runs while a migration does. To remove
  one, the first merge takes it out of `schema.ts`, without `pnpm db:generate`:
  that would drop it right away. When the column is required, that merge also
  needs a migration by hand that makes it optional. Once this is live, the second
  merge runs `pnpm db:generate`. Read "Migrations" in the README of
  `@vyoh/platform` first.
- **These places are fixed:** `src/server/db/schema.ts`, which exports every
  table, `src/server/db/migrations`, and `src/server/migrate.ts`, which the
  deployer starts.
- **`DATABASE_URL` is set for you,** by `pnpm dev`, in the tests and on the
  server. Every test file has an empty database of its own.
- **`drizzle-orm` and `drizzle-kit` have the exact version that `@vyoh/server`
  asks for.** `pnpm platform update` sets them. Do not change them by hand.
- **The checks `migrations` and `api` need Docker too,** for a database.
- **Run `pnpm verify` before a commit.** Its last two checks need Docker.
