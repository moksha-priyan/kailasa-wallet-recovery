// The locked copy and its six words (src/web/lock.ts), with no server: what opens it, what doesn't, and what a copy
// looks like after an email program has had it. Run: node --experimental-strip-types test/lock.mjs
import { english, generateMnemonic, mnemonicToAccount } from "viem/accounts";
import { DamagedCopy, WrongWords, lockCopy, makeLock, newWords, openCopy, openWith, readCopy, readWords } from "../src/web/lock.ts";

let n = 0;
const ok = (c, m) => { if (!c) throw new Error("FAIL: " + m); n++, console.log("  ✓", m); };
const fails = async (f, kind) => { try { await f(); return false; } catch (e) { return e instanceof kind && e.message; } };

const seed = generateMnemonic(english);
const secret = { v: 1, seed, key: mnemonicToAccount(seed).address, chain: "base", wallets: [{ name: "Max", address: "0x" + "ab".repeat(20), record: { factory: "0x" + "cd".repeat(20), data: "0x" + "ef".repeat(676) } }] };
const words = newWords();
ok(/^recovery( [a-z]+){6}$/.test(words) && new Set(Array.from({ length: 200 }, newWords)).size === 200, "“recovery” and six words, never the same twice");
const t0 = Date.now();
const lock = await makeLock(words);
const copy = await lockCopy(lock, secret);
console.log(`    locking takes ${Date.now() - t0} ms here; the copy is ${copy.length} characters`);
ok(!copy.includes(seed.split(" ")[0]) && !new TextDecoder("latin1").decode(readCopy(copy).ct).includes(secret.key.slice(2, 12)), "Nothing in the copy can be read");
const same = (s) => JSON.stringify(s) === JSON.stringify(secret);
ok(same((await openCopy(copy, words)).secret), "The six words open it");
const w = words.split(" ").slice(1);
ok(same((await openCopy(copy, w.join(" "))).secret), "...with or without “recovery” in front");
ok(readWords("Recovery: " + w.join(", ")) === w.join(" ") && readWords("recovry " + w.join(" ")) === w.join(" "), "...however it's typed");
{
  // A password from before the label: made of the six words alone.
  const before = await lockCopy(await makeLock(w.join(" ")), secret);
  ok(same((await openCopy(before, w.join(" "))).secret) && same((await openCopy(before, "recovery " + w.join(" "))).secret), "A password from before “recovery” was added opens its copy as it did");
  ok(readWords("record " + w.slice(1).join(" ")).startsWith("record "), "“record”, which is one of the words, isn't taken for it");
  ok(/typed 5/.test(await fails(() => readWords("recovery " + w.slice(1).join(" ")), WrongWords)), "“recovery” doesn't count as one of the six");
}
ok(same((await openCopy(copy, "1. " + w.map((x) => x.toUpperCase()).join(",\n2) "))).secret), "However they're typed: numbers, commas, capitals, lines");
const long = w.map((x) => (x.length > 4 ? x.slice(0, 4) + "zz" : x)).join(" ");
ok(readWords(long) === w.join(" "), "A slip after a word's fourth letter doesn't matter");
ok(/isn't a word we use/.test(await fails(() => readWords("kailasa " + w.slice(1).join(" ")), WrongWords)), "A word that isn't on the list is named");
ok(/typed 5/.test(await fails(() => readWords(w.slice(1).join(" ")), WrongWords)), "A missing word is said");
const [a, b, ...rest] = newWords().split(" ").slice(1);
ok(await fails(() => openCopy(copy, [a, b, ...rest].join(" ")), WrongWords), "Other words don't open it");
const swapped = [w[1], w[0], ...w.slice(2)].join(" ");
ok(swapped === w.join(" ") || (await fails(() => openCopy(copy, swapped), WrongWords)), "Nor the right ones in another order");
const mail = "Hello,\n\nPlease keep this.\n\n" + copy.match(/.{1,64}/g).join("\r\n") + "\n\nThank you. KH.";
ok(same(await openWith(lock, mail)), "A whole email can be pasted");
ok(same(await openWith(lock, mail.split("\n").map((l) => "> > " + l).join("\n"))), "Also a quoted reply");
ok(same(await openWith(lock, copy.match(/.{1,70}/g).join("=\r\n"))), "Also an email's raw source");
ok(/missing/.test(await fails(() => readCopy(copy.slice(0, -30)), DamagedCopy)), "A copy cut short says so, not that the words are wrong");
ok(/damaged/.test(await fails(() => readCopy(copy.slice(0, 200) + (copy[200] === "A" ? "B" : "A") + copy.slice(201)), DamagedCopy)), "One wrong letter in it says so too");
const again = await lockCopy(lock, { ...secret, wallets: [...secret.wallets, { name: "Shop", address: "0x" + "12".repeat(20), record: null }] });
ok((await openCopy(again, words)).secret.wallets.length === 2 && again !== copy, "The phone can lock it again, with one more wallet, under the same words");
console.log(`${n} checks passed`);
