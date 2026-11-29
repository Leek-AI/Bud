import browser from 'webextension-polyfill';
import type { EngineEvent, PopupCommand } from '../shared/types';
import { safeErrorMessage } from '../shared/utils';
import { BudEngine } from './engine';

const engine = new BudEngine();

function post(port: browser.Runtime.Port, event: EngineEvent): void {
  try {
    port.postMessage(event);
  } catch {
    // The popup closed between our check and the post.
  }
}

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== 'bud') return;

  let connected = true;
  const handleEngineEvent = (event: EngineEvent) => {
    if (connected) post(port, event);
  };
  const unsubscribe = engine.subscribe(handleEngineEvent);

  void engine.ready.then(() => {
    if (!connected) return;
    post(port, { type: 'snapshot', snapshot: engine.getSnapshot() });
  });

  port.onMessage.addListener((message) => {
    if (!message || typeof (message as { type?: unknown }).type !== 'string') return;
    void engine.handleCommand(message as PopupCommand).catch((error) => {
      post(port, {
        type: 'notice',
        level: 'error',
        message: safeErrorMessage(error),
      });
    });
  });

  port.onDisconnect.addListener(() => {
    connected = false;
    unsubscribe();
  });
});

try {
  if (browser.runtime.onSuspend) {
    browser.runtime.onSuspend.addListener(() => {
      void engine.persistNow();
    });
  }
} catch {
  // Some browser versions do not expose onSuspend.
}
