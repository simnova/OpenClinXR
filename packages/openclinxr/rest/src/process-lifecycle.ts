import type { ComposedApiApp } from "./api-application.js";
import { shutdownApiApp } from "./api-application.js";

export type ApiProcess = {
  once(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  exit(code: number): never | undefined;
};

export type ApiSignalHandlerOptions = {
  process: ApiProcess;
  app: ComposedApiApp;
  closeServer: () => Promise<void>;
  shutdownApiApp?: typeof shutdownApiApp;
};

export function registerApiSignalHandlers(options: ApiSignalHandlerOptions): void {
  let shuttingDown = false;
  const handleSignal = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    const shutDown = options.shutdownApiApp ?? shutdownApiApp;
    void (async () => {
      await options.closeServer();
      await shutDown(options.app);
      options.process.exit(0);
    })().catch((error: unknown) => {
      console.error("[api] shutdown failed:", error instanceof Error ? error.message : error);
      options.process.exit(1);
    });
  };
  options.process.once("SIGTERM", handleSignal);
  options.process.once("SIGINT", handleSignal);
}
