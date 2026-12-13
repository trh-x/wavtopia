import { describe, expect, it } from "vitest";
import { redactSecrets } from "../../src/cli/redact";

// setup-minio passes the MinIO passwords on mc command lines, which a failed
// command's error message quotes
describe("redactSecrets", () => {
  it("replaces every occurrence of each secret", () => {
    const message =
      'Command failed: docker compose exec -T minio mc alias set local http://localhost:9000 "root" "root-pw"\n' +
      "mc admin user add local wavtopia app-pw: app-pw is invalid";
    const redacted = redactSecrets(message, ["root-pw", "app-pw"]);
    expect(redacted).not.toContain("root-pw");
    expect(redacted).not.toContain("app-pw");
    expect(redacted).toContain('"root" "***"');
    expect(redacted).toContain("wavtopia ***: *** is invalid");
  });

  it("replaces a secret that contains another one whole", () => {
    expect(redactSecrets("pw pw-long", ["pw", "pw-long"])).toBe("*** ***");
  });

  it("ignores empty secrets", () => {
    expect(redactSecrets("unchanged", [""])).toBe("unchanged");
  });
});
