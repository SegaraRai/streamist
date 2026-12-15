// End-to-end smoke test of a transcoder image: `vp run test:transcoder-smoke IMAGE`.
//
// Runs the container on the host network, serves generated inputs and accepts uploads from a
// local signed-URL stand-in, and checks the audio and image outputs of real jobs.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import zlib from "node:zlib";

const image = process.argv[2];
if (!image) {
  throw new Error("Usage: vp run test:transcoder-smoke IMAGE");
}
const servicePort = 18_080;

function sineWav(seconds: number, sampleRate: number): Buffer {
  const frames = Math.floor(seconds * sampleRate);
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + frames * 4, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 4, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    const sample = Math.round(Math.sin((frame * 440 * 2 * Math.PI) / sampleRate) * 16_000);
    wav.writeInt16LE(sample, 44 + frame * 4);
    wav.writeInt16LE(sample, 46 + frame * 4);
  }
  return wav;
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

/** An 8-bit RGB PNG, red on the left half and blue on the right. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      rows.set(x < width / 2 ? [220, 40, 40] : [40, 40, 220], row + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

interface Upload {
  contentType: string | undefined;
  body: Buffer;
}

const inputs: Record<string, Buffer> = {
  "audio.wav": sineWav(2, 44_100),
  "cover.png": png(600, 400),
};
const uploads = new Map<string, Upload>();
const storage = http.createServer((request, response) => {
  const [, kind, name = ""] = (request.url ?? "").split("?")[0]?.split("/") ?? [];
  const input = inputs[name];
  if (request.method === "GET" && kind === "input" && input) {
    response.end(input);
    return;
  }
  if (request.method === "PUT" && kind === "output") {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      uploads.set(name, {
        contentType: request.headers["content-type"],
        body: Buffer.concat(chunks),
      });
      response.end();
    });
    return;
  }
  response.statusCode = 404;
  response.end();
});
await new Promise<void>((resolve) => storage.listen(0, "127.0.0.1", resolve));
const address = storage.address();
if (!address || typeof address === "string") {
  throw new Error("The storage server has no port");
}
const storageUrl = `http://127.0.0.1:${String(address.port)}`;

const docker = (...args: string[]): string =>
  execFileSync("docker", args, { encoding: "utf8" }).trim();
const container = docker(
  "run",
  "--detach",
  "--network",
  "host",
  "--env",
  `BIND_ADDR=127.0.0.1:${String(servicePort)}`,
  "--env",
  `HEALTHCHECK_URL=http://127.0.0.1:${String(servicePort)}/readyz`,
  "--env",
  "ALLOW_HTTP_LOCALHOST=true",
  image,
);

interface JobOutput {
  name: string;
  duration_ms: number;
  width: number;
  height: number;
  palette: { swatches: unknown[] };
}

interface JobResult {
  outputs: JobOutput[];
  discarded_outputs: string[];
}

async function job(jobId: string, input: string, operation: unknown): Promise<JobResult> {
  const response = await fetch(`http://127.0.0.1:${String(servicePort)}/v1/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      job_id: jobId,
      input: { url: `${storageUrl}/input/${input}?signature=smoke` },
      operation,
    }),
  });
  const body = (await response.json()) as JobResult;
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

const output = (id: string) => ({ url: `${storageUrl}/output/${id}?signature=smoke` });
const contains = (bytes: Buffer, text: string): boolean =>
  bytes.includes(Buffer.from(text, "latin1"));
const upload = (name: string): Upload => {
  const value = uploads.get(name);
  assert.ok(value, `${name} was not uploaded`);
  return value;
};

try {
  for (let attempt = 0; ; attempt += 1) {
    try {
      docker("exec", container, "streamist-transcoder", "healthcheck");
      break;
    } catch (error) {
      if (attempt === 30) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  // The image is distroless: no shell, and no media tools beside the binary.
  for (const path of ["/bin/sh", "/usr/bin/ffmpeg", "/usr/bin/vips"]) {
    assert.throws(
      () => execFileSync("docker", ["cp", `${container}:${path}`, "-"], { stdio: "ignore" }),
      `${path} exists in the image`,
    );
  }

  const audioOutputs = (prefix: string) => [
    {
      type: "audio",
      name: "whole",
      codec: "opus",
      bitrate_kbps: 96,
      output: output(`${prefix}-whole`),
    },
    ...[96, 192].map((bitrate) => ({
      type: "audio",
      name: `range-${String(bitrate)}`,
      codec: "opus",
      bitrate_kbps: bitrate,
      start_frame: 75,
      end_frame: 150,
      prepend_silence_frames: 15,
      append_silence_frames: 30,
      output: output(`${prefix}-range-${String(bitrate)}`),
    })),
  ];
  const first = await job("smoke-audio-1", "audio.wav", {
    type: "batch",
    outputs: audioOutputs("a"),
  });
  await job("smoke-audio-2", "audio.wav", { type: "batch", outputs: audioOutputs("b") });
  const durations = Object.fromEntries(first.outputs.map((item) => [item.name, item.duration_ms]));
  assert.ok(Math.abs((durations.whole ?? 0) - 2_000) <= 10, JSON.stringify(durations));
  assert.ok(Math.abs((durations["range-96"] ?? 0) - 1_600) <= 10, JSON.stringify(durations));
  assert.equal(durations["range-96"], durations["range-192"]);
  for (const name of ["whole", "range-96", "range-192"]) {
    const { contentType, body } = upload(`a-${name}`);
    assert.equal(contentType, "audio/webm; codecs=opus");
    assert.deepEqual([...body.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
    assert.ok(contains(body, "OpusHead"));
    for (const brand of ["FFmpeg", "Lavf", "Lavc", "libopus"]) {
      assert.ok(!contains(body, brand), `${name} names ${brand}`);
    }
    assert.ok(body.equals(upload(`b-${name}`).body), `${name} is not deterministic`);
  }

  const covers = await job("smoke-image", "cover.png", {
    type: "batch",
    outputs: [
      { type: "image", name: "w80", width: 80, output: output("w80") },
      { type: "image", name: "w1280", width: 1280, output: output("w1280") },
      {
        type: "image",
        name: "art-80",
        width: 80,
        source: "embedded_artwork",
        optional: true,
        output: output("art-80"),
      },
    ],
  });
  assert.deepEqual(
    covers.outputs.map((item) => [item.name, item.width, item.height]),
    [
      ["w80", 80, 53],
      ["w1280", 600, 400],
    ],
  );
  assert.deepEqual(covers.discarded_outputs, ["art-80"]);
  for (const item of covers.outputs) {
    const { contentType, body } = upload(item.name);
    assert.equal(contentType, "image/avif");
    assert.equal(body.subarray(4, 12).toString("latin1"), "ftypavif");
    assert.ok(item.palette.swatches.length > 0);
    for (const brand of ["libaom", "libheif", "libvips"]) {
      assert.ok(!contains(body, brand), `${item.name} names ${brand}`);
    }
  }
  console.info("transcoder smoke test passed");
} catch (error) {
  // The container writes its errors to stderr, which `docker` above would not capture.
  execFileSync("docker", ["logs", container], { stdio: "inherit" });
  throw error;
} finally {
  docker("rm", "--force", container);
  storage.close();
}
