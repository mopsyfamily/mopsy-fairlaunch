// Helper for vercel-attester.ps1: checks the key from MOPSY_ATTESTER_KEY, then hands it to `vercel env add` on stdin.
const { privateKeyToAccount } = require(require.resolve("viem/accounts", { paths: [process.env.MOPSY_WEB] }));
const k = process.env.MOPSY_ATTESTER_KEY;
delete process.env.MOPSY_ATTESTER_KEY;
const a = privateKeyToAccount(k).address;
if (a.toLowerCase() !== process.env.MOPSY_EXPECTED.toLowerCase()) {
  console.error(`FAIL: this keystore is ${a}, expected ${process.env.MOPSY_EXPECTED}. Nothing sent.`);
  process.exit(1);
}
console.log(`OK    keystore opens to ${a}`);
if (process.env.MOPSY_DRY === "1") { console.log("dry run: nothing sent to Vercel"); process.exit(0); }
const r = require("child_process").spawnSync("npx",
  ["vercel@latest", "env", "add", "ATTESTER_PRIVATE_KEY", process.env.MOPSY_TARGET, "--sensitive"],
  { input: k, stdio: ["pipe", "inherit", "inherit"], shell: true });
process.exit(r.status ?? 1);
