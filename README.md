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

- **Home**: the connection, the key's spending and remaining limit.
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

`mobius.json` lists the recommended models (at most 32), and those are what
the Möbius model picker offers. The Models page can also add any tool-capable
OpenRouter model, remove models and pick the default, but those controls appear
only when the manifest declares `model_provider.chosen_models`, which public
Möbius does not support yet; without it the Models and Rankings pages only
browse. Choosing models will move to Möbius's runtime model support
(mobius-os/mobius#2594) once that lands.

## Known limits

- OpenRouter's Responses API is stateless and still labelled beta; it rejects
  `store: true` and `previous_response_id`, which Möbius's engine does not send.
- Free (`:free`) models come and go on OpenRouter. A recommended model that
  OpenRouter withdraws stays in the picker until the app is updated.
- Möbius records no cost for app-provided models.

## Licence

MIT. The OpenRouter name and logo belong to OpenRouter, Inc. and are used
here only to identify the service.
