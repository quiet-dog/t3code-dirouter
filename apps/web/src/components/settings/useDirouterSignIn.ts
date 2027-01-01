import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DIROUTER_CALLBACK_PATH } from "@t3tools/contracts/dirouter";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMcpSignInDialog } from "../chat/McpSignInDialog";
import { toastManager } from "../ui/toast";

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

/** An environment's dirouter account and the sign-in to it, for Settings and the Welcome page. */
export function useDirouterSignIn(environmentId: EnvironmentId) {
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
  const [starting, setStarting] = useState(false);
  const [waiting, setWaiting] = useState(false);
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

  return {
    query,
    canManage,
    signIn,
    starting,
    /** The sign-in page was opened; the account is read again when the user comes back. */
    waiting,
    stopWaiting: () => setWaiting(false),
    /** The paste-back dialog, for a site that can't reach this environment. Render it. */
    dialog: pasteBack.dialog,
  };
}
