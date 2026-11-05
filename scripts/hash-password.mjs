import { emitKeypressEvents } from "node:readline";

import { hashPassword, MAX_PASSWORD_BYTES } from "../src/server/auth/passwords.ts";

function hiddenPrompt(label) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const wasRaw = input.isRaw;
    let value = "";
    function cleanup() {
      input.removeListener("keypress", onKey);
      process.removeListener("SIGTERM", onTerminate);
      input.setRawMode(wasRaw ?? false);
      input.pause();
      process.stderr.write("\n");
    }
    function onTerminate() {
      cleanup();
      reject(new Error("Cancelled"));
    }
    function onKey(character, key) {
      if (key?.ctrl && key.name === "c") return onTerminate();
      if (key?.name === "return" || key?.name === "enter") {
        cleanup();
        resolve(value);
      } else if (key?.name === "backspace") {
        value = Array.from(value).slice(0, -1).join("");
      } else if (character && !key?.ctrl && !key?.meta && !/[\u0000-\u001f\u007f]/.test(character)) {
        value += character;
        if (Buffer.byteLength(value, "utf8") > MAX_PASSWORD_BYTES) {
          cleanup();
          reject(new Error(`Password exceeds ${MAX_PASSWORD_BYTES} UTF-8 bytes`));
        }
      }
    }
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.on("keypress", onKey);
    process.once("SIGTERM", onTerminate);
    input.resume();
    // Disable terminal echo before making the prompt visible, even to a fast paste.
    process.stderr.write(label);
  });
}

try {
  if (process.argv.length !== 2 || !process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error("Use npm run auth:hash in an interactive terminal; password arguments and piped input are not accepted");
  }
  const password = await hiddenPrompt("Password: ");
  const confirmation = await hiddenPrompt("Confirm password: ");
  if (password !== confirmation) throw new Error("Passwords do not match");
  process.stdout.write(`${await hashPassword(password)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "Password hashing failed"}\n`);
  process.exitCode = 1;
}
