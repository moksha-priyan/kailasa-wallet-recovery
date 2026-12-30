// How a member's own wallet works on the network, so it can be checked, and used, with nothing but its key.
//
// The wallet is a public contract (Kernel 0.3.3) that Crossmint sets up with one signer: the member's key. Payments go
// through a public contract that anyone may call (EntryPoint 0.7). The wallet isn't built on the network until its first
// payment; until then its set-up record is needed to build it, and its address is worked out from that record. So the
// record goes in the locked copy with the key (lock.ts): without it, gold sent to a wallet that never paid would be stuck.
import { concat, decodeAbiParameters, encodeAbiParameters, encodeFunctionData, encodePacked, getContractAddress, hashMessage, hashTypedData, keccak256, pad, parseAbi, serializeErc6492Signature, toHex, type Address, type Hex } from "viem";
import type { WalletRecord } from "./lock";

export const ENTRYPOINT: Address = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const VALIDATOR = "0x933401632d92bc7005d7415242171a55e20004ba"; // checks the wallet's signers
const MODULE = "0x9895a7b30a9dfcfbb1cd8f41595d2ad15fdcc9c3"; // checks an ordinary key's signature
const FACTORY = "0xd703aae79538628d27099b8c4f621be4ccd142d5";
const KERNEL = "0xd6cedde84be40893d153be9d467cd6ad37875b28";
// The small contract every wallet is: it passes everything on to KERNEL.
const PROXY = keccak256(concat(["0x603d3d8160223d3973", KERNEL, "0x60095155f3363d3d373d3d363d7f360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc545af43d6000803e6038573d6000fd5b3d6000f3"]));

export const signerLabel = (key: string) => keccak256(concat([MODULE, key.toLowerCase() as Hex]));

// The address a set-up record builds.
export function recordAddress(r: WalletRecord): Address {
  const [from, create, salt] = decodeAbiParameters([{ type: "address" }, { type: "bytes" }, { type: "bytes32" }], ("0x" + r.data.slice(10)) as Hex);
  return getContractAddress({ opcode: "CREATE2", from, salt: keccak256(concat([create, salt])), bytecodeHash: PROXY });
}
// Is this really how `wallet` is set up, with `key` as its signer? Checked before the record is relied on.
export function recordFits(r: WalletRecord, wallet: string, key: string): boolean {
  try {
    const data = r.data.toLowerCase(), k = key.toLowerCase().slice(2);
    return r.factory.toLowerCase() === FACTORY && recordAddress(r).toLowerCase() === wallet.toLowerCase() && data.includes(signerLabel(key).slice(2)) && data.includes(k);
  } catch {
    return false;
  }
}
// The set-up record Crossmint makes for a wallet that these keys open, each on its own.
export function recordFor(keys: string[], salt: Hex): WalletRecord {
  const signers = encodeAbiParameters([{ type: "tuple[]", components: [{ name: "label", type: "bytes32" }, { name: "module", type: "address" }, { name: "data", type: "bytes" }] }],
    [keys.map((key) => ({ label: signerLabel(key), module: MODULE as Address, data: key.toLowerCase() as Hex }))]);
  const create = encodeFunctionData({
    abi: parseAbi(["function initialize(bytes21 validator, address hook, bytes validatorData, bytes hookData, bytes[] config)"]), functionName: "initialize",
    args: [concat(["0x01", VALIDATOR]), pad("0x00", { size: 20 }), signers, "0x", []],
  });
  const deployer = "0x2577507b78c2008ff367261cb6285d44ba5ef2e9"; // puts the wallet's contract on the network
  return { factory: FACTORY, data: concat(["0xc5265d5d", encodeAbiParameters([{ type: "address" }, { type: "bytes" }, { type: "bytes32" }], [deployer, create, salt])]) };
}
// Stricter: this key and no other. Its record is exactly the one Crossmint makes for a single signer, where only the key and
// a random number differ. Every wallet is held to this before it's used, by the bank (worker/recovery.ts) and by the
// member's phone (walletsign.ts).
export function onlyKey(r: WalletRecord, wallet: string, key: string): boolean {
  if (!recordFits(r, wallet, key)) return false;
  const salt = decodeAbiParameters([{ type: "address" }, { type: "bytes" }, { type: "bytes32" }], ("0x" + r.data.slice(10)) as Hex)[2];
  return r.data.toLowerCase() === recordFor([key], salt).data;
}

// ---------- proof that a wallet is the member's, for a seller that asks ----------
// What the key signs so that the wallet, asked on Base (EIP-1271), says yes to `message`. It names the wallet and is made
// into a different fingerprint from any payment's, so it can never move money.
export const ownsHash = (wallet: Address, message: string): Hex =>
  hashTypedData({
    domain: { name: "Kernel", version: "0.3.3", chainId: 8453, verifyingContract: wallet },
    types: { Kernel: [{ name: "hash", type: "bytes32" }] }, primaryType: "Kernel", message: { hash: hashMessage(message) },
  });
// record: for a wallet that isn't on the network yet, what builds it goes with the signature (ERC-6492).
export const ownsProof = (key: string, signature: Hex, record: WalletRecord | null): Hex => {
  const own = concat(["0x01", VALIDATOR, signerLabel(key), signature]);
  return record ? serializeErc6492Signature({ address: record.factory as Address, data: record.data as Hex, signature: own }) : own;
};

const OP = "struct Op { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }";
export const entryPointAbi = parseAbi([
  OP, "function handleOps(Op[] ops, address beneficiary)", "function getUserOpHash(Op op) view returns (bytes32)", "function getNonce(address sender, uint192 key) view returns (uint256)",
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
  "error FailedOp(uint256 opIndex, string reason)", "error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)",
]);
export type Op = { sender: Address; nonce: bigint; initCode: Hex; callData: Hex; accountGasLimits: Hex; preVerificationGas: bigint; gasFees: Hex; paymasterAndData: Hex; signature: Hex };
export type OneCall = { to: Address; value: bigint; data: Hex };

export const nonceKey = BigInt(concat(["0x0000", VALIDATOR, "0x0000"]));
// Several calls the wallet makes at once: all of them happen, or none.
export const executeData = (calls: OneCall[]) => encodeFunctionData({
  abi: parseAbi(["function execute(bytes32 mode, bytes data) payable"]), functionName: "execute",
  args: calls.length === 1
    ? [pad("0x00"), encodePacked(["address", "uint256", "bytes"], [calls[0].to, calls[0].value, calls[0].data])]
    : [concat(["0x01", pad("0x00", { size: 31 })]), encodeAbiParameters([{ type: "tuple[]", components: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }] }], [calls])],
});
// An unsigned payment. Its fee is paid by whoever sends it in, so the wallet itself needs no ETH.
export const unsignedOp = (o: { wallet: Address; nonce: bigint; record: WalletRecord | null; calls: OneCall[] }): Op => ({
  sender: o.wallet, nonce: o.nonce, initCode: o.record ? concat([o.record.factory as Hex, o.record.data as Hex]) : "0x", callData: executeData(o.calls),
  accountGasLimits: concat([toHex(1_500_000n, { size: 16 }), toHex(1_000_000n, { size: 16 })]), preVerificationGas: 0n, gasFees: pad("0x00"), paymasterAndData: "0x", signature: "0x",
});
export const signed = (op: Op, key: string, signature: Hex): Op => ({ ...op, signature: concat([signerLabel(key), signature]) });
