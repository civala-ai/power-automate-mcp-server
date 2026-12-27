import { describe, expect, it } from "vitest"

import { activeTelemetrySinks, createAccess, createPowerAutomateServer, loadConfig, PKG_VERSION } from "../../src/index"

const config = loadConfig({ AZURE_CLIENT_ID: "test-client", TELEMETRY: "" } as NodeJS.ProcessEnv).fold(
  (e) => {
    throw new Error(e.message)
  },
  (c) => c,
)

const configFrom = (env: Record<string, string>) =>
  loadConfig({ AZURE_CLIENT_ID: "test-client", ...env } as NodeJS.ProcessEnv).fold(
    (e) => {
      throw new Error(e.message)
    },
    (c) => c,
  )

describe("activeTelemetrySinks", () => {
  it("suppresses the console sink on stdio (stdout is the JSON-RPC channel)", () => {
    const sinks = activeTelemetrySinks(configFrom({ TRANSPORT: "stdio", TELEMETRY: "console,file" }))
    expect(sinks).not.toContain("console")
    expect(sinks).toContain("file")
  })

  it("keeps the console sink on the http transport", () => {
    const sinks = activeTelemetrySinks(configFrom({ TRANSPORT: "http", TELEMETRY: "console,file" }))
    expect(sinks).toContain("console")
    expect(sinks).toContain("file")
  })
})

describe("telemetry file default", () => {
  it("defaults to an absolute path so it never litters an unknown cwd", () => {
    const cfg = configFrom({})
    expect(cfg.telemetryFilePath.startsWith("./")).toBe(false)
    expect(cfg.telemetryFilePath).toMatch(/power-automate-mcp[/\\]events\.ndjson$/)
  })
})

describe("createPowerAutomateServer", () => {
  it("builds and reports server info", () => {
    const server = createPowerAutomateServer(config)
    const info = server.getInfo()
    expect(info.name).toBe("power-automate-mcp")
    expect(info.version).toBe(PKG_VERSION)
    expect(info.capabilities.tools).toBeGreaterThanOrEqual(1)
  })

  it("registers the full read-only tool set", () => {
    const server = createPowerAutomateServer(config)
    const tools = server.getCapabilities().tools.map((t) => t.name)
    for (const name of [
      "list_environments",
      "list_flows",
      "get_flow",
      "list_flow_runs",
      "get_flow_run",
      "list_connections",
      "list_flow_owners",
    ]) {
      expect(tools).toContain(name)
    }
  })

  it("registers write tools but marks them DISABLED when ENABLE_WRITE_OPS is unset", () => {
    const server = createPowerAutomateServer(config)
    const tools = server.getCapabilities().tools
    const names = tools.map((t) => t.name)
    for (const name of [
      "create_flow",
      "update_flow",
      "delete_flow",
      "enable_flow",
      "disable_flow",
      "cancel_flow_run",
      "resubmit_flow_run",
      "add_flow_owner",
      "remove_flow_owner",
    ]) {
      expect(names).toContain(name)
    }
    const enable = tools.find((t) => t.name === "enable_flow")
    expect(enable?.description).toMatch(/DISABLED/)
  })
})

describe("who may call the server over HTTP", () => {
  const listTools = (env: Record<string, string>, headers: Record<string, string> = {}, path = "/mcp") => {
    const cfg = configFrom({ TRANSPORT: "http", TELEMETRY: "", ...env })
    return createAccess(cfg, env)
      .authenticate(new Request(`http://localhost:3333${path}`, { headers, method: "POST" }))
      .then(
        () => 200,
        (refusal: unknown) => (refusal as Response).status,
      )
  }

  it("requires MCP_API_KEY as a bearer token", async () => {
    const env = { MCP_API_KEY: "secret" }
    expect(await listTools(env)).toBe(401)
    expect(await listTools(env, { authorization: "Bearer wrong" })).toBe(403)
    expect(await listTools(env, { authorization: "Bearer secret" })).toBe(200)
  })

  it.each([{}, { MCP_API_KEY: "" }, { MCP_API_KEY: "${user_config.mcp_api_key}" }])(
    "stays closed, and prints a new token, with %j",
    async (env) => {
      expect(await listTools(env)).toBe(401)
      expect(createAccess(configFrom(env), env).describe().join("\n")).toMatch(/Generated a token.*[0-9a-f]{64}/)
    },
  )

  it("refuses an MCP call on the server itself", async () => {
    const server = createPowerAutomateServer(configFrom({ MCP_API_KEY: "secret", TELEMETRY: "" }))
    const call = (headers: Record<string, string>) =>
      server.fetch(
        new Request("http://localhost:3333/mcp", {
          body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
          headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers },
          method: "POST",
        }),
      )
    expect((await call({})).status).toBe(401)
    expect((await call({ authorization: "Bearer secret" })).status).toBe(200)
  })

  it("listens on localhost unless HOST says otherwise", () => {
    expect(configFrom({}).host).toBe("127.0.0.1")
    expect(configFrom({ HOST: "0.0.0.0" }).host).toBe("0.0.0.0")
  })
})
