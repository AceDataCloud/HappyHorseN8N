const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HappyHorse } = require("../dist/nodes/HappyHorse/HappyHorse.node.js");
const { taskResult } = require("../dist/nodes/HappyHorse/helpers.js");
const {
  AceDataHappyHorseApi,
} = require("../dist/credentials/AceDataHappyHorseApi.credentials.js");
function context(
  parameters,
  responses,
  { count = 1, continueOnFail = false } = {},
) {
  const calls = [];
  let next = 0;
  return {
    calls,
    getInputData: () => Array.from({ length: count }, () => ({ json: {} })),
    getNode: () => ({
      name: "Test HappyHorse",
      type: "@acedatacloud/n8n-nodes-happyhorse.happyHorse",
      typeVersion: 1,
      position: [0, 0],
      parameters: {},
    }),
    getNodeParameter: (name, index, fallback) => {
      const p = Array.isArray(parameters) ? parameters[index] : parameters;
      return name in p ? p[name] : fallback;
    },
    continueOnFail: () => continueOnFail,
    helpers: {
      httpRequestWithAuthentication: async (credential, request) => {
        calls.push({ credential, ...request });
        const response = responses[next++];
        if (response instanceof Error) throw response;
        return response;
      },
      returnJsonArray: (data) => data.map((json) => ({ json })),
      constructExecutionMetaData: (data, meta) =>
        data.map((item) => ({ ...item, pairedItem: meta.itemData })),
    },
  };
}

const node = new HappyHorse();
const create = {
  resource: "video",
  operation: "generate",
  prompt:
    "A calm ocean at sunrise, gentle waves, slow cinematic camera movement",
  model: "happyhorse-1.1-t2v",
  duration: 3,
  resolution: "720P",
  aspectRatio: "16:9",
  simplify: true,
};

test("generation submits once asynchronously, keeps model selection and input pairing", async () => {
  const ctx = context(create, [{ task_id: "new-task", trace_id: "trace" }]);
  const [items] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, "https://api.acedata.cloud/happyhorse/videos");
  assert.equal(ctx.calls[0].credential, "aceDataHappyHorseApi");
  assert.equal(ctx.calls[0].body.async, true);
  assert.equal(ctx.calls[0].disableFollowRedirect, true);
  assert.equal(
    ctx.calls[0].body.model ?? ctx.calls[0].headers.model,
    create.model,
  );
  assert.deepEqual(items[0].json, {
    taskId: "new-task",
    status: "submitted",
    finished: false,
    successful: null,
    traceId: "trace",
  });
  assert.deepEqual(items[0].pairedItem, { item: 0 });
});
test("credential is masked and tested with a query-only empty batch", () => {
  const c = new AceDataHappyHorseApi();
  assert.equal(c.properties[0].typeOptions.password, true);
  assert.match(c.authenticate.properties.headers.Authorization, /Bearer/);
  assert.equal(c.test.request.url, "/happyhorse/tasks");
  assert.deepEqual(c.test.request.body, { action: "retrieve_batch", ids: [] });
});

test("task states distinguish acknowledgment, processing, success and failure", () => {
  assert.equal(taskResult({ id: "a", success: true }).finished, false);
  assert.equal(taskResult({ id: "a", response: { data: [] } }).finished, false);
  const completed = taskResult({ id: "a", finished_at: 1700000000,
    response: { success: true, data: [{ state: "succeeded", video_url: "https://example.com/a.mp4" }],
      cost: { amount: 1, currency: "credit" } } });
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.data[0].video_url, "https://example.com/a.mp4");
  assert.equal(completed.cost.amount, 1);
  assert.equal(
    taskResult({
      id: "a",
      state: "succeeded",
      response: { success: false, error: { code: "rejected" } },
    }).status,
    "failed",
  );
  const pending = taskResult({ id: "a", finished_at: null,
    response: { success: true, data: [{ state: "processing", video_url: "https://example.com/preview.mp4" }] } });
  assert.equal(pending.status, "processing");
  assert.equal(pending.data, null);
  for (const finished_at of [undefined, null, "1700000000", NaN, Infinity]) {
    const result = taskResult({ id: "a", finished_at,
      response: { success: true, data: [{ state: "succeeded", video_url: "https://example.com/preview.mp4" }] } });
    assert.equal(result.status, "processing");
    assert.equal(result.data, null);
  }
  for (const data of [[], [{ url: "https://example.com/image.jpg" }], [{ audio_url: "https://example.com/audio.mp3" }]]) {
    const missing = taskResult({ id: "a", finished_at: 1700000000, response: { success: true, data } });
    assert.equal(missing.status, "failed");
    assert.equal(missing.error.code, "missing_video");
    assert.equal(missing.data, null);
  }
});
test("query emits failed task data instead of treating it as a successful generation", async () => {
  const ctx = context(
    { resource: "task", operation: "get", taskId: "a", simplify: true },
    [{ id: "a", error: { code: "content_moderation", message: "Rejected" } }],
  );
  const [items] = await node.execute.call(ctx);
  assert.equal(items[0].json.successful, false);
  assert.equal(items[0].json.error.code, "content_moderation");
});
test("batch query emits separate items and preserves item links", async () => {
  const ctx = context(
    { resource: "task", operation: "getMany", taskIds: "a, b", simplify: true },
    [
      {
        items: [
          { id: "a" },
          { id: "b", response: { success: true, data: [] } },
        ],
      },
    ],
  );
  const [items] = await node.execute.call(ctx);
  assert.deepEqual(ctx.calls[0].body, {
    action: "retrieve_batch",
    ids: ["a", "b"],
  });
  assert.equal(items.length, 2);
  assert.deepEqual(items[1].pairedItem, { item: 0 });
});
test("empty or excessive batch IDs and missing tasks fail clearly", async () => {
  for (const taskIds of ["", Array(51).fill("id").join(",")]) {
    const ctx = context(
      { resource: "task", operation: "getMany", taskIds },
      [],
    );
    await assert.rejects(node.execute.call(ctx));
    assert.equal(ctx.calls.length, 0);
  }
  await assert.rejects(
    node.execute.call(
      context({ resource: "task", operation: "get", taskId: "missing" }, [{}]),
    ),
    /not found/i,
  );
});

test("single and batch queries reject wrong or duplicate task identities, including raw mode", async () => {
  for (const record of [
    { id: "other", response: { task_id: "other" } },
    { id: "requested", response: { task_id: "other" } },
    { id: "requested", task_id: "other" },
  ]) {
    for (const simplify of [true, false]) {
      const ctx = context({ resource: "task", operation: "get", taskId: "requested", simplify }, [record]);
      await assert.rejects(node.execute.call(ctx), /different task ID/);
    }
  }
  const duplicate = context({ resource: "task", operation: "getMany", taskIds: "a,b", simplify: true },
    [{ items: [{ id: "a" }, { id: "a" }] }], { continueOnFail: true });
  const [items] = await node.execute.call(duplicate);
  assert.equal(items.length, 1);
  assert.match(items[0].json.error, /duplicate task/);
  const uuid = "abcdef12-3456-7890-abcd-ef1234567890";
  const mixed = context({ resource: "task", operation: "get", taskId: uuid.toUpperCase(), simplify: false },
    [{ id: uuid, response: { task_id: uuid.toUpperCase() } }]);
  assert.equal((await node.execute.call(mixed))[0][0].json.id, uuid);
});
test("continue-on-fail preserves later inputs without retrying paid requests", async () => {
  const ctx = context(
    [create, create],
    [new Error("429 rate limit"), { task_id: "second" }],
    { count: 2, continueOnFail: true },
  );
  const [items] = await node.execute.call(ctx);
  assert.equal(ctx.calls.length, 2);
  assert.match(items[0].json.error, /429/);
  assert.equal(items[1].json.taskId, "second");
  assert.deepEqual(items[1].pairedItem, { item: 1 });
});
test("malformed acknowledgments and API errors fail", async () => {
  await assert.rejects(
    node.execute.call(context(create, [{ success: true }])),
    /task ID/i,
  );
  await assert.rejects(
    node.execute.call(
      context(create, [
        { success: false, error: { message: "Invalid request" } },
      ]),
    ),
    /Invalid request/i,
  );
});
test("raw task output remains unchanged", async () => {
  const raw = {
    id: "a",
    finished_at: 1,
    response: { success: true, data: [] },
    request: { prompt: "original" },
  };
  const [items] = await node.execute.call(
    context(
      { resource: "task", operation: "get", taskId: "a", simplify: false },
      [raw],
    ),
  );
  assert.deepEqual(items[0].json, raw);
});
test("the bounded polling workflow cannot submit Create again", () => {
  const w = require("../examples/generate-and-wait.json");
  const queue = ["Get Task"];
  const seen = new Set();
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    for (const branch of w.connections[name]?.main ?? [])
      for (const edge of branch) queue.push(edge.node);
  }
  assert.equal(seen.has("Create"), false);
  assert.equal(seen.has("Stop Waiting"), true);
  assert.equal(seen.has("Generation Failed"), true);
  assert.equal(w.nodes.find((n) => n.name === "Create").retryOnFail, false);
  assert.equal(JSON.stringify(w).includes("apiToken"), false);
});

test("first-frame mode sends its image and omits ratio", async () => {
  const ctx = context(
    {
      ...create,
      operation: "imageToVideo",
      model: "happyhorse-1.1-i2v",
      imageUrl: "https://example.com/frame.png",
    },
    [{ task_id: "i2v" }],
  );
  await node.execute.call(ctx);
  assert.equal(ctx.calls[0].body.action, "image_to_video");
  assert.equal(ctx.calls[0].body.image_url, "https://example.com/frame.png");
  assert.equal("ratio" in ctx.calls[0].body, false);
});
test("reference mode validates image count and operation-specific model", async () => {
  for (const invalid of [
    {
      operation: "referenceToVideo",
      model: "happyhorse-1.1-t2v",
      imageUrls: "https://example.com/a.png",
    },
    {
      operation: "referenceToVideo",
      model: "happyhorse-1.1-r2v",
      imageUrls: "",
    },
    {
      operation: "referenceToVideo",
      model: "happyhorse-1.1-r2v",
      imageUrls: Array(10).fill("https://example.com/a.png").join("\n"),
    },
  ]) {
    const ctx = context({ ...create, ...invalid }, []);
    await assert.rejects(node.execute.call(ctx));
    assert.equal(ctx.calls.length, 0);
  }
});
test("editing preserves audio choice and does not send generation duration", async () => {
  const ctx = context(
    {
      ...create,
      operation: "edit",
      model: "happyhorse-1.0-video-edit",
      videoUrl: "https://example.com/a.mp4",
      audioSetting: "origin",
      imageUrls: "",
    },
    [{ task_id: "edit" }],
  );
  await node.execute.call(ctx);
  assert.equal(ctx.calls[0].body.action, "video_edit");
  assert.equal(ctx.calls[0].body.audio_setting, "origin");
  assert.equal("duration" in ctx.calls[0].body, false);
  assert.equal("ratio" in ctx.calls[0].body, false);
});
test("generation duration is bounded before billing", async () => {
  for (const duration of [2, 16, 3.5]) {
    const ctx = context({ ...create, duration }, []);
    await assert.rejects(node.execute.call(ctx));
    assert.equal(ctx.calls.length, 0);
  }
});
