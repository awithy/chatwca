import { describe, expect, it } from "vitest";

import { loadAuthConfig } from "../../src/server/auth/config.js";

const environment = { CHATWCA_USERS_FILE: "auth/users.json", CHATWCA_PUBLIC_ORIGIN: "https://chat.example.com" };

describe("authentication deployment configuration", () => {
  it("requires explicit configuration and defaults cookie security from the public origin", () => {
    expect(() => loadAuthConfig({})).toThrow(/CHATWCA_USERS_FILE/);
    expect(() => loadAuthConfig({ CHATWCA_USERS_FILE: "users.json" })).toThrow(/CHATWCA_PUBLIC_ORIGIN/);
    expect(loadAuthConfig(environment, "/srv/chatwca")).toEqual({
      usersFile: "/srv/chatwca/auth/users.json", publicOrigin: "https://chat.example.com", cookieSecure: true,
    });
    expect(loadAuthConfig({ ...environment, CHATWCA_PUBLIC_ORIGIN: "https://chat.example.com/" }).publicOrigin)
      .toBe("https://chat.example.com");
  });

  it.each([
    "", " https://chat.example.com", "https://user:password@chat.example.com", "https://chat.example.com/a",
    "https://chat.example.com/..", "https://chat.example.com?", "https://chat.example.com#",
    "https://chat.example.com?q=1", "https://chat.example.com/#a", "file:///tmp", "https://chat.example.com\\foo",
  ])("rejects non-origin configuration (%s)", (origin) => {
    expect(() => loadAuthConfig({ ...environment, CHATWCA_PUBLIC_ORIGIN: origin })).toThrow(/CHATWCA_PUBLIC_ORIGIN/);
  });

  it("requires Secure cookies for HTTPS independent of proxy/backend headers", () => {
    expect(() => loadAuthConfig({ ...environment, CHATWCA_COOKIE_SECURE: "false" })).toThrow(/Secure cookies/);
    expect(() => loadAuthConfig({ ...environment, CHATWCA_COOKIE_SECURE: "1" })).toThrow(/true or false/);
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])("permits explicit local HTTP development (%s)", (host) => {
    expect(loadAuthConfig({ ...environment, CHATWCA_PUBLIC_ORIGIN: `http://${host}:8787` }).cookieSecure).toBe(false);
  });

  it.each(["http://chat.example.com", "http://0.0.0.0:8787", "http://127.0.0.2", "http://localhost.example.com"])(
    "rejects non-loopback HTTP (%s)", (origin) => {
      expect(() => loadAuthConfig({ ...environment, CHATWCA_PUBLIC_ORIGIN: origin })).toThrow(/loopback/);
    },
  );
});
