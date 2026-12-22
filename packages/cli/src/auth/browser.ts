import { once } from "node:events";
import { createInterface } from "node:readline";

import open from "open";

interface Terminal {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
  env: NodeJS.ProcessEnv;
  launch: (url: string) => Promise<void>;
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
 * Prints the sign-in link and, where someone is at a terminal on this computer, opens it when they
 * press Enter. Returns at once: the link may also be opened by hand, and `signal` ends the offer
 * when the sign-in is over.
 */
export function offerLink(
  url: string,
  signal: AbortSignal,
  {
    input = process.stdin,
    output = process.stderr,
    env = process.env,
    launch = launchBrowser,
  }: Partial<Terminal> = {},
) {
  output.write(`Open this link in your browser to sign in:\n${url}\n`);
  // Over SSH a browser would open on the remote computer, if at all.
  const remote = env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY;
  if (!input.isTTY || !output.isTTY || remote || signal.aborted) {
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
