import { createContext, useContext, type ReactNode } from "react";

/**
 * Which machine's socket the terminals below talk to (TASK-159.4).
 *
 * `usePty()` resolves through this, so a terminal pane, the agent pane and the
 * shell's review delivery need not know federation exists: the route wraps a
 * peer task's whole shell in its machine, and everything under it attaches,
 * types and resizes on that machine's socket. Undefined — the default — is
 * this machine.
 *
 * Its own module, not part of `PtyContext`, because the render tests mock that
 * one with only `usePty`, and the route has to be able to name this anyway.
 */
const MachineScopeContext = createContext<string | undefined>(undefined);

export function MachineScope({ machine, children }: { machine?: string; children: ReactNode }) {
  return <MachineScopeContext.Provider value={machine}>{children}</MachineScopeContext.Provider>;
}

export function useMachineScope(): string | undefined {
  return useContext(MachineScopeContext);
}
