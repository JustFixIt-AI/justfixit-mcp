import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const LOCAL_API_ENV = { JUSTFIXIT_API_URL: "http://127.0.0.1:8080" };

describe("MCP environment listener port", () => {
  it("uses the existing default only when the setting is omitted", () => {
    expect(loadConfig({ ...LOCAL_API_ENV }).port).toBe(3001);
  });

  it.each(["1", "3001", "65535", " 8080 ", "03001"])("accepts decimal port %j", (value) => {
    expect(loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_PORT: value }).port).toBe(Number(value));
  });

  it.each(["", " ", "0", "-1", "+3001", "1.5", "3001oops", "3e3", "0x1234", "Infinity", "NaN", "65536", "9007199254740992", "65535.1"])(
    "rejects explicitly invalid port %j rather than selecting another port", (value) => {
      expect(() => loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_PORT: value }))
        .toThrow(/JUSTFIXIT_PORT.*1.*65535/);
    },
  );

  it("reports the setting and valid range without echoing the supplied value", () => {
    const raw = "8080-private-suffix";
    let message = "";
    try {
      loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_PORT: raw });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/JUSTFIXIT_PORT.*1.*65535/);
    expect(message).not.toContain(raw);
  });

  it("preserves the existing bind, transport and TLS defaults with a valid port", () => {
    const config = loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_PORT: "8080" });
    expect(config.host).toBe("127.0.0.1");
    expect(config.transport).toBe("stdio");
    expect(config.tls).toBeUndefined();
  });

  it("uses PORT when JUSTFIXIT_PORT is unset", () => {
    expect(loadConfig({ ...LOCAL_API_ENV, PORT: "8080" }).port).toBe(8080);
  });

  it("prefers JUSTFIXIT_PORT over PORT when both are set", () => {
    expect(
      loadConfig({ ...LOCAL_API_ENV, PORT: "8080", JUSTFIXIT_PORT: "3002" }).port,
    ).toBe(3002);
  });

  it("fails closed when PORT is invalid and JUSTFIXIT_PORT is unset", () => {
    expect(() => loadConfig({ ...LOCAL_API_ENV, PORT: "not-a-port" })).toThrow(
      /Invalid PORT.*1.*65535/,
    );
  });

  it("fails closed when JUSTFIXIT_PORT is empty rather than silently falling back to PORT", () => {
    expect(() =>
      loadConfig({ ...LOCAL_API_ENV, PORT: "8080", JUSTFIXIT_PORT: "" }),
    ).toThrow(/Invalid JUSTFIXIT_PORT.*1.*65535/);
  });
});
