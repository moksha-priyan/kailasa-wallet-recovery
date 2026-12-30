# Wallet recovery tool

Opens a Kailasa Hiranyagarbha wallet when Hiranyagarbha's own app is gone. It needs two things:

1. the **locked copy**: the email a guardian keeps, or a copy the owner has;
2. the owner's **recovery password**: six words, usually with “recovery” written in front.

If Hiranyagarbha is working, use the app instead.

## Use it

Page: **https://moksha-priyan.github.io/kailasa-wallet-recovery/**

It's safer to save the page first: open [index.html](index.html), choose "Download raw file", and open the saved file on a
computer you trust.

1. Paste the whole email and type the recovery password.
2. See what's in the wallet.
3. Send a little ETH, on the Base network, to the address it shows. That pays the network's fee.
4. Type your new address and move everything. This can't be undone.

It looks for gold (PAXG), KSGD, dollars (USDC), euros (EURC) and ETH. Anything else can be added by its contract address. If the
company behind one of them has paused it, or frozen the address, the rest still moves and the page says what stayed.

## Stay safe

- The locked copy and the recovery password together open the wallet. Only the owner should ever have both.
- Nobody from Hiranyagarbha will ask for your recovery password or for the locked copy.
- A guardian never needs to open this page. Keep the email, and give it back to the owner if they ask in person.

## How it works

Everything happens in the page. The password and the key are sent nowhere. The page asks public Base nodes for balances and
hands them the signed payment. It uses nothing of Hiranyagarbha's or Crossmint's.

- `src/web/lock.ts`: the locked copy (scrypt, AES-256-GCM).
- `src/web/walletrecord.ts`: the wallet's public contracts (Kernel 0.3.3, EntryPoint 0.7).
- `recovery/`: the page, and moving everything out.

## Check it

`index.html` is built from the code here. Build it yourself and compare (Node 22 or newer):

```
npm ci
npm run check
npm test
```

It has had no independent audit yet.

MIT licence. The libraries built into the page are listed in [THIRD-PARTY.md](THIRD-PARTY.md).
