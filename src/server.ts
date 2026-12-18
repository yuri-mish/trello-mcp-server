import express from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { loadConfig } from './config.js';
import { getLogger } from './logging/logger.js';
import { errorMiddleware, requestLogMiddleware, traceMiddleware } from './logging/http.js';
import { loginRouter } from './auth/loginRouter.js';
import { OwnerPasswordProvider, SCOPE_READ, supportedScopes } from './auth/provider.js';
import { AuthStore } from './auth/store.js';
import { mcpMethodNotAllowed, mcpPostHandler, SERVER_INFO } from './mcp/server.js';

const config = loadConfig();


const log = getLogger('boot');

const store = new AuthStore(config.OAUTH_DATA_DIR);
const provider = new OwnerPasswordProvider(config, store);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY);

// Трасування має стояти першим, щоб traceId був у кожному наступному рядку логу.
app.use(traceMiddleware());
app.use(requestLogMiddleware());

// Перевірка живості — без авторизації, щоб nginx і Docker могли її смикати.
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, service: 'trello-mcp', version: SERVER_INFO.version, trello: config.trelloConfigured ? 'configured' : 'not_configured' });
});

// Сторінка підтвердження входу власником.
app.use(loginRouter(provider));

// Метадані OAuth, динамічна реєстрація клієнта, /authorize, /token, /revoke.
app.use(
  mcpAuthRouter({
    provider,
    issuerUrl: config.publicUrl,
    baseUrl: config.publicUrl,
    resourceServerUrl: config.mcpResourceUrl,
    resourceName: SERVER_INFO.title,
    scopesSupported: supportedScopes(config),
    // 0 = client_secret не протермінується. За замовчуванням SDK дає 30 днів,
    // після чого конектор мовчки перестав би працювати. Доступ і так обмежений
    // паролем власника на /login та PKCE; відкликати клієнта можна, видаливши
    // його запис із data/oauth-state.json.
    clientRegistrationOptions: { clientIdGeneration: true, clientSecretExpirySeconds: 0 }
  })
);

const bearer = requireBearerAuth({
  verifier: provider,
  requiredScopes: [SCOPE_READ],
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(config.mcpResourceUrl),
  expectedResource: config.mcpResourceUrl
});

app.post('/mcp', bearer, express.json({ limit: '4mb' }), mcpPostHandler(config));
app.get('/mcp', bearer, mcpMethodNotAllowed);
app.delete('/mcp', bearer, mcpMethodNotAllowed);

app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
app.use(errorMiddleware());

const server = app.listen(config.PORT, config.HOST, () => {
  log.info(
    {
      op: 'boot.listen',
      bindHost: config.HOST,
      port: config.PORT,
      publicUrl: config.publicUrl.href,
      resource: config.mcpResourceUrl.href,
      logLevel: config.LOG_LEVEL,
      writeEnabled: config.TRELLO_WRITE_ENABLED,
      allowedBoards: config.allowedBoards.length,
      trelloConfigured: config.trelloConfigured,
      clients: store.listClients().length
    },
    'trello-mcp listening'
  );
  if (!config.trelloConfigured) {
    log.warn({ op: 'boot.trello' }, 'TRELLO_API_KEY / TRELLO_TOKEN not set: tools will return an error');
  }
});

async function shutdown(signal: string): Promise<void> {
  log.info({ op: 'boot.shutdown', signal }, 'shutting down');
  server.close();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  log.error({ op: 'process.unhandledRejection', err: reason }, 'unhandled rejection');
});
process.on('uncaughtException', (err) => {
  log.fatal({ op: 'process.uncaughtException', err }, 'uncaught exception');
  process.exit(1);
});
