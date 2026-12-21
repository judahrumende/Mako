#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
const server = new McpServer({name:"sellbird-fixture", version:"1.0.0"});
server.tool("companies_list", () => ({
  content: [{type:"text",text:JSON.stringify([{id:"c1",domain:"example.com",name:"Example",
    description:"Example company",created_at:"2025-01-01T00:00:00"}])}]
}));
await server.connect(new StdioServerTransport());
