
import { Router } from 'express';

const router = Router();

router.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'MetaMate API is running',
    status: 'healthy'
  });
});

export default router;
