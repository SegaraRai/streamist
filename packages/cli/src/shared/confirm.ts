import { createInterface } from "node:readline/promises";

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error("Confirmation needed; pass --yes in scripts.");
  }
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return /^y(?:es)?$/iu.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}
