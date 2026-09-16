/** Entry point when run from source: `npm start` / `npm run dev`. */
import { startHolox } from './app.js';
import { logger } from './logger.js';

startHolox().catch((err: unknown) => {
  logger('holox').error('failed to start', err);
  process.exit(1);
});
