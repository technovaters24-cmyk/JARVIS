/**
 * IPC Channel Names
 */
export const IPC_CHANNELS = {
  WINDOW_MINIMIZE: 'jarvis:window:minimize',
  WINDOW_MAXIMIZE: 'jarvis:window:maximize',
  WINDOW_CLOSE: 'jarvis:window:close',
  WINDOW_IS_MAXIMIZED: 'jarvis:window:is-maximized',
  
  TELEMETRY_GET: 'jarvis:telemetry:get',
  TELEMETRY_STREAM: 'jarvis:telemetry:stream',
  
  CHAT_SEND: 'jarvis:chat:send',
  CHAT_STREAM_START: 'jarvis:chat:stream-start',
  CHAT_STREAM_CANCEL: 'jarvis:chat:stream-cancel',
  CHAT_STREAM_EVENT: 'jarvis:chat:stream-event',
  CHAT_CLEAR: 'jarvis:chat:clear',
  CHAT_GET_HISTORY: 'jarvis:chat:get-history',
  DIAGNOSTIC_RUN: 'jarvis:diagnostic:run',
  APP_INFO: 'jarvis:app:info',

  AI_STATUS: 'jarvis:ai:status',
  AI_SET_CONFIG: 'jarvis:ai:set-config',
  AI_SET_KEY: 'jarvis:ai:set-key',
  AI_DELETE_KEY: 'jarvis:ai:delete-key',
  AI_TEST_PROVIDER: 'jarvis:ai:test-provider',
  LOCAL_HEALTH: 'jarvis:local:health',

  MEMORY_STATUS: 'jarvis:memory:status',
  MEMORY_LIST_FACTS: 'jarvis:memory:list-facts',
  MEMORY_ADD_FACT: 'jarvis:memory:add-fact',
  MEMORY_REMOVE_FACT: 'jarvis:memory:remove-fact',
  MEMORY_LIST_QUARANTINE: 'jarvis:memory:list-quarantine',
  MEMORY_DISMISS_QUARANTINE: 'jarvis:memory:dismiss-quarantine',
  MEMORY_BACKUP: 'jarvis:memory:backup',
} as const;
