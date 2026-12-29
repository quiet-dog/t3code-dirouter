import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DIROUTER_CALLBACK_PATH,
  DIROUTER_PROVIDER_INSTANCES,
  type DirouterGroup,
  type DirouterProvider,
} from "@t3tools/contracts/dirouter";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMcpSignInDialog } from "../chat/McpSignInDialog";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

/** Settings → Account: the environment's dirouter sign-in, with its profile and balance. */
export function AccountSettingsPanel() {
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment === null ? (
        <AccountSection>{null}</AccountSection>
      ) : (
        <AccountSections
          key={environment.environmentId}
          environmentId={environment.environmentId}
        />
      )}
    </SettingsPageContainer>
  );
}

function AccountSection({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  return (
    <SettingsSection id="dirouter-account" title={gt`dirouter account`}>
      {children}
    </SettingsSection>
  );
}

/**
 * The address dirouter returns a sign-in to, when it can reach this environment: over https, or
 * on this machine. Otherwise the user pastes back the address their browser was sent to.
 */
function servedCallbackUrl(httpBaseUrl: string | undefined) {
  if (httpBaseUrl === undefined) return null;
  const url = new URL(DIROUTER_CALLBACK_PATH, httpBaseUrl);
  return url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    ? url.toString()
    : null;
}

function AccountSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.dirouterAccount({ environmentId, input: {} }),
    m,
  );
  const canManage = useAtomValue(
    serverEnvironment.dirouterSignInStart.permissionAtom(environmentId),
  );
  const callbackUrl = servedCallbackUrl(
    Option.getOrUndefined(usePreparedConnection(environmentId))?.httpBaseUrl,
  );
  const start = useAtomCommand(serverEnvironment.dirouterSignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.dirouterSignInComplete, {
    reportFailure: false,
  });
  const signOut = useAtomCommand(serverEnvironment.dirouterSignOut, { reportFailure: false });
  const [starting, setStarting] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const refresh = query.refresh;

  const pasteBack = useMcpSignInDialog({
    server: "dirouter",
    start: async () => {
      const result = await start({ environmentId, input: { callbackUrl: null } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (pasted) => {
      const result = await complete({ environmentId, input: { callbackUrl: pasted } });
      if (result._tag === "Failure")
        return { ok: false, message: formatEnvironmentQueryError(result.cause, m) };
      refresh();
      return { ok: true, value: null };
    },
  });

  const signIn = async () => {
    if (callbackUrl === null) return pasteBack.begin();
    setStarting(true);
    const result = await start({ environmentId, input: { callbackUrl } });
    setStarting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't start signing in to dirouter`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    try {
      await ensureLocalApi().shell.openExternal(result.value.authorizationUrl);
      setWaiting(true);
    } catch {
      // A blocked pop-up: the dialog's own button opens the page from a click.
      void pasteBack.begin();
    }
  };

  const leave = async () => {
    setSigningOut(true);
    const result = await signOut({ environmentId, input: {} });
    setSigningOut(false);
    setWaiting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't sign out of dirouter`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    refresh();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dirouter finishes the sign-in in another tab or the system browser; coming back is when it may have finished.
  useEffect(() => {
    if (!waiting) return;
    const check = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [waiting, refresh]);

  const account = query.data;
  if (account === null) {
    return (
      <AccountSection>
        {query.error === null ? (
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <Spinner size="sm" tone="muted" />
                <T>Checking your dirouter account…</T>
              </span>
            }
            role="status"
            aria-live="polite"
            aria-busy="true"
          />
        ) : (
          <SettingsRow
            title={<T>Couldn't check your dirouter account</T>}
            description={<span role="alert">{query.error}</span>}
            control={
              <Button variant="outline" size="sm" onClick={() => refresh()}>
                <T>Try again</T>
              </Button>
            }
          />
        )}
      </AccountSection>
    );
  }

  const signOutButton = canManage ? (
    <Button
      variant="outline"
      size="sm"
      disabled={signingOut}
      aria-busy={signingOut}
      onClick={() => void leave()}
    >
      {signingOut ? <T>Signing out…</T> : <T>Sign out</T>}
    </Button>
  ) : null;

  if (account.status === "signedOut") {
    return (
      <AccountSection>
        <SettingsRow
          title={<T>Not signed in</T>}
          description={
            waiting ? (
              <span role="status">
                <T>Finish signing in on dirouter, then come back here.</T>
              </span>
            ) : (
              <T>
                Sign in to connect your agents. Each gets an API key and the models your dirouter
                account offers.
              </T>
            )
          }
          control={
            canManage ? (
              <Button
                size="sm"
                disabled={starting}
                aria-busy={starting}
                onClick={() => void signIn()}
              >
                {waiting ? <T>Sign in again</T> : <T>Sign in</T>}
              </Button>
            ) : null
          }
        />
        {pasteBack.dialog}
      </AccountSection>
    );
  }

  if (account.status === "unavailable" || account.profile === null) {
    return (
      <AccountSection>
        <SettingsRow
          title={<T>Couldn't reach dirouter</T>}
          description={
            <T>You're still signed in. Your profile and balance show once it answers.</T>
          }
          control={
            <div className="flex items-center gap-1.5">
              <Button variant="outline" size="sm" onClick={() => refresh()}>
                <T>Try again</T>
              </Button>
              {signOutButton}
            </div>
          }
        />
      </AccountSection>
    );
  }

  const { profile, siteUrl, groups } = account;
  return (
    <>
      <AccountSection>
        <SettingsRow
          title={profile.username || profile.email}
          description={profile.username ? profile.email : undefined}
          control={signOutButton}
        />
        <SettingsRow
          title={<T>Balance</T>}
          control={
            <div className="flex items-center gap-3">
              <Balance amount={profile.balance} />
              <Button
                variant="outline"
                size="sm"
                onClick={() => void ensureLocalApi().shell.openExternal(siteUrl)}
              >
                <ExternalLinkIcon aria-hidden />
                <T>Open dirouter</T>
              </Button>
            </div>
          }
        />
      </AccountSection>
      <SettingsSection
        id="dirouter-agents"
        title={gt`Agents`}
        description={gt`Connecting an agent creates an API key on dirouter and adds it to your providers with the models your account offers. Its requests spend your dirouter balance.`}
      >
        {PROVIDERS.map((provider) => (
          <ProviderRow
            key={provider}
            environmentId={environmentId}
            provider={provider}
            groups={groups.filter((group) => group.provider === provider)}
            canManage={canManage}
          />
        ))}
      </SettingsSection>
    </>
  );
}

function Balance({ amount }: { readonly amount: number }) {
  const locale = useLocale();
  return (
    <span className="text-sm font-medium tabular-nums">
      {new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(amount)}
    </span>
  );
}

const PROVIDERS = ["claude", "codex"] as const satisfies ReadonlyArray<DirouterProvider>;
const PROVIDER_NAMES: Record<DirouterProvider, string> = { claude: "Claude", codex: "Codex" };

function ProviderRow({
  environmentId,
  provider,
  groups,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: DirouterProvider;
  readonly groups: ReadonlyArray<DirouterGroup>;
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const name = PROVIDER_NAMES[provider];
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const connected =
    settings?.providerInstances[DIROUTER_PROVIDER_INSTANCES[provider]] !== undefined;
  const connect = useAtomCommand(serverEnvironment.dirouterConnectProvider, {
    reportFailure: false,
  });
  const disconnect = useAtomCommand(serverEnvironment.dirouterDisconnectProvider, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<number | null>(null);
  const group = groups.find((candidate) => candidate.id === chosen) ?? groups[0];

  const run = async (action: "connect" | "disconnect") => {
    setBusy(true);
    const result =
      action === "disconnect"
        ? await disconnect({ environmentId, input: { provider } })
        : group === undefined
          ? undefined
          : await connect({ environmentId, input: { provider, groupId: group.id } });
    setBusy(false);
    if (result?._tag !== "Failure") return;
    toastManager.add({
      type: "error",
      title:
        action === "connect"
          ? gt`Couldn't connect ${{ name }} to dirouter`
          : gt`Couldn't disconnect ${{ name }} from dirouter`,
      description: formatEnvironmentQueryError(result.cause, m),
    });
  };

  const control = !canManage ? null : connected ? (
    <Button
      variant="outline"
      size="sm"
      disabled={busy}
      aria-busy={busy}
      aria-label={gt`Disconnect ${{ name }} from dirouter`}
      onClick={() => void run("disconnect")}
    >
      <T>Disconnect</T>
    </Button>
  ) : group === undefined ? null : (
    <div className="flex items-center gap-1.5">
      {groups.length > 1 ? (
        <Select
          value={String(group.id)}
          onValueChange={(value) => {
            if (value !== null) setChosen(Number(value));
          }}
        >
          <SelectTrigger aria-label={gt`Group for ${{ name }}`} className="min-w-40" size="sm">
            <SelectValue>
              <GroupOption group={group} />
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {groups.map((candidate) => (
              <SelectItem key={candidate.id} value={String(candidate.id)}>
                <GroupOption group={candidate} />
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      <Button
        size="sm"
        disabled={busy}
        aria-busy={busy}
        aria-label={gt`Connect ${{ name }} to dirouter`}
        onClick={() => void run("connect")}
      >
        <T>Connect</T>
      </Button>
    </div>
  );

  return (
    <SettingsRow
      title={name}
      description={
        connected
          ? gt`In your providers as ${{ name }} (dirouter).`
          : group === undefined
            ? gt`Your dirouter account has no group for ${{ name }}.`
            : groups.length > 1
              ? gt`Pick the group its API key bills to.`
              : gt`Its API key bills to the ${{ group: group.name }} group.`
      }
      control={control}
    />
  );
}

/** A group's name with its price multiplier, which is what tells two groups apart. */
function GroupOption({ group }: { readonly group: DirouterGroup }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      {group.name}
      <span className="text-xs text-muted-foreground tabular-nums">{group.rateMultiplier}×</span>
    </span>
  );
}
