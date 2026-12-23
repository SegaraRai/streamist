import { once } from "node:events";
import { createInterface } from "node:readline";

import open from "open";

interface Terminal {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
}

async function launchBrowser(url: string) {
  const child = await open(url);
  // The launcher reports a missing browser only through its exit code.
  if (child.exitCode === null && child.signalCode === null) {
    await once(child, "exit");
  }
  if (child.exitCode !== 0) {
    throw new Error("The browser did not open.");
  }
}

/**
 * Prints the sign-in link and, where someone is at a terminal, opens it when they press Enter.
 * Returns at once: the link may also be opened by hand, and `signal` ends the offer when the
 * sign-in is over.
 */
export function offerLink(
  url: string,
  signal: AbortSignal,
  {
    input = process.stdin,
    output = process.stderr,
    launch = launchBrowser,
  }: Partial<Terminal & { launch: (url: string) => Promise<void> }> = {},
) {
  output.write(`Open this link in your browser to sign in:\n${url}\n`);
  if (!input.isTTY || !output.isTTY || signal.aborted) {
    return;
  }
  output.write("\nPress Enter to open it now... ");
  // Without `terminal`, the terminal stays in its normal mode and Ctrl+C ends the process.
  const lines = createInterface({ input, terminal: false });
  const stop = () => lines.close();
  let entered = false;
  lines.once("line", () => {
    entered = true;
    lines.close();
    launch(url).catch(() => {
      if (!signal.aborted) {
        output.write("Could not open a browser. Open the link above yourself.\n");
      }
    });
  });
  lines.once("close", () => {
    signal.removeEventListener("abort", stop);
    if (!entered) {
      output.write("\n");
    }
  });
  signal.addEventListener("abort", stop, { once: true });
}

/**
 * Whether someone at a terminal reached this computer over SSH. Their browser runs elsewhere, so
 * it cannot return to a loopback address here. Without a terminal nobody could paste a code, and
 * the loopback address may still be reached through a forwarded port.
 */
export function browserIsElsewhere(
  env: NodeJS.ProcessEnv = process.env,
  input: Terminal["input"] = process.stdin,
): boolean {
  return Boolean(input.isTTY && (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY));
}

/** Prints the sign-in link and reads the code that its last page shows. */
export async function askForCode(
  url: string,
  { input = process.stdin, output = process.stderr }: Partial<Terminal> = {},
): Promise<string> {
  output.write(
    `Open this link in a browser on any computer to sign in:\n${url}\n\n` +
      "Paste the code shown after you approve: ",
  );
  const lines = createInterface({ input, terminal: false });
  try {
    for await (const line of lines) {
      const code = line.trim();
      if (/^[A-Za-z0-9_-]{43}$/u.test(code)) {
        return code;
      }
      output.write(
        code ? "That is not the whole code. Copy it again and paste it here: " : "Paste the code: ",
      );
    }
  } finally {
    lines.close();
  }
  output.write("\n");
  throw new Error("No code was given.");
}
