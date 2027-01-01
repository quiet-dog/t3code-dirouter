import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useLocale } from "gt-react";
import { CircleUserRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentQueryData } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useDirouterSignIn } from "../settings/useDirouterSignIn";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { RowIcon } from "./WelcomeAgentSetup";

/** The computer's dirouter sign-in, or null until the page knows it. */
export function useDirouterStatus(environmentId: EnvironmentId) {
  return (
    useEnvironmentQueryData(serverEnvironment.dirouterAccount({ environmentId, input: {} }))
      ?.status ?? null
  );
}

function AccountRow({
  title,
  detail,
  trailing,
}: {
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex min-h-10 items-center gap-3 py-1">
      <RowIcon>
        <CircleUserRoundIcon className="size-[18px]" />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{title}</span>
        {detail ? (
          <div className="text-xs leading-relaxed break-words text-muted-foreground">{detail}</div>
        ) : null}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  );
}

/**
 * The dirouter account on the Welcome page. Signing in connects Claude and Codex on the server,
 * so a new user needs no agent's own install or sign-in.
 */
export function WelcomeDirouterAccount({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const locale = useLocale();
  const { query, canManage, signIn, starting, waiting, dialog } = useDirouterSignIn(environmentId);
  const account = query.data;
  const retry = (
    <Button size="xs" variant="outline" onClick={() => query.refresh()}>
      <T>Try again</T>
    </Button>
  );

  if (account === null) {
    return query.error === null ? (
      <AccountRow
        title={
          <span role="status" aria-live="polite" className="inline-flex items-center gap-2">
            <Spinner size="sm" tone="muted" />
            <T>Checking your dirouter account…</T>
          </span>
        }
      />
    ) : (
      <AccountRow
        title={<T>Couldn't check your dirouter account</T>}
        detail={<span role="alert">{query.error}</span>}
        trailing={retry}
      />
    );
  }

  if (account.status === "signedOut") {
    return (
      <>
        <AccountRow
          title={<T>Not signed in</T>}
          detail={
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
          trailing={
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
        {dialog}
      </>
    );
  }

  if (account.status === "unavailable" || account.profile === null) {
    return (
      <AccountRow
        title={<T>Couldn't reach dirouter</T>}
        detail={<T>You're still signed in. Your profile and balance show once it answers.</T>}
        trailing={retry}
      />
    );
  }

  const { profile } = account;
  return (
    <AccountRow
      title={profile.username || profile.email}
      detail={profile.username ? profile.email : undefined}
      trailing={
        <span className="inline-flex items-baseline gap-2 text-xs text-muted-foreground">
          <T>Balance</T>
          <span className="text-sm font-medium text-foreground tabular-nums">
            {new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(
              profile.balance,
            )}
          </span>
        </span>
      }
    />
  );
}
