/**
 * What the stall sells, and where each topping goes on the crepe.
 *
 * Every topping has its own ring, so one portion looks arranged and all six
 * together make a single rosette: strawberries round the outside with their tips
 * out, cream in the middle. Positions are fractions of the crepe's own radius, so
 * the arrangement fits whatever size of crepe the visitor managed to make.
 */

export type ToppingId = "strawberry" | "banana" | "blueberry" | "mango" | "cream" | "threads";
export type SauceId = "chocolate" | "milk" | "berry";

export interface Topping {
  id: ToppingId;
  name: string;
  price: number;
  /** how far above the crepe a piece's origin sits when lying on it */
  rest: number;
  /** half the width of a piece, for the shade it casts and for drops */
  reach: number;
  roughness: number;
}

export interface Sauce {
  id: SauceId;
  /** the channel in the griddle's sauce field */
  channel: number;
  name: string;
  price: number;
  body: string;
  cap: string;
}

export const BASE_PRICE = 45;
/** Off the bill for raking it by hand. */
export const BY_HAND_DISCOUNT = 5;

export const TOPPINGS: readonly Topping[] = [
  { id: "strawberry", name: "สตรอว์เบอร์รี", price: 25, rest: 0.013, reach: 0.078, roughness: 0.3 },
  { id: "banana", name: "กล้วยหอม", price: 15, rest: 0.014, reach: 0.09, roughness: 0.42 },
  { id: "blueberry", name: "บลูเบอร์รี", price: 25, rest: 0.034, reach: 0.034, roughness: 0.45 },
  { id: "mango", name: "มะม่วงสุก", price: 20, rest: 0.04, reach: 0.046, roughness: 0.26 },
  { id: "cream", name: "วิปครีม", price: 10, rest: 0.002, reach: 0.09, roughness: 0.5 },
  { id: "threads", name: "ฝอยทอง", price: 20, rest: 0.002, reach: 0.1, roughness: 0.32 },
];

export const SAUCES: readonly Sauce[] = [
  { id: "chocolate", channel: 0, name: "ช็อกโกแลต", price: 5, body: "#2f1408", cap: "#231008" },
  { id: "milk", channel: 1, name: "นมข้น", price: 5, body: "#f0e4c8", cap: "#fff6e2" },
  { id: "berry", channel: 2, name: "ซอสสตรอว์เบอร์รี", price: 5, body: "#a50f1b", cap: "#d11c26" },
];

export const TOPPING_BY_ID = Object.fromEntries(TOPPINGS.map((t) => [t.id, t])) as Record<ToppingId, Topping>;
export const SAUCE_BY_ID = Object.fromEntries(SAUCES.map((s) => [s.id, s])) as Record<SauceId, Sauce>;

export interface Slot {
  /** around the crepe's middle, as fractions of its radius */
  x: number;
  y: number;
  /** turned about the vertical */
  spin: number;
  scale: number;
  /** added to the topping's rest height, so overlapping rings do not intersect */
  raise: number;
  /** a lean, as a tilt towards x and y, so overlapped slices shingle */
  leanX: number;
  leanY: number;
}

function ring(count: number, radius: number, start: number, build: (angle: number, index: number) => Partial<Slot>): Slot[] {
  const slots: Slot[] = [];
  for (let i = 0; i < count; i++) {
    const angle = start + (i / count) * Math.PI * 2;
    slots.push({
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      spin: 0,
      scale: 1,
      raise: 0,
      leanX: 0,
      leanY: 0,
      ...build(angle, i),
    });
  }
  return slots;
}

/** The place of every piece of one portion. */
export function portionSlots(id: ToppingId): Slot[] {
  switch (id) {
    case "strawberry":
      // The mesh's tip points along -Y, so this turns each tip outwards.
      return ring(13, 0.76, 0.12, (angle) => ({ spin: angle + Math.PI / 2 }));
    case "banana":
      return ring(9, 0.42, 0.3, (angle, i) => ({
        spin: i * 1.3,
        // Shingled: each slice rests its leading edge on the next.
        leanX: -Math.sin(angle) * 0.2,
        leanY: Math.cos(angle) * 0.2,
        raise: 0.012,
      }));
    case "blueberry":
      return [
        ...ring(13, 0.6, 0.12 + Math.PI / 13, (_angle, i) => ({ spin: i * 2.1, scale: 0.92 + (i % 3) * 0.06, raise: 0.006 })),
        ...ring(6, 0.2, 0.5, (_angle, i) => ({ spin: i * 1.7, raise: 0.02 })),
      ];
    case "mango":
      return ring(10, 0.27, 0.05, (angle, i) => ({ spin: angle + i * 0.4, raise: 0.016, leanX: 0.1, leanY: i % 2 === 0 ? 0.08 : -0.08 }));
    case "cream":
      return [
        { x: 0, y: 0, spin: 0, scale: 1.08, raise: 0.036, leanX: 0, leanY: 0 },
        ...ring(5, 0.14, 0.2, (_angle, i) => ({ spin: i * 1.1, scale: 0.56, raise: 0.03 })),
      ];
    case "threads":
      return ring(6, 0.55, 0.6, (_angle, i) => ({ spin: i * 1.4, scale: 0.84, raise: 0.004 }));
  }
}

/** The order the toppings rise out of the finished cone: the wall's first, cream last. */
export const BOUQUET_ORDER: readonly ToppingId[] = ["strawberry", "banana", "threads", "blueberry", "mango", "cream"];
