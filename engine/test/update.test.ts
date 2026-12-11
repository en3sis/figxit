import { afterAll, describe, expect, test } from "bun:test";
import { availableUpdate, newer } from "../src/update";

describe("update", () => {
  test("compares versions by number", () => {
    expect(newer("0.10.0", "0.9.9")).toBe(true);
    expect(newer("v0.8.2", "0.8.1")).toBe(true);
    expect(newer("0.8.1", "0.8.1")).toBe(false);
    expect(newer("0.8.0", "0.8.1")).toBe(false);
    expect(newer("not a version", "0.8.1")).toBe(false);
  });

  let published = "0.9.0\n";
  const server = Bun.serve({ port: 0, fetch: (request) => (new URL(request.url).pathname === "/version" ? new Response(published) : new Response("", { status: 404 })) });
  afterAll(() => server.stop(true));

  test("reads the published version and offers it only when it is newer", async () => {
    const base = `http://localhost:${server.port}`;
    expect(await availableUpdate(base, "0.8.1")).toBe("0.9.0");
    expect(await availableUpdate(base, "0.9.0")).toBeNull();
    published = "<html>";
    await expect(availableUpdate(base, "0.8.1")).rejects.toThrow("does not hold a version");
    await expect(availableUpdate(`${base}/missing`, "0.8.1")).rejects.toThrow("404");
  });
});
