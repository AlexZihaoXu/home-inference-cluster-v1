// The body of a request to /v1, as bytes. It may come packed: a conversation is text that says many things again, and even
// pictures in base64 lose a quarter. Every limit is on what it is once unpacked, and holds while it's being unpacked.

import { type Transform } from "node:stream";
import { constants, createGunzip, createZstdDecompress } from "node:zlib";
import { ApiError } from "./errors.ts";

/** The ways a body can be packed. Each answer names them (RFC 7694), so that a program knows before it tries. */
export const ENCODINGS = "gzip, zstd";

const PIECE = 256 * 1024;
/** What a zstd body may make the reader keep of what came before (2^25 bytes): as much as a body can have. */
const ZSTD_WINDOW = 25;

function unpacker(req: Request): Transform | null {
  const how = (req.headers.get("content-encoding") ?? "").trim().toLowerCase();
  if (how === "" || how === "identity") return null;
  if (how === "gzip") return createGunzip({ chunkSize: PIECE });
  if (how === "zstd") return createZstdDecompress({ chunkSize: PIECE, params: { [constants.ZSTD_d_windowLogMax]: ZSTD_WINDOW } });
  throw new ApiError(415, "unsupported_encoding", `A body can be packed as one of ${ENCODINGS}, or not at all.`, "Content-Encoding");
}

/** `take` is told of each piece, and may throw. */
export async function readBody(req: Request, max: number, take: (bytes: number) => void): Promise<Buffer> {
  const tooLarge = () => new ApiError(413, "payload_too_large", `A request can be at most ${max / 1024 / 1024} MiB, unpacked and with its images.`);
  const z = unpacker(req);
  if (Number(req.headers.get("content-length") ?? "0") > max) throw tooLarge();
  if (!req.body) return Buffer.alloc(0);
  const pieces: Uint8Array[] = [];
  let size = 0;
  const add = (p: Uint8Array) => {
    if ((size += p.length) > max) throw tooLarge();
    take(p.length);
    pieces.push(p);
  };
  const from = req.body as unknown as AsyncIterable<Uint8Array>;
  if (!z) for await (const p of from) add(p);
  else {
    let gone: unknown;
    let go = () => {};
    z.on("drain", () => go()).on("close", () => go());
    void (async () => {
      try {
        for await (const p of from) {
          if (z.destroyed) return; // too large, or not what it says: the rest isn't read
          if (!z.write(p)) await new Promise<void>((then) => (go = then));
        }
        z.end();
      } catch (err) {
        gone = err; // the caller left, not a broken body
        z.destroy();
      }
    })();
    try {
      for await (const p of z) add(p as Uint8Array);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw gone ?? new ApiError(400, "invalid_encoding", "The body isn't what Content-Encoding says, or it isn't complete.", "Content-Encoding");
    } finally {
      z.destroy();
    }
    if (gone) throw gone;
  }
  return Buffer.concat(pieces, size);
}
