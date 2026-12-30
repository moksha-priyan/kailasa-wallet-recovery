// The locked copy of a wallet's key, and the recovery password that opens it: six words, with "recovery" in front.
//
// "recovery" only says what the password is for, wherever someone wrote it down. It is dropped before the words are used,
// so it adds nothing to the lock, and passwords from before 31 December 2026, which don't have it, open as they always did.
//
// The words are made here, on the member's phone, and never sent anywhere. The copy is the key encrypted with them, so
// whoever keeps it (Hiranyagarbha, a guardian's inbox) can't open it. Six words from a list of 2,048 is 66 bits, and
// every guess costs a slow, memory-hungry step (scrypt, 128 MB), so guessing them isn't practical even for someone who
// has the copy and all the time they like.
//
// The copy is one piece of text, so it survives an email:   KH1.<base64url>.
//   1 byte   log2 of scrypt's N (r=8, p=1)
//   16 bytes salt
//   12 bytes IV
//   the rest AES-256-GCM of a JSON Secret (below); "KH1", the first byte and the salt are bound into it
//   4 bytes  start of the SHA-256 of everything before, so a cut-off copy isn't mistaken for a wrong word
//
// Also used by the recovery tool (recovery/), which works without Hiranyagarbha. Never change what KH1 means: a copy may
// be opened years from now. A new way of locking is KH2.
import { scryptAsync } from "@noble/hashes/scrypt";
import { sha256 } from "@noble/hashes/sha2";
import { wordlist } from "@scure/bip39/wordlists/english";

export const WORDS = 6;
export const LABEL = "recovery"; // not one of the 2,048
const LOG_N = 17;
const MAX_LOG_N = 20; // a copy asking for more would only hang the phone

// A wallet the key opens. record: what builds the wallet on the network the first time it pays; null once it has.
export type WalletRecord = { factory: string; data: string };
export type LockedWallet = { name: string; address: string; record: WalletRecord | null };
export type Secret = { v: 1; seed: string; key: string; chain: "base" | "base-sepolia"; wallets: LockedWallet[] };
// What the words turn into. Can't be read out of the browser; a phone keeps it to lock the copy again later.
export type Lock = { key: CryptoKey; salt: Uint8Array<ArrayBuffer>; logN: number };

export class WrongWords extends Error {}
export class DamagedCopy extends Error {}

export function newWords(): string {
  const r = crypto.getRandomValues(new Uint16Array(WORDS)); // 65,536 is a multiple of 2,048: every word equally likely
  return [LABEL, ...[...r].map((n) => wordlist[n % 2048])].join(" ");
}

const LIST = new Set(wordlist);
// What someone typed, as the six words without the label: numbers, commas and capitals don't matter, and the first four letters are enough
// to know a word. Says which word is wrong rather than letting them wait for "wrong".
export function readWords(text: string): string {
  const typed = text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (/^recov/.test(typed[0] ?? "")) typed.shift(); // however it's spelled: no word we use starts like that
  const words = typed.map((w) => {
    if (LIST.has(w)) return w;
    const near = w.length >= 4 ? wordlist.filter((x) => x.slice(0, 4) === w.slice(0, 4)) : [];
    if (near.length === 1) return near[0];
    throw new WrongWords(`“${w}” isn't a word we use. Check its spelling.`);
  });
  if (words.length !== WORDS) throw new WrongWords(`A recovery password has ${WORDS} words after “${LABEL}”. You typed ${words.length}.`);
  return words.join(" ");
}

export async function makeLock(words: string, salt = crypto.getRandomValues(new Uint8Array(16)), logN = LOG_N): Promise<Lock> {
  const raw = await scryptAsync(new TextEncoder().encode(readWords(words)), salt, { N: 2 ** logN, r: 8, p: 1, dkLen: 32 });
  const key = await crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, salt, logN };
}

const bound = (l: { salt: Uint8Array; logN: number }) => new Uint8Array([...new TextEncoder().encode("KH1"), l.logN, ...l.salt]);
const toText = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromText = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function lockCopy(lock: Lock, secret: Secret): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(lock) }, lock.key, new TextEncoder().encode(JSON.stringify(secret))));
  const body = new Uint8Array([lock.logN, ...lock.salt, ...iv, ...ct]);
  return `KH1.${toText(new Uint8Array([...body, ...sha256(body).slice(0, 4)]))}.`;
}

// Finds the copy in whatever was pasted: a whole email, quoted, with its lines broken anywhere.
export function readCopy(text: string) {
  const flat = text.replace(/=\r?\n/g, "").replace(/[\s>]/g, "");
  const m = flat.match(/KH1\.([A-Za-z0-9_-]{80,})\./);
  if (!m) throw new DamagedCopy(/KH1\./.test(flat) ? "Part of the locked copy is missing. Copy all of it, from KH1 to the last full stop." : "There's no locked copy in that text. It starts with KH1.");
  let all: Uint8Array<ArrayBuffer>;
  try {
    all = fromText(m[1]);
  } catch {
    throw new DamagedCopy("The locked copy is damaged. Copy it again, from KH1 to the last full stop.");
  }
  const body = all.slice(0, -4), check = all.slice(-4);
  if (sha256(body).slice(0, 4).some((x, i) => x !== check[i])) throw new DamagedCopy("The locked copy is damaged. Copy it again, from KH1 to the last full stop.");
  const logN = body[0];
  if (logN < 10 || logN > MAX_LOG_N) throw new DamagedCopy("This locked copy needs a newer version of this page.");
  return { text: `KH1.${m[1]}.`, logN, salt: body.slice(1, 17), iv: body.slice(17, 29), ct: body.slice(29) };
}

export async function openWith(lock: Lock, copy: string): Promise<Secret> {
  const c = readCopy(copy);
  try {
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: c.iv, additionalData: bound(c) }, lock.key, c.ct)));
  } catch {
    throw new WrongWords("That password doesn't open it. Check each word and their order.");
  }
}
export async function openCopy(copy: string, words: string): Promise<{ secret: Secret; lock: Lock }> {
  const c = readCopy(copy);
  const lock = await makeLock(words, c.salt, c.logN);
  return { secret: await openWith(lock, copy), lock };
}
