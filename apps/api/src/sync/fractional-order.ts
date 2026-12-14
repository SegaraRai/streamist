import { fraciBinary, type FractionalIndexOf } from "fraci";

const ordering = fraciBinary({
  brand: "streamist.order",
  maxLength: 50,
});

export type OrderPosition = FractionalIndexOf<typeof ordering>;

function generated<T>(result: IteratorResult<T>): T {
  if (result.done || result.value === undefined) {
    throw new Error("Fractional position generation failed");
  }
  return result.value;
}

export function generateOrderPosition(
  lower: OrderPosition | null,
  upper: OrderPosition | null,
  skip = 0,
): OrderPosition {
  return generated(ordering.generateKeyBetween(lower, upper, skip).next());
}

export function generateOrderPositions(count: number): OrderPosition[] {
  if (count === 0) {
    return [];
  }
  return generated(ordering.generateNKeysBetween(null, null, count).next());
}
