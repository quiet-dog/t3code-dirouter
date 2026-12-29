import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { CustomModelEntry } from "@t3tools/contracts/model";
import {
  DIROUTER_CALLBACK_PATH,
  DIROUTER_PROVIDER_INSTANCES,
  DirouterAccountError,
  type DirouterAccount as Account,
  type DirouterConnectProviderInput,
  type DirouterGroup,
  type DirouterProvider,
  type DirouterSignInStartInput,
} from "@t3tools/contracts/dirouter";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import { quoteCliArg } from "../provider/Drivers/CodexHomeLayout.ts";
import { BUNDLED_MODEL_MANIFEST } from "../provider/ModelManifest.ts";
import * as ServerSettings from "../serverSettings.ts";

const DEFAULT_SITE_URL = "https://dirouterai.com";
const siteUrlConfig = Config.String("T3CODE_DIROUTER_URL").pipe(
  Config.withDefault(DEFAULT_SITE_URL),
);

// A refusal comes back as a JSON-RPC error or as a result marked `isError`.
const ToolResult = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      isError: Schema.optional(Schema.Boolean),
      content: Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    }),
  ),
});
// The site's tools answer with one text block: its management API's status and JSON body.
const managementResult = <A extends Schema.Top>(data: A) =>
  Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Struct({ result: Schema.Struct({ data }) })),
  );
const decodeProfile = managementResult(
  Schema.Struct({
    email: Schema.String,
    username: Schema.String,
    balance: Schema.Number,
    concurrency: Schema.Number,
  }),
);
const decodeGroups = managementResult(
  Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      platform: Schema.String,
      rate_multiplier: Schema.Number,
      status: Schema.String,
    }),
  ),
);
const decodeCreatedKey = managementResult(Schema.Struct({ key: Schema.String }));

/** `signedOut`: no usable sign-in; `refused`: the site answered no; `unavailable`: no answer. */
class ToolFailure extends Schema.TaggedError<ToolFailure>()("DirouterToolFailure", {
  reason: Schema.Literals(["signedOut", "refused", "unavailable"]),
}) {}

// A composite group picks the upstream from the requested model, so it serves every agent.
const PLATFORM_PROVIDERS: Record<string, ReadonlyArray<DirouterProvider>> = {
  anthropic: ["claude"],
  openai: ["codex"],
  composite: ["claude", "codex"],
};
// Codex reads the key from this variable, so it never sits in its launch arguments.
const CODEX_KEY_VARIABLE = "DIROUTER_API_KEY";
/** The variable of an agent's instance that holds its API key. */
const KEY_VARIABLES: Record<DirouterProvider, string> = {
  claude: "ANTHROPIC_AUTH_TOKEN",
  codex: CODEX_KEY_VARIABLE,
};
const PROVIDERS = ["claude", "codex"] as const satisfies ReadonlyArray<DirouterProvider>;
const DRIVERS: Record<DirouterProvider, ProviderDriverKind> = {
  claude: ProviderDriverKind.make("claudeAgent"),
  codex: ProviderDriverKind.make("codex"),
};

const decodeClaudeModels = HttpClientResponse.schemaBodyJson(
  Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
);
const decodeCodexModels = HttpClientResponse.schemaBodyJson(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        slug: Schema.String,
        display_name: Schema.optional(Schema.NullOr(Schema.String)),
        visibility: Schema.optional(Schema.NullOr(Schema.String)),
        supported_reasoning_levels: Schema.optional(
          Schema.NullOr(Schema.Array(Schema.Struct({ effort: Schema.String }))),
        ),
      }),
    ),
  }),
);

/**
 * The models an agent's instance lists: what the key's group serves. Served models the agent
 * doesn't know become custom models, and the ones it knows that aren't served are hidden.
 */
function modelSetup(provider: DirouterProvider, served: ReadonlyArray<CustomModelEntry>) {
  const builtIn = BUNDLED_MODEL_MANIFEST.providers?.[DRIVERS[provider]]?.models ?? [];
  const known = new Set(builtIn.flatMap((model) => [model.slug, ...(model.aliases ?? [])]));
  const offered = new Set(served.map((model) => model.slug));
  return {
    customModels: served.filter((model) => !known.has(model.slug)),
    hidden: builtIn.map((model) => ({
      model: model.slug,
      hidden: ![model.slug, ...(model.aliases ?? [])].some((id) => offered.has(id)),
    })),
  };
}

/** The site redirects only to https, or to this machine over http. */
function isServedCallback(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.pathname === DIROUTER_CALLBACK_PATH &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  );
}

/** How each agent reaches dirouter, as the site's own setup instructions configure it. */
function providerInstance(
  provider: DirouterProvider,
  siteUrl: string,
  key: string,
  customModels: ReadonlyArray<CustomModelEntry>,
): ProviderInstanceConfig {
  if (provider === "claude") {
    return {
      driver: DRIVERS.claude,
      displayName: "Claude (dirouter)",
      environment: [
        { name: "ANTHROPIC_BASE_URL", value: siteUrl, sensitive: false },
        { name: KEY_VARIABLES.claude, value: key, sensitive: true },
        { name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", value: "1", sensitive: false },
      ],
      config: { customModels },
    };
  }
  const setting = (name: string, value: string | boolean) =>
    `-c ${quoteCliArg(`${name}=${JSON.stringify(value)}`)}`;
  return {
    driver: DRIVERS.codex,
    displayName: "Codex (dirouter)",
    environment: [{ name: KEY_VARIABLES.codex, value: key, sensitive: true }],
    config: {
      customModels,
      launchArgs: [
        setting("model_provider", "dirouter"),
        setting("model_providers.dirouter.name", "dirouter"),
        // Codex appends /responses itself and adds no /v1.
        setting("model_providers.dirouter.base_url", `${siteUrl}/v1`),
        setting("model_providers.dirouter.wire_api", "responses"),
        setting("model_providers.dirouter.env_key", CODEX_KEY_VARIABLE),
        setting("model_providers.dirouter.requires_openai_auth", false),
        setting("model_providers.dirouter.supports_websockets", false),
      ].join(" "),
    },
  };
}

/**
 * This environment's dirouter account. The site is its own OAuth server and offers the account
 * as MCP tools, so the sign-in is kept and refreshed by the MCP OAuth client.
 */
export class DirouterAccount extends Context.Service<
  DirouterAccount,
  {
    readonly account: Effect.Effect<Account>;
    readonly startSignIn: (
      input: DirouterSignInStartInput,
    ) => Effect.Effect<{ readonly authorizationUrl: string }, DirouterAccountError>;
    /**
     * Finishes with the whole address the browser was sent to, pasted back by the user, then
     * connects each agent that isn't connected yet or whose API key the site no longer accepts.
     */
    readonly completeSignIn: (callbackUrl: string) => Effect.Effect<void, DirouterAccountError>;
    /** Finishes with the query the site sent to the callback this environment serves. */
    readonly completeRedirect: (search: string) => Effect.Effect<void, DirouterAccountError>;
    readonly signOut: Effect.Effect<void, DirouterAccountError>;
    /**
     * Creates an API key in the group and adds, or replaces, the agent's dirouter instance,
     * listing the models the group serves.
     */
    readonly connectProvider: (
      input: DirouterConnectProviderInput,
    ) => Effect.Effect<void, DirouterAccountError>;
    /** Removes the agent's dirouter instance. Its API key stays on the site. */
    readonly disconnectProvider: (
      provider: DirouterProvider,
    ) => Effect.Effect<void, DirouterAccountError>;
  }
>()("t3/dirouter/DirouterAccount") {}

const make = Effect.gen(function* () {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;
  const siteUrl = new URL(yield* siteUrlConfig).origin;
  const mcpUrl = `${siteUrl}/api/v1/mcp`;
  const server: ResolvedMcpServer = {
    name: "dirouter",
    transport: { type: "http", url: mcpUrl, headers: [] },
  };
  /** The callback the newest sign-in returns to, when this environment serves it. */
  let servedCallback: string | undefined;

  const fail = (error: McpClientOAuth.McpClientOAuthError) =>
    new DirouterAccountError({ detail: error.detail });
  const unavailable = () => new ToolFailure({ reason: "unavailable" });

  const send = (token: string, name: string, args: Record<string, unknown>) =>
    http
      .execute(
        HttpClientRequest.post(mcpUrl).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
          }),
          HttpClientRequest.bodyJsonUnsafe({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        ),
      )
      .pipe(
        // Never followed, so the token can't leave the site.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.timeout("15 seconds"),
        Effect.mapError(unavailable),
      );

  /** One of the site's account tools, called with this environment's sign-in. */
  const callTool = Effect.fn("DirouterAccount.callTool")(function* <A>(
    name: string,
    args: Record<string, unknown>,
    decode: (
      text: string,
    ) => Effect.Effect<{ readonly result: { readonly data: A } }, Schema.SchemaError>,
  ) {
    const token = yield* oauth.accessToken(server);
    if (token === undefined) return yield* new ToolFailure({ reason: "signedOut" });
    let response = yield* send(token, name, args);
    if (response.status === 401) {
      const refreshed = yield* oauth.accessToken(server, token);
      if (refreshed === undefined) return yield* new ToolFailure({ reason: "signedOut" });
      response = yield* send(refreshed, name, args);
    }
    const { result } = yield* HttpClientResponse.schemaBodyJson(ToolResult)(response).pipe(
      Effect.mapError(unavailable),
    );
    const text = result?.content[0]?.text;
    if (result === undefined || result.isError === true || text === undefined) {
      return yield* new ToolFailure({ reason: "refused" });
    }
    return (yield* decode(text).pipe(Effect.mapError(unavailable))).result.data;
  });

  const readGroups = callTool("user_list_groups", {}, decodeGroups).pipe(
    Effect.map((groups) =>
      groups.flatMap((group): ReadonlyArray<DirouterGroup> =>
        group.status !== "active"
          ? []
          : (PLATFORM_PROVIDERS[group.platform] ?? []).map((provider) => ({
              id: group.id,
              name: group.name,
              provider,
              rateMultiplier: group.rate_multiplier,
            })),
      ),
    ),
  );

  const account = Effect.gen(function* () {
    const [profile, groups] = yield* Effect.all(
      [
        callTool("user_get_profile", {}, decodeProfile).pipe(Effect.result),
        readGroups.pipe(Effect.orElseSucceed(() => [])),
      ],
      { concurrency: 2 },
    );
    if (profile._tag === "Success") {
      return { siteUrl, status: "signedIn", profile: profile.success, groups } as const;
    }
    // A grant that couldn't be refreshed right now is still a sign-in.
    const signedOut = profile.failure.reason === "signedOut" && !(yield* oauth.holdsToken(server));
    return {
      siteUrl,
      status: signedOut ? "signedOut" : "unavailable",
      profile: null,
      groups: [],
    } as const;
  }).pipe(Effect.withSpan("DirouterAccount.account"));

  /** The site's model list for an agent, asked with one of the account's API keys. */
  const requestModels = (provider: DirouterProvider, key: string) =>
    http
      .execute(
        HttpClientRequest.get(`${siteUrl}/v1/models`).pipe(
          HttpClientRequest.bearerToken(key),
          HttpClientRequest.acceptJson,
          // The catalog the site keeps for Codex: only what its Responses API can run.
          provider === "codex"
            ? HttpClientRequest.setUrlParam("format", "codex")
            : (request) => request,
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.timeout("15 seconds"),
      );

  /** What the key's group serves to the agent; none when the site doesn't say. */
  const servedModels = Effect.fn("DirouterAccount.servedModels")(function* (
    provider: DirouterProvider,
    key: string,
  ) {
    const response = yield* requestModels(provider, key).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
    );
    if (provider === "claude") {
      // A composite group lists every platform's models; Claude Code runs Claude's.
      return (yield* decodeClaudeModels(response)).data.flatMap(
        ({ id }): ReadonlyArray<CustomModelEntry> =>
          id.startsWith("claude") ? [{ slug: id }] : [],
      );
    }
    return (yield* decodeCodexModels(response)).models.flatMap(
      (model): ReadonlyArray<CustomModelEntry> =>
        // Image and video models are listed with no reasoning; an agent can't run on them.
        (model.visibility ?? "list") !== "list" ||
        !model.supported_reasoning_levels?.some((level) => level.effort !== "none")
          ? []
          : [{ slug: model.slug, ...(model.display_name ? { name: model.display_name } : {}) }],
    );
  });

  const startSignIn = Effect.fn("DirouterAccount.startSignIn")(function* (
    input: DirouterSignInStartInput,
  ) {
    if (input.callbackUrl !== null && !isServedCallback(input.callbackUrl)) {
      return yield* new DirouterAccountError({ detail: "That isn't this environment's address." });
    }
    const started = yield* oauth
      .start(server, input.callbackUrl ?? undefined)
      .pipe(Effect.mapError(fail));
    servedCallback = input.callbackUrl ?? undefined;
    return started;
  });

  const saveFailed = () =>
    new DirouterAccountError({ detail: "Couldn't save the dirouter provider. Try again." });
  const toError = (failure: ToolFailure, refused: string) =>
    new DirouterAccountError({
      detail:
        failure.reason === "signedOut"
          ? "Sign in to dirouter first."
          : failure.reason === "refused"
            ? refused
            : "Couldn't reach dirouter. Try again.",
    });

  const connect = Effect.fn("DirouterAccount.connect")(function* (
    provider: DirouterProvider,
    groupId: number,
  ) {
    const idempotencyKey = Base64Url.encode(yield* random.randomBytes(16));
    const created = yield* callTool(
      "user_create_api_key",
      { idempotency_key: idempotencyKey, body: { name: "T3 Code", group_id: groupId } },
      decodeCreatedKey,
    ).pipe(
      Effect.mapError((failure) =>
        toError(
          failure,
          "dirouter didn't create an API key. If you allowed read-only access, sign out, sign in again and allow changes.",
        ),
      ),
    );
    // Without the site's list the agent keeps its own models, so it still connects.
    const served = yield* servedModels(provider, created.key).pipe(Effect.orElseSucceed(() => []));
    const { customModels, hidden } =
      served.length === 0 ? { customModels: [], hidden: [] } : modelSetup(provider, served);
    const instanceId = DIROUTER_PROVIDER_INSTANCES[provider];
    yield* settings
      .updateProviderInstance(
        {
          operation: "upsert",
          instanceId,
          instance: providerInstance(provider, siteUrl, created.key, customModels),
        },
        { setModelsHidden: hidden.map((change) => ({ provider: instanceId, ...change })) },
      )
      .pipe(Effect.mapError(saveFailed));
  });

  const connectProvider = Effect.fn("DirouterAccount.connectProvider")(function* (
    input: DirouterConnectProviderInput,
  ) {
    const groups = yield* readGroups.pipe(
      Effect.mapError((failure) => toError(failure, "dirouter didn't list your groups.")),
    );
    // The key must bill to a group of the agent's own platform, or its requests are refused.
    if (!groups.some((group) => group.id === input.groupId && group.provider === input.provider)) {
      return yield* new DirouterAccountError({ detail: "That group isn't available any more." });
    }
    yield* connect(input.provider, input.groupId);
  });

  /**
   * Whether the site says an agent's key is gone: the account's owner deleted it, alone or with
   * the sign-in that made it. No answer, or any other one, isn't a no.
   */
  const keyRefused = (provider: DirouterProvider, key: string) =>
    requestModels(provider, key).pipe(
      Effect.map((response) => response.status === 401),
      Effect.orElseSucceed(() => false),
    );

  /**
   * Each agent with no instance yet, or with one whose key the site refuses, is connected to the
   * first group the site lists for it. An instance without a key of its own (none, or one kept
   * in a secret provider) was changed by hand and stays.
   */
  const connectUnusable = Effect.gen(function* () {
    const [{ providerInstances }, groups] = yield* Effect.all([settings.getSettings, readGroups], {
      concurrency: 2,
    });
    yield* Effect.forEach(
      PROVIDERS,
      Effect.fnUntraced(function* (provider) {
        const group = groups.find((candidate) => candidate.provider === provider);
        if (group === undefined) return;
        const instance = providerInstances[DIROUTER_PROVIDER_INSTANCES[provider]];
        if (instance !== undefined) {
          const key = instance.environment?.find(
            (variable) => variable.name === KEY_VARIABLES[provider],
          )?.value;
          if (typeof key !== "string" || key === "" || !(yield* keyRefused(provider, key))) return;
        }
        yield* connect(provider, group.id).pipe(Effect.ignore);
      }),
      { concurrency: 2, discard: true },
    );
  }).pipe(Effect.withSpan("DirouterAccount.connectUnusable"));

  const completeSignIn = Effect.fn("DirouterAccount.completeSignIn")(function* (
    callbackUrl: string,
  ) {
    yield* oauth.complete(server, callbackUrl).pipe(Effect.mapError(fail));
    // A sign-in that can't set an agent up is still a sign-in; the Account page offers each one.
    yield* connectUnusable.pipe(Effect.ignore);
  });

  const completeRedirect = Effect.fn("DirouterAccount.completeRedirect")(function* (
    search: string,
  ) {
    if (servedCallback === undefined) {
      return yield* new DirouterAccountError({ detail: "Start the sign-in to dirouter again." });
    }
    yield* completeSignIn(`${servedCallback}${search}`);
  });

  const signOut = oauth
    .signOut(server)
    .pipe(Effect.mapError(fail), Effect.withSpan("DirouterAccount.signOut"));

  const disconnectProvider = Effect.fn("DirouterAccount.disconnectProvider")(function* (
    provider: DirouterProvider,
  ) {
    yield* settings
      .updateProviderInstance({
        operation: "remove",
        instanceId: DIROUTER_PROVIDER_INSTANCES[provider],
      })
      .pipe(Effect.mapError(saveFailed));
  });

  return DirouterAccount.of({
    account,
    startSignIn,
    completeSignIn,
    completeRedirect,
    signOut,
    connectProvider,
    disconnectProvider,
  });
});

export const layer = Layer.effect(DirouterAccount, make);

const PAGE_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const page = (title: string, detail: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>T3 Code</title><style>body{font-family:system-ui;display:grid;place-items:center;min-height:90vh;margin:0}main{max-width:360px;padding:32px}h1{font-size:24px}p{line-height:1.6;opacity:.7}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`;

// The site's redirect carries no credential; the one-time state of a started sign-in is the proof.
export const callbackRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const dirouter = yield* DirouterAccount;
    return HttpRouter.add(
      "GET",
      DIROUTER_CALLBACK_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { search } = new URL(request.url, "http://localhost");
        const outcome = yield* dirouter.completeRedirect(search).pipe(Effect.result);
        const signedIn = outcome._tag === "Success";
        return HttpServerResponse.text(
          page(
            signedIn ? "Signed in to dirouter" : "dirouter sign-in didn’t finish",
            signedIn ? "Return to T3 Code. You can close this tab." : outcome.failure.message,
          ),
          {
            status: signedIn ? 200 : 400,
            contentType: "text/html; charset=utf-8",
            headers: PAGE_HEADERS,
          },
        );
      }),
    );
  }),
);
