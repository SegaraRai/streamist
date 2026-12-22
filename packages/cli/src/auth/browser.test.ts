import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";

import { expect, it, vi } from "vite-plus/test";

import { offerLink } from "./browser.ts";

const url = "https://streamist.example/oauth/authorize?a=1&b=2";

function terminal({ tty = true, env = {} }: { tty?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: tty });
  const output = Object.assign(new PassThrough({ encoding: "utf8" }), { isTTY: tty });
  let text = "";
  output.on("data", (chunk: string) => {
    text += chunk;
  });
  const launch = vi.fn(async (_url: string) => {});
  return { input, output, env, launch, text: () => text };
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

it.each([
  ["without a terminal", { tty: false }],
  ["over SSH", { env: { SSH_CONNECTION: "192.0.2.1 1 192.0.2.2 22" } }],
])("only prints the link %s", async (_name, options) => {
  const io = terminal(options);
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

it("asks to open the link by hand when no browser starts", async () => {
  const io = terminal();
  io.launch.mockRejectedValue(new Error("no browser"));
  offerLink(url, new AbortController().signal, io);
  io.input.write("\n");
  await vi.waitFor(() => expect(io.text()).toContain("Could not open a browser"));
});
