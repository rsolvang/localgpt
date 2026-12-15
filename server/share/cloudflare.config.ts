import { bindings, defineConfig } from 'cf/config';

import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'local-gpt-share',
    entrypoint,
    compatibilityDate: '2026-10-01',
    workersDev: true,
    env: {
      SHARES: bindings.r2({ name: 'local-gpt-shares' }),
      /** bearer token the app sends to create, update and delete shares */
      SHARE_TOKEN: bindings.secret(),
    },
  },
});
