import { Router } from 'express';
import { handleDailyMaintenanceCron, handleQueueTickCron } from '../controllers/cronController.js';

const router = Router();

// Vercel Cron invokes GET; external schedulers or admin triggers may use GET or POST
router.get('/daily-maintenance', handleDailyMaintenanceCron);
router.post('/daily-maintenance', handleDailyMaintenanceCron);

router.get('/queue-tick', handleQueueTickCron);
router.post('/queue-tick', handleQueueTickCron);

export default router;
