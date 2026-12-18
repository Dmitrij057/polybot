import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyInitData } from "../src/utils/telegram-auth.js";

function sign(fields: Record<string, string>, token: string): string {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe("Telegram initData verification (server side)", () => {
  const token = "123:ABC";
  const fields = { auth_date: "1000", query_id: "q", user: JSON.stringify({ id: 42, first_name: "Ann" }) };

  it("accepts correctly signed data", () => {
    const r = verifyInitData(sign(fields, token), token, 86400, 2000);
    expect(r.ok).toBe(true);
    expect(r.user?.id).toBe(42);
  });

  it("rejects tampered, foreign-token and expired data", () => {
    const tampered = sign(fields, token).replace("Ann", "Eve");
    expect(verifyInitData(tampered, token, 86400, 2000).reason).toBe("bad_signature");
    expect(verifyInitData(sign(fields, "other"), token, 86400, 2000).ok).toBe(false);
    expect(verifyInitData(sign(fields, token), token, 60, 5000).reason).toBe("expired");
    expect(verifyInitData("auth_date=1", token).reason).toBe("missing_hash");
  });
});
