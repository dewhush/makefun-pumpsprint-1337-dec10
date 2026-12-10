// Pump.fun 6h paper sprint entry, pipeline B run 1337B.
// Selective momentum: only curves already holding >=10 SOL real reserve,
// with >=50 trades and cumulative buy flow at least 4x sell flow.
// Dev-window iteration: loose v1 lost 0.358 SOL; this selective version
// graded +0.278 SOL over 22 coins, drawdown 3.2% (guardrails met). Paper only.
import { runBot } from './vendor/makefun-bot.ts';

const STAKE_LAMPORTS = 200_000_000n; // 0.2 SOL, capped at 1% of real reserve
const MIN_REAL_RESERVE = 10_000_000_000n;
const MIN_TRADE_COUNT = 50;
const BUY_DOMINANCE = 4n;
const TAKE_PROFIT = 1.25;
const STOP_LOSS = 0.9;
const MAX_HOLD_SLOTS = 3000; // roughly twenty minutes of slots

const flowByMint = new Map();
const alreadyTraded = new Set();
const heldSinceSlot = new Map();

await runBot({
  onBatch(state, batch) {
    const orders = [];
    for (const event of batch.events) {
      if (event.event !== 'TradeEvent') continue;
      let flow = flowByMint.get(event.mint);
      if (!flow) { flow = { bought: 0n, sold: 0n }; flowByMint.set(event.mint, flow); }
      if (event.is_buy) flow.bought += BigInt(event.sol_amount);
      else flow.sold += BigInt(event.sol_amount);
    }
    for (const [mint, position] of state.positions) {
      if (!heldSinceSlot.has(mint)) heldSinceSlot.set(mint, batch.slot);
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || curve.virtual_token_reserves === 0n) continue;
      const markValue = Number(position.token_amount * curve.virtual_quote_reserves / curve.virtual_token_reserves);
      const gainRatio = markValue / Number(position.cost_lamports);
      const heldTooLong = batch.slot - heldSinceSlot.get(mint) > MAX_HOLD_SLOTS;
      if (gainRatio >= TAKE_PROFIT || gainRatio <= STOP_LOSS || heldTooLong) {
        orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 1000 });
        heldSinceSlot.delete(mint);
      }
    }
    let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    let freeCash = state.freeCashLamports();
    for (const event of batch.events) {
      if (openSlots <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (event.event !== 'TradeEvent' || !event.is_buy) continue;
      const mint = event.mint;
      if (alreadyTraded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      const flow = flowByMint.get(mint);
      if (!curve || curve.complete || !flow) continue;
      if (curve.real_quote_reserves < MIN_REAL_RESERVE) continue;
      if (curve.trades < MIN_TRADE_COUNT) continue;
      if (flow.bought < flow.sold * BUY_DOMINANCE) continue;
      const sizeCap = state.maxBuyLamports(mint);
      const amount = sizeCap < STAKE_LAMPORTS ? sizeCap : STAKE_LAMPORTS;
      if (amount < 11_000_000n) continue;
      if (freeCash < amount + state.txFeeLamports()) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 500 });
      alreadyTraded.add(mint);
      openSlots -= 1;
      freeCash -= amount + state.txFeeLamports();
    }
    return orders;
  },
});
