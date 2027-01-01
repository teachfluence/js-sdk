# @teachfluence/cli

Deploy your own frontend to Teachfluence. Build a static bundle however you
like, then claim a path on your organization's site and serve it there.

```bash
npx @teachfluence/cli deploy ./dist --org your-org --route /docs
```

Pairs with [`@teachfluence/sdk`](https://www.npmjs.com/package/@teachfluence/sdk),
which is how that bundle reads catalog, session and cart data at runtime.

## Authentication

For a demo organization, `--publish` opens a browser consent page. Sign in to
the intended organization and approve `mcp.read` and `mcp.write`. The CLI keeps
the refresh grant in `~/.config/teachfluence/cli-credentials.json` (or under
`XDG_CONFIG_HOME`), restricted to the current OS user; no secret key is pasted
into a shell or chat. The API must allow the CLI's loopback OAuth callback
(`http://127.0.0.1:*/callback`) in its MCP redirect URI configuration.

```bash
npx @teachfluence/cli deploy ./dist --org your-demo --route / --site --take-over-site --publish
```

`--publish` builds one ZIP, uploads it with a short-lived target, has the server
verify every file hash, and publishes the draft. It accepts demo organizations
and whole-site root mounts only. The connected OAuth organization must exactly
match `--org`. An authored `site.json` must declare a SITE mount with no asset
prefix; when absent, the CLI adds that declaration to the ZIP. The CLI reports
pending propagation instead of claiming that an unverified version is live.

Exit code `0` means the fresh public probe path was confirmed. Exit code `2`
means the draft was accepted but that path was not verified within 45 seconds;
check `site_serving_status` before sharing it. Exit code `1` means the command
failed before verification (including a scan timeout). The draft ID is printed
after creation so a failed attempt can be inspected or cleaned up.

For CI and ordinary `deploy --route` use, the existing secret-key path remains:

```bash
export TEACHFLUENCE_SECRET_KEY=tf_sk_…
```

Deliberately not a flag. A key passed on the command line lands in your shell
history and in the process list, where anything else on a CI runner can read it.

## Options

| Option | |
|---|---|
| `--org <slug>` | **Required.** The organization to deploy into. |
| `--route <path>` | Serve the bundle at this path. Without it the bundle uploads but receives no traffic. |
| `--site` | With `--route /`, serve your whole site from the root. Requires `--take-over-site`. |
| `--take-over-site` | Confirm the whole-site scope. Separate from `--force`. |
| `--label <git-sha>` | Records which source revision produced the bundle. |
| `--force` | Publish a route even if it would hide pages you already publish. |
| `--allow-dirty` | Deploy although changes are not committed or not pushed. The version is marked as not in the repository. |
| `--source` | Store the source with the version, privately. See "Storing the source". |
| `--overwrite <versions>` | Publish although it removes these live versions, which this deploy does not contain. |
| `--allow-project-root` | Deploy a directory that looks like a project root. |
| `--publish` | Publish a demo whole-site bundle through browser OAuth and the verified MCP ZIP workflow. Requires `--route / --site --take-over-site`. |

An unrecognized option is rejected rather than ignored — `--rout /docs` would
otherwise deploy with no route at all, and the only sign would be a success
line saying no traffic is served.

## Which code a version came from

When the deployed folder is inside a git repository, `deploy` sends the commit,
the branch and the live versions your commit already contains. A folder outside
git deploys as before, without that information.

`deploy` stops when there are uncommitted changes, or when the commit is not on
a remote branch: nobody else could find that code later. Commit and push, or
pass `--allow-dirty`. An untracked output folder such as `dist` does not count
as a change. For a folder git tracks, only changes inside that folder count. A
file git ignores inside a folder it tracks does, because it would
be published and nobody else has it. `--publish`, for demo organizations, does
not make this check.

If somebody published a version that your code does not contain, for example
from Claude or from the admin panel, publishing yours would remove their work.
The command then names that version, who published it and which files would be
lost. Bring the version in with `site pull`, or pass `--overwrite 166` to
remove it on purpose. A server that only records this so far lets the deploy
through.

In CI, check out the whole history (`fetch-depth: 0` on `actions/checkout`).
Without it the CLI cannot tell what your commit contains.

## Storing the source

`deploy --source` stores a private zip of the source with the version, so the
next person can continue from it and not from the built files:

- It holds the files of your commit, so commit your changes first. For a build
  output such as `web/dist` that is the project around it (the nearest folder
  with a `package.json`, else the whole repository). For a folder git tracks it
  is that folder. Links and `.github` are left out.
- Files that usually hold secrets, such as `.env` or `*.pem`, are left out and
  listed. If another file holds something that looks like a key, the command
  stops before it uploads anything and names the file. The server checks again.
- Visitors and preview links never reach it. Only somebody who manages the site
  can download it, and every download is logged. It is deleted with the version.
- Teachfluence cannot check that the published files were built from it.

If storing the source fails, the deploy continues and prints a warning.

## Build with a matching base path

A route claim serves your bundle at that path and nothing above it. A default
build whose `index.html` references `/assets/app.js` absolutely will render a
page with every asset 404ing. Set the base to the route you are claiming:

| Tool | Setting |
|---|---|
| Vite | `base: '/docs/'` |
| Next (static export) | `basePath: '/docs'` |
| CRA | `"homepage": "/docs"` |

## Serving your whole site from the root

`--route / --site` claims the root as a **whole site**: every path your
organization does not already own is served from your bundle, so `/about`,
`/pricing` and `/blog/hello` all resolve to the matching file.

```bash
teachfluence deploy ./dist --org acme --route / --site --take-over-site
```

Build with **no** base path (Vite `base: '/'`, Next `basePath` unset, CRA
`"homepage": "/"`) — the deployed URLs are the ones your generator already
emits.

The platform keeps the addresses it owns (checkout, sign-in, the admin bounce,
`robots.txt`, `sitemap.xml`), and any narrower claim you hold still wins: a
`/docs` PREFIX claim keeps serving `/docs` after the site lands.

`--take-over-site` confirms the scope. A whole-site claim covers every address
your organization has now **or adds later**, which is more than any report can
list, so it is always a deliberate act. It is deliberately NOT `--force`: the
first run still prints which existing pages the claim would hide, and you
re-run with `--force` once you have read that list.

### If your assets live under their own path

A generator that emits its assets under `/_next/...` cannot be served this way
— those URLs belong to the platform and never reach your bundle. Build with an
asset path the platform does not own and claim it separately:

```bash
teachfluence deploy ./dist --org acme --route / --site --take-over-site
teachfluence deploy ./dist --org acme --route /static
```

with the build pointing at that path (`base: '/static/'`). A PREFIX claim
strips its own segment before looking inside the bundle, so `/static/app.js`
resolves to `app.js` at the bundle root — and PREFIX outranks a whole-site
claim, so it wins for exactly those URLs.

Redeploying **re-points** an existing claim, so keep the same routes every
time — you do not accumulate `/static-v2`, `/static-v3`. What you must not do
is redeploy only one of them: each route is activated against the bundle from
the deploy that claimed it, so updating one alone leaves the other serving the
previous deploy's JavaScript against your new `index.html`. That fails at
runtime while every URL still returns 200. Deploy both, every time.

### What a whole-site claim does not do yet

- **Deep links need real files.** A path resolves to `<path>/index.html` in your
  bundle, which is what directory-style static output already emits. A
  client-routed single-page app (Vite/CRA with one `index.html` and history
  routing) will 404 on every URL except `/` — there is no SPA fallback.
- **Unmatched URLs return an empty 404.** Your bundle's own `404.html` is not
  used, and neither is the platform's not-found page. Under a narrower claim
  that affected one subtree; a whole-site claim makes it your whole site's
  404 experience.
- **`/favicon.ico` is not served from the bundle.** Reference your icon at
  another path from your HTML.
- **The addresses the platform keeps are product paths, and they win.** A
  whole-site claim yields every first path segment the platform owns — among
  them `dersler`, `derslerim`, `etkinlikler`, `abonelik`, `topluluk`,
  `hediye`, `birebir`, `dijital-urunler`, `sepet`, `siparis`, `giris`,
  `ayarlar`, `davet`, `form`. If your site has a page at one of those, the
  platform answers it **200 with the platform's own page**, not a 404 — so the
  failure looks like a styling bug rather than a routing one. Rename those
  pages before you deploy.
- **Redirect rules saved in the platform stop firing.** They are resolved by
  the page a whole-site claim now answers first, so a rule an admin created
  stays listed as enabled and never runs. Move those redirects into your own
  site.

## Claiming a single URL at the root

Without `--site`, `--route /` deploys at **EXACT** scope and owns exactly one
URL: your `index.html` is served at `/`, and nothing else is — `/assets/app.js`
and `/style.css` are different URLs the claim does not match, so they fall
through to the platform. That is the right shape for a one-page site, and it is
all the root could be before `--site` existed.

## Your organization's structured data

Every production page of a deployed bundle states your organization to search
engines and AI assistants: one schema.org `EducationalOrganization` node (name,
logo, canonical URL, social profiles), the same node the platform's own pages
state, spliced into the page right after `<head>`. It is left out on a demo
organization and on preview links.

If your site already states its own Organization markup, opt out in
`site.json` so crawlers see one node, not two:

```json
{"mount": {"scope": "SITE"}, "organizationJsonLd": false}
```

Only a literal `false` opts out; an absent key (every bundle deployed before
the key existed) keeps the node. The key is read from the bundle itself, so it
takes effect with the deploy that carries it.

## The cookie banner, and gating your own tags

Every page of a deployed bundle, preview links included, shows your
organization's cookie banner. Visitors choose there, and change their choice
later from the small cookie button in the bottom-left corner. The platform adds
one script to your page's `<head>`, `/cookie-consent/loader`. It draws the
banner in a frame served from your site's own address, so your site's security
policy already allows it. Do not add the script yourself. If your page already
has it, it is not added a second time.

The platform cannot rewrite the tags in your own HTML, so it cannot hold back
an analytics or advertising tag you add yourself. Load such tags only after the
visitor allows them. Your page can read the visitor's choice in two ways:

- `window.tfCookieConsent` is `{ functional, performance, marketing }`, each
  `true` or `false`, once the visitor has chosen. It is `null` while they have
  not chosen, and `undefined` until the loader has run. The loader runs
  deferred, so a script that runs earlier should wait for the event below.
- A `tf-cookie-consent` event fires on `window` once the banner has loaded,
  with the current choice (or `null`) in `event.detail`. It fires again each
  time the visitor changes their choice. It can fire more than once with the
  same value, so make your handler safe to run twice.

```js
function applyConsent(consent) {
  if (consent && consent.performance) loadAnalytics();
  if (consent && consent.marketing) loadAdvertisingPixel();
}

applyConsent(window.tfCookieConsent);
window.addEventListener('tf-cookie-consent', (event) => applyConsent(event.detail));
```

`performance` covers analytics and measurement, `marketing` covers advertising
and retargeting, and `functional` covers features such as live chat. Turning a
category off later does not unload a tag that has already loaded. Reload the
page if you need that.

## Deploying from GitHub Actions

When your site needs a build step, the platform's GitHub connection cannot
publish it: that connection publishes the files already in the repository and
never runs a build. Run the build in your own GitHub Actions workflow instead
and deploy the output with this CLI.

1. Create a deploy key. In the admin panel, open Settings, Integrations,
   Developer, and create a **secret** key with only the **Deploy only (CI)**
   scope. A deploy key can upload and publish versions, claim the route it
   publishes to, and read the version history and diffs. It can do nothing
   else. Your organization's publish mode still applies, so with approval
   turned on a pushed version waits for approval.
2. In the repository on GitHub, open Settings, Secrets and variables, Actions,
   and add the key as a repository secret named `TEACHFLUENCE_DEPLOY_KEY`.
3. Commit [`templates/github-actions/teachfluence-deploy.yml`](templates/github-actions/teachfluence-deploy.yml)
   as `.github/workflows/teachfluence-deploy.yml`. The admin panel's GitHub tab
   shows the same file with your organization's slug filled in.

The workflow runs on every push to `main`, and you can also start it by hand.
It checks out the repository, sets up Node 22, runs `npm ci` and
`npm run build`, and deploys `dist` with `--route / --site --take-over-site`
and the commit SHA as the `--label`. Edit these to match your project:

- **Branch.** Change `branches: [main]`.
- **Build.** Replace `npm ci` and `npm run build` with your own commands.
- **Output folder.** Replace `dist` with the folder your build writes.
- **History.** Keep `fetch-depth: 0`; see "Which code a version came from".
- **Route.** To publish under a path rather than the whole site, replace
  `--route / --site --take-over-site` with `--route /docs` and build with
  that base path (see above).

The job reads only the repository (`permissions: contents: read`), and the
key reaches the CLI as `TEACHFLUENCE_SECRET_KEY` from the secret, never on the
command line. A concurrency group queues a second push behind a deploy that is
still running, so two deploys never upload at once.

The first deploy of a whole-site claim stops if it would hide pages you
already publish, and the job log lists those pages. Read the list, then add
`--force` to the deploy command.

The actions are pinned to full commit SHAs (`actions/checkout` and
`actions/setup-node` v4.4.0), because the deploy key shares their job. Let
Dependabot or Renovate update the SHAs. The CLI is
pinned to an exact version (`@teachfluence/cli@0.4.0`), because the job hands
it your deploy key: a new release runs only after you change the version.

If the GitHub app is also connected to the same repository, every push creates
two versions. Use one or the other.

## Bringing the live version into the repository

A version published from Claude or the admin panel is not in your repository.
Bring it in before the next deploy:

```bash
teachfluence site pull 166 --org acme --folder site
teachfluence site pull live --org acme
```

`site pull` creates the branch `teachfluence/site-v166`, one commit on top of
your current one. It does not touch your current branch or your files, and it
pushes nothing. The version is compared with the newest version below it that
your repository already has:

- What only the site changed, restored or deleted comes in. What only you
  changed stays, and so do files no version ever held.
- If the site was rolled back past a version you pulled, the pull undoes that
  version in your files too, and names it as `undoneVersion` in the record file.
- A file both changed holds the version from the site, and the command lists it.
  Combine those files first. Until you set `lastPulledVersion` yourself, a
  deploy from there stops.
- When no such version is known, the folder is replaced and the command says so:
  read the difference closely.

If several versions are live, name the address: `site pull live --route /docs`.
The folder has to be inside the repository; a repository that is the site as a
whole cannot use `site pull` or `site sync` yet.

The folder and the version are recorded in `teachfluence-site.json` at the root
of the repository, so `--folder` is needed only once. Commit that file. It also
holds the id of the organization: version numbers of one organization mean
nothing in another, so a deploy to a second organization does not use the
recorded version.

When a source was stored from that same folder and your key may manage the site,
the branch holds that source. Otherwise it holds the published files, and the
command says which. `--source` takes the stored source even if it was made from
another folder. If your repository builds the site from other files, carry
the change over to those files, then set `"lastPulledFrom"` to `"SOURCE"` in the
record file. Until then `deploy` does not count the version as included.

### Combining two versions without git

```bash
teachfluence site merge 167 --org acme
teachfluence site merge 167 --org acme --take-live index.html --take-mine site.json
```

`site merge` makes a new draft that holds v167 and the live changes it lacks. A
file only one of them changed is taken as it is. A file both changed, one that a
side deleted, and any difference in `site.json` are listed, and nothing is
created until you name a side for each. The draft is checked but not published.

A site that a build produces is refused, because its published files are not what
people edit. Pull the version, combine the source in git, build and deploy.

### Automatically, as a pull request

[`templates/github-actions/teachfluence-sync.yml`](templates/github-actions/teachfluence-sync.yml)
runs `site sync` every 15 minutes, on every push to `main`, and by hand.

1. Create a **secret** key with only the **Read the published site** scope and
   add it as the repository secret `TEACHFLUENCE_READ_KEY`. It cannot publish,
   and it cannot download a version that was never published.
2. Commit `teachfluence-site.json` with the folder the site lives in:
   `{ "folder": "site" }`.
3. On GitHub, open Settings, Actions, General and turn on "Allow GitHub Actions
   to create and approve pull requests". Without it the workflow pushes the
   branch and says in its log what to turn on.
4. Commit the workflow as `.github/workflows/teachfluence-sync.yml`.

It always brings the published files. When a source is stored too, the pull
request says so; bring it in with `site pull`.

It keeps one pull request open, from the branch `teachfluence/site-live`. A new
publish or a rollback updates it, and it closes once the repository contains
what is live. It never merges. If you commit to that branch, the workflow
leaves it alone and adds a comment. If you close the pull request, that version
is not offered again. Files changed on both sides are listed in the pull
request. Drafts are never brought in.

When the organization has a version live at more than one address, add the one
this repository serves to the command: `site sync --org acme --route /docs`.

GitHub does not start other workflows for a pull request opened this way, so
run your own checks by hand or push a commit to the branch.

## Version history and comparing versions

```bash
teachfluence site history --org acme [--limit 20] [--json]
teachfluence site diff 6 7 --org acme [--json]
```

`site history` prints one line per deployed version, newest first: its number,
its state (`live`, `draft`, `checking`, `check failed`, …), when it was created
(UTC), who made it, and what changed from the version before it. Who made it
reads as a team member's name, `former member`, `API key <name>`,
`MCP <client>` or `GitHub <sha>`, and `—` when nothing was recorded. The change
summary is written by the server, in Turkish; `summary pending` means the
version's file list is not recorded yet.

`site diff <a> <b>` prints the summary, the counts and every file that differs
from `<a>` to `<b>`: `+` added, `-` removed, `~` changed, with the size before
and after. `<a>` and `<b>` are version numbers (`7` or `v7`) or version ids. A
comparison the server cannot make yet is said plainly and exits `0`.

Both read `TEACHFLUENCE_SECRET_KEY`; the key needs permission to view the site.
A key without it sees no versions rather than an error.

## Shadowing

A route that would hide pages you already publish is refused, with a report of
what it would hide. `--force` accepts that deliberately.

`--allow-project-root` is separate from `--force` on purpose. Overloading one
flag meant the project-root refusal — whose own message tells you to re-run
with `--force` — also suppressed the shadow report. Two risks, two
confirmations.

`--take-over-site` is separate for the same reason, and it matters most there.
A whole-site claim hides more pages than any other, so it is the one claim
whose report you most need to read — and requiring `--force` to make the claim
at all would have meant that report never printed.

## License

MIT. Use of the Teachfluence API is governed separately by the terms attached
to your API keys.
