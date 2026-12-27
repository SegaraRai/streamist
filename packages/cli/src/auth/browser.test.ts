import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";

import { expect, it, vi } from "vite-plus/test";

import { askForCode, browserIsElsewhere, offerLink } from "./browser.ts";

const url = "https://streamist.example/oauth/authorize?a=1&b=2";

function terminal({ tty = true } = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: tty });
  const output = Object.assign(new PassThrough({ encoding: "utf8" }), { isTTY: tty });
  let text = "";
  output.on("data", (chunk: string) => {
    text += chunk;
  });
  const launch = vi.fn(async (_url: string) => {});
  return { input, output, launch, text: () => text };
}

it("opens the link once when Enter is pressed", async () => {
  const io = terminal();
  offerLink(url, new AbortController().signal, io);
  await tick();
  expect(io.text()).toContain(url);
  expect(io.text()).toContain("Press Enter");
  expect(io.launch).not.toHaveBeenCalled();
  io.input.write("\n\n");
  await vi.waitFor(() => expect(io.launch).toHaveBeenCalledExactlyOnceWith(url));
});

it("only prints the link without a terminal", async () => {
  const io = terminal({ tty: false });
  offerLink(url, new AbortController().signal, io);
  io.input.write("\n");
  await tick();
  expect(io.text()).toContain(url);
  expect(io.text()).not.toContain("Press Enter");
  expect(io.launch).not.toHaveBeenCalled();
});

it("stops reading when the sign-in ends without Enter", async () => {
  const io = terminal();
  const done = new AbortController();
  offerLink(url, done.signal, io);
  done.abort();
  expect(io.input.isPaused()).toBe(true);
  io.input.write("\n");
  await tick();
  expect(io.launch).not.toHaveBeenCalled();
});

it("prompts to open the link manually when no browser starts", async () => {
  const io = terminal();
  io.launch.mockRejectedValue(new Error("no browser"));
  offerLink(url, new AbortController().signal, io);
  io.input.write("\n");
  await vi.waitFor(() => expect(io.text()).toContain("Could not open a browser"));
});

it("requests a verification code only in an interactive SSH session", () => {
  const ssh = { SSH_CONNECTION: "192.0.2.1 1 192.0.2.2 22" };
  expect(browserIsElsewhere(ssh, terminal().input)).toBe(true);
  expect(browserIsElsewhere({}, terminal().input)).toBe(false);
  // Such as a script that reaches the loopback address through a forwarded port.
  expect(browserIsElsewhere(ssh, terminal({ tty: false }).input)).toBe(false);
});

it("reads a pasted code and re-prompts on truncated input", async () => {
  const io = terminal();
  const code = "c".repeat(43);
  const asked = askForCode(url, io);
  io.input.write(`\n${code.slice(1)}\n  ${code} \n`);
  expect(await asked).toBe(code);
  expect(io.text()).toContain(url);
  expect(io.text()).toContain("not the whole code");
  expect(io.input.isPaused()).toBe(true);
});

it("fails when the input ends without a code", async () => {
  const io = terminal({ tty: false });
  const asked = askForCode(url, io);
  io.input.end();
  await expect(asked).rejects.toThrow("No code was given");
});
