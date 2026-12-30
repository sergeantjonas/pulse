# pulse

Takes facts from servers and projects, works out what is late or broken, and tells the
owner on Discord.

Servers, deployers, backups and scripts tell pulse what happened, and before when
they will tell again. Every 15 seconds pulse works out what failed and what stayed
away, and which of that has one cause. The plan is in
[`docs/pulse.md`](https://github.com/sergeantjonas/platform/blob/main/docs/pulse.md) of
the platform repo.

For own use, without support. It has no licence.

## Working on it

You need pnpm and Docker. pnpm fetches the right Node itself: the version is in
`package.json`, and the Node on your machine is not used or changed.

```sh
pnpm dev                # the page on http://localhost:5173, the API behind it
pnpm verify             # the checks a change has to pass
pnpm format             # fixes formatting and what the linter can fix
pnpm platform contract  # writes contract.json, after a change to a route that others use
pnpm db:generate        # writes a migration, after a change to a table
```

`pnpm dev` gives the server a free port, so two projects can run at once. The page
of the second one is then on the next port, which Vite prints.

`pnpm verify` stops at the first check that fails. A name runs one check alone,
such as `pnpm verify api`. The checks are:

1. `setup`: the project fits the installed version of `@vyoh/platform`. When it
   does not, `pnpm platform update` writes what is missing.
2. `format`: formatting and lint
3. `types`: types
4. `contract`: `contract.json` fits the routes and breaks nothing for its users
5. `api`: API tests
6. `build`: build of the page and the image, with the page's size
7. `page`: page tests against that image, at phone size in WebKit and at desktop
   size in Chromium

The last one fetches both browsers the first time, about 170 MB.

Between `contract` and `api` comes `migrations`: the migrations make the tables
that the code names, and the version from before can work after each of them.

## Facts

A sender posts a [CloudEvent](https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md)
to `/api/facts`, as `application/json` or `application/cloudevents+json`, with its key:

```sh
curl https://pulse.vyoh.gg/api/facts -H "authorization: Bearer $KEY" --json '{
  "specversion": "1.0",
  "id": "vyoh/2026-12-27T02:30:41Z",
  "source": "backups.vyoh",
  "type": "gg.vyoh.backups",
  "subject": "vyoh",
  "time": "2026-12-27T02:30:41Z",
  "data": { "outcome": "ok", "nextBefore": "2026-12-28T05:30:00Z", "databases": [{ "name": "hello" }] }
}'
```

- **A 200** means that pulse has it, also when it had it already. Until then the
  sender keeps the fact and sends it again. A sender can also send its newest one again
  after that, as the deployers do every hour. When pulse is back from a dump, it cannot
  know what it lost, and that tells it that nothing came after this one.
- **A 4xx** means that the fact is wrong, or that the sender may not send it. Sending
  it again does not help. The answer says why, and so does the log of pulse.
- **The answer** says when pulse did its last round. The deployer on `vyoh`, which watches
  pulse, also hears since when messages wait for Discord, and their titles.
- **The types,** and what pulse reads in each, are in
  [`src/contract/fact.ts`](src/contract/fact.ts) and in `contract.json`. Any other
  field in `data` is kept as it is, for the console.
- **A report names everything.** A container or a project that the newest
  `gg.vyoh.server` leaves out no longer exists for pulse, and neither do its
  problems. So a deployer that cannot read its containers sends no report.

**The drill** of the owner's laptop is a sender too, on no server. It sends `gg.vyoh.drill`
once every 3 months, so its `nextBefore` is 95 days away.

**The scripts** on each server share one key, as `scripts.<server>`, because one program sends
what they found. They are in `servers/` of the infra repo: the system updates and a restart that
waits, and on argus also the copies of backups. The two about updates come from one look, so only the
first says when it comes again.

**The update bot** runs on GitHub, so it is on no server. After each run it sends
`gg.vyoh.update-bot`, which says when the next planned one has to be heard.

**Prism** collects the apps from their repos every hour, and sends `gg.vyoh.collecting` after
each round, for all apps together. A fault that stays comes again every hour under a new id, and
stays one problem and one message, which waits until 9 when it opens at night. These are not in
`GET /api/runs`: they would be nearly all of it. Prism joins the list on the day that it goes
live. Its entry names its `server`, because the message says where to look, and a server that is
silent explains why Prism is.

**A new sender** is a pull request here, in [`src/server/lists.ts`](src/server/lists.ts).
Make its key, keep that at the sender, and put only the hash in the list:

```sh
KEY=$(openssl rand -hex 32)
printf %s "$KEY" | shasum -a 256
```

From the first round with it, pulse waits 26 hours for each type that has to say
when it comes again. After that it calls the sender late.

## States and problems

`GET /api/state` gives every signal and every open problem, to a reader with a key. A signal is
a source, a type and a subject together, and its state is one of four:

| State     | When                                                                |
| --------- | ------------------------------------------------------------------- |
| `fine`    | the last fact was `ok` or `skipped`, and the next is not late       |
| `failed`  | the last fact was `failed`, or a site failed three checks in a row  |
| `late`    | `nextBefore` has passed                                             |
| `unknown` | nothing was heard yet, or pulse cannot tell. Mostly `why` says more |

What fails or is late opens a problem, and the next good fact closes it. One cause is
one problem, so `kind` says what pulse made of it:

| Kind                                                        | What is wrong                                                   |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| `failed`, `late`                                            | one signal                                                      |
| `server-down`                                               | a server does not report, and none of its sites answers         |
| `deployer-silent`                                           | a server does not report, and a site of it answers              |
| `server-silent`                                             | a server does not report, and it has no site that can tell more |
| `sites-down`                                                | every site of a server, while the server reports                |
| `group-down`                                                | every site that depends on one thing                            |
| `nothing-arrives`                                           | no server reports, while pulse can reach others                 |
| `cut-off`                                                   | pulse reaches nothing outside its own server                    |
| `checks-late`                                               | pulse does not check the sites any more                         |
| `certificate-runs-out`                                      | less than a quarter of its time is left, for all of its sites   |
| `disk-fills-up`                                             | at its pace a disk is full within 14 days, or it nearly is      |
| `database-without-backup`                                   | the deployer names it, and no nightly round did for 26 hours    |
| `pulse-was-away`, `pulse-was-cut-off`, `pulse-was-restored` | facts of that time can be missing for good                      |
| `nothing-arrived`                                           | after a long `nothing-arrives`, something still did not come    |

A problem closes in one of three ways, which the table `problems` keeps: `solved`,
`gone` when what it was about no longer exists, and `part` when another problem
explains it. One that comes back is a new problem with the same `key`.

`missed` in the same answer has what was over in the last 7 days before its message could
leave, so nobody was told.

The rules are in [`src/server/rules/`](src/server/rules/), from what is known to what
is wrong. They read no clock and no database. The limits, such as the 26 hours, are
in `limits.ts`.

## Sites

Every minute pulse asks each site once, all at the same moment, over a new connection. It
also reads the certificate then. Three failed checks in a row are an outage.

- **A project** is checked from the first report in which it is live, at `/health`, and has to
  answer 200.
- **Any other site** is in `SITES` in [`src/server/lists.ts`](src/server/lists.ts), with its
  path and its good answers. Take a path that the program itself answers: for a site behind
  nginx, "/" can be a redirect of nginx that also works while the program is down.
- **Three sites that are not ours** only show whether pulse has a network. Nobody is told when
  one is down. Only the state shows them.
- **`GET /api/status`** is open for everyone, for the page `status.vyoh.gg`. It has the projects
  with the audience `users` and the sites of the list. `page` in the lists says which it leaves
  out, such as sign-in at `id.vyoh.gg`, and `page` of a site gives it another name or group.
  Sites with the same name are one line, and are down when all of them are.
- **`GET /api/sites`** has the same form, for the console: every site by its own address.
- **A round makes both answers** and keeps them in memory, so who asks never reaches the
  database. Only `now` is new in each answer.
- **An outage never lasts through a time in which pulse saw nothing,** such as a restart or a
  cut-off. It ends there, and a new one begins at the first check after it that fails. These
  times are `gaps` in the answer.
- **On a laptop and in the pipeline** nothing is checked, as nothing is told.

## Disks

Pulse warns when the disk of a server fills up. It works that out from the reports, in
[`src/server/rules/disks.ts`](src/server/rules/disks.ts). The room is what is left until the
disk is full, or until the server stops doing something: `disks` in the lists says that argus
refuses copies of backups with less than 20 GB free. A GB is 1024³ bytes here, as in `df -h`.

- **The pace** is how much came in per day, over the last 3 days or the last 7 when that is
  more. The busiest day does not count, so one busy day gives no message.
- **It warns** when the room lasts less than 14 days at that pace, which it looks at once a day.
  In every round it warns when the room is less than 10% of the disk.
- **It is solved** when the room is 12% of the disk again and lasts 14 days, also at the average
  of the last 3 days with the busiest one. So a cleanup solves it the same day.
- **What it found** is a fact of pulse itself, `gg.vyoh.disk`: with the first report of each day
  in Brussels, when the problem begins or ends, and when little or nothing is left. The first ones of the last 7 days are what
  the rule compares with. A day without one counts as the middle of its neighbours, and after
  two in a row it takes 3 days until there is a pace again.
- **In its `data`** are `used`, `size` and `limit` in bytes, `perDay`, and `fullOn`, the moment at
  which the room is gone. While there is a problem, `perDay` is the average with the busiest day,
  as in the message. `perDay` is `null` while too few days are known. `fullOn` is `null` then too,
  and when the disk does not grow or has room for ten years.
- **The deployer's own warning** below 25 GB is part of this problem, so one disk is one message.
- **While a server is silent** nothing changes.

## The facts of before

`GET /api/facts?source=…&type=…&subject=…` gives the last facts of one signal, the newest
first, to a reader of the state. The console asks it when someone opens a row, such as the
nights of a server. Without `most` there are 30, and at most 100. They stay for 180 days. Of
what comes every minute only the changes are there.

## Numbers

`GET /api/metrics` gives the numbers in the newest reports of the servers, in the form that
Prometheus reads: disk and memory of each server, and memory, processor time and restarts
of each container. A server that is silent has none, so an old number never looks like a
new one. Each name has a line that says what it is.

It also gives how long each site of ours took to answer its last check: from the search for
its address, over the new connection and its certificate, to the first of the answer. That
answer can be a redirect, such as that of nginx to a sign-in. All sites are asked at the same
moment, so a bit of the time is that of the others. A site that is down has none, and neither
has one whose last check failed.

A reader is in the same file as the senders, with the hash of its key, and its key opens either
the state with all that the console asks, or these numbers. Prometheus reads them every minute.

## Numbers over time

Prometheus on `vyoh-argus` keeps the numbers of both servers. Pulse asks it for the graphs of the
console, at `https://logs.vyoh.gg/read/numbers` with the secret `NUMBERS_KEY`, so the console
knows nothing of Prometheus. The code is in `src/server/numbers/`.

| Route                                        | What                                                    |
| -------------------------------------------- | ------------------------------------------------------- |
| `GET /api/numbers/servers?period=`           | processor, memory, disk and network of each server      |
| `GET /api/numbers/projects?period=`          | memory and processor of each project, with its database |
| `GET /api/numbers/sites?period=`             | how fast each site answers                              |
| `GET /api/numbers/now`                       | the newest of what changes quickly                      |
| `GET /api/numbers/container?server=…&name=…` | the memory of one container, the last 24 hours          |

- **A period** is a `day` in steps of 10 minutes, a `week` in hours or a `month` in steps of 2
  hours. All lists are equally long, and their last point is the last step that is complete.
- **`null` is not measured,** and never zero. Before `since` it is no gap: nobody measured yet.
- **Without Prometheus** they answer 503. The rest of pulse never waits for it.
- **An answer is kept for a minute,** that of now for 10 seconds and `since` for 10 minutes.
  Prometheus gets two questions at a time.

On the laptop every one of them is a 503, because the key there is an example. The tests start a
real Prometheus with made-up numbers.

**A collector that runs and sends nothing** is a problem of its own. Every 5 minutes pulse looks
when the newest number of each server was measured. After 15 minutes without one, while that
server does report, it tells you between 9 and 21 h. While Prometheus does not answer it says
nothing, and one whose container stopped is told by the deployer. It looks at the numbers only,
and not at the logs.

`GET /api/runs` gives the deploys and the jobs of the last 30 days, for the marks in those graphs.
It comes from pulse's own database, so it answers without Prometheus too.

## Messages

Every problem gives one message at Discord with a mention of the owner. It changes to
what is so now when the problem is over, such as "id.vyoh.gg is up again, after 2 h 10 min". A
change notifies nobody.

**What is sent is one table,** in [`src/server/messages/table.ts`](src/server/messages/table.ts).
A row says whether there is a message, whether it mentions the owner, between which hours
it may leave, its text, and what it says once the problem is over. No other place decides
about a message or holds a text of one. A new type of fact or a new kind of problem does not
compile without its rows.

- **A row with `send: 'no'`** only stops the message. The problem stays in the state, where
  `message` is then `none`.
- **A good fact** can have a message too: the rows that end in `good`. None is sent now.
  A skipped one never has one, and neither has a report, which comes every minute.
- **A problem that comes back within an hour** uses its old message again, without a
  mention. When it is still open 10 minutes later, a new one with a mention takes its place.
- **A problem that is over before its message could leave** is not sent.
- **At 9 in the morning** in Brussels, one reminder names what is still open, and says how
  many problems have no message. It leaves out one whose own message still has to come, or
  left in the last 10 minutes.
- **The text follows** what the problem is and its newest fact. Of a report, which comes
  every minute, only the first counts. A changed row counts from the next problem on.
- **What a sender writes** is shown as plain text on one line, and can mention nobody.

A round writes what Discord has to show in the table `messages`, in its own transaction.
Every 5 seconds `tell.ts` sends what differs from what Discord has. So nothing is lost while
Discord is away or while pulse starts again. When Discord took a message and its answer got
lost, that message comes twice, and the first one then stays as it was.

It needs two secrets: `DISCORD_MUST_ACT`, the address of the channel's webhook, and
`DISCORD_OWNER`, the id of the user to mention. With their examples nothing is sent, and
neither is anything in the check of a new version.

## When pulse cannot tell anything

The deployer on `vyoh` tells the owner when pulse is silent for 10 minutes, or when a
message waits 15 minutes for Discord. It does that at Discord too, with an address of its
own. How is in the README of the deployer, in the platform repo.

When that one cannot either, a check at healthchecks.io sends a mail. It expects a ping
every 5 minutes, from pulse or from the deployer, and waits 10 minutes more. Pulse sends
one only after a good round, and none while a message waits for 15 minutes
(`src/server/outside-check.ts`). Its address is the secret `OUTSIDE_CHECK`. When
healthchecks.io refuses the pings for an hour, that is a problem like any other: the fact
`gg.vyoh.way-out`, from pulse itself. The deployer sends the same about its own two ways.

## The database

It is Postgres, in Docker on this machine. `pnpm dev` starts it and runs the
migrations that wait. Its data stays until `pnpm platform database reset`. The
tests have databases of their own.

To change a table, change `src/server/db/schema.ts`, run `pnpm db:generate`, and
commit the folder that this writes. `pnpm dev` runs it the next time it starts.
While a migration runs on the server, the version from before still answers. So
removing, renaming or requiring a column takes two merges. The README of
`@vyoh/platform` says how, under "Migrations".

## The pipeline

GitHub runs `pnpm verify` on every pull request. After a merge it runs it again
on `main`, uploads the tested image to `ghcr.io` under the hash of its commit,
and brings it live at `pulse.vyoh.gg`. That last job is skipped until the
repo has a variable `DEPLOYS` with the value `on`.

`pnpm platform launch` sets all of this up. It takes two runs, and says after the
first one what to do in between.

```sh
pnpm run deploy <commit>   # goes back to a commit, and holds the next merges
pnpm run deploy --release  # ends the hold with the newest commit of main
```

Going back holds the deploys, because the next merge would bring the fault back.
A merge during a hold still uploads its image, and its run then fails and says
how to release the hold.

## Where things are

| Path             | What                                                        |
| ---------------- | ----------------------------------------------------------- |
| `platform.jsonc` | name, address and audience of the project                   |
| `contract.json`  | what other projects may use, written by a command           |
| `src/contract/`  | the shape of what the API takes and answers                 |
| `src/server/`    | the API, the rules and the messages                         |
| `src/web/`       | the styles of the one page, which only says what this is    |
| `portfolio/`     | what the site with all my apps says of this one             |
| `tests/`         | API tests (`*.test.ts`), page and image tests (`*.spec.ts`) |
| `.github/`       | the pipeline, the same in every project                     |

The server is `@vyoh/server`: it answers `/health` with the commit and the
deploy number, and serves the built page. The checks, the image and the deploy
are `@vyoh/platform`.
