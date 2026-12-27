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
 * Prints the sign-in URL and, when attached to an interactive terminal, opens it on Enter.
 * Returns immediately so the user can also open the URL manually; `signal` cancels the prompt
 * once sign-in finishes.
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
 * Returns whether the current session is an interactive terminal over SSH. In that case the user's
 * browser runs on a remote host and cannot reach the local loopback callback. Without a TTY the
 * user cannot paste a code, and a script may still reach loopback via port forwarding.
 */
export function browserIsElsewhere(
  env: NodeJS.ProcessEnv = process.env,
  input: Terminal["input"] = process.stdin,
): boolean {
  return Boolean(input.isTTY && (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY));
}

/** Prints the sign-in URL and reads the authorization code displayed after approval. */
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
