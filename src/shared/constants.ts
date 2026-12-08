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

  VOICE_STATUS: 'jarvis:voice:status',
  VOICE_SET_CONFIG: 'jarvis:voice:set-config',
  VOICE_TRANSCRIBE: 'jarvis:voice:transcribe',

  AUTOMATION_STATUS: 'jarvis:automation:status',
  AUTOMATION_SET_MODE: 'jarvis:automation:set-mode',
  AUTOMATION_EXECUTE: 'jarvis:automation:execute',
  AUTOMATION_APPROVAL_REQUEST: 'jarvis:automation:approval-request',
  AUTOMATION_APPROVAL_RESPONSE: 'jarvis:automation:approval-response',

  BG_AGENT_STATUS: 'jarvis:bg-agent:status',
  BG_AGENT_SET_CONFIG: 'jarvis:bg-agent:set-config',
  BG_AGENT_START: 'jarvis:bg-agent:start',
  BG_AGENT_STOP: 'jarvis:bg-agent:stop',
  CLOUD_SESSION_CONTROL: 'jarvis:cloud:session-control',
} as const;
