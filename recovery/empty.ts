// Moves everything out of a member's wallet with only what was in the locked copy: the key and, if the wallet never paid,
// its set-up record. It talks to public Base nodes and public contracts, and to nothing of Hiranyagarbha's or Crossmint's.
//
// The wallet's own payment is signed by the key and handed to the EntryPoint contract. Someone has to pay the network's
// fee for that, so the key's own address does: it needs a little ETH on Base first.
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, ExecutionRevertedError, fallback, getAddress, http, isAddress, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";
import type { LockedWallet, Secret } from "../src/web/lock.ts";
import { ENTRYPOINT, entryPointAbi, nonceKey, recordFits, signed, unsignedOp, type OneCall, type Op } from "../src/web/walletrecord.ts";

export type Token = { symbol: string; address: Address; decimals: number };
export type Holding = Token & { raw: bigint };
export type Seen = LockedWallet & { built: boolean; holds: Holding[]; eth: bigint; stuck: string | null };

const NETS = {
  base: {
    chain: base, rpcs: ["https://base-rpc.publicnode.com", "https://mainnet.base.org", "https://base.drpc.org"], explorer: "https://basescan.org/tx/",
    tokens: [
      { symbol: "Gold (PAXG)", address: "0xe904aea5e1b110c9174728fa2effc8aed19e98ef", decimals: 18 },
      { symbol: "KSGD", address: "0x37EAE5A35838114Df408Ef659B51A0E599a70f60", decimals: 18 },
      { symbol: "Dollars (USDC)", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
      { symbol: "Euros (EURC)", address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", decimals: 6 },
    ] as Token[],
  },
  "base-sepolia": {
    chain: baseSepolia, rpcs: ["https://base-sepolia-rpc.publicnode.com", "https://sepolia.base.org"], explorer: "https://sepolia.basescan.org/tx/",
    tokens: [
      { symbol: "Test dollars", address: "0x14196F08a4Fa0B66B7331bC40dd6bCd8A1dEeA9F", decimals: 6 },
      { symbol: "Dollars (USDC)", address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", decimals: 6 },
    ] as Token[],
  },
};

export class Emptier {
  readonly secret: Secret;
  readonly net: (typeof NETS)["base"];
  readonly pub: PublicClient;
  readonly key;
  private rpc?: string;
  constructor(secret: Secret, rpc?: string) {
    this.secret = secret;
    this.net = NETS[secret.chain];
    this.key = mnemonicToAccount(secret.seed);
    if (this.key.address.toLowerCase() !== secret.key.toLowerCase()) throw new Error("This copy's key and address don't belong together.");
    this.pub = createPublicClient({ chain: this.net.chain, transport: this.transport(rpc) }) as PublicClient;
    this.rpc = rpc;
  }
  private transport(rpc?: string) {
    return rpc ? http(rpc, { timeout: 60_000 }) : fallback(this.net.rpcs.map((u) => http(u, { timeout: 15_000 })));
  }
  // Another token someone sent there: its own contract says what it's called.
  async token(address: string): Promise<Token> {
    if (!isAddress(address, { strict: false })) throw new Error("That isn't a token's address.");
    const at = getAddress(address), read = <T>(functionName: "symbol" | "decimals") => this.pub.readContract({ address: at, abi: erc20Abi, functionName }) as Promise<T>;
    return { address: at, symbol: await read<string>("symbol"), decimals: await read<number>("decimals") };
  }
  async look(extra: Token[] = []): Promise<Seen[]> {
    return Promise.all(this.secret.wallets.map(async (w) => {
      const address = w.address as Address;
      const [code, eth, ...raws] = await Promise.all([
        this.pub.getCode({ address }), this.pub.getBalance({ address }),
        ...[...this.net.tokens, ...extra].map((t) => this.pub.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [address] })),
      ]);
      const built = !!code && code !== "0x";
      const stuck = built || (w.record && recordFits(w.record, w.address, this.secret.key)) ? null : "This wallet's set-up record is missing, so it can't be opened from this copy.";
      return { ...w, built, eth, stuck, holds: [...this.net.tokens, ...extra].map((t, i) => ({ ...t, raw: raws[i] as bigint })).filter((t) => t.raw > 0n) };
    }));
  }
  calls(w: Seen, to: Address): OneCall[] {
    return [
      ...w.holds.map((h) => ({ to: h.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, h.raw] }) })),
      ...(w.eth > 0n ? [{ to, value: w.eth, data: "0x" as Hex }] : []),
    ];
  }
  // The wallet's payment, signed by the key. On its own it moves nothing until it's sent in.
  async sign(w: Seen, to: string, change: Partial<Op> = {}): Promise<Op> {
    const op = { ...unsignedOp({ wallet: w.address as Address, nonce: await this.pub.readContract({ address: ENTRYPOINT, abi: entryPointAbi, functionName: "getNonce", args: [w.address as Address, nonceKey] }), record: w.built ? null : w.record, calls: this.calls(w, getAddress(to)) }), ...change };
    const hash = await this.pub.readContract({ address: ENTRYPOINT, abi: entryPointAbi, functionName: "getUserOpHash", args: [op] });
    return signed(op, this.key.address, await this.key.signMessage({ message: { raw: hash } }));
  }
  payerEth() {
    return this.pub.getBalance({ address: this.key.address });
  }
  // The ETH the key's address should have before moving `count` wallets: generous, since prices change while people read.
  async feeFor(count: number) {
    const { maxFeePerGas } = await this.pub.estimateFeesPerGas();
    const plain = maxFeePerGas * 3_500_000n * BigInt(Math.max(1, count));
    return plain * 2n + 20_000_000_000_000n; // and 0.00002 ETH for Base's own cost of publishing it
  }
  checkTo(to: string): Address {
    to = to.trim();
    if (!isAddress(to, { strict: false })) throw new Error("That isn't an address on Base. It starts with 0x and has 42 characters.");
    // Capitals among small letters are the address's own check against typing mistakes.
    const at = getAddress(to);
    if (/[a-f]/.test(to.slice(2)) && /[A-F]/.test(to.slice(2)) && to !== at) throw new Error("There's a mistake in that address. Copy it again; don't type it.");
    if ([this.key.address, ENTRYPOINT, ...this.secret.wallets.map((w) => w.address), ...this.net.tokens.map((t) => t.address)].some((a) => a.toLowerCase() === at.toLowerCase())) throw new Error("Use the address of another wallet of yours.");
    return at;
  }
  // What the network won't let go to `to` now. Whoever issues a token can pause it or freeze an address. A wallet's payment
  // moves all or nothing, so one such token would keep everything else in too. No answer isn't a no: that's an error.
  private async refused(w: Seen, to: Address): Promise<Holding[]> {
    const no = await Promise.all(w.holds.map((h) => this.pub.call({ account: w.address as Address, to: h.address, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, h.raw] }) }).then(() => false, (x) => {
      if (x.walk?.((c: unknown) => c instanceof ExecutionRevertedError)) return true;
      throw x;
    })));
    return w.holds.filter((_, i) => no[i]);
  }
  // Everything in one wallet, to `to`, except what's refused (`left`). Done only once the network shows it left.
  async move(w: Seen, to: string): Promise<{ hash: Hex | null; left: Holding[] }> {
    if (w.stuck) throw new Error(w.stuck);
    const dest = this.checkTo(to);
    if (!w.holds.length && !w.eth) throw new Error("There's nothing in this wallet.");
    const left = await this.refused(w, dest), going = { ...w, holds: w.holds.filter((h) => !left.includes(h)) };
    if (!going.holds.length && !going.eth) return { hash: null, left };
    const op = await this.sign(going, dest);
    const args = [[op], this.key.address] as const;
    await this.pub.simulateContract({ account: this.key, address: ENTRYPOINT, abi: entryPointAbi, functionName: "handleOps", args });
    const gas = await this.pub.estimateContractGas({ account: this.key, address: ENTRYPOINT, abi: entryPointAbi, functionName: "handleOps", args });
    const wallet = createWalletClient({ account: this.key, chain: this.net.chain, transport: this.transport(this.rpc) });
    const hash = await wallet.writeContract({ address: ENTRYPOINT, abi: entryPointAbi, functionName: "handleOps", args, gas: (gas * 12n) / 10n });
    const r = await this.pub.waitForTransactionReceipt({ hash });
    const done = parseEventLogs({ abi: entryPointAbi, eventName: "UserOperationEvent", logs: r.logs }).find((l) => l.args.sender.toLowerCase() === w.address.toLowerCase());
    if (r.status !== "success" || !done?.args.success) throw new Error("The network didn't accept it. Nothing moved. Please try again.");
    return { hash, left };
  }
}
