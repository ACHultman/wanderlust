import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMapServer } from './create-server';

// Run with `npm run mcp`. Speaks MCP over stdio; logs go to stderr so they stay out
// of the protocol stream.
const appUrl = process.env.WANDERLUST_URL || undefined;

createMapServer({ appUrl })
  .connect(new StdioServerTransport())
  .then(() => console.error('Wanderlust MCP server running on stdio'))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
