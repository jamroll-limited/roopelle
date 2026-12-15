import { config } from '../../config.js';
import { HttpPathaoAdapter, type PathaoAdapter } from './adapter.js';
import { FakePathaoAdapter } from './fake-adapter.js';

/** Injection token of the one Pathao adapter; `PATHAO_DRIVER` picks the real API or the in-memory fake. */
export const PATHAO_ADAPTER = 'PATHAO_ADAPTER';

export const pathaoCredentials = () => ({
  baseUrl: config.PATHAO_BASE_URL, clientId: config.PATHAO_CLIENT_ID, clientSecret: config.PATHAO_CLIENT_SECRET,
  username: config.PATHAO_USERNAME, password: config.PATHAO_PASSWORD, storeId: config.PATHAO_STORE_ID,
});

export const pathaoAdapterProvider = {
  provide: PATHAO_ADAPTER,
  useFactory: (): PathaoAdapter => config.PATHAO_DRIVER === 'fake'
    ? new FakePathaoAdapter()
    : new HttpPathaoAdapter(pathaoCredentials()),
};
