// Runs the Worker's fetch handler in Node against an in-memory KV and a stubbed Gemini call.
// No network and no API key needed. Run: npm test (Node 22.6 or newer).
import test from "node:test";
import assert from "node:assert/strict";

const TOKEN = "test-token-not-a-real-secret";
const ORIGIN = "https://images.example";
// A 1x1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LINK = new RegExp(`^${ORIGIN}/i/${UUID}$`);

let copies = 0;
// A fresh copy of the Worker per test, so module-level state never carries over.
async function freshWorker() {
  return (await import(`../src/index.ts?copy=${++copies}`)).default;
}

function fakeKV() {
  const entries = new Map();
  return {
    entries,
    async get(key) {
      return entries.get(key)?.value ?? null;
    },
    async getWithMetadata(key) {
      const entry = entries.get(key);
      return { value: entry?.value ?? null, metadata: entry?.metadata ?? null };
    },
    async put(key, value, options = {}) {
      entries.set(key, { value, metadata: options.metadata, ttl: options.expirationTtl });
    },
  };
}

function makeEnv(extra = {}) {
  return { MCP_AUTH_TOKEN: TOKEN, GEMINI_API_KEY: "test-key", IMAGES: fakeKV(), ...extra };
}

// Returns the list of requests the Worker made to Gemini.
function stubGemini(t) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    const reply = {
      candidates: [{ content: { parts: [{ inlineData: { data: PNG, mimeType: "image/png" } }] } }],
    };
    return new Response(JSON.stringify(reply));
  });
  return calls;
}

const get = (worker, env, path, init) => worker.fetch(new Request(ORIGIN + path, init), env);

async function call(worker, env, name, args) {
  const response = await get(worker, env, `/${TOKEN}/mcp`, {
    method: "POST",
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

const texts = (result) => result.content.filter((c) => c.type === "text").map((c) => c.text);
const link = (text) => text.split("\n")[0];
const idOf = (url) => url.split("/").pop();

test("image links carry the image id and never the token", async (t) => {
  stubGemini(t);
  const worker = await freshWorker();
  const env = makeEnv();

  const result = await call(worker, env, "generate_image", { prompt: "a banana", count: 2 });

  assert.equal(result.isError, false);
  const blocks = texts(result);
  assert.equal(blocks.length, 2);
  for (const block of blocks) assert.match(link(block), LINK);
  assert.notEqual(link(blocks[0]), link(blocks[1]));
  assert.ok(!JSON.stringify(result).includes(TOKEN));
});

test("an image link opens that image without any token", async (t) => {
  stubGemini(t);
  const worker = await freshWorker();
  const env = makeEnv();
  const result = await call(worker, env, "generate_image", { prompt: "a banana" });

  const url = link(texts(result)[0]);
  assert.match(url, LINK);
  const response = await worker.fetch(new Request(url), env);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(PNG, "base64"));
});

test("the public route serves nothing but images by full id", async () => {
  const worker = await freshWorker();
  const env = makeEnv();
  const id = crypto.randomUUID();
  await env.IMAGES.put("img:abcd1234", PNG);
  await env.IMAGES.put(`img:${id}`, PNG);

  assert.equal((await get(worker, env, `/i/${crypto.randomUUID()}`)).status, 404);
  assert.equal((await get(worker, env, "/i/abcd1234")).status, 401);
  assert.equal((await get(worker, env, `/i/${id}/more`)).status, 401);
  assert.equal((await get(worker, env, "/i/mcp", { method: "POST", body: "{}" })).status, 401);
  assert.equal((await get(worker, env, `/i/${id}`, { method: "DELETE" })).status, 405);
});

test("links issued before 1.2.0 still open with the token, and only with it", async () => {
  const worker = await freshWorker();
  const env = makeEnv();
  await env.IMAGES.put("img:abcd1234", PNG, { metadata: { mimeType: "image/png" } });

  assert.equal((await get(worker, env, `/${TOKEN}/img/abcd1234`)).status, 200);
  assert.equal((await get(worker, env, `/${TOKEN}/img/ffffffff`)).status, 404);
  assert.equal((await get(worker, env, "/wrong/img/abcd1234")).status, 401);
});

test("edit_image accepts a new image id and a pre-1.2.0 id", async (t) => {
  const calls = stubGemini(t);
  const worker = await freshWorker();
  const env = makeEnv();
  await env.IMAGES.put("img:abcd1234", PNG, { metadata: { mimeType: "image/png" } });

  const first = await call(worker, env, "edit_image", { image: "abcd1234", instruction: "dusk" });
  assert.equal(first.isError, false);
  const next = await call(worker, env, "edit_image", {
    image: idOf(link(texts(first)[0])),
    instruction: "night",
  });

  assert.equal(next.isError, false);
  assert.match(link(texts(next)[0]), LINK);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.contents[0].parts[0].inline_data.data, PNG);
});

test("only the exact token opens the server", async () => {
  const worker = await freshWorker();
  const env = makeEnv();
  const status = async (token) => (await get(worker, env, `/${token}/mcp`)).status;

  assert.equal(await status(TOKEN), 200);
  for (const wrong of [TOKEN.slice(0, -1), `${TOKEN}x`, TOKEN.toUpperCase(), "x"]) {
    assert.equal(await status(wrong), 401, wrong);
  }
});

test("a server with no token configured lets nobody in", async () => {
  const worker = await freshWorker();
  for (const unset of [undefined, ""]) {
    const env = makeEnv({ MCP_AUTH_TOKEN: unset });
    assert.equal((await get(worker, env, "/undefined/mcp")).status, 401);
    assert.equal((await get(worker, env, "/mcp")).status, 401);
  }
});

const generate = (worker, env, args = {}) =>
  call(worker, env, "generate_image", { prompt: "a banana", ...args });
const images = (result) => result.content.filter((c) => c.type === "image").length;

test("without DAILY_IMAGE_LIMIT nothing is counted or refused", async (t) => {
  const calls = stubGemini(t);
  const worker = await freshWorker();
  for (const unset of [undefined, "", "  "]) {
    const env = makeEnv({ DAILY_IMAGE_LIMIT: unset });
    assert.equal(images(await generate(worker, env, { count: 4 })), 4);
    assert.ok([...env.IMAGES.entries.keys()].every((key) => key.startsWith("img:")));
  }
  assert.equal(calls.length, 12);
});

test("DAILY_IMAGE_LIMIT stops a batch midway, then refuses both tools", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T12:00:00Z") });
  const calls = stubGemini(t);
  const worker = await freshWorker();
  const env = makeEnv({ DAILY_IMAGE_LIMIT: "2" });
  await env.IMAGES.put("img:abcd1234", PNG);

  const batch = await generate(worker, env, { count: 4 });
  assert.equal(batch.isError, false);
  assert.equal(images(batch), 2);
  assert.match(texts(batch).at(-1), /Stopped after 2 of 4 .*Daily image limit reached \(2\)/);
  assert.deepEqual(env.IMAGES.entries.get("usage:2026-01-01"), {
    value: "2",
    metadata: undefined,
    ttl: 172800,
  });

  const again = await generate(worker, env);
  const edit = await call(worker, env, "edit_image", { image: "abcd1234", instruction: "dusk" });
  for (const refused of [again, edit]) {
    assert.equal(refused.isError, true);
    assert.match(texts(refused)[0], /Daily image limit reached \(2\)/);
  }
  assert.equal(calls.length, 2);
});

test("the daily limit starts again at 00:00 UTC", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T23:59:00Z") });
  stubGemini(t);
  const worker = await freshWorker();
  const env = makeEnv({ DAILY_IMAGE_LIMIT: "1" });

  assert.equal((await generate(worker, env)).isError, false);
  assert.equal((await generate(worker, env)).isError, true);
  t.mock.timers.setTime(new Date("2026-01-02T00:01:00Z").getTime());
  assert.equal((await generate(worker, env)).isError, false);
});

test("parallel calls do not share a slot", async (t) => {
  const calls = stubGemini(t);
  const worker = await freshWorker();
  const env = makeEnv({ DAILY_IMAGE_LIMIT: "3" });
  const read = env.IMAGES.get;
  // Answer late, with what was there when asked, so every call reads before any has written.
  env.IMAGES.get = async (key) => {
    const value = await read(key);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return value;
  };

  const results = await Promise.all([1, 2, 3, 4, 5].map(() => generate(worker, env)));

  assert.equal(results.filter((r) => !r.isError).length, 3);
  assert.equal(calls.length, 3);
});

test("zero or an unreadable DAILY_IMAGE_LIMIT generates nothing", async (t) => {
  const calls = stubGemini(t);
  const worker = await freshWorker();
  for (const setting of ["0", "ten", "-1", "2.5"]) {
    const result = await generate(worker, makeEnv({ DAILY_IMAGE_LIMIT: setting }));
    assert.equal(result.isError, true, setting);
    assert.match(texts(result)[0], /DAILY_IMAGE_LIMIT|Daily image limit/, setting);
  }
  assert.equal(calls.length, 0);
});

test("a count that cannot be saved is retried, and refused if it still fails", async (t) => {
  const calls = stubGemini(t);
  t.mock.method(console, "error", () => {});
  const worker = await freshWorker();
  const env = makeEnv({ DAILY_IMAGE_LIMIT: "5" });
  const put = env.IMAGES.put;
  let failures = 1;
  env.IMAGES.put = async (key, ...rest) => {
    if (key.startsWith("usage:") && failures-- > 0) throw new Error("KV PUT failed: 429");
    return put(key, ...rest);
  };

  assert.equal((await generate(worker, env)).isError, false);
  failures = Infinity;
  const refused = await generate(worker, env);

  assert.equal(refused.isError, true);
  assert.match(texts(refused)[0], /Could not record/);
  assert.equal(calls.length, 1);
});

test("an image that cannot be stored is still returned", async (t) => {
  stubGemini(t);
  t.mock.method(console, "error", () => {});
  const worker = await freshWorker();
  const env = makeEnv();
  await env.IMAGES.put("img:abcd1234", PNG);
  env.IMAGES.put = async () => {
    throw new Error("KV PUT failed: 413");
  };

  const batch = await generate(worker, env, { count: 2 });
  const edit = await call(worker, env, "edit_image", { image: "abcd1234", instruction: "dusk" });

  for (const [result, expected] of [[batch, 2], [edit, 1]]) {
    assert.equal(result.isError, false);
    assert.equal(images(result), expected);
    assert.match(texts(result)[0], /^Image not stored.*413.*\n.*seed /s);
  }
});
