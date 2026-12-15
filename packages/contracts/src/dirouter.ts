import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { SignInUrl } from "./providerSetup.ts";

/** Where the dirouter site returns a sign-in; the environment serves it without a credential. */
export const DIROUTER_CALLBACK_PATH = "/api/dirouter/callback";

export const DirouterProfile = Schema.Struct({
  email: Schema.String,
  username: Schema.String,
  /** US dollars. */
  balance: Schema.Number,
  concurrency: Schema.Number,
});
export type DirouterProfile = typeof DirouterProfile.Type;

/** The agents dirouter can serve; each gets its own provider instance and API key. */
export const DirouterProvider = Schema.Literals(["claude", "codex"]);
export type DirouterProvider = typeof DirouterProvider.Type;

/** The provider instance connecting an agent creates; removing it disconnects the agent. */
export const DIROUTER_PROVIDER_INSTANCES: Record<DirouterProvider, ProviderInstanceId> = {
  claude: ProviderInstanceId.make("dirouterClaude"),
  codex: ProviderInstanceId.make("dirouterCodex"),
};

/** A group the account's API keys can bill to; its multiplier scales the price of every request. */
export const DirouterGroup = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  provider: DirouterProvider,
  rateMultiplier: Schema.Number,
});
export type DirouterGroup = typeof DirouterGroup.Type;

export const DirouterAccount = Schema.Struct({
  /** The dirouter site this environment signs in to. */
  siteUrl: Schema.String,
  /** `unavailable`: the environment holds a sign-in, but the site didn't answer. */
  status: Schema.Literals(["signedOut", "signedIn", "unavailable"]),
  profile: Schema.NullOr(DirouterProfile),
  /** Empty unless signed in. */
  groups: Schema.Array(DirouterGroup),
});
export type DirouterAccount = typeof DirouterAccount.Type;

export const DirouterSignInStartInput = Schema.Struct({
  /** Where the site returns to after approval; null when it can't reach the environment. */
  callbackUrl: Schema.NullOr(SignInUrl),
});
export type DirouterSignInStartInput = typeof DirouterSignInStartInput.Type;

export const DirouterSignInStartResult = Schema.Struct({ authorizationUrl: SignInUrl });
export type DirouterSignInStartResult = typeof DirouterSignInStartResult.Type;

export const DirouterSignInCompleteInput = Schema.Struct({
  /** The address the browser was sent to after approving. */
  callbackUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type DirouterSignInCompleteInput = typeof DirouterSignInCompleteInput.Type;

export const DirouterConnectProviderInput = Schema.Struct({
  provider: DirouterProvider,
  groupId: Schema.Number,
});
export type DirouterConnectProviderInput = typeof DirouterConnectProviderInput.Type;

export const DirouterDisconnectProviderInput = Schema.Struct({ provider: DirouterProvider });
export type DirouterDisconnectProviderInput = typeof DirouterDisconnectProviderInput.Type;

/** Safe to show: never carries the callback URL, codes, tokens or keys. */
export class DirouterAccountError extends Schema.TaggedError<DirouterAccountError>()(
  "DirouterAccountError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}
