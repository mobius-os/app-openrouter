# OpenRouter

Adds [OpenRouter](https://openrouter.ai) as a model provider in Möbius. One
OpenRouter key gives chats, helpers and background work access to models from
OpenAI, Anthropic, Google, DeepSeek, Qwen, Moonshot, Z.ai, xAI, MiniMax,
Mistral, NVIDIA and more, right in the Möbius model picker.

## Install

Install it from the Möbius App Store, or paste this manifest address into
**Install from link**:

```
https://raw.githubusercontent.com/mobius-os/app-openrouter/main/mobius.json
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

A side menu (a segmented bar on narrow windows) has three pages:

- **Home**: the connection, and a progress bar of the key's spending against its
  limit (just the amount spent when the key has no limit). **Model settings**
  opens Möbius's own controls over the app (`window.mobius.modelControls`): which
  of your models the picker shows, and which one runs background tasks. The
  button stays when the key check fails or OpenRouter rejects the key, so
  background work can still be moved elsewhere. A Möbius without these controls
  keeps them in Settings, and the button stays hidden.
- **Models** (`Models.jsx`): works like openrouter.ai/models. One search box
  over name, maker and id covers **My models** (what the picker offers,
  default first) and **More on OpenRouter** (the rest of the tool-capable
  catalogue, sortable by newest, price, context or name). **Filters** narrows
  More on OpenRouter by what a model reads, context size, input price,
  features and maker. Only models that can call tools are listed, because
  Möbius chats need them.
- **Rankings** (`Rankings.jsx`): mirrors openrouter.ai/rankings from
  OpenRouter's Data API with the same key: `GET /api/v1/datasets/rankings-daily`
  (top models by tokens over this week or month, compared with the period
  before, plus market share by maker) and `GET /api/v1/datasets/app-rankings`
  (top apps). Answers are cached for an hour because the Data API allows 500
  requests a day per account. Source attribution (CC BY 4.0) is shown under
  the rankings.

## Choosing models

A fresh install starts with the three newest tool-capable models from
well-known makers (OpenAI, Anthropic, Google, DeepSeek, Qwen, Moonshot, Z.ai,
xAI, MiniMax, Mistral and NVIDIA), newest as the default. `mobius.json` lists
the three that were newest when this version was published, and the first time
the app loads OpenRouter's catalogue with a connected key, it saves the newest
three at that moment as your pick. Variants such as `:free` and `:batch` are
left out, so each pick is a distinct model.

After that the list is yours. The manifest declares
`model_provider.chosen_models: "chosen-models.json"`, so Möbius offers the
models saved in that file of the app's storage instead of the manifest's list.
The Models and Rankings pages add any tool-capable OpenRouter model (at most
32), remove models and pick the default, and the app never changes which
models you picked by itself. **Use the newest 3** on the Models page starts
over with the newest three at that moment. Each change is made to the pick saved in Möbius and is
either saved at once or shown as failed; it is never queued for later. If your
saved list can't be read, or no longer matches what you confirmed, nothing
changes and the page says so.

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
never puts older levels back. Adding, removing or changing the default leaves the
other models' saved details alone. Möbius picks medium as a model's starting level when
it has one, otherwise the lowest.

Möbius sets a whole list aside when another provider already offers one of its
models. If a change causes that, or Möbius can't confirm it uses the new list,
the app undoes the change and says so, unless another window has saved since. If
every change is undone, **Use the newest 3** starts over.

## Known limits

- OpenRouter's Responses API is stateless and still labelled beta; it rejects
  `store: true` and `previous_response_id`, which Möbius's engine does not send.
- Models come and go on OpenRouter. One it withdraws stays in your picker
  until you remove it.
- Möbius records no cost for app-provided models.

## Licence

MIT. The OpenRouter name and logo belong to OpenRouter, Inc. and are used
here only to identify the service.
