import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import ceilings from "../../../conformance/tools_list_ceilings.json" with {
  type: "json",
};
import contract from "../../../contract/tools.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { inlineRefs, PROTOCOL_VERSION, Server } from "../src/protocol.ts";

// Journals and pid files go to a fresh directory, never the shared default data root.
process.env["CLAUDE_PLUGIN_DATA"] = mkdtempSync(join(tmpdir(), "reg-data-"));
process.env["CLAUDE_PROJECT_DIR"] = mkdtempSync(join(tmpdir(), "reg-proj-"));

function rpc(s: Server, line: string): Record<string, any> {
  const r = s.handleLine(line);
  assert.notEqual(r, null);
  return JSON.parse(r as string);
}

test("initialize reports the protocol version", () => {
  const r = rpc(
    new Server(),
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}',
  );
  assert.equal(r["id"], 1);
  assert.deepEqual(r["result"], {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: "register-ts", version: pkg.version },
  });
});

test("a notification gets no reply", () => {
  const s = new Server();
  assert.equal(
    s.handleLine('{"jsonrpc":"2.0","method":"notifications/initialized"}'),
    null,
  );
});

test("malformed input is a protocol error", () => {
  const s = new Server();
  assert.equal(rpc(s, "{nope")["error"].code, -32700);
  assert.equal(rpc(s, '{"id":2,"method":"x"}')["error"].code, -32601);
  assert.equal(
    rpc(s, '{"id":3,"method":"tools/call","params":{"name":"zzz"}}')["error"]
      .code,
    -32602,
  );
  assert.equal(rpc(s, "[1]")["error"].code, -32600);
});

test("a Server given a stub App runs tools/call and EOF through it", () => {
  const calls: [string, unknown, boolean][] = [];
  let eofs = 0;
  const stub = {
    call: (name: string, args: unknown, modelFacing: boolean) => {
      calls.push([name, args, modelFacing]);
      return name === "nope" ? null : { text: `stub ${name}`, isError: true };
    },
    onEof: () => {
      eofs += 1;
    },
  };
  const s = new Server(stub);
  const call = (params: unknown) =>
    rpc(
      s,
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params }),
    );
  assert.deepEqual(
    call({ name: "status", _meta: { "claudecode/toolUseId": "t" } }),
    {
      jsonrpc: "2.0",
      id: 7,
      result: {
        content: [{ type: "text", text: "stub status" }],
        isError: true,
      },
    },
  );
  call({ name: "log_item", arguments: { id: "a" } });
  assert.deepEqual(call({ name: "nope" })["error"], {
    code: -32602,
    message: "unknown tool: nope",
  });
  assert.deepEqual(calls, [
    ["status", {}, true],
    ["log_item", { id: "a" }, false],
    ["nope", {}, false],
  ]);
  assert.equal(eofs, 0);
  s.onEof();
  assert.equal(eofs, 1);
});

test("tools/list serves an object-typed inputSchema for every implemented tool", () => {
  const r = rpc(new Server(), '{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  const tools = r["result"].tools as { inputSchema: { type?: unknown } }[];
  assert.ok(tools.length > 0);
  for (const t of tools) assert.equal(t.inputSchema.type, "object");
});

// Claude Code rejects a tool whose inputSchema has no top-level type object, and one
// rejection hides every tool of the server; this covers the tools this build does not
// serve yet too (end_interview is a oneOf).
test("every contract tool input schema has a top-level object type", () => {
  const tools = Object.entries(
    contract.tools as unknown as Record<string, { input: { type?: unknown } }>,
  );
  assert.equal(tools.length, 17);
  for (const [name, tool] of tools) {
    assert.equal(tool.input.type, "object", `${name} input type`);
  }
});

// Issue #114: the served list inlines the shared $defs instead of repeating them per tool.
type ContractDoc = {
  $defs: Record<string, unknown>;
  tools: Record<string, { audience: string; input: unknown }>;
};

// Independent of inlineRefs: contract refs are all `#/$defs/<name>` leaves today.
function resolveExpected(
  node: unknown,
  defs: Record<string, unknown>,
): unknown {
  if (Array.isArray(node)) return node.map((v) => resolveExpected(v, defs));
  if (typeof node !== "object" || node === null) return node;
  const o = node as Record<string, unknown>;
  if (typeof o["$ref"] === "string") {
    return defs[o["$ref"].replace("#/$defs/", "")];
  }
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k, resolveExpected(v, defs)]),
  );
}

const hasBannedKey = (v: unknown): boolean => {
  if (Array.isArray(v)) return v.some(hasBannedKey);
  if (typeof v !== "object" || v === null) return false;
  return Object.entries(v).some(
    ([k, c]) =>
      k === "$defs" || k === "definitions" || k === "$ref" || hasBannedKey(c),
  );
};

test("tools/list serves the contract tools with refs inlined, no $defs, within the size ceilings", () => {
  const doc = contract as unknown as ContractDoc;
  const r = rpc(new Server(), '{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  const tools = r["result"].tools as {
    name: string;
    inputSchema: { type?: unknown };
  }[];
  const want = Object.keys(doc.tools).sort();
  assert.equal(want.length, 17);
  assert.deepEqual(tools.map((t) => t.name).sort(), want);
  for (const t of tools) {
    assert.ok(!hasBannedKey(t.inputSchema), `${t.name} has $defs or $ref`);
    assert.equal(t.inputSchema.type, "object", `${t.name} top-level type`);
    assert.deepEqual(
      t.inputSchema,
      resolveExpected(doc.tools[t.name]?.input, doc.$defs),
      `${t.name} inputSchema differs from the resolved contract input`,
    );
  }
  const model = tools.filter((t) => doc.tools[t.name]?.audience === "model");
  assert.equal(model.length, 9);
  const allChars = JSON.stringify(tools).length;
  const modelChars = JSON.stringify(model).length;
  assert.ok(
    allChars <= ceilings.all_tools_chars,
    `all tools ${allChars} chars`,
  );
  assert.ok(
    modelChars <= ceilings.model_tools_chars,
    `model tools ${modelChars} chars`,
  );
});

test("inlineRefs rejects bad refs", () => {
  const defs = {
    a: { type: "string" },
    loop: { $ref: "#/$defs/loop" },
    n: { x: { y: 1 } },
  };
  assert.deepEqual(inlineRefs({ p: { $ref: "#/$defs/a" } }, defs), {
    p: { type: "string" },
  });
  for (const [bad, message] of [
    [{ $ref: "#/$defs/missing" }, "unknown $ref #/$defs/missing"],
    [{ $ref: "#/definitions/a" }, "unsupported $ref #/definitions/a"],
    [{ $ref: "#/$defs/a", description: "x" }, "$ref object has sibling keys"],
    [{ $ref: "#/$defs/n/x" }, "unsupported $ref #/$defs/n/x"],
    [{ $ref: "#/$defs/loop" }, "more than 8 $ref resolutions at #/$defs/loop"],
  ] as const) {
    // `name: "Error"` pins the class: a RangeError (such as a stack overflow) fails.
    assert.throws(
      () => inlineRefs(bad, defs),
      { name: "Error", message },
      JSON.stringify(bad),
    );
  }
});

const callLine = (id: number, params: unknown): string =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params });

test("-32602 replies name the defect: no name, non-object arguments, unknown tool", () => {
  const s = new Server();
  assert.deepEqual(rpc(s, callLine(4, {})), {
    jsonrpc: "2.0",
    id: 4,
    error: { code: -32602, message: "malformed params: name is required" },
  });
  assert.deepEqual(rpc(s, callLine(5, { name: "status", arguments: [1] })), {
    jsonrpc: "2.0",
    id: 5,
    error: {
      code: -32602,
      message: "malformed params: arguments must be an object",
    },
  });
  assert.deepEqual(rpc(s, callLine(6, { name: "zzz" })), {
    jsonrpc: "2.0",
    id: 6,
    error: { code: -32602, message: "unknown tool: zzz" },
  });
});

test("-32600 invalid request: a line that is not an object, and an object with no method", () => {
  const s = new Server();
  assert.deepEqual(rpc(s, "[1]"), {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32600, message: "invalid request" },
  });
  assert.deepEqual(rpc(s, '{"jsonrpc":"2.0","id":7}'), {
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32600, message: "invalid request" },
  });
});

test("a response from the client gets no reply", () => {
  const s = new Server();
  assert.equal(s.handleLine('{"jsonrpc":"2.0","id":8,"result":{}}'), null);
  assert.equal(
    s.handleLine('{"jsonrpc":"2.0","id":9,"error":{"code":-1,"message":"no"}}'),
    null,
  );
});

test("ping replies with an empty result", () => {
  assert.deepEqual(
    rpc(new Server(), '{"jsonrpc":"2.0","id":10,"method":"ping"}'),
    { jsonrpc: "2.0", id: 10, result: {} },
  );
});

test("a hook-facing tool is rejected with _meta claudecode/toolUseId and served without it", () => {
  const s = new Server();
  const args = { session_id: "s-proto", prompt: "p" };
  assert.deepEqual(
    rpc(
      s,
      callLine(11, {
        name: "note_prompt",
        arguments: args,
        _meta: { "claudecode/toolUseId": "toolu_1" },
      }),
    )["result"],
    {
      content: [
        {
          type: "text",
          text: "note_prompt is hook-facing: a call carrying _meta claudecode/toolUseId is rejected",
        },
      ],
      isError: true,
    },
  );
  assert.deepEqual(
    rpc(s, callLine(12, { name: "note_prompt", arguments: args }))["result"],
    { content: [{ type: "text", text: "{}" }], isError: false },
  );
});

test("inlineRefs follows a chain of 8 $ref resolutions and refuses a chain of 9", () => {
  const chain = (n: number): Record<string, unknown> => {
    const defs: Record<string, unknown> = { [`d${n}`]: { type: "string" } };
    for (let i = 1; i < n; i += 1)
      defs[`d${i}`] = { $ref: `#/$defs/d${i + 1}` };
    return defs;
  };
  assert.deepEqual(inlineRefs({ $ref: "#/$defs/d1" }, chain(8)), {
    type: "string",
  });
  assert.throws(() => inlineRefs({ $ref: "#/$defs/d1" }, chain(9)), {
    message: "more than 8 $ref resolutions at #/$defs/d9",
  });
});
