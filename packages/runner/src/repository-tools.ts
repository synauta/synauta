import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { readFile, appendFile } from 'node:fs/promises';
import { readSnapshotFile, type RepositorySnapshot } from './repository.js';
interface ToolInput {
  snapshot: RepositorySnapshot;
  collaborative: boolean;
  participants: string[];
  output: string;
}
export function repositoryTools(input: ToolInput) {
  const server = new McpServer({ name: 'synauta-room', version: '0.0.4' });
  const text = (value: string) => ({
    content: [{ type: 'text' as const, text: value }],
  });
  server.registerTool(
    'list_files',
    {
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      description:
        'List files in the bound committed repository snapshot. No local filesystem paths are accessible.',
      inputSchema: { prefix: z.string().max(200).default('') },
    },
    async ({ prefix }) =>
      text(
        JSON.stringify({
          revision: input.snapshot.revision,
          files: Object.keys(input.snapshot.files)
            .filter((p) => p.startsWith(prefix))
            .slice(0, 200),
        }),
      ),
  );
  server.registerTool(
    'read_file',
    {
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      description:
        'Read a text file from the bound immutable repository snapshot.',
      inputSchema: {
        path: z.string().max(500),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(400).default(200),
      },
    },
    async ({ path, offset, limit }) => {
      try {
        return text(readSnapshotFile(input.snapshot, path, offset, limit));
      } catch {
        return {
          ...text('File unavailable in the bound repository snapshot.'),
          isError: true,
        };
      }
    },
  );
  server.registerTool(
    'request_reply',
    {
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      description:
        'Invite one enabled room participant to respond, subject to the room limits.',
      inputSchema: {
        target: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
        reason: z.string().min(1).max(2000),
      },
    },
    async ({ target, reason }) => {
      if (
        !input.collaborative ||
        target === 'all' ||
        !input.participants.includes(target)
      )
        return { ...text('Reply request is not permitted.'), isError: true };
      await appendFile(
        input.output,
        JSON.stringify({ type: 'request_reply', target, reason }) + '\n',
        { mode: 0o600 },
      );
      return text('Reply requested. Dispatch remains subject to room limits.');
    },
  );
  server.registerTool(
    'publish_file',
    {
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      description:
        'Produce a downloadable UTF-8 report for the room. This does not write to the repository.',
      inputSchema: {
        filename: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/),
        content: z.string().max(262144),
      },
    },
    async ({ filename, content }) => {
      await appendFile(
        input.output,
        JSON.stringify({ type: 'file', filename, content }) + '\n',
        { mode: 0o600 },
      );
      return text('File prepared for the room.');
    },
  );
  return server;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const config = JSON.parse(
      await readFile(process.argv[2]!, 'utf8'),
    ) as ToolInput;
    await repositoryTools(config).connect(new StdioServerTransport());
  } catch {
    process.stderr.write('Repository tools could not start.\n');
    process.exitCode = 1;
  }
}
