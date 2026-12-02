import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

test("a large edit made mostly of blank space is reviewed as its few real lines", async () => {
  const { authoredReviewSnippets } = await import(pathToFileURL(path.resolve("agent/extensions/lib/authored-review.ts")).href);
  const content = `const first = 1;${" ".repeat(120_000)}\n${"\n".repeat(400)}const second = 2;\n`;
  const snippets = authoredReviewSnippets("write", { content });
  const joined = snippets.join("");
  assert.ok(joined.includes("const first = 1;") && joined.includes("const second = 2;"));
  assert.ok(joined.length < 200, `blank space was kept: ${joined.length} characters`);
});
