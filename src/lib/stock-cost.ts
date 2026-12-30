import { money, money4, num, moneyHalfUnit } from "./money.ts";

/** Company stock methods. Periodic all-purchases average is not a method. */
export type StockMethod = "FIFO" | "MOVING_AVERAGE";

export const STOCK_ENGINE = "stock-cost-1";

export type Layer = {
  id: string;
  qty: number;
  unitCost: number;
  value: number;
  date: string;
  seq: number;
};

export type CostEvent =
  | { kind: "in"; id: string; date: string; seq: number; qty: number; unitCost: number }
  | { kind: "out"; id: string; date: string; seq: number; qty: number }
  | { kind: "value"; id: string; date: string; seq: number; amount: number };

export type ReplayResult = {
  qty: number;
  value: number;
  cogs: number;
  average: number;
  layers: Layer[];
  issues: Array<{ id: string; qty: number; cost: number; provisional: boolean }>;
};

const EPS = 0.0000001;

export function isStockMethod(value: unknown): value is StockMethod {
  return value === "FIFO" || value === "MOVING_AVERAGE";
}

function sortEvents(events: CostEvent[]) {
  return [...events].sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq || a.id.localeCompare(b.id));
}

/** Issue from oldest remaining receipt. Shortage is disclosed, never clamped to zero. */
export function consumeFifo(layers: Layer[], qty: number): {
  layers: Layer[];
  cost: number;
  taken: Array<{ id: string; qty: number; unitCost: number; value: number }>;
  short: number;
  provisional: boolean;
} {
  let left = num(qty);
  let cost = 0;
  const taken: Array<{ id: string; qty: number; unitCost: number; value: number }> = [];
  const next = layers.map((layer) => ({ ...layer }));
  let lastUnit = 0;
  for (const layer of next) {
    if (left <= EPS) break;
    if (layer.qty <= EPS) continue;
    lastUnit = layer.unitCost;
    const take = Math.min(layer.qty, left);
    const exhaust = layer.qty - take <= EPS;
    const value = exhaust ? money(layer.value) : money(take * layer.unitCost);
    layer.qty = exhaust ? 0 : money4(layer.qty - take);
    layer.value = exhaust ? 0 : money(layer.value - value);
    taken.push({ id: layer.id, qty: money4(take), unitCost: layer.unitCost, value });
    cost = money(cost + value);
    left = money4(left - take);
  }
  let provisional = false;
  if (left > EPS) {
    provisional = true;
    if (lastUnit > 0) {
      const extra = money(left * lastUnit);
      cost = money(cost + extra);
      taken.push({ id: "", qty: money4(left), unitCost: lastUnit, value: extra });
    }
  }
  return {
    layers: next.filter((layer) => layer.qty > EPS || layer.value > moneyHalfUnit()),
    cost: money(cost),
    taken,
    short: left > EPS ? money4(left) : 0,
    provisional,
  };
}

export function receiveAverage(qty: number, value: number, inQty: number, unitCost: number) {
  const q = money4(num(qty) + num(inQty));
  const v = money(num(value) + money(num(inQty) * num(unitCost)));
  return { qty: q, value: v, average: q > EPS ? money4(v / q) : 0 };
}

export function issueAverage(qty: number, value: number, outQty: number) {
  const have = num(qty);
  const held = money(value);
  const want = num(outQty);
  if (want <= EPS) return { qty: have, value: held, cost: 0, provisional: false };
  if (have <= EPS) return { qty: money4(have - want), value: held, cost: 0, provisional: true };
  const average = held / have;
  const known = Math.min(have, want);
  const cost = money(known * average);
  const short = want - known;
  let extra = 0;
  let provisional = false;
  if (short > EPS) {
    provisional = true;
    extra = money(short * average);
  }
  const nextQty = money4(have - want);
  const nextValue = money(held - cost);
  return { qty: nextQty, value: nextValue < 0 ? 0 : nextValue, cost: money(cost + extra), provisional };
}

/** Spread a carrying-value change across remaining layers. Quantity is not changed. */
export function applyLayerValue(layers: Layer[], amount: number): { ok: true; layers: Layer[] } | { ok: false; error: string } {
  const next = layers.map((layer) => ({ ...layer }));
  const live = next.filter((layer) => layer.qty > EPS);
  const delta = money(amount);
  if (!live.length) {
    if (Math.abs(delta) <= moneyHalfUnit()) return { ok: true, layers: next };
    return { ok: false, error: "There is no remaining stock layer for a value change. Quantity was not changed." };
  }
  const total = money(live.reduce((sum, layer) => sum + layer.value, 0));
  if (total + delta < -moneyHalfUnit()) return { ok: false, error: "That value would make the stock value negative. Nothing was posted." };
  if (total <= moneyHalfUnit()) {
    const target = live[live.length - 1];
    target.value = money(Math.max(0, target.value + delta));
    target.unitCost = target.qty > EPS ? money4(target.value / target.qty) : 0;
    return { ok: true, layers: next };
  }
  let left = delta;
  live.forEach((layer, index) => {
    const share = index === live.length - 1 ? left : money(delta * (layer.value / total));
    left = money(left - share);
    layer.value = money(layer.value + share);
    if (layer.value < 0 && layer.value > -moneyHalfUnit()) layer.value = 0;
    layer.unitCost = layer.qty > EPS ? money4(Math.max(0, layer.value) / layer.qty) : 0;
  });
  if (live.some((layer) => layer.value < -moneyHalfUnit())) {
    return { ok: false, error: "That value would make a stock layer negative. Nothing was posted." };
  }
  return { ok: true, layers: next };
}

export function replayStock(method: StockMethod, events: CostEvent[]): ReplayResult {
  let qty = 0;
  let value = 0;
  let cogs = 0;
  let layers: Layer[] = [];
  const issues: ReplayResult["issues"] = [];
  for (const event of sortEvents(events)) {
    if (event.kind === "value") {
      if (method === "FIFO") {
        const applied = applyLayerValue(layers, event.amount);
        if (applied.ok) layers = applied.layers;
        qty = money4(layers.reduce((sum, layer) => sum + layer.qty, 0));
        value = money(layers.reduce((sum, layer) => sum + layer.value, 0));
      } else if (qty > EPS) {
        value = money(value + event.amount);
        if (value < 0) value = 0;
      }
      continue;
    }
    if (event.kind === "in") {
      if (event.qty <= EPS) continue;
      const lineValue = money(event.qty * event.unitCost);
      if (method === "FIFO") {
        layers.push({
          id: event.id,
          qty: money4(event.qty),
          unitCost: money4(event.unitCost),
          value: lineValue,
          date: event.date,
          seq: event.seq,
        });
        qty = money4(qty + event.qty);
        value = money(value + lineValue);
      } else {
        const next = receiveAverage(qty, value, event.qty, event.unitCost);
        qty = next.qty;
        value = next.value;
      }
      continue;
    }
    if (event.qty <= EPS) continue;
    if (method === "FIFO") {
      const used = consumeFifo(layers, event.qty);
      layers = used.layers;
      qty = money4(layers.reduce((sum, layer) => sum + layer.qty, 0));
      value = money(layers.reduce((sum, layer) => sum + layer.value, 0));
      cogs = money(cogs + used.cost);
      issues.push({ id: event.id, qty: event.qty, cost: used.cost, provisional: used.provisional });
    } else {
      const used = issueAverage(qty, value, event.qty);
      qty = used.qty;
      value = used.value;
      cogs = money(cogs + used.cost);
      issues.push({ id: event.id, qty: event.qty, cost: used.cost, provisional: used.provisional });
    }
  }
  const onHand = qty > EPS ? qty : 0;
  return {
    qty: onHand,
    value: onHand > EPS ? value : 0,
    cogs,
    average: onHand > EPS ? money4(value / onHand) : 0,
    layers,
    issues,
  };
}

export type MovingAverageStep = {
  day: string;
  seq: number;
  id: string;
  label: string;
  event: CostEvent;
};

/** One pass per item. Earlier days still set the average; days after `to` are not applied. */
export function walkMovingAverage(
  steps: readonly MovingAverageStep[],
  from: string,
  to: string,
): Array<{ day: string; label: string; qty: number; average: number }> {
  const ordered = [...steps].sort((a, b) => a.day.localeCompare(b.day) || a.seq - b.seq || a.id.localeCompare(b.id));
  let qty = 0;
  let value = 0;
  const rows: Array<{ day: string; label: string; qty: number; average: number }> = [];
  for (const step of ordered) {
    if (step.day > to) break;
    const event = step.event;
    if (event.kind === "value") {
      if (qty > EPS) {
        value = money(value + event.amount);
        if (value < 0) value = 0;
      }
    } else if (event.kind === "in") {
      if (event.qty > EPS) {
        const next = receiveAverage(qty, value, event.qty, event.unitCost);
        qty = next.qty;
        value = next.value;
      }
    } else if (event.qty > EPS) {
      const used = issueAverage(qty, value, event.qty);
      qty = used.qty;
      value = used.value;
    }
    if (step.day < from) continue;
    const onHand = qty > EPS ? qty : 0;
    rows.push({
      day: step.day,
      label: step.label,
      qty: onHand,
      average: onHand > EPS ? money4(value / onHand) : 0,
    });
  }
  return rows;
}

/** Spread a document discount across stock lines. Recoverable VAT is not part of amount. */
export function allocateStockCosts(
  lines: Array<{ qty: number; amount: number; stock: boolean }>,
  discount: number,
): number[] {
  const stockAt = lines
    .map((line, index) => (line.stock && line.qty > EPS && line.amount > 0 ? index : -1))
    .filter((index) => index >= 0);
  const base = money(stockAt.reduce((sum, index) => sum + lines[index].amount, 0));
  const disc = Math.min(money(discount), base);
  if (disc <= moneyHalfUnit() || base <= moneyHalfUnit()) {
    return lines.map((line) => (line.stock && line.qty > EPS ? money4(line.amount / line.qty) : 0));
  }
  let left = disc;
  const shares = new Map<number, number>();
  stockAt.forEach((index, position) => {
    const last = position === stockAt.length - 1;
    const share = last ? left : money((disc * lines[index].amount) / base);
    if (!last) left = money(left - share);
    shares.set(index, share);
  });
  return lines.map((line, index) => {
    if (!line.stock || line.qty <= EPS) return 0;
    const net = money(line.amount - (shares.get(index) || 0));
    return money4(net / line.qty);
  });
}

export function issuedUnitCost(outs: Array<{ qty: number; unitCost: number }>, fallback: number) {
  const qty = outs.reduce((sum, row) => sum + num(row.qty), 0);
  if (qty <= EPS) return money4(fallback);
  const value = outs.reduce((sum, row) => sum + num(row.qty) * num(row.unitCost), 0);
  return money4(value / qty);
}
