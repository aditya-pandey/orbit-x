// Turns a password into the ADMIN_PASSWORD_HASH value for the console login.
// The password itself is never stored anywhere; only this hash is.
// Run: npm run hash-password   (it asks for the password; typing is hidden)

import { createInterface } from "node:readline";
import { hashPassword } from "../src/auth.ts";

const MIN_LENGTH = 12;

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // Print the question, then hide what is typed (no echo).
    process.stdout.write(question);
    const write = (rl as unknown as { _writeToOutput: (s: string) => void });
    write._writeToOutput = () => {};
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

const password = await askHidden(`Choose a console password (at least ${MIN_LENGTH} characters): `);
if (password.length < MIN_LENGTH) {
  console.error(`Too short: use at least ${MIN_LENGTH} characters.`);
  process.exit(1);
}
const again = await askHidden("Type it again: ");
if (again !== password) {
  console.error("The two passwords don't match.");
  process.exit(1);
}
console.log("\nPut this line in .env (local) or in Render's environment (production):\n");
console.log(`ADMIN_PASSWORD_HASH=${hashPassword(password)}`);
