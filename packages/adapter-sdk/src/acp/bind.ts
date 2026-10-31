import type { AgentEvent } from "@orbit/protocol";
import type { AcpSession } from "./session.js";
import { AcpEventTranslator, type RunBinding } from "./translate.js";

/**
 * Bind an AcpSession to an AcpEventTranslator.
 * Subscribes to session updates and errors.
 * Caller is responsible for start() and onPromptResult().
 */
export function bindSession(
  session: AcpSession,
  binding: RunBinding,
  emit: (e: AgentEvent) => void
): AcpEventTranslator {
  const translator = new AcpEventTranslator(binding, emit);

  session.onUpdate((update) => {
    translator.onUpdate(update);
  });

  session.onError((err) => {
    translator.onError(err);
  });

  return translator;
}
