const getThirdPartyKey = (service: string, task: string) => {
  const keyName = `${service.toUpperCase()}_API_KEY_${task.toUpperCase()}`;

  if (typeof window !== 'undefined') {
    throw new Error(`Security Error: ${keyName} must only be accessed on the server.`);
  }

  const key = typeof process !== 'undefined' && process.env ? (process.env as any)[keyName] : undefined;

  if (!key) {
    throw new Error(`Configuration Error: No dedicated ${service} API key configured on server for task [${task}] (${keyName}).`);
  }
  return key;
};

// Server-side helper accessors
export const getTavilyKey = (task: string) => getThirdPartyKey('TAVILY', task);
export const getSerperKey = (task: string) => getThirdPartyKey('SERPER', task);
export const getCohereKey = (task: string) => getThirdPartyKey('COHERE', task);
export const getHuggingFaceKey = (task: string) => getThirdPartyKey('HUGGINGFACE', task);
