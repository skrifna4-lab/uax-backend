import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { env } from '../config/env.ts';
import { type AuthEnv, requireUserAuth } from '../lib/auth-token.ts';
import { dlRoutes } from '../routes/dl.ts';
import {
  createOrRotateMcpToken,
  getMcpConnectionForUser,
  revokeMcpToken,
  verifyMcpPathToken,
} from './mcp-auth.service.ts';
import { executeMcpTool, MCP_TOOLS } from './mcp-tools.ts';

const SUPPORTED_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

function buildPublicOrigin(c: Context): string {
  const xfProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const xfHost = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host')?.trim();
  if (xfHost) {
    const proto = xfProto || (xfHost.includes('localhost') || xfHost.startsWith('127.') ? 'http' : 'https');
    return `${proto}://${xfHost}`;
  }
  return new URL(c.req.url).origin;
}

function formatAdminResponse(
  origin: string,
  conn: Awaited<ReturnType<typeof getMcpConnectionForUser>>,
) {
  if (!conn.active || !conn.path) {
    return {
      ok: true,
      active: false,
      tools_count: MCP_TOOLS.length,
    };
  }
  const cleanOrigin = origin.replace(/\/+$/, '');
  const mcpOrigin = (env.MCP_PUBLIC_URL || cleanOrigin).replace(/\/+$/, '');
  const url = `${mcpOrigin}${conn.path}`;
  return {
    ok: true,
    ...conn,
    url,
    fallback_url: `${cleanOrigin}${conn.path}`,
    tools_count: MCP_TOOLS.length,
    mcpConfig: {
      mcpServers: {
        'uax-academico': {
          type: 'http',
          url,
        },
      },
    },
  };
}

// ============================================================
// Rutas de Administración para la App ([app uax] Configuración)
// ============================================================
export const mcpAdminRoutes = new Hono<AuthEnv>();
mcpAdminRoutes.use('*', requireUserAuth);

mcpAdminRoutes.get('/connection', async (c) => {
  const { idUser } = c.get('authUser');
  const conn = await getMcpConnectionForUser(idUser);
  return c.json(formatAdminResponse(buildPublicOrigin(c), conn));
});

const createMcpSchema = z
  .object({
    rotate: z.boolean().optional().default(false),
    label: z.string().trim().min(1).max(120).optional(),
  })
  .optional()
  .default({});

mcpAdminRoutes.post('/connection', async (c) => {
  const { idUser, codigo } = c.get('authUser');
  const raw = await c.req.json().catch(() => ({}));
  const parsed = createMcpSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Payload inválido' }, 400);
  }
  const { connection, created } = await createOrRotateMcpToken(idUser, codigo, {
    rotate: parsed.data.rotate,
    label: parsed.data.label,
  });
  return c.json(formatAdminResponse(buildPublicOrigin(c), connection), created ? 201 : 200);
});

mcpAdminRoutes.delete('/connection', async (c) => {
  const { idUser } = c.get('authUser');
  const res = await revokeMcpToken(idUser);
  return c.json(res);
});

// ============================================================
// Servidor MCP Streamable HTTP: /mcp/:codigo/:token
// ============================================================
export const mcpServerRoutes = new Hono();

async function handleJsonRpcMessage(
  auth: NonNullable<Awaited<ReturnType<typeof verifyMcpPathToken>>>,
  msg: JsonRpcRequest,
  publicOrigin: string,
): Promise<Record<string, unknown> | null> {
  const id = msg.id;
  const method = String(msg.method || '');

  // Notificaciones sin id no devuelven cuerpo JSON-RPC
  if (id === undefined || id === null) {
    return null;
  }

  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const rpcErr = (code: number, message: string) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });

  if (method === 'initialize') {
    const clientVer = String(msg.params?.protocolVersion || '').trim();
    return ok({
      protocolVersion: clientVer || SUPPORTED_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
      },
      serverInfo: {
        name: 'uax-mcp',
        version: '2.0.0',
      },
      instructions:
        'Servidor MCP académico personal de UAX (UAC). Además de consultar perfil, cursos, docentes, compañeros, horario, notas/asistencia ERP y gestionar entregas en Moodle, cuenta con un PROXY INVERSO DE STREAMING SIN LOGIN: todos los archivos devuelven download_url y preview_url directos y firmados por 24h (NO requieren sesión en Moodle). Usa find_files_across_courses(category="silabo") para traer los sílabos de todos los cursos con un enlace zip_download_url listo para descargar en un solo .zip, get_course_files para archivos de un curso, create_files_zip para armar paquetes ZIP personalizados y read_file_content para leer texto/código inline.',
    });
  }

  if (method === 'ping') {
    return ok({});
  }

  if (method === 'prompts/list') {
    return ok({ prompts: [] });
  }

  if (method === 'logging/setLevel') {
    return ok({});
  }

  if (method === 'tools/list') {
    return ok({ tools: MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = String(msg.params?.name || '');
    const toolArgs =
      msg.params?.arguments && typeof msg.params.arguments === 'object'
        ? (msg.params.arguments as Record<string, unknown>)
        : {};
    if (!toolName) {
      return rpcErr(-32602, 'Falta params.name en tools/call');
    }
    try {
      const result = await executeMcpTool(auth, toolName, toolArgs, { baseUrl: publicOrigin });
      return ok({
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      });
    } catch (err) {
      return ok({
        isError: true,
        content: [
          {
            type: 'text',
            text: err instanceof Error ? err.message : 'Error ejecutando herramienta MCP.',
          },
        ],
      });
    }
  }

  if (method === 'resources/list') {
    return ok({
      resources: [
        {
          uri: 'uax://profile',
          name: 'Perfil del Estudiante UAX',
          description: 'Datos personales y académicos completos para rellenar informes.',
          mimeType: 'application/json',
        },
        {
          uri: 'uax://tasks/pending',
          name: 'Tareas Recientes y Pendientes (En Vivo)',
          description: 'Listado en tiempo real de tareas abiertas y borradores en Moodle.',
          mimeType: 'application/json',
        },
      ],
    });
  }

  if (method === 'resources/read') {
    const uri = String(msg.params?.uri || '');
    if (uri === 'uax://profile') {
      const data = await executeMcpTool(auth, 'get_student_profile', {});
      return ok({
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      });
    }
    if (uri === 'uax://tasks/pending') {
      const data = await executeMcpTool(auth, 'get_pending_tasks', {});
      return ok({
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      });
    }
    return rpcErr(-32602, `Recurso MCP no encontrado: ${uri}`);
  }

  return rpcErr(-32601, `Método MCP no soportado: ${method}`);
}

async function handleMcpPost(c: Context) {
  const auth = await verifyMcpPathToken(c.req.param('codigo') || '', c.req.param('token') || '');
  if (!auth) {
    return c.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Token MCP inválido, revocado o usuario no coincide.' },
      },
      401,
    );
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } },
      400,
    );
  }

  const sessionHeader =
    c.req.header('mcp-session-id')?.trim() || `uax_${auth.codigo}_${randomUUID().slice(0, 8)}`;
  const protoVersion =
    c.req.header('mcp-protocol-version')?.trim() || SUPPORTED_PROTOCOL_VERSION;
  const accept = (c.req.header('accept') || '').toLowerCase();
  const wantsSseOnly = accept.includes('text/event-stream') && !accept.includes('application/json');

  const sendPayload = (payload: unknown) => {
    if (wantsSseOnly) {
      return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
          'Mcp-Session-Id': sessionHeader,
          'MCP-Protocol-Version': protoVersion,
        },
      });
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Mcp-Session-Id': sessionHeader,
        'MCP-Protocol-Version': protoVersion,
      },
    });
  };

  if (Array.isArray(body)) {
    const publicOrigin = buildPublicOrigin(c);
    const results: Record<string, unknown>[] = [];
    for (const item of body) {
      if (item && typeof item === 'object') {
        const res = await handleJsonRpcMessage(auth, item as JsonRpcRequest, publicOrigin);
        if (res) results.push(res);
      }
    }
    if (results.length === 0) {
      return new Response(null, {
        status: 202,
        headers: {
          'Mcp-Session-Id': sessionHeader,
          'MCP-Protocol-Version': protoVersion,
        },
      });
    }
    return sendPayload(results);
  }

  if (!body || typeof body !== 'object') {
    return c.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Solicitud JSON-RPC inválida' } },
      400,
    );
  }

  const reply = await handleJsonRpcMessage(auth, body as JsonRpcRequest, buildPublicOrigin(c));
  if (!reply) {
    return new Response(null, {
      status: 202,
      headers: {
        'Mcp-Session-Id': sessionHeader,
        'MCP-Protocol-Version': protoVersion,
      },
    });
  }
  return sendPayload(reply);
}

async function handleMcpGet(c: Context) {
  const auth = await verifyMcpPathToken(c.req.param('codigo') || '', c.req.param('token') || '');
  if (!auth) {
    return c.json({ ok: false, error: 'Token MCP inválido o revocado.' }, 401);
  }

  const accept = (c.req.header('accept') || '').toLowerCase();
  if (accept.includes('text/event-stream')) {
    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode(`: uax-mcp ready for ${auth.codigo}\n\n`));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        Connection: 'keep-alive',
      },
    });
  }

  return c.json({
    ok: true,
    server: 'uax-mcp',
    protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
    user: auth.codigo,
    label: auth.label,
    tools_count: MCP_TOOLS.length,
    tools: MCP_TOOLS.map((t) => t.name),
  });
}

async function handleMcpDelete(c: Context) {
  const auth = await verifyMcpPathToken(c.req.param('codigo') || '', c.req.param('token') || '');
  if (!auth) {
    return c.json({ ok: false, error: 'Token MCP inválido o revocado.' }, 401);
  }
  return c.json({ ok: true, closed: true });
}

mcpServerRoutes.post('/:codigo/:token', handleMcpPost);
mcpServerRoutes.post('/:codigo/:token/', handleMcpPost);
mcpServerRoutes.get('/:codigo/:token', handleMcpGet);
mcpServerRoutes.get('/:codigo/:token/', handleMcpGet);
mcpServerRoutes.delete('/:codigo/:token', handleMcpDelete);
mcpServerRoutes.delete('/:codigo/:token/', handleMcpDelete);

// ============================================================
// App independiente para túnel MCP dedicado (puerto MCP_PORT=8654)
// ============================================================
export const mcpStandaloneApp = new Hono();

mcpStandaloneApp.use(
  '*',
  cors({
    origin: env.CORS_ORIGIN === '*' ? '*' : env.CORS_ORIGIN.split(',').map((s) => s.trim()),
    allowMethods: ['GET', 'POST', 'DELETE', 'HEAD', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'Last-Event-ID',
      'Mcp-Session-Id',
      'MCP-Protocol-Version',
    ],
    exposeHeaders: ['Mcp-Session-Id', 'MCP-Protocol-Version'],
    maxAge: 86400,
  }),
);

mcpStandaloneApp.get('/', (c) =>
  c.json({
    ok: true,
    service: 'uax-mcp',
    protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
    endpoint_format: '/mcp/<codigo_estudiante>/<token_mcp>',
    tools_count: MCP_TOOLS.length,
  }),
);

mcpStandaloneApp.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'uax-mcp',
    port: env.MCP_PORT,
    public_url: env.MCP_PUBLIC_URL,
    tools_count: MCP_TOOLS.length,
  }),
);

// Montar en /mcp/:codigo/:token y también en /:codigo/:token como alias directo
mcpStandaloneApp.route('/dl', dlRoutes);
mcpStandaloneApp.route('/mcp', mcpServerRoutes);
mcpStandaloneApp.route('/', mcpServerRoutes);
