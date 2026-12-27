// The page of the recovery tool (index.html): paste the locked copy, type the six words, say where the money goes.
import { formatUnits } from "viem";
import { openCopy, readCopy } from "../src/web/lock.ts";
import { Emptier, type Seen, type Token } from "./empty.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (id: string, text: string, bad = false) => (($(id).textContent = text), $(id).classList.toggle("bad", bad));
const show = (id: string, on = true) => ($(id).hidden = !on);
let e: Emptier | null = null, seen: Seen[] = [];
const extra: Token[] = [];

async function busy(button: string, note: string, f: () => Promise<void>) {
  const b = $<HTMLButtonElement>(button);
  b.disabled = true;
  say(note, "Please wait…");
  try {
    await f();
  } catch (x: any) {
    say(note, x.shortMessage ?? x.message ?? String(x), true);
  } finally {
    b.disabled = false;
  }
}
const amount = (raw: bigint, d: number) => Number(formatUnits(raw, d)).toLocaleString("en", { maximumFractionDigits: 8 });

async function refresh() {
  seen = await e!.look(extra);
  const list = $("wallets");
  list.replaceChildren(...seen.map((w) => {
    const li = document.createElement("li"), what = document.createElement("span"), name = document.createElement("b");
    name.textContent = w.name;
    what.textContent = w.stuck ?? ([...w.holds.map((h) => `${amount(h.raw, h.decimals)} ${h.symbol}`), ...(w.eth ? [`${amount(w.eth, 18)} ETH`] : [])].join(", ") || "Empty");
    li.append(name, what);
    return li;
  }));
  const full = seen.filter((w) => !w.stuck && (w.holds.length || w.eth));
  const need = await e!.feeFor(full.length), have = await e!.payerEth();
  $("payer").textContent = e!.key.address;
  say("fee", have >= need ? "It has enough. You can go on." : `It needs about ${amount(need - have, 18)} ETH more.`);
  $<HTMLButtonElement>("move").disabled = !full.length;
  show("nothing", !full.length);
}

$("open").onclick = () => busy("open", "opened", async () => {
  const copy = readCopy($<HTMLTextAreaElement>("copy").value).text;
  const { secret } = await openCopy(copy, $<HTMLInputElement>("words").value);
  e = new Emptier(secret);
  say("opened", "Open. Reading what's inside…");
  await refresh();
  say("opened", "Open.");
  $<HTMLInputElement>("words").value = "";
  show("inside");
});
$("again").onclick = () => busy("again", "fee", refresh);
$("addtoken").onclick = () => busy("addtoken", "tokennote", async () => {
  extra.push(await e!.token($<HTMLInputElement>("token").value.trim()));
  await refresh();
  say("tokennote", "Added.");
});
$("move").onclick = () => busy("move", "moved", async () => {
  const to = e!.checkTo($<HTMLInputElement>("to").value);
  if (!confirm(`Move everything to\n${to}\n\nThis can't be undone. Is every character right?`)) return say("moved", "");
  const done: string[] = [], left: string[] = [];
  for (const w of seen.filter((x) => !x.stuck && (x.holds.length || x.eth))) {
    say("moved", `Moving ${w.name}…`);
    const r = await e!.move(w, to);
    if (r.hash) done.push(e!.net.explorer + r.hash);
    left.push(...r.left.map((h) => `${w.name}: ${h.symbol}`));
  }
  await refresh();
  const held = `The company behind it isn't letting this move now. It's still in the wallet. Try again later:\n${left.join("\n")}`;
  if (!left.length) say("moved", `Done. Everything has moved. \n${done.join("\n")}`);
  else say("moved", done.length ? `The rest has moved. \n${done.join("\n")}\n\n${held}` : held, true);
});
