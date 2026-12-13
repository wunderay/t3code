import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";

import { deviceStreamBaseUrl, deviceStreamDocument } from "./device-stream-document";

describe("native device stream document", () => {
  it.each([
    ["https://lab.test/api/device", "https://lab.test/"],
    ["http://127.0.0.1:17256/api/device", "http://127.0.0.1:17256/"],
    ["http://localhost:3000/api/device", "http://localhost:3000/"],
    ["http://lab.test/api/device", "https://localhost/"],
  ])("uses a secure device viewer origin for %s", (url, expected) => {
    expect(deviceStreamBaseUrl("android", "android", url)).toBe(expected);
  });

  it("keeps ticket and device values from terminating the embedded script", () => {
    const deviceId = '</script><script>alert("device")</script>';
    const configuration = JSON.stringify({ deviceId, ticket: "<ticket>" });
    const html = deviceStreamDocument(
      configuration,
      "var T3DeviceStream={start(input){return input}};",
    );
    const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
    expect(html.match(/<script>/g)).toHaveLength(1);
    const input: unknown = NodeVM.runInNewContext(script!, { window: { addEventListener() {} } });
    expect(input).toEqual({ deviceId, ticket: "<ticket>" });
  });
});
