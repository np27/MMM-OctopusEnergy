# MMM-OctopusEnergy

Live Octopus Energy usage and cost for [MagicMirror²](https://magicmirror.builders/),
designed as a dashboard card in the same style as
[MMM-Fantasy-Premier-League](https://github.com/np27/MMM-Fantasy-Premier-League),
[MMM-Hive](https://github.com/np27/MMM-Hive) and
[MMM-Traffic](https://github.com/np27/MMM-Traffic).

It reads the near-live telemetry from your **Octopus Home Mini**, so the card
shows what the house is using right now rather than yesterday's half-hourly
history.

## What it shows

- Live demand in **W** or **kW**, with a load bar
- Cost per hour at the current rate
- Today's energy and cost, including the standing charge
- Base load, with an estimated annual cost
- Today's peak demand and when it happened
- A 60-minute sparkline
- Home Mini freshness, with a muted "last reading" state if it goes offline

It does **not** show tariff rates, gas, or per-appliance breakdowns. Live gas
is not available from the Home Mini. Export is shown when the meter reports
negative demand; it is not a separate solar feed.

## Preview

The preview runs the real module code with mock data:

```bash
cd MMM-OctopusEnergy
npm run preview
```

Open <http://localhost:8778/>. It shows the normal card, the narrow `xsmall`
layout, high demand, solar export, an offline Home Mini, loading and error
states.

## Install

```bash
cd ~/MagicMirror/modules
git clone https://github.com/np27/MMM-OctopusEnergy.git
cd MMM-OctopusEnergy
cp config.example.json config.json
```

No `npm install` is needed. The helper uses Node's built-in `fetch` (Node 18+).

## Setup

### 1. Get an API key

In the Octopus account dashboard go to **Personal details → Developer
settings** (or **API access**) and create a key. It starts with `sk_live_`.

### 2. Put the key in `config.json`

Edit `MMM-OctopusEnergy/config.json`:

```json
{
  "apiKey": "sk_live_your_key_here",
  "accountNumber": "",
  "deviceId": "",
  "timezone": "Europe/London"
}
```

`config.json` is git-ignored and is read by `node_helper.js` on the server.
**Do not put the API key in `config.js`:** MagicMirror sends module options to
the browser, so a key there would be visible in the page's JavaScript. Keeping
it in `config.json` means the frontend never sees it.

MagicMirror serves the `modules` directory over HTTP, but that route is covered
by its `ipWhitelist`. Keep the mirror on a trusted network, or supply the key
through the environment instead (below) if other people can reach it.

You can also use environment variables instead:

```bash
OCTOPUS_API_KEY=sk_live_...
OCTOPUS_ACCOUNT_NUMBER=A-...
OCTOPUS_DEVICE_ID=12-34-5A-FF-FF-6B-C7-89
```

### 3. Find your account and device

```bash
npm run discover
```

This prints the account number, properties, MPANs and smart devices available
to the key. The electricity meter is the `ESME` device. You normally only need
the account number; the helper picks the import meter automatically. Add
`deviceId` if you have more than one meter and want to pin one.

### 4. Add the module to `config.js`

```js
{
  module: "MMM-OctopusEnergy",
  position: "bottom_left",
  config: {
    timezone: "Europe/London"
  }
}
```

Add `header: "Octopus Energy"` only if you want MagicMirror's own header above
the card. By default the card draws its own title; if a `header` is set, the
card title is hidden automatically.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `interval` | `60000` | Live refresh in ms. Do not go below 60 s; the API allows about 125 telemetry calls per hour. |
| `retryInterval` | `30000` | Retry delay after a failure. |
| `timezone` | `"Europe/London"` | Timezone used for "today", timestamps and the midnight boundary. |
| `staleAfter` | `600000` | Show the offline state when the last reading is older than this (ms). |
| `todayInterval` | `600000` | How often to refresh today's totals. |
| `tariffInterval` | `21600000` | How often to refresh the standing charge (6 hours). |
| `includeStandingCharge` | `true` | Add the daily standing charge to today's cost. |
| `standingChargePencePerDay` | `null` | Override the standing charge from the tariff. |
| `baseLoadWindow` | `60` | Minutes of live data used for the base-load estimate. |
| `title` | `"Octopus Energy"` | Card title. |
| `showTitle` | `"auto"` | `auto` hides the card title when a MagicMirror `header` is set. |
| `panel` | `true` | Draw the card background. Set `false` for a bare layout. |
| `showUpdated` | `true` | Show "12s ago" in the header. |
| `showChart` | `true` | Show the 60-minute sparkline. |
| `showFooter` | `true` | Show the Home Mini source line. |
| `lowPowerWatts` | `1000` | Below this, the hero uses W instead of kW. |
| `highPowerWatts` | `3000` | Amber "high" state. |
| `veryHighPowerWatts` | `5000` | Red "very high" state. |
| `meterMaxWatts` | `8000` | Full-scale value for the load bar. |
| `accountNumber` | `""` | Optional non-secret override. `config.json` wins. |
| `deviceId` | `""` | Optional non-secret override. `config.json` wins. |

The helper also reads `apiUrl` from `config.json` or `OCTOPUS_API_URL`, which is
useful if Octopus moves the GraphQL endpoint again.

## How the data is fetched

`node_helper.js` obtains a Kraken token from the Octopus GraphQL API and then:

- **Live:** one `smartMeterTelemetry` call per minute, grouped `ONE_MINUTE`,
  covering the last 65 minutes. That supplies the live demand, cost rate and
  sparkline.
- **Today:** one call every 10 minutes, grouped `HALF_HOURLY`, from local
  midnight. That supplies today's kWh, cost and peak.
- **Tariff:** one call every 6 hours for the current import agreement's
  standing charge.

At the defaults that is roughly **66 telemetry calls per hour**, below the
documented **125 per hour** limit. The limit is shared with the Octopus app, so
leave some headroom.

`costDeltaWithTax` is in pence and includes VAT; the standing charge is added
on top for the "Today cost" tile. `consumptionDelta` is in Wh.

## Notes and limits

- Home Mini telemetry is near-live, usually about a minute behind. It is not a
  true real-time CT clamp.
- The card uses the smart meter's `ESME` device ID, which is what
  `smartMeterTelemetry` expects. The Home Mini is the connectivity device that
  uploads it.
- Negative `demand` is treated as export. The same meter device records import
  and export, so no second device is needed.
- Today's peak is the highest half-hourly average demand, not an instantaneous
  sample.
- The base-load estimate is the 10th percentile of recent demand, multiplied by
  the recent effective unit rate and 8,760 hours. It is an indication, not a
  quotation.
- Gas is not shown. Live gas is not provided by the Home Mini.
- The default API endpoint is `https://api.oegb-kraken.energy/v1/graphql/`.
  Set `apiUrl` in `config.json` to override it.

## Troubleshooting

**"Octopus rejected the API key"**
Check `config.json` and that API access is enabled on the account. The key
starts with `sk_live_`. Regenerate it if necessary.

**"No Home Mini or smart import meter found"**
Run `npm run discover`. If the account has no `ESME` device, the Home Mini may
not be commissioned yet, or the API key belongs to a different account. Set
`accountNumber` explicitly in `config.json`.

**"Octopus data unavailable"**
Check the mirror's network connection and the Octopus API status. The card
keeps the last good reading on screen when a refresh fails.

**Card says OFFLINE**
The last reading is older than `staleAfter` (10 minutes by default). Check the
Home Mini's power and Wi-Fi. The card keeps showing the last reading with a
timestamp.

**Rate limited**
Raise `interval` above 60 s. Do not run several copies of the module against
the same account.

## Licence

MIT. © 2026 np27.
