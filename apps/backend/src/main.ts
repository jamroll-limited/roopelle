import { createApp } from './bootstrap.js';
import { config } from './config.js';

const app = await createApp();
if (config.WORKER_MODE) await app.init();
else await app.listen(config.PORT);
