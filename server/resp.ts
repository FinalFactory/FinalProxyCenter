/** Minimal RESP2 codec for CLIProxyAPI's usage feed (AUTH, SUBSCRIBE, PING). */

export type RespValue =
  | { kind: 'simple'; value: string }
  | { kind: 'error'; value: string }
  | { kind: 'integer'; value: number }
  | { kind: 'bulk'; value: Uint8Array | null }
  | { kind: 'array'; value: RespValue[] | null };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CR = 13;
const LF = 10;

/** Encodes a command as a RESP array of bulk strings. */
export function encodeCommand(args: string[]): Uint8Array {
  const parts: Uint8Array[] = [encoder.encode(`*${args.length}\r\n`)];
  for (const arg of args) {
    const bytes = encoder.encode(arg);
    parts.push(encoder.encode(`$${bytes.length}\r\n`), bytes, encoder.encode('\r\n'));
  }
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bulkText(value: RespValue | undefined): string | null {
  if (!value) return null;
  if (value.kind === 'bulk') return value.value ? decoder.decode(value.value) : null;
  if (value.kind === 'simple' || value.kind === 'error') return value.value;
  return null;
}

class Incomplete extends Error {}

/** Incremental parser: feed chunks, receive every complete value. Bounded against abuse. */
export class RespParser {
  private buffer = new Uint8Array(0);
  private readonly maxBuffer: number;

  constructor(maxBuffer = 64 * 1024 * 1024) {
    this.maxBuffer = maxBuffer;
  }

  push(chunk: Uint8Array): RespValue[] {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;
    if (this.buffer.length > this.maxBuffer) throw new Error('RESP frame exceeds the buffer limit');
    const values: RespValue[] = [];
    let offset = 0;
    for (;;) {
      try {
        const [value, next] = this.read(offset);
        values.push(value);
        offset = next;
      } catch (error) {
        if (error instanceof Incomplete) break;
        throw error;
      }
    }
    this.buffer = this.buffer.slice(offset);
    return values;
  }

  private line(offset: number): [string, number] {
    for (let index = offset; index + 1 < this.buffer.length; index += 1) {
      if (this.buffer[index] === CR && this.buffer[index + 1] === LF) {
        return [decoder.decode(this.buffer.subarray(offset, index)), index + 2];
      }
    }
    throw new Incomplete();
  }

  private length(text: string): number {
    const value = Number(text);
    if (!Number.isInteger(value) || value < -1) throw new Error(`invalid RESP length ${text}`);
    return value;
  }

  private read(offset: number): [RespValue, number] {
    if (offset >= this.buffer.length) throw new Incomplete();
    const type = String.fromCharCode(this.buffer[offset]);
    const [text, next] = this.line(offset + 1);
    switch (type) {
      case '+':
        return [{ kind: 'simple', value: text }, next];
      case '-':
        return [{ kind: 'error', value: text }, next];
      case ':':
        return [{ kind: 'integer', value: Number(text) }, next];
      case '$': {
        const size = this.length(text);
        if (size === -1) return [{ kind: 'bulk', value: null }, next];
        if (next + size + 2 > this.buffer.length) throw new Incomplete();
        if (this.buffer[next + size] !== CR || this.buffer[next + size + 1] !== LF) {
          throw new Error('RESP bulk string is not terminated');
        }
        return [{ kind: 'bulk', value: this.buffer.slice(next, next + size) }, next + size + 2];
      }
      case '*': {
        const count = this.length(text);
        if (count === -1) return [{ kind: 'array', value: null }, next];
        const items: RespValue[] = [];
        let cursor = next;
        for (let index = 0; index < count; index += 1) {
          const [item, after] = this.read(cursor);
          items.push(item);
          cursor = after;
        }
        return [{ kind: 'array', value: items }, cursor];
      }
      default:
        throw new Error(`unknown RESP type byte ${JSON.stringify(type)}`);
    }
  }
}
