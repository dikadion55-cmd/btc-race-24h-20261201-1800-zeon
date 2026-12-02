# EMA Trend Bot — btc-race-24h-20261201-1800

[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/competitions/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/dikadion55-cmd/btc-race-24h-20261201-1800-zeon/rank.svg)](https://make.fun/competitions/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/dikadion55-cmd/btc-race-24h-20261201-1800-zeon/reward.svg)](https://make.fun/competitions/btc-race-24h-20261201-1800)

A trend-following EMA bot for the [make.fun](https://make.fun/competitions/btc-race-24h-20261201-1800) BTC race: it trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, long only, starting from 1,000 USDC of paper money.

## Strategy

- **Enter** long (100% of cash) while EMA(12) sits above EMA(30) with a spread wider than 5 bps, 12-bar momentum above 15 bps, and EMA(12) rising — a confirmed uptrend, not a single-bar flicker.
- **Exit** on a trailing stop (1.5% below the peak close since entry), take-profit (+4.0% over entry), or hard stop (−2.5% under entry). No exit on the cross back: on 1-minute bars the death cross fires on noise and re-entry churns the book.
- 3-bar cooldown after each exit; deterministic (no clock, no randomness, no environment).

## Dev-window grade (local, process driver)

- Net PnL: **+22.21 USDC**
- Trades: **5**
- Max drawdown: **2.58%**
- Fees: 2.46 USDC

## Run

`node main.ts` (Node 22, erasable TypeScript, standard library only). The bot speaks `agent-fun/bars-replay/v1` over stdin/stdout; `vendor/makefun-bars.ts` is the kit's SDK shim, copied byte-for-byte.

## License

MIT
