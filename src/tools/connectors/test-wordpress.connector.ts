import { ToolRegistryService } from "../tool-registry.service.js";

import { WordPressConnector } from "./wordpress.connector.js";
import type { WordPressDocument } from "./wordpress.types.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function makeJsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

async function testSearchStripsHtmlAndSendsAuth(): Promise<void> {
  console.log("\nTest: searchPosts builds URL, sends Basic auth, strips HTML");

  let capturedUrl = "";
  let capturedAuth = "";

  const connector = new WordPressConnector({
    baseUrl: "https://docs.example.com/",
    auth: {
      type: "basic",
      username: "bot",
      applicationPassword: "secret-password",
    },
    fetchFn: async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization") ?? "";
      return makeJsonResponse([
        {
          id: 101,
          slug: "return-policy",
          status: "publish",
          link: "https://docs.example.com/return-policy",
          modified_gmt: "2026-12-20T10:00:00",
          title: { rendered: "Return &amp; Refund Policy" },
          content: {
            rendered: "<p>Returns accepted within <strong>7 days</strong>.</p>",
          },
          excerpt: { rendered: "<p>7-day return window&nbsp;details.</p>" },
        },
      ]);
    },
  });

  const docs = await connector.searchPosts({
    search: "refund",
    perPage: 5,
    page: 2,
    type: "page",
  });

  assert(
    capturedUrl ===
      "https://docs.example.com/wp-json/wp/v2/pages?per_page=5&search=refund&page=2",
    `Unexpected URL: ${capturedUrl}`,
  );
  assert(capturedAuth.startsWith("Basic "), "Expected Basic auth header.");
  assert(docs.length === 1, "Expected 1 document.");
  assert(docs[0]?.title === "Return & Refund Policy", `Unexpected title: ${docs[0]?.title}`);
  assert(
    docs[0]?.content === "Returns accepted within 7 days.",
    `Unexpected content: ${docs[0]?.content}`,
  );
  assert(
    docs[0]?.excerpt === "7-day return window details.",
    `Unexpected excerpt: ${docs[0]?.excerpt}`,
  );

  console.log("PASS: searchPosts builds URL, sends Basic auth, strips HTML");
}

async function testGetPost404AndToolRegistry(): Promise<void> {
  console.log("\nTest: getPostById handles 404 and registers tools in ToolRegistryService");

  const connector = new WordPressConnector({
    baseUrl: "https://blog.example.com",
    auth: { type: "bearer", token: "wp-jwt-token" },
    fetchFn: async (input) => {
      const url = String(input);
      if (url.endsWith("/posts/999")) {
        return makeJsonResponse({ code: "rest_post_invalid_id" }, 404, "Not Found");
      }
      if (url.includes("/posts/7")) {
        return makeJsonResponse({
          id: 7,
          slug: "warranty",
          status: "publish",
          link: "https://blog.example.com/warranty",
          modified_gmt: "2026-12-21T09:00:00",
          title: { rendered: "Warranty" },
          content: { rendered: "<p>1-year hardware warranty.</p>" },
          excerpt: { rendered: "<p>1 year.</p>" },
        });
      }
      return makeJsonResponse(
        { message: "Server error" },
        500,
        "Internal Server Error",
      );
    },
  });

  const missing = await connector.getPostById(999);
  assert(missing === null, "Expected null on 404.");

  const registry = new ToolRegistryService();
  for (const tool of connector.createTools()) {
    registry.register(tool);
  }
  assert(
    registry.listDefinitions("wordpress").length === 2,
    "Expected 2 wordpress tools registered.",
  );

  const fetched = await registry.execute<WordPressDocument | null>(
    "wordpress.get_post",
    { id: 7 },
    { tenantId: "tenant-1" },
  );
  assert(fetched.status === "succeeded", "Expected succeeded.");
  assert(fetched.data?.slug === "warranty", "Expected warranty slug.");

  const errResult = await registry.execute(
    "wordpress.search_posts",
    { search: "fail" },
    { tenantId: "tenant-1" },
  );
  assert(
    errResult.status === "failed" &&
      errResult.errorMessage?.includes("500"),
    "Expected HTTP 500 error surfaced cleanly.",
  );

  console.log("PASS: getPostById handles 404 and registers tools in ToolRegistryService");
}

function testValidation(): void {
  console.log("\nTest: Validates baseUrl and auth");

  for (const badUrl of ["  ", "ftp://example.com", "invalid"]) {
    let threw = false;
    try {
      new WordPressConnector({ baseUrl: badUrl });
    } catch {
      threw = true;
    }
    assert(threw, `Expected error for baseUrl "${badUrl}".`);
  }

  let threwAuth = false;
  try {
    new WordPressConnector({
      baseUrl: "https://example.com",
      auth: { type: "bearer", token: "   " },
    });
  } catch {
    threwAuth = true;
  }
  assert(threwAuth, "Expected error for blank bearer token.");

  console.log("PASS: Validates baseUrl and auth");
}

async function runTests(): Promise<void> {
  console.log("\n=== Phase 8.3 WordPress Connector Unit Tests ===");
  await testSearchStripsHtmlAndSendsAuth();
  await testGetPost404AndToolRegistry();
  testValidation();
  console.log("\nALL PHASE 8.3 WORDPRESS CONNECTOR TESTS PASSED");
}

runTests().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
