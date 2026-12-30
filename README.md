# OpenRouter

> **This app has moved** to
> [alenbrkic-cod/app-openrouter](https://github.com/alenbrkic-cod/app-openrouter).
> This repository stays so existing installs can follow it there.

Adds [OpenRouter](https://openrouter.ai) as a model provider in Möbius. One
OpenRouter key gives chats, helpers and background work access to models from
OpenAI, Anthropic, Google, DeepSeek, Qwen, Moonshot, Z.ai, xAI, MiniMax,
Mistral, NVIDIA and more, right in the Möbius model picker.

## Install

Install it from the Möbius App Store, or paste this manifest address into
**Install from link**:

```
https://raw.githubusercontent.com/alenbrkic-cod/app-openrouter/main/mobius.json
```

Then open the app, press **Connect OpenRouter** and paste a key from
[OpenRouter's Keys page](https://openrouter.ai/settings/keys) into the Möbius
key card. A spending limit on the key is a good idea. You pay OpenRouter
directly; Möbius records no cost for these models.

## How it works

- `mobius.json` declares a `model_provider` on the **Responses** protocol with
  base URL `https://openrouter.ai/api/v1`. Möbius runs these models on the Codex
  engine and sends every request through its local model relay, which adds the
  key from the vault. Neither the app nor the agent process sees the key.
- The key is the vault key `openrouter`, sent as `Authorization: Bearer …`.
  The app asks for it on `POST openrouter.ai/api/v1/responses` (what the relay
  calls), `GET /api/v1/key` and `/api/v1/models` (spending and live prices on
  the app screen), and the two Data API rankings paths below.
- The app reads this provider's rows from Möbius's own model list
  (`GET /api/models`), so the model list is never duplicated in the UI.

## The app

A side menu (a segmented bar on narrow windows) has five pages:

- **Home**: the connection, and a progress bar of the key's spending against
  its limit (just the amount spent when the key has no limit), with when it was
  last read and a **Refresh** beside it, as in Möbius Settings. **Model
  settings** opens Möbius's own controls over the app
  (`window.mobius.modelControls`): which of your models the picker shows, and
  which one runs background tasks. The button stays when the key check fails or
  OpenRouter rejects the key, so background work can still be moved elsewhere.
  A Möbius without these controls keeps them in Settings, and the button stays
  hidden. The Usage card also shows the **credits left**, with a
  warning below $5; at zero only free models work, and below zero none do.
- **Activity** (`Dashboard.jsx`): spend, requests, tokens, cache hit rate and
  average price for the last 7 or 30 days against the period before, tokens per
  day by model, and the top models, keys and apps. OpenRouter's Analytics API
  (`POST /api/v1/analytics/query`) takes only a management key, so this part
  asks for a second vault key, `openrouter-activity`, that the app may send to
  that address and to `GET /api/v1/credits` (for the credits left on Home); a
  read-only management key is enough.
- **Models** (`Models.jsx`): works like openrouter.ai/models. One search box
  over name, maker and id covers **My models** (what the picker offers,
  Möbius's fallback first) and **More on OpenRouter** (the rest of the tool-capable
  catalogue). Both are tables with one line per model: maker mark
  (`Logos.jsx`), name, input and output price, context and release date (days
  ago within a month, months ago within a year, then the date), plus
  **speed** and **uptime** where the page is wide enough (the model's own
  screen always has them). Both are what a typical request gets: each provider
  counts by the requests it answered in the last 30 minutes. The
  column headings sort each table on its own, or a menu does on narrow windows
  (a third press returns My models to the picker's order), both tables fold away,
  and pressing a row opens that model's own screen: description, id, all its
  prices, context, inputs, reasoning levels and actions. Back returns to the
  same place in the list.
  **Filters** narrows
  More on OpenRouter by what a model reads, context size, input price,
  features and maker; beside it, a **Free** switch leaves only free models. A **shield** after a name is OpenRouter's privacy mark: green when at
  least one of the model's providers has zero data retention (no training on
  prompts, nothing kept), orange with an exclamation mark when prompts may be kept but
  at least one provider doesn't train on them, red with the same mark when
  prompts may be used for training. When the best providers keep prompts only to
  prevent abuse there is no shield, just the Privacy line. It says what is available, not which provider answers a chat;
  the model's Privacy line counts the providers and links to the OpenRouter
  setting that insists on them. This comes from OpenRouter's public
  `GET /api/v1/endpoints/zdr` and `GET /api/v1/models/<id>/endpoints`, read
  through Möbius's proxy without the key. Logging and training aren't in the
  documented API, so for models outside that list the app reads the feed behind
  OpenRouter's own model pages (`/api/frontend/v1/stats/endpoint`), only for
  models on screen, or for every such model when the **data retention**
  filter (three shields beside Filters; pressing the chosen one again clears it) is set to orange or red, or
  for every listed model when the list is sorted by speed or uptime. Speed comes
  from the same feed, uptime from `GET /api/v1/models/<id>/endpoints`; if that
  feed changes, speed and the orange and red shields disappear. When the list can't be read there are
  no shields and that filter is off. Only models that can call tools are listed, because
  Möbius chats need them, and not batch versions, which OpenRouter takes only as
  bulk jobs.
- **Rankings** (`Rankings.jsx`): mirrors openrouter.ai/rankings from
  OpenRouter's Data API with the same key: `GET /api/v1/datasets/rankings-daily`
  (top models by tokens over this week or month, compared with the period
  before, plus market share by maker) and `GET /api/v1/datasets/app-rankings`
  (top apps). Answers are cached for an hour because the Data API allows 500
  requests a day per account. Source attribution (CC BY 4.0) is shown under
  the rankings.
- **Rules** (`Rules.jsx`): what the key Möbius uses may do. First its own spending
  limit and when that starts over; then what applies to every key in its
  workspace: spending limits per day, week, month and in total (workspace
  budgets), privacy rules, and lists of allowed and blocked models and providers
  (the workspace's default guardrail). They only add to your account's own
  privacy settings. The page names the models in your Möbius picker that a rule
  stops. The app works with that one key: it doesn't make, list or delete others.

Rules (`manage.jsx`) uses a third vault key, `openrouter-manage`: a management
key with read/write access, which OpenRouter never lets run models. The app asks
for it only when you press **Connect management key**. It may be sent to
`/api/v1/keys` (to find the key Möbius uses and change its limit; not to create
or delete one), `/api/v1/workspaces/*` and `/api/v1/guardrails/*`, with the
methods listed in `MANAGE_REQUEST`. The page says whether that key covers the
whole account or one workspace. OpenRouter has no field for it, so the app lists
workspaces, which only a key for the whole account may do. Whether a key is
read-only shows only when a change is refused. A key limited to one workspace
can't change workspace limits, so Rules shows them as view-only, and a Custom
key shows only the parts it was given.

Around those pages: the app reopens on the page and model you were on. A request
for a key is answered in the page that asked, beside its instructions
(`KeySpot` in `KeySetup.jsx`); one still waiting shows there when you come back,
not over the app. `signal.js` tells Reflection that the app opened, which
kinds of changes went through and what failed.

## Choosing models

A fresh install starts with the three newest tool-capable models from
well-known makers (OpenAI, Anthropic, Google, DeepSeek, Qwen, Moonshot, Z.ai,
xAI, MiniMax, Mistral and NVIDIA), newest first. `mobius.json` lists
the three that were newest when this version was published, and the first time
the app loads OpenRouter's catalogue with a connected key, it saves the newest
three at that moment as your pick. Variants such as `:free` and `:batch` are
left out, so each pick is a distinct model.

After that the list is yours. The manifest declares
`model_provider.chosen_models: "chosen-models.json"`, so Möbius offers the
models saved in that file of the app's storage instead of the manifest's list.
The Models and Rankings pages add any tool-capable OpenRouter model (at most
32) and remove models, and the app never changes which models you picked by
itself. Möbius needs one of them to fall back to when OpenRouter is used
without a chosen model; that is the first under My models, and the next one
takes over if you remove it. Each change is made to the pick saved in Möbius and is
either saved at once or shown as failed; it is never queued for later. If your
saved list can't be read, nothing changes and the page says so.

### Effort levels

Each model offers the reasoning-effort levels OpenRouter lists for it in the
catalogue (`reasoning.supported_efforts`), lowest first: Claude Opus, for
example, goes from low to max. None (reasoning off) is left out for models that
reason: Möbius starts a model at medium, or at its lowest level when it has no
medium, so a model like DeepSeek's (none, low, high, max) would otherwise start
with reasoning off. A model that lists no levels keeps low, medium and high; one
that can't reason takes only none.

Each time the catalogue loads, the app brings the levels of your saved models
up to date, so models picked before a change get it too; when they already
match, nothing is written. The levels it saves always come from a catalogue read
made after reading your saved list, so a window that has been open for a while
never puts older levels back. Adding or removing a model leaves the
other models' saved details alone. Möbius picks medium as a model's starting level when
it has one, otherwise the lowest.

Möbius sets a whole list aside when another provider already offers one of its
models. If a change causes that, or Möbius can't confirm it uses the new list,
the app undoes the change and says so, unless another window has saved since.

The clash can also come after you saved: another app starts offering one of
your models. Möbius then offers the models in `mobius.json` instead, and no edit
of your saved list can succeed. When an edit runs into that, or into a damaged
saved file, the message offers **Start over**, which saves the list from
`mobius.json` as your pick; Möbius never refuses that one for a clash. It isn't
offered when only the model you just added clashes, because your list still works.

## Known limits

- Credits can't be bought here; the button opens OpenRouter.
- The low-credit warning shows only on Home. Möbius sends no notification for it.
- Rules covers one workspace, the one your Möbius key belongs to.
- OpenRouter's Responses API is stateless and still labelled beta; it rejects
  `store: true` and `previous_response_id`, which Möbius's engine does not send.
- Models come and go on OpenRouter. One it withdraws stays in your picker
  until you remove it.
- Möbius records no cost for app-provided models.

## Licence

MIT. The OpenRouter name and logo belong to OpenRouter, Inc. and are used
here only to identify the service.
