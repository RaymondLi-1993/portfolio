import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";

/**
 * The app's wiring, through real HTTP requests: supertest calls createApp() directly,
 * without opening a port. Every error comes back in our one shape: { error, code }.
 */
const app = createApp();

describe("the app", () => {
  it("answers the health check without signing in", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("answers an unknown /api/v1 route with a 404 in our error shape", async () => {
    const res = await request(app).get("/api/v1/nope");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
  });

  it("answers a body that isn't valid JSON with a 400", async () => {
    const res = await request(app)
      .post("/api/v1/anything")
      .set("Content-Type", "application/json")
      .send("{ not json");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Invalid JSON body", code: "BAD_REQUEST" });
  });
});
