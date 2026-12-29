import { describe, expect, it } from "vitest";
import { authErrorPage } from "../../src/auth-error-page";

describe("auth error page", () => {
  it("renders a German page with a way back and locked down headers", async () => {
    const response = authErrorPage("oauth_denied", 400, "aw=; Max-Age=0");
    const body = await response.text();
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toBe("aw=; Max-Age=0");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("content-security-policy")).toContain("img-src 'self';");
    expect(body).toContain("<link rel=\"icon\" type=\"image/svg+xml\" href=\"/favicon.svg\">");
    expect(body).toContain("<html lang=\"de\">");
    expect(body).toContain("href=\"/auth/login\"");
    expect(body).toContain("Anmeldung abgebrochen");
  });

  it.each(["<script>alert(1)</script>", "constructor", "__proto__", "token_storage_failed"])(
    "never echoes the code %s", async (code) => {
      const response = authErrorPage(code, 503);
      const body = await response.text();
      expect(body).not.toContain(code);
      expect(body).not.toContain("function");
      expect(body).toContain("Anmeldung gerade nicht möglich");
      expect(response.headers.get("set-cookie")).toBeNull();
    });
});
