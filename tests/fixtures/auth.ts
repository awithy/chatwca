import { AccountDirectory } from "../../src/server/auth/accounts.js";

/** Real supported Argon2id hash of the public test password "test-password". */
export const TEST_PASSWORD_HASH = "$argon2id$v=19$m=65536,t=3,p=1$3QeRXnJNFCOBJli+mrow0A$xmebM56lTM1EytfoOMb+M7q/gJnRfKWg9740T4WzNDo";

export function accountDocument() {
  return {
    version: 1,
    users: [
      { id: "operator", username: "admin", role: "admin", passwordHash: TEST_PASSWORD_HASH },
      { id: "member-alice", username: "alice", role: "user", passwordHash: TEST_PASSWORD_HASH },
    ],
  };
}

export function testAccounts(): AccountDirectory { return new AccountDirectory(accountDocument()); }
