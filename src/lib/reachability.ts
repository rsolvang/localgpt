/** Any successful request to the llama-server reports here, so the "can't reach" banner clears without waiting for a re-probe. */
let listener: ((baseUrl: string) => void) | null = null;
export const onServerReachable = (fn: (baseUrl: string) => void) => {
  listener = fn;
};
export const markReachable = (baseUrl: string) => listener?.(baseUrl);
